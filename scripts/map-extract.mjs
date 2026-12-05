// BlockCanvas map tile extractor (prototype).
//
// Reads saved region files of one world READ-ONLY and writes Lodeway-style "visible block" tiles
// (64x64 blocks) packed per region into <out>/<world>/r.<rx>.<rz>.bctp, plus manifest.json.
// Then bakes the world's far-view images (scripts/map-lod.mjs, incremental) so they never lag behind
// the tiles; --no-lod leaves that out (a failed bake keeps the extraction and exits with 1).
// Runs at below-normal priority in its own process; never starts/stops servers or touches the web.
// One extraction or bake per world at a time (<out>/<world>/.map-world.lock, scripts/map-lock.mjs):
// a run that finds the world busy exits with 75 and changes nothing.
//
// Incremental runs skip a region only when its 3x3 neighbourhood of region files is unchanged, it was
// read without errors, its pack is intact (size and index), and the tile-shaping code is the same
// (extractorFingerprint); otherwise it is extracted again.
//
//   node scripts/map-extract.mjs --world <name|dimension dir> [--out dir] [--threads n]
//        [--regions "rx,rz;rx,rz"] [--limit-regions n] [--compression gzip|br] [--level n] [--incremental] [--verify n] [--no-lod]
//        [--tile-format 1|2]
//
// Tile format (native/map-extract/README.md): version 2 adds each block's per-face light. A tiles root named
// tiles-v1 is the one sites built before version 2 read (src/lib/map-tiles/root.ts then pointed there), so it
// gets version 1 tiles and refuses version 2; any other root gets version 2 unless --tile-format 1.
// BLOCKCANVAS_MAP_EXTRACT_WASM names another WASM core (tests); the default is the built one.
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { PACK_COMPRESSION, RegionReader, bakeLod, extractorFingerprint, isPublishTemp, manifestStamp, packIntact, parseChunkNbt, publishFile } from "./map-extract-lib.mjs";
import { exitOnSignals, takeLock } from "./map-lock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith("--") ? args[i + 1] : fallback; };
const flag = name => args.includes(`--${name}`);

const world = opt("world");
if (!world) { console.error("Usage: node scripts/map-extract.mjs --world <name|dimension dir> [options]"); process.exit(2); }
const worldDir = existsSync(path.join(world, "region")) ? path.resolve(world) : path.join(root, "MC_SER/Server/world/dimensions/minecraft", world);
const regionDir = path.join(worldDir, "region");
if (!existsSync(regionDir)) throw new Error(`Region directory not found: ${regionDir}`);
const worldName = path.basename(worldDir);
const outRoot = path.resolve(opt("out", path.join(root, ".blockcanvas-map-cache/tiles-v2")));
const legacyRoot = path.basename(outRoot) === "tiles-v1";
const tileFormat = Number(opt("tile-format", legacyRoot ? 1 : 2));
if (tileFormat !== 1 && tileFormat !== 2) throw new Error("--tile-format must be 1 or 2");
if (legacyRoot && tileFormat !== 1) throw new Error("tiles-v1 is read by sites that only know tile version 1; use --tile-format 1 or another root");
const outDir = path.join(outRoot, worldName);
const registryPath = path.resolve(opt("registry", path.join(outRoot, "registry.json")));
const wasmPath = path.resolve(process.env.BLOCKCANVAS_MAP_EXTRACT_WASM || path.join(root, "native/map-extract/target/map-extract.wasm"));
if (!existsSync(registryPath)) throw new Error(`Registry missing: ${registryPath} (run scripts/map-extract-registry.mts)`);
if (!existsSync(wasmPath)) throw new Error("WASM core missing (run scripts/build-map-extract-wasm.mjs)");
const threads = Math.max(1, Math.min(16, Number(opt("threads", Math.max(1, Math.min(4, os.availableParallelism() - 1))))));
const compressionName = opt("compression", "gzip");
if (!["gzip", "br"].includes(compressionName)) throw new Error("--compression must be gzip or br");
const compression = compressionName === "br" ? PACK_COMPRESSION.brotli : PACK_COMPRESSION.gzip;
const compressionLevel = opt("level") === undefined ? undefined : Math.max(0, Math.min(compression === PACK_COMPRESSION.brotli ? 11 : 9, Number(opt("level"))));
const verifyPerRegion = Number(opt("verify", 0));
const registryHash = JSON.parse(readFileSync(registryPath, "utf8")).registryHash;

try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }

// ---- one extraction or bake of this world at a time (a manual run next to the scheduled refresh)
await mkdir(outDir, { recursive: true });
exitOnSignals();
const lock = takeLock(path.join(outDir, ".map-world.lock"), { by: "map-extract" });
if (lock.busy) {
  console.error(`Error: ${worldName} is being extracted or baked by another run (pid ${lock.busy.pid ?? "?"} since ${lock.busy.startedAt ?? "?"})`);
  process.exit(75);
}
const extractor = extractorFingerprint(wasmPath, tileFormat);

// ---- regions
const listing = (await readdir(regionDir)).map(f => /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(f)).filter(Boolean).map(m => [Number(m[1]), Number(m[2])]);
// Each region file is stat'ed at most once, when first needed: sizes for sorting and the neighbourhood
// stamps below share it, and names not in the listing are absent without a stat. (A stat per sort
// comparison cost ~35 s on a 34k-region world; a stat per neighbour, 9 per region, ~10 s of every refresh.)
const listed = new Set(listing.map(([rx, rz]) => `${rx},${rz}`));
const files = new Map();
const fileOf = (rx, rz) => {
  const key = `${rx},${rz}`;
  if (!listed.has(key)) return null;
  if (!files.has(key)) {
    let info = null; // removed since the listing: absent
    try { const s = statSync(path.join(regionDir, `r.${rx}.${rz}.mca`)); info = { size: s.size, stamp: `${s.size}:${Math.floor(s.mtimeMs)}` }; } catch { /* removed meanwhile */ }
    files.set(key, info);
  }
  return files.get(key);
};
let regions = listing;
if (opt("regions")) {
  const want = new Set(opt("regions").split(";").map(s => s.trim()));
  regions = regions.filter(([rx, rz]) => want.has(`${rx},${rz}`));
}
const sizeOf = ([rx, rz]) => fileOf(rx, rz)?.size ?? 0;
regions.sort((a, b) => sizeOf(b) - sizeOf(a));
if (opt("limit-regions")) regions = regions.slice(0, Number(opt("limit-regions")));

// ---- height range from the first readable chunk
const probe = new RegionReader(regionDir);
let minSection = null, maxSection = null;
outer: for (const [rx, rz] of regions) {
  const header = await probe.header(rx, rz);
  if (!header) continue;
  for (let s = 0; s < 1024; s++) {
    const e = header.readUInt32BE(s * 4);
    if (!(e >>> 8) || !(e & 255)) continue;
    const raw = await probe.readChunk(rx * 32 + (s % 32), rz * 32 + Math.floor(s / 32));
    if (!raw) continue;
    const ys = (parseChunkNbt(raw).sections || []).filter(sec => sec.block_states).map(sec => sec.Y);
    if (ys.length) { minSection = Math.min(...ys); maxSection = Math.max(...ys); break outer; }
  }
}
if (minSection === null) throw new Error("No readable chunk found");
const sections = Number(opt("sections", maxSection - minSection + 1));
if (opt("min-y")) minSection = Math.floor(Number(opt("min-y")) / 16);

// ---- incremental: skip regions whose 3x3 neighbourhood of region files is unchanged
const manifestPath = path.join(outDir, "manifest.json");
let previous = null;
try { previous = JSON.parse(readFileSync(manifestPath, "utf8")); } catch { /* first run */ }
const stampOf = ([rx, rz]) => {
  const parts = [];
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) parts.push(fileOf(rx + dx, rz + dz)?.stamp ?? "-");
  return parts.join("|");
};
const stamps = new Map(regions.map(r => [`${r[0]},${r[1]}`, stampOf(r)]));
// The earlier run's entries describe packs made the same way only with the same block registry, extractor code and height range.
const sameSettings = previous?.registryHash === registryHash && previous.extractor === extractor && previous.sections === sections && previous.minSection === minSection;
let todo = regions;
if (flag("incremental") && sameSettings) {
  todo = regions.filter(([rx, rz]) => {
    const key = `${rx},${rz}`, old = previous.regions?.[key], pack = path.join(outDir, `r.${rx}.${rz}.bctp`);
    // A null stamp records a region read with errors: tried again. Regions without tiles have no pack.
    if (!old?.stamp || old.stamp !== stamps.get(key)) return true;
    return old.tiles === 0 ? existsSync(pack) : !packIntact(pack, old.bytes, rx, rz);
  });
}

// ---- distribute (largest first, greedy least-loaded)
const buckets = Array.from({ length: threads }, () => ({ load: 0, regions: [] }));
for (const r of todo) { const b = buckets.reduce((a, c) => (c.load < a.load ? c : a)); b.regions.push(r); b.load += sizeOf(r) + 1; }

const started = performance.now();
// Earlier entries stay listed with the same registry. Made with another extractor or height range they lose their
// stamp: the manifest takes this run's settings, and regions a partial run (--regions, --limit-regions) did not
// redo must not look current under them, or every later incremental run would skip them. The next run redoes them.
const results = new Map(previous?.registryHash === registryHash
  ? Object.entries(previous.regions || {}).map(([key, entry]) => [key, sameSettings ? entry : { ...entry, stamp: null }]) : []);
const done = [];
const totals = { regions: 0, tiles: 0, records: 0, faces: 0, raw: 0, compressed: 0, packBytes: 0, regionsWithErrors: 0 };
await Promise.all(buckets.filter(b => b.regions.length).map(bucket => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./map-extract-worker.mjs", import.meta.url), {
    workerData: { regionDir, outDir, regions: bucket.regions, registryPath, wasmPath, sections, minSection, compression, compressionLevel, verifyPerRegion, cacheChunks: 320, statusFilter: true, tileFormat },
  });
  worker.on("message", message => {
    if (message.type === "region") {
      if (message.skipped) return;
      totals.regions++; totals.tiles += message.tiles; totals.records += message.records || 0; totals.faces += message.faces || 0;
      totals.raw += message.raw || 0; totals.compressed += message.compressed || 0; totals.packBytes += message.packBytes || 0;
      // Read with errors: kept (partial is better than nothing) but without a stamp, so the next run tries again.
      if (message.errors) totals.regionsWithErrors++;
      results.set(`${message.rx},${message.rz}`, {
        stamp: message.errors ? null : stamps.get(`${message.rx},${message.rz}`), tiles: message.tiles, bytes: message.packBytes || 0,
        ...(message.hash ? { hash: message.hash } : {}), ...(Number.isInteger(message.top) ? { top: message.top } : {}),
        ...(message.errors ? { errors: message.errors } : {}), ...(message.unsupported ? { unsupported: message.unsupported } : {}),
      });
      if (process.stderr.isTTY || flag("progress")) process.stderr.write(`\rregions ${totals.regions}/${todo.length} tiles ${totals.tiles}   `);
    } else if (message.type === "done") { done.push(message); resolve(); }
  });
  worker.on("error", reject);
  worker.on("exit", code => { if (code !== 0) reject(new Error(`worker exited with ${code}`)); });
})));
const seconds = (performance.now() - started) / 1000;

// On full runs, drop regions whose region file no longer exists (e.g. a world reset or trimmed area), and
// every pack on disk the manifest does not list with tiles: packs of an older manifest that was lost or
// replaced (a registry change starts a new one) would otherwise stay and be served and baked.
let pruned = 0;
if (!opt("regions") && !opt("limit-regions")) {
  const current = new Set(regions.map(([rx, rz]) => `${rx},${rz}`));
  for (const key of [...results.keys()]) if (!current.has(key)) { results.delete(key); pruned++; }
  for (const file of await readdir(outDir)) {
    const match = /^r\.(-?\d+)\.(-?\d+)\.bctp$/.exec(file);
    if (match && !(results.get(`${match[1]},${match[2]}`)?.tiles > 0)) await rm(path.join(outDir, file), { force: true });
  }
}
// Temporary files of runs that died before publishing (none can be in use: this run holds the world lock).
for (const file of await readdir(outDir)) {
  if (!isPublishTemp(file)) continue;
  try { if (Date.now() - statSync(path.join(outDir, file)).mtimeMs > 10 * 60_000) await rm(path.join(outDir, file), { force: true }); } catch { /* gone meanwhile */ }
}
const manifest = { format: 1, tileFormat, world: worldName, registryHash, extractor, sections, minSection, generatedAt: new Date().toISOString(), regions: Object.fromEntries(results) };
manifest.stamp = manifestStamp(manifest);
// Rewritten only when something changed: the tile server re-reads the manifest whenever the file does.
const unchanged = previous?.stamp === manifest.stamp && previous.world === manifest.world && previous.format === manifest.format &&
  JSON.stringify(previous.regions) === JSON.stringify(manifest.regions);
if (!unchanged) await publishFile(manifestPath, JSON.stringify(manifest));
let manifestWritten = !unchanged, damagedPacks = 0;

// ---- far-view images of what was just written (also when nothing changed: the bake then only records this extraction)
let lod = { skipped: "--no-lod" };
if (!flag("no-lod")) {
  if (process.stderr.isTTY || flag("progress")) process.stderr.write("\n");
  lod = await bakeLod({ world: worldName, root: outRoot, threads, progress: flag("progress"), lockToken: lock.token });
  if (lod.skipped) console.error(`LOD bake skipped: ${lod.skipped}`);
  if (lod.error) { console.error(`Tiles extracted, but the LOD bake failed (${lod.error}); far views fall back to the tiles until a bake succeeds.`); process.exitCode = 1; }
  // Packs the bake could not read (whole, or some of their tiles; this run checks headers and indexes
  // only): their regions lose their stamp, so the next incremental run extracts them again.
  const damaged = Array.isArray(lod.damagedRegions) ? lod.damagedRegions.filter(k => typeof k === "string" && manifest.regions[k]?.stamp) : [];
  if (damaged.length) {
    for (const k of damaged) manifest.regions[k] = { ...manifest.regions[k], stamp: null };
    manifest.stamp = manifestStamp(manifest);
    await publishFile(manifestPath, JSON.stringify(manifest));
    manifestWritten = true; damagedPacks = damaged.length;
  }
}

const sum = key => done.reduce((s, d) => s + (d.counters[key] || 0), 0);
const timing = {};
for (const d of done) for (const [k, v] of Object.entries(d.timings)) timing[k] = Math.round((timing[k] || 0) + v);
const chunks = sum("chunksDecoded");
console.log(JSON.stringify({
  world: worldName, tileFormat, threads, sections, minY: minSection * 16, regionsTotal: regions.length, regionsBuilt: totals.regions, regionsSkipped: regions.length - todo.length, packsPruned: pruned,
  tiles: totals.tiles, emptyTilesSkipped: sum("emptyTiles"), chunksDecoded: chunks, protoSkipped: sum("protoSkipped"), seconds: +seconds.toFixed(2),
  tilesPerSecond: +(totals.tiles / seconds).toFixed(1), chunksPerSecond: +(chunks / seconds).toFixed(0),
  rawMiB: +(totals.raw / 1048576).toFixed(2), compressedMiB: +(totals.compressed / 1048576).toFixed(2), packMiB: +(totals.packBytes / 1048576).toFixed(2),
  avgCompressedKiBPerTile: totals.tiles ? +(totals.compressed / totals.tiles / 1024).toFixed(2) : 0,
  avgRecordsPerTile: totals.tiles ? Math.round(totals.records / totals.tiles) : 0, avgFacesPerTile: totals.tiles ? Math.round(totals.faces / totals.tiles) : 0,
  workerMs: timing, verifiedTiles: sum("verifiedTiles"), verifyMismatches: sum("verifyMismatches"),
  // Chunks that could not be read (their regions are tried again next run) and chunks in formats not decoded here.
  readErrors: done.reduce((s, d) => s + d.io.errors, 0) + sum("misplacedChunks"), regionsWithErrors: totals.regionsWithErrors,
  unsupportedChunks: done.reduce((s, d) => s + (d.io.unsupported || 0), 0) + sum("legacyChunks"),
  unknownStates: done.reduce((s, d) => s + d.unknownCount, 0), unknownSample: done.flatMap(d => d.unknownStates).slice(0, 5),
  manifestWritten, ...(damagedPacks ? { damagedPacks } : {}), ...(sum("faceLightOverflows") ? { faceLightOverflows: sum("faceLightOverflows") } : {}),
  lod,
}));
