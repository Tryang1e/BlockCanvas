// Worker thread for scripts/map-lod.mjs. Jobs:
//   region: draws every tile of one world region in the four rotations (rasterizeTile at band 0.5,
//           with the neighbours' rims for biome blending and edge water) into its four level-0 packs;
//   merge:  composites the four child packs of a level-L pack into its 8x8 units (mergeUnitImage).
// Tile packs are only read; packs are written atomically (tmp + rename).
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import { parentPort, workerData } from "node:worker_threads";

const { worldDir, lodDir, registryPath, cellColors, registryHash, atlasHash } = workerData;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = file => pathToFileURL(path.join(root, "src/lib/map-tiles/client", file)).href;
const { MeshContext, computeTileRim, decodeTile, rasterizeTile } = await import(src("mesher.ts"));
const { encodePng, readPng, unfilterPng } = await import(src("png.ts"));
const { LOD_PACK_UNITS, encodeLodPack, lodBand, lodIndexBytes, mergeUnitImage, parseLodPack } = await import(src("lod.ts"));
const { rotateTile } = await import(src("projection.ts"));
const { neighbourSlot } = await import(src("biome-colors.ts"));
const { PACK_COMPRESSION, decompressTile, renameWithRetry } = await import(pathToFileURL(path.join(root, "scripts/map-extract-lib.mjs")).href);

const context = new MeshContext(JSON.parse(readFileSync(registryPath, "utf8")));
const key = (x, z) => `${x},${z}`;
const sha = (bytes, hex) => createHash("sha256").update(bytes).digest("hex").slice(0, hex);
const deflate = data => deflateSync(data, { level: 9 });
const now = () => performance.now();

/** Reads the index and the wanted tiles (all when `want` is null) of one tile pack; null when it does not exist. */
function readTiles(rx, rz, want) {
  let fd;
  try { fd = openSync(path.join(worldDir, `r.${rx}.${rz}.bctp`), "r"); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  try {
    const head = Buffer.alloc(32);
    readSync(fd, head, 0, 32, 0);
    if (head.toString("ascii", 0, 4) !== "BCTP" || head.readInt32LE(8) !== rx || head.readInt32LE(12) !== rz) throw new Error(`Bad tile pack ${rx},${rz}`);
    const count = head.readUInt16LE(6), compression = head[5], index = Buffer.alloc(count * 32), out = [];
    readSync(fd, index, 0, index.length, 32);
    for (let i = 0; i < count; i++) {
      const e = i * 32, lx = index[e], lz = index[e + 1];
      if (want && !want(lx, lz)) continue;
      const offset = index.readUInt32LE(e + 4), length = index.readUInt32LE(e + 8), bytes = Buffer.alloc(length);
      if (readSync(fd, bytes, 0, length, offset) !== length) throw new Error(`Short read in tile pack ${rx},${rz}`);
      const raw = decompressTile(bytes, compression === PACK_COMPRESSION.brotli ? PACK_COMPRESSION.brotli : PACK_COMPRESSION.gzip);
      out.push({ hash: index.toString("hex", e + 16, e + 32), tile: decodeTile(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)) });
    }
    return out;
  } finally { closeSync(fd); }
}

async function publish(name, bytes) {
  const file = path.join(lodDir, `${name}.bclp`);
  if (!bytes) { await rm(file, { force: true }); return; }
  await writeFile(`${file}.tmp`, bytes);
  await renameWithRetry(`${file}.tmp`, file);
}

function packResult(name, bytes, units) {
  return bytes ? { key: name, version: sha(bytes.subarray(0, lodIndexBytes(bytes)), 32), units, bytes: bytes.length } : { key: name, version: null };
}

async function region({ rx, rz, inputs, keys }, t) {
  let start = now();
  const own = readTiles(rx, rz, null) ?? [];
  const rims = new Map();
  for (const { tile } of own) rims.set(key(tile.tx, tile.tz), computeTileRim(tile, context));
  // Neighbour tiles touching this region, for their rims only.
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dz) continue;
    const ring = readTiles(rx + dx, rz + dz, (lx, lz) => (dx < 0 ? lx === 7 : dx > 0 ? lx === 0 : true) && (dz < 0 ? lz === 7 : dz > 0 ? lz === 0 : true));
    for (const { tile } of ring ?? []) rims.set(key(tile.tx, tile.tz), computeTileRim(tile, context));
  }
  t.read += now() - start;
  const results = [];
  for (let rotation = 0; rotation < 4; rotation++) {
    const [, , px, pz] = keys[rotation].split(".").map(Number);
    const images = [];
    for (const { tile, hash } of own) {
      start = now();
      const around = new Array(9).fill(null);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) around[neighbourSlot(dx, dz)] = rims.get(key(tile.tx + dx, tile.tz + dz)) ?? null;
      const image = rasterizeTile(tile, context, cellColors, rotation, lodBand(0), around);
      t.draw += now() - start;
      if (!image.faces) continue;
      start = now();
      const png = encodePng(new Uint8Array(image.pixels), image.w, image.h, deflate, true);
      const [x, z] = rotateTile(tile.tx, tile.tz, rotation);
      images.push({
        lx: x - px * LOD_PACK_UNITS, lz: z - pz * LOD_PACK_UNITS, ox: Math.round(image.ox * image.band), oy: Math.round(image.oy * image.band), w: image.w, h: image.h,
        png, contentHash: sha(png, 32), sourceHash: hash, inputHash: inputs[key(tile.tx, tile.tz)] ?? "",
      });
      t.encode += now() - start;
    }
    start = now();
    const bytes = images.length ? encodeLodPack({ rotation, level: 0, px, pz, registryHash, atlasHash }, images) : null;
    await publish(keys[rotation], bytes);
    t.write += now() - start;
    results.push(packResult(keys[rotation], bytes, images.length));
  }
  return results;
}

/** Decoded images of a pack by unit key. */
function readImages(name, level) {
  const [rotation, , px, pz] = name.split(".").map(Number);
  const bytes = new Uint8Array(readFileSync(path.join(lodDir, `${name}.bclp`)));
  const { entries } = parseLodPack(bytes, { rotation, level, px, pz });
  const band = lodBand(level), out = new Map();
  for (const entry of entries) {
    const info = readPng(bytes.subarray(entry.offset, entry.offset + entry.length));
    if (info.width !== entry.w || info.height !== entry.h) throw new Error(`Image size mismatch in ${name}`);
    out.set(key(px * LOD_PACK_UNITS + entry.lx, pz * LOD_PACK_UNITS + entry.lz), {
      pixels: unfilterPng(info, inflateSync(info.data), true), w: entry.w, h: entry.h, ox: entry.ox / band, oy: entry.oy / band, band,
    });
  }
  return out;
}

async function merge({ key: name, rotation, level, px, pz, children }, t) {
  let start = now();
  const below = new Map();
  for (const child of children) for (const [k, image] of readImages(child, level - 1)) below.set(k, image);
  t.read += now() - start;
  const band = lodBand(level), images = [];
  for (let lz = 0; lz < LOD_PACK_UNITS; lz++) for (let lx = 0; lx < LOD_PACK_UNITS; lx++) {
    const ux = px * LOD_PACK_UNITS + lx, uz = pz * LOD_PACK_UNITS + lz;
    start = now();
    const image = mergeUnitImage(level, ux, uz, (dx, dz) => below.get(key(ux * 2 + dx, uz * 2 + dz)) ?? null);
    t.merge += now() - start;
    if (!image) continue;
    start = now();
    const png = encodePng(image.pixels, image.w, image.h, deflate, true);
    images.push({ lx, lz, ox: Math.round(image.ox * band), oy: Math.round(image.oy * band), w: image.w, h: image.h, png, contentHash: sha(png, 32), sourceHash: "", inputHash: "" });
    t.encode += now() - start;
  }
  start = now();
  const bytes = images.length ? encodeLodPack({ rotation, level, px, pz, registryHash, atlasHash }, images) : null;
  await publish(name, bytes);
  t.write += now() - start;
  return packResult(name, bytes, images.length);
}

parentPort.on("message", async job => {
  const t = { read: 0, draw: 0, merge: 0, encode: 0, write: 0 };
  try {
    const result = job.type === "region" ? await region(job, t) : await merge(job, t);
    parentPort.postMessage({ at: job.at, result, timings: t });
  } catch (error) {
    parentPort.postMessage({ at: job.at, error: error instanceof Error ? error.stack || error.message : String(error) });
  }
});
