// Inspects tile packs written by scripts/map-extract.mjs: validates headers, hashes and tile
// structure, prints statistics and (optionally) renders a top-down PNG of the packs given.
//   node scripts/map-tile-inspect.mjs <pack.bctp> [more packs...] [--png out.png] [--registry file]
import { readFileSync } from "node:fs";
import path from "node:path";
import { TILE, decodeTile, decompressTile, readPack, tileHash } from "./map-extract-lib.mjs";

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const packs = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
const pngPath = opt("png");
const registry = JSON.parse(readFileSync(opt("registry") || path.resolve(".blockcanvas-map-cache/tiles-v2/registry.json"), "utf8"));
const idOf = new Map(registry.states.map((s, i) => [s, i]));
const colorBuf = Buffer.from(registry.colors, "base64");
const colors = new Uint32Array(colorBuf.buffer.slice(colorBuf.byteOffset, colorBuf.byteOffset + colorBuf.length));

const stats = { packs: 0, tiles: 0, hashMismatch: 0, records: 0, bytes: 0, raw: 0, maxColumn: 0, faceBits: [0, 0, 0, 0, 0, 0] };
const tops = new Map(); // "x,z" -> { y, rgb }
let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
const colorOf = name => {
  const base = name.indexOf("[") < 0 ? name : name.slice(0, name.indexOf("["));
  let id = idOf.get(name);
  if (id === undefined) for (const [state, i] of idOf) if (state.startsWith(`${base}[`) || state === base) { id = i; break; }
  const c = id === undefined ? 0xffffffff : colors[id];
  return c === 0xffffffff ? null : c;
};
const colorCache = new Map();

for (const file of packs) {
  const buf = readFileSync(file), pack = readPack(buf);
  stats.packs++; stats.bytes += buf.length;
  for (const entry of pack.tiles) {
    const raw = decompressTile(buf.subarray(entry.offset, entry.offset + entry.length), pack.compression);
    if (raw.length !== entry.rawLength || tileHash(raw) !== entry.hash) { stats.hashMismatch++; continue; }
    const tile = decodeTile(raw);
    if (tile.tx !== entry.tx || tile.tz !== entry.tz) throw new Error("Tile coordinates do not match the pack index");
    stats.tiles++; stats.raw += raw.length;
    tile.columns.forEach((records, index) => {
      stats.records += records.length; stats.maxColumn = Math.max(stats.maxColumn, records.length);
      for (const r of records) for (let b = 0; b < 6; b++) if (r.faces & (1 << b)) stats.faceBits[b]++;
      if (!pngPath || !records.length) return;
      const x = tile.tx * TILE + (index % TILE), z = tile.tz * TILE + Math.floor(index / TILE);
      // First record from the top with a known colour; water tints what lies beneath it.
      let rgb = null, y = records[0].y, water = false;
      for (const r of records) {
        const name = tile.states[r.state];
        if (!colorCache.has(name)) colorCache.set(name, colorOf(name));
        const c = colorCache.get(name);
        if (c === null) continue;
        if (name.startsWith("minecraft:water")) { water = true; if (rgb === null) { rgb = c; y = r.y; } continue; }
        rgb = water && rgb !== null ? (((((rgb >> 16) & 255) + ((c >> 16) & 255)) >> 1) << 16) | (((((rgb >> 8) & 255) + ((c >> 8) & 255)) >> 1) << 8) | (((rgb & 255) + (c & 255)) >> 1) : c;
        if (!water) y = r.y;
        break;
      }
      if (rgb === null) rgb = 0x808080;
      tops.set(`${x},${z}`, { y, rgb });
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    });
  }
}

const summary = { ...stats, avgRecordsPerTile: stats.tiles ? Math.round(stats.records / stats.tiles) : 0, packMiB: +(stats.bytes / 1048576).toFixed(2), rawMiB: +(stats.raw / 1048576).toFixed(2) };
if (pngPath && tops.size) {
  const { default: sharp } = await import("sharp");
  const width = maxX - minX + 1, height = maxZ - minZ + 1, scale = Math.max(1, Math.ceil(Math.max(width, height) / 2048));
  const w = Math.ceil(width / scale), h = Math.ceil(height / scale), img = Buffer.alloc(w * h * 3, 20);
  for (let pz = 0; pz < h; pz++) for (let px = 0; px < w; px++) {
    const x = minX + px * scale, z = minZ + pz * scale, here = tops.get(`${x},${z}`);
    if (!here) continue;
    const nw = tops.get(`${x - scale},${z - scale}`);
    const shade = nw ? Math.max(-0.25, Math.min(0.25, (here.y - nw.y) * 0.06)) : 0;
    const o = (pz * w + px) * 3;
    for (let ch = 0; ch < 3; ch++) {
      const v = (here.rgb >> (16 - ch * 8)) & 255;
      img[o + ch] = Math.max(0, Math.min(255, Math.round(v * (1 + shade))));
    }
  }
  await sharp(img, { raw: { width: w, height: h, channels: 3 } }).png().toFile(pngPath);
  summary.png = { path: pngPath, width: w, height: h, blocksPerPixel: scale, origin: [minX, minZ] };
}
console.log(JSON.stringify(summary));
