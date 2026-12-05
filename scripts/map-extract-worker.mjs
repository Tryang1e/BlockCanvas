// Worker thread for scripts/map-extract.mjs: builds every tile of the assigned regions and writes
// one atomic pack file per region. Reads world files only.
// Each region reports the chunks it could not use: "errors" (unreadable, damaged or misplaced copies:
// the main thread records the region so the next incremental run tries again) and "unsupported" (LZ4
// or pre-1.18 chunks: retrying does not help, they are only reported).
import { readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { ExtractorCore, PaletteMapper, RegionReader, TILE_CHUNKS, WINDOW, compressTile, decodeChunk, decodeTile, encodePack, encodeTile, loadRegistry, packContentHash, parseChunkNbt, publishFile, referenceTile, tileHash, tileTop } from "./map-extract-lib.mjs";

const { regionDir, outDir, regions, registryPath, wasmPath, sections, minSection, compression, compressionLevel, verifyPerRegion, cacheChunks, statusFilter, tileFormat = 1 } = workerData;
// Tile version 2 carries the face-light list; an ABI 1 core has none to give (an empty list).
const NO_FACE_LIGHTS = { entries: 0, bytes: Buffer.alloc(0) };
const registry = loadRegistry(registryPath);
const core = new ExtractorCore(readFileSync(wasmPath), registry);
const mapper = new PaletteMapper(registry);
const biomeIds = new Map();
const biomeNames = () => { const names = []; for (const [name, id] of biomeIds) names[id] = name; return names; };
const reader = new RegionReader(regionDir);
const minY = minSection * 16;
const now = () => performance.now();
const t = { read: 0, decode: 0, load: 0, build: 0, encode: 0, compress: 0, write: 0, verify: 0 };
const counters = { chunksDecoded: 0, protoSkipped: 0, verifiedTiles: 0, verifyMismatches: 0, legacyChunks: 0, misplacedChunks: 0 };

const cache = new Map();
/** Cached chunks that could not be used, by chunk key: "error" (worth reading again) or "unsupported". */
const problems = new Map();
async function chunkAt(cx, cz) {
  const key = `${cx},${cz}`;
  if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
  let decoded = null;
  let start = now();
  const raw = await reader.readChunk(cx, cz);
  t.read += now() - start;
  if (!raw && reader.lastError) problems.set(key, reader.lastError);
  if (raw) {
    start = now();
    try {
      const nbt = parseChunkNbt(raw);
      // Pre-1.18 layout (everything below "Level"): not decoded here, so not drawn as empty either.
      if (nbt.Level) { problems.set(key, "unsupported"); counters.legacyChunks++; }
      // Another chunk's data (the header was read before the game moved chunks around): read again next run.
      else if ((nbt.xPos !== undefined && nbt.xPos !== cx) || (nbt.zPos !== undefined && nbt.zPos !== cz)) { problems.set(key, "error"); counters.misplacedChunks++; }
      else if (!statusFilter || nbt.Status === undefined || nbt.Status === "minecraft:full" || nbt.Status === "full") {
        decoded = decodeChunk(nbt, mapper, biomeIds, minSection, sections);
        counters.chunksDecoded++;
      } else counters.protoSkipped++;
    } catch { reader.stats.errors++; problems.set(key, "error"); }
    t.decode += now() - start;
  }
  cache.set(key, decoded);
  if (cache.size > cacheChunks) { const oldest = cache.keys().next().value; cache.delete(oldest); problems.delete(oldest); }
  return decoded;
}

function sameRecords(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].y !== b[i].y || a[i].state !== b[i].state || a[i].faces !== b[i].faces) return false;
  return true;
}

for (const [rx, rz] of regions) {
  const regionStart = now();
  reader.resetHeaders();
  const header = await reader.header(rx, rz);
  if (!header) { parentPort.postMessage({ type: "region", rx, rz, tiles: 0, skipped: true }); continue; }
  const wanted = [];
  for (let ltz = 0; ltz < 8; ltz++) for (let ltx = 0; ltx < 8; ltx++) {
    let any = false;
    for (let dz = 0; dz < TILE_CHUNKS && !any; dz++) for (let dx = 0; dx < TILE_CHUNKS && !any; dx++) {
      const e = header.readUInt32BE(((ltz * TILE_CHUNKS + dz) * 32 + ltx * TILE_CHUNKS + dx) * 4);
      any = (e >>> 8) !== 0 && (e & 255) !== 0;
    }
    if (any) wanted.push([rx * 8 + ltx, rz * 8 + ltz]);
  }
  const tiles = [];
  const agg = { records: 0, faces: 0, raw: 0, compressed: 0, extCells: 0 };
  const unusable = { error: new Set(), unsupported: new Set() };
  let verifyLeft = verifyPerRegion;
  for (const [tx, tz] of wanted) {
    const chunks = new Array(WINDOW * WINDOW);
    for (let dz = 0; dz < WINDOW; dz++) for (let dx = 0; dx < WINDOW; dx++) {
      const cx = tx * TILE_CHUNKS - 1 + dx, cz = tz * TILE_CHUNKS - 1 + dz;
      chunks[dz * WINDOW + dx] = await chunkAt(cx, cz);
      const problem = problems.get(`${cx},${cz}`);
      if (problem) unusable[problem].add(`${cx},${cz}`);
    }
    let start = now();
    core.load(chunks, sections);
    t.load += now() - start; start = now();
    const built = core.build(sections, minY);
    t.build += now() - start; start = now();
    // Saved-but-empty tiles (void, or only unfinished chunks) carry nothing to draw.
    if (built.stats.records === 0) { counters.emptyTiles = (counters.emptyTiles || 0) + 1; continue; }
    const names = biomeNames();
    const faceLights = tileFormat === 2 ? built.faceLights ?? NO_FACE_LIGHTS : null;
    if (built.faceLights?.overflow) counters.faceLightOverflows = (counters.faceLightOverflows || 0) + 1;
    const raw = encodeTile({ tx, tz, minY, height: sections * 16, stateNames: Array.from(built.states, id => mapper.stateName(id)), biomeNames: Array.from(built.biomes, id => names[id] ?? "minecraft:plains"), body: built.body, faceLights });
    const hash = tileHash(raw);
    t.encode += now() - start; start = now();
    const compressed = compressTile(raw, compression, compressionLevel);
    t.compress += now() - start;
    if (verifyLeft > 0) {
      verifyLeft--; start = now();
      const tile = decodeTile(raw);
      const reference = referenceTile(chunks, sections, minY, registry.flags, registry.groups);
      const nameToId = new Map(Array.from(built.states, id => [mapper.stateName(id), id]));
      let ok = true;
      for (let c = 0; c < tile.columns.length && ok; c++) {
        const ours = tile.columns[c].map(r => ({ y: r.y, state: nameToId.get(tile.states[r.state]), faces: r.faces }));
        ok = sameRecords(ours, reference[c]);
      }
      counters.verifiedTiles++;
      if (!ok) counters.verifyMismatches++;
      t.verify += now() - start;
    }
    const top = tileTop(built.body);
    tiles.push({ tx, tz, compressed, rawLength: raw.length, hash, top });
    if (top !== null && (agg.top === undefined || top > agg.top)) agg.top = top;
    agg.records += built.stats.records; agg.faces += built.stats.faces; agg.raw += raw.length; agg.compressed += compressed.length; agg.extCells += built.stats.extCells;
  }
  let start = now();
  const target = path.join(outDir, `r.${rx}.${rz}.bctp`);
  if (tiles.length) {
    const pack = encodePack({ rx, rz, registryHash: registry.hash, tiles, compression });
    await mkdir(outDir, { recursive: true });
    await publishFile(target, pack);
    agg.packBytes = pack.length;
    agg.hash = packContentHash(pack);
  } else {
    // A region that became empty must not keep serving an older pack.
    await rm(target, { force: true });
  }
  t.write += now() - start;
  parentPort.postMessage({ type: "region", rx, rz, tiles: tiles.length, ms: now() - regionStart, errors: unusable.error.size, unsupported: unusable.unsupported.size, ...agg });
}
await reader.close();
parentPort.postMessage({ type: "done", timings: t, counters, io: reader.stats, unknownStates: mapper.unknownNames.slice(0, 20), unknownCount: mapper.unknownNames.length, biomes: biomeIds.size });
