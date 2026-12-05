// BlockCanvas map LOD baker (prototype).
//
// Reads one world's tile packs (written by scripts/map-extract.mjs) and the browser renderer's block
// registry and atlas (scripts/map-client-assets.mjs), and writes the far-view images the renderer
// would otherwise build from every tile (format and rules: src/lib/map-tiles/client/lod.ts): each
// tile's band-0.5 image and the merged units of levels 1..5, for all four rotations, packed per 8x8
// units into <root>/<world>/lod/<rotation>.<level>.<px>.<pz>.bclp, plus lod/manifest.json (served by
// /api/map-tiles/{world}/lod). A far view then downloads images in proportion to the screen instead of
// every tile of the world. scripts/map-extract.mjs runs it after every extraction (unless --no-lod); run
// it by hand after rebuilding the client assets or an extraction with --no-lod. Until a bake matches the
// current extraction and client assets, the renderer ignores it and builds far views from the tiles.
//
// Incremental by default: a region is redrawn only when one of its tiles or their neighbours changed
// (or the client assets, or the drawing code: bakerFingerprint); a merged pack only when one of its four
// child packs changed. A pack is reused only while its file is intact (size, index, version). Reads the
// tile packs the extraction manifest lists (a damaged one is left out and the bake is not marked fresh,
// so the renderer does not trust it until the extractor repaired the pack), writes only below lod/, runs
// at below-normal priority. One extraction or bake per world at a time (<root>/<world>/.map-world.lock):
// a run that finds the world busy exits with 75 (the extractor passes its own lock down: --held-lock).
//
//   tools/node-v24.22.1/node.exe scripts/map-lod.mjs --world <name> [--root dir] [--threads n] [--full]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const register = pathToFileURL(path.join(root, "scripts/native-map-register.mjs")).href;
// The renderer's TypeScript (rasterizer, merge, PNG) runs here as is: relaunch with the TS loader if needed.
if (!process.execArgv.includes(register)) {
  const result = spawnSync(process.execPath, [
    "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--import", register, fileURLToPath(import.meta.url), ...process.argv.slice(2),
  ], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : fallback; };
const flag = name => args.includes(`--${name}`);
const world = opt("world");
if (!world || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(world)) { console.error("Usage: node scripts/map-lod.mjs --world <name> [--root dir] [--threads n] [--full]"); process.exit(2); }
const tilesRoot = path.resolve(opt("root", process.env.BLOCKCANVAS_MAP_TILES_DIR || path.join(root, ".blockcanvas-map-cache/tiles-v2")));
const worldDir = path.join(tilesRoot, world), lodDir = path.join(worldDir, "lod");
const threads = Math.max(1, Math.min(16, Number(opt("threads", Math.max(1, Math.min(4, os.availableParallelism() - 1))))));
if (!existsSync(path.join(worldDir, "manifest.json"))) throw new Error(`No extracted tiles for ${world} in ${tilesRoot}`);
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }

const src = file => pathToFileURL(path.join(root, "src/lib/map-tiles/client", file)).href;
const { LOD_ENTRY, LOD_HEADER, LOD_MAX_LEVEL, lodIndexBytes, parseLodPack } = await import(src("lod.ts"));
const { rotateTile } = await import(src("projection.ts"));
const { manifestStampOf } = await import(pathToFileURL(path.join(root, "src/lib/map-tiles/pack-store.ts")).href);
const { isPublishTemp, publishFile } = await import(pathToFileURL(path.join(root, "scripts/map-extract-lib.mjs")).href);
const { exitOnSignals, heartbeat, holdsLock, takeLock } = await import(pathToFileURL(path.join(root, "scripts/map-lock.mjs")).href);

// ---- one extraction or bake of this world at a time
exitOnSignals();
const lockFile = path.join(worldDir, ".map-world.lock");
if (opt("held-lock")) {
  // Run by the extractor, which holds the world lock: keep it alive while baking, never release it.
  if (!holdsLock(lockFile, opt("held-lock"))) { console.error(`Error: the lock of ${world} passed down is not held`); process.exit(75); }
  heartbeat(lockFile, opt("held-lock"));
} else {
  const lock = takeLock(lockFile, { by: "map-lod" });
  if (lock.busy) { console.error(`Error: ${world} is being extracted or baked by another run (pid ${lock.busy.pid ?? "?"} since ${lock.busy.startedAt ?? "?"})`); process.exit(75); }
}

// The extraction this bake is made from, read before any pack: should packs change while baking, the
// recorded stamp is the older one and the server reports the bake as stale (never as fresh). The
// stamp is the one the server compares with (manifestStampOf, src/lib/map-tiles/pack-store.ts).
const extraction = JSON.parse(readFileSync(path.join(worldDir, "manifest.json"), "utf8"));
const source = manifestStampOf(extraction);
/** Regions the extraction lists with tiles: the only packs read (others on disk are leftovers). */
const listed = Object.entries(extraction.regions && typeof extraction.regions === "object" ? extraction.regions : {})
  .filter(([k, region]) => /^-?\d+,-?\d+$/.test(k) && Number.isInteger(region?.tiles) && region.tiles > 0).map(([k]) => k);

/**
 * Fingerprint of the code that draws the images: the worker and the renderer modules it runs. Images
 * drawn by other code are redrawn (a fix in rasterizing or merging reaches every pack, not only the
 * regions that happen to change).
 */
const bakerFingerprint = () => {
  const hash = createHash("sha256");
  for (const file of ["scripts/map-lod-worker.mjs", ...["lod.ts", "mesher.ts", "png.ts", "projection.ts", "biome-colors.ts", "edge-water.ts", "fluid-surface.ts", "face-light.ts"].map(f => `src/lib/map-tiles/client/${f}`)]) {
    hash.update(`${file}\n`).update(readFileSync(path.join(root, file)));
  }
  return hash.digest("hex").slice(0, 16);
};
const baker = bakerFingerprint();

// ---- client assets (the images depend on them; a change redraws everything)
const clientDir = path.join(tilesRoot, "client");
const client = JSON.parse(readFileSync(path.join(clientDir, "client.json"), "utf8"));
if (!/^[0-9a-f]{16}$/.test(client.registryHash ?? "") || !/^[0-9a-f]{16}$/.test(client.atlasHash ?? "")) throw new Error("client.json lacks registry/atlas hashes (run scripts/map-client-assets.mjs)");
const assets = `${client.registryHash}:${client.atlasHash}`;

// ---- every tile of the world, from the indexes of the packs the extraction lists
const tiles = new Map(), regions = new Map();
const key = (x, z) => `${x},${z}`;
/** The tiles of a pack's index, or null when the pack is missing or not whole (header, index, entries inside the file). */
function packTiles(rx, rz) {
  let fd;
  try { fd = openSync(path.join(worldDir, `r.${rx}.${rz}.bctp`), "r"); } catch { return null; }
  try {
    const size = fstatSync(fd).size, head = Buffer.alloc(32);
    if (readSync(fd, head, 0, 32, 0) !== 32 || head.toString("ascii", 0, 4) !== "BCTP" || head.readInt32LE(8) !== rx || head.readInt32LE(12) !== rz) return null;
    const count = head.readUInt16LE(6), index = Buffer.alloc(count * 32);
    if (count < 1 || count > 64 || readSync(fd, index, 0, index.length, 32) !== index.length) return null;
    const list = [];
    for (let i = 0; i < count; i++) {
      const offset = index.readUInt32LE(i * 32 + 4), length = index.readUInt32LE(i * 32 + 8);
      if (index[i * 32] > 7 || index[i * 32 + 1] > 7 || offset < 32 + index.length || offset + length > size) return null;
      list.push({ tx: rx * 8 + index[i * 32], tz: rz * 8 + index[i * 32 + 1], hash: index.toString("hex", i * 32 + 16, i * 32 + 32) });
    }
    return { list, size };
  } catch { return null; } finally { closeSync(fd); }
}
let badPacks = 0;
/** Regions whose pack is missing or damaged (whole or some tiles): reported so the extractor redoes them. */
const damagedRegions = [];
for (const k of listed) {
  const [rx, rz] = k.split(",").map(Number), pack = packTiles(rx, rz);
  // Listed but missing or damaged: left out (its far view goes) and the bake is not marked fresh.
  if (!pack) { badPacks++; damagedRegions.push(k); continue; }
  for (const tile of pack.list) tiles.set(key(tile.tx, tile.tz), tile);
  regions.set(k, { rx, rz, tiles: pack.list, bytes: pack.size });
}

/** What a tile's image is drawn from: the client assets, its own content and its 8 neighbours' (biome blend, edge water). */
const inputOf = tile => {
  const hash = createHash("sha256").update(assets);
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) hash.update(`|${tiles.get(key(tile.tx + dx, tile.tz + dz))?.hash ?? "-"}`);
  return hash.digest("hex").slice(0, 16);
};
const regionStamp = region => {
  const hash = createHash("sha256");
  for (const tile of [...region.tiles].sort((a, b) => a.tz - b.tz || a.tx - b.tx)) hash.update(`${tile.tx},${tile.tz}:${inputOf(tile)};`);
  return hash.digest("hex").slice(0, 24);
};
const packKey = (rotation, level, px, pz) => `${rotation}.${level}.${px}.${pz}`;
const packFile = k => path.join(lodDir, `${k}.bclp`);
/** L0 pack of a world region in one rotation: rotated 8x8 tile blocks map onto world regions. */
const regionPackKey = (rx, rz, rotation) => { const [x, z] = rotateTile(rx * 8, rz * 8, rotation); return packKey(rotation, 0, Math.floor(x / 8), Math.floor(z / 8)); };

// ---- previous run (reused unless --full, or the client assets or the drawing code changed)
let previous = null;
try { previous = JSON.parse(readFileSync(path.join(lodDir, "manifest.json"), "utf8")); } catch { /* first run */ }
const previousManifest = previous;
if (flag("full") || previous?.format !== 1 || previous.registryHash !== client.registryHash || previous.atlasHash !== client.atlasHash || previous.baker !== baker) previous = null;
/** A pack file that still is what the previous run wrote: its size, a header naming it, and the index its version hashes. */
function lodPackIntact(k, recorded) {
  const [rotation, level, px, pz] = k.split(".").map(Number);
  let fd;
  try { fd = openSync(packFile(k), "r"); } catch { return false; }
  try {
    const size = fstatSync(fd).size;
    if (size !== recorded.bytes || size < LOD_HEADER) return false;
    const head = Buffer.alloc(LOD_HEADER);
    if (readSync(fd, head, 0, LOD_HEADER, 0) !== LOD_HEADER) return false;
    const index = Buffer.alloc(Math.min(size, LOD_HEADER + head.readUInt16LE(16) * LOD_ENTRY));
    if (readSync(fd, index, 0, index.length, 0) !== index.length) return false;
    parseLodPack(new Uint8Array(index.buffer, index.byteOffset, index.length), { rotation, level, px, pz }, size);
    return createHash("sha256").update(index.subarray(0, lodIndexBytes(index))).digest("hex").slice(0, 32) === recorded.version;
  } catch { return false; } finally { closeSync(fd); }
}
const reusable = k => previous?.packs?.[k] && lodPackIntact(k, previous.packs[k]) ? previous.packs[k] : null;

const started = performance.now();
const packs = {}, stamps = {};
const dirty = [];
for (const region of regions.values()) {
  const k = key(region.rx, region.rz), stamp = regionStamp(region);
  stamps[k] = stamp;
  const keys = [0, 1, 2, 3].map(r => regionPackKey(region.rx, region.rz, r));
  // Clean: same inputs, and each of its packs still on disk (a rotation without any face has none).
  if (previous?.regions?.[k] === stamp && keys.every(pk => !previous.packs[pk] || reusable(pk))) {
    for (const pk of keys) if (previous.packs[pk]) packs[pk] = previous.packs[pk];
  } else dirty.push(region);
}
dirty.sort((a, b) => b.bytes - a.bytes);

// ---- worker pool
const cellColors = await (async () => {
  const { MeshContext, computeCellColors } = await import(src("mesher.ts"));
  const { readPng, unfilterPng } = await import(src("png.ts"));
  const { inflateSync } = await import("node:zlib");
  const registry = JSON.parse(readFileSync(path.join(clientDir, client.registry), "utf8"));
  void new MeshContext(registry); // fails early on a broken registry
  const info = readPng(readFileSync(path.join(clientDir, client.atlas)));
  return computeCellColors(unfilterPng(info, inflateSync(info.data)), registry);
})();
await mkdir(lodDir, { recursive: true });
const workerData = { worldDir, lodDir, registryPath: path.join(clientDir, client.registry), cellColors, registryHash: client.registryHash, atlasHash: client.atlasHash, listed: [...regions.keys()] };
const pool = Array.from({ length: Math.min(threads, Math.max(1, dirty.length)) }, () => new Worker(new URL("./map-lod-worker.mjs", import.meta.url), { workerData }));
const timings = {};
/** Runs jobs on the pool (first come, first served) and resolves with their results in order. */
async function run(jobs) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(pool.map(worker => new Promise((resolve, reject) => {
    const feed = () => {
      if (next >= jobs.length) { worker.off("message", onMessage); worker.off("error", reject); resolve(); return; }
      const at = next++;
      worker.postMessage({ at, ...jobs[at] });
    };
    const onMessage = message => {
      if (message.error) { reject(new Error(message.error)); return; }
      results[message.at] = message.result;
      for (const [k, v] of Object.entries(message.timings ?? {})) timings[k] = (timings[k] ?? 0) + v;
      if (process.stderr.isTTY || flag("progress")) process.stderr.write(`\r${jobs[0]?.type ?? ""} ${message.at + 1}/${jobs.length}   `);
      feed();
    };
    worker.on("message", onMessage);
    worker.on("error", reject);
    feed();
  })));
  return results;
}

// ---- level 0: draw the dirty regions' tiles in the four rotations
const counts = { regionsDrawn: dirty.length, regionsReused: regions.size - dirty.length, tilesDrawn: 0, images: [0, 0, 0, 0, 0, 0], packsWritten: 0, packsReused: 0 };
const drawn = await run(dirty.map(region => ({
  type: "region", rx: region.rx, rz: region.rz,
  inputs: Object.fromEntries(region.tiles.map(tile => [key(tile.tx, tile.tz), inputOf(tile)])),
  keys: [0, 1, 2, 3].map(r => regionPackKey(region.rx, region.rz, r)),
})));
let badTiles = 0;
for (const [i, result] of drawn.entries()) {
  counts.tilesDrawn += dirty[i].tiles.length;
  badTiles += result.badTiles;
  // Drawn without the tiles it could not read: no stamp, so the next bake draws it again rather than
  // taking the incomplete packs for current ones (and keeps reporting it until the pack is whole).
  if (result.badTiles) { const k = key(dirty[i].rx, dirty[i].rz); damagedRegions.push(k); delete stamps[k]; }
  for (const pack of result.packs) if (pack.version) { packs[pack.key] = { version: pack.version, units: pack.units, bytes: pack.bytes }; counts.packsWritten++; }
}

// ---- levels 1..5: merge each pack's four child packs (only where one of them changed)
for (let level = 1; level <= LOD_MAX_LEVEL; level++) {
  const parents = new Map();
  for (const k of Object.keys(packs)) {
    const [r, l, px, pz] = k.split(".").map(Number);
    if (l !== level - 1) continue;
    const pk = packKey(r, level, Math.floor(px / 2), Math.floor(pz / 2));
    if (!parents.has(pk)) parents.set(pk, { rotation: r, px: Math.floor(px / 2), pz: Math.floor(pz / 2) });
  }
  const jobs = [];
  for (const [pk, parent] of parents) {
    const children = [];
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) children.push(packKey(parent.rotation, level - 1, parent.px * 2 + dx, parent.pz * 2 + dz));
    const stamp = createHash("sha256").update(children.map(ck => packs[ck]?.version ?? "-").join("|")).digest("hex").slice(0, 24);
    const old = reusable(pk);
    if (old && old.stamp === stamp) { packs[pk] = old; counts.packsReused++; continue; }
    jobs.push({ type: "merge", key: pk, rotation: parent.rotation, level, px: parent.px, pz: parent.pz, stamp, children: children.filter(ck => packs[ck]) });
  }
  for (const [i, result] of (await run(jobs)).entries()) {
    if (result.version) { packs[result.key] = { version: result.version, units: result.units, bytes: result.bytes, stamp: jobs[i].stamp }; counts.packsWritten++; }
  }
}
await Promise.all(pool.map(worker => worker.terminate()));
counts.packsReused += Object.keys(packs).length - counts.packsWritten - counts.packsReused;

// ---- drop packs that are no longer part of the world, and temporary files of runs that died
let removed = 0;
for (const file of await readdir(lodDir)) {
  const match = /^(\d\.\d\.-?\d+\.-?\d+)\.bclp$/.exec(file);
  if (match && !packs[match[1]]) { await rm(path.join(lodDir, file), { force: true }); removed++; }
  else if (isPublishTemp(file)) {
    try { if (Date.now() - statSync(path.join(lodDir, file)).mtimeMs > 10 * 60_000) { await rm(path.join(lodDir, file), { force: true }); removed++; } } catch { /* gone meanwhile */ }
  }
}
// Damaged input: the bake holds what it could draw but never claims to match the extraction.
const damaged = badPacks > 0 || badTiles > 0;
const manifest = {
  format: 1, world, registryHash: client.registryHash, atlasHash: client.atlasHash, baker, source: damaged ? null : source, generatedAt: new Date().toISOString(),
  regions: stamps, packs,
};
// Rewritten only when something changed: the tile server re-reads it whenever the file does.
const same = (a, b) => JSON.stringify({ ...a, generatedAt: null }) === JSON.stringify({ ...b, generatedAt: null });
const manifestWritten = !(previousManifest && same(previousManifest, manifest));
if (manifestWritten) await publishFile(path.join(lodDir, "manifest.json"), JSON.stringify(manifest));

const seconds = (performance.now() - started) / 1000;
for (const [k, pack] of Object.entries(packs)) counts.images[Number(k.split(".")[1])] += pack.units;
const bytes = [0, 0, 0, 0, 0, 0];
for (const [k, pack] of Object.entries(packs)) bytes[Number(k.split(".")[1])] += pack.bytes;
console.log(JSON.stringify({
  world, threads: pool.length, tiles: tiles.size, regions: regions.size, ...counts, packs: Object.keys(packs).length, packsRemoved: removed, seconds: +seconds.toFixed(2),
  ...(damaged ? { badPacks, badTiles, damagedRegions, fresh: false } : {}), manifestWritten,
  lodMiB: +(bytes.reduce((a, b) => a + b, 0) / 1048576).toFixed(2), lodMiBByLevel: bytes.map(b => +(b / 1048576).toFixed(2)),
  workerMs: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])),
}));
