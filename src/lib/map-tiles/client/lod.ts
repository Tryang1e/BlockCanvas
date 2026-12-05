/**
 * Far-view images baked on the server ("LOD"): for each quarter-turn rotation, the TILE_MIN_BAND
 * image of every tile (level 0, rasterizeTile) and the merged units above it (levels 1..MAX: 2^L x
 * 2^L tiles at TILE_MIN_BAND / 2^L), i.e. exactly what the renderer builds itself from every tile.
 * With them a far view downloads images in proportion to the screen instead of every tile of the
 * world. scripts/map-lod.mjs bakes them; the renderer falls back to its own merges without them.
 *
 * Units: (rotation, level, ux, uz) in rotated space; a unit covers rotated tiles
 * [ux * 2^L, ux * 2^L + 2^L) on each axis and its origin is tileOrigin(ux * 2^L, uz * 2^L).
 * Level 0 units are the rotated tiles themselves.
 *
 * Pack (BCLP v1, little endian), one per (rotation, level, px, pz) = 8x8 units at that level:
 *   header 48 B: "BCLP", version 1, rotation, level, 0, px i32, pz i32, count u16, entry size u16 (64),
 *                client registry hash (8 B), client atlas hash (8 B), 12 B zero
 *   entry 64 B:  lx, lz (0..7), 2 B zero, ox i32, oy i32 (texels from the unit origin at the level's
 *                band), w u16, h u16, offset u32, length u32, content hash (16 B, sha256 of the PNG),
 *                source hash (16 B: level 0 = the tile content hash it was drawn from, else zero),
 *                input hash (8 B: what the baker compares to skip unchanged work)
 *   then the images: PNG (8-bit RGBA) holding premultiplied texels, top row first.
 * A pack's version is the first 32 hex digits of sha256(header + index), like tile packs.
 */
import { TILE_MIN_BAND, tileOrigin } from "./projection";

export const LOD_PACK_UNITS = 8;
export const LOD_HEADER = 48, LOD_ENTRY = 64;
/** Deepest merge level the renderer uses (bandLevel(BANDS[0])). */
export const LOD_MAX_LEVEL = 5;
export const lodBand = (level: number) => TILE_MIN_BAND / 2 ** level;

/** Premultiplied RGBA8 texels, rows bottom-up like a baked texture; (ox, oy) in screen units from the unit origin. */
export type LodImage = { pixels: Uint8Array; w: number; h: number; ox: number; oy: number; band: number };

export type LodEntry = {
  lx: number; lz: number; ox: number; oy: number; w: number; h: number; offset: number; length: number;
  contentHash: string; sourceHash: string; inputHash: string;
};
export type LodPackHeader = { rotation: number; level: number; px: number; pz: number; registryHash: string; atlasHash: string };
export type LodPackImage = Omit<LodEntry, "offset" | "length"> & { png: Uint8Array };

const hexToBytes = (hex: string, size: number, out: Uint8Array, at: number) => {
  if (hex && !new RegExp(`^[0-9a-f]{${size * 2}}$`).test(hex)) throw new Error(`Bad hash ${hex}`);
  for (let i = 0; i < size; i++) out[at + i] = hex ? parseInt(hex.slice(i * 2, i * 2 + 2), 16) : 0;
};
const bytesToHex = (bytes: Uint8Array, at: number, size: number) => {
  let hex = "", zero = true;
  for (let i = at; i < at + size; i++) { hex += bytes[i].toString(16).padStart(2, "0"); if (bytes[i]) zero = false; }
  return zero ? "" : hex;
};

export function encodeLodPack(header: LodPackHeader, images: LodPackImage[]): Uint8Array {
  if (images.length > LOD_PACK_UNITS * LOD_PACK_UNITS) throw new Error("Too many images for one pack");
  const sorted = [...images].sort((a, b) => a.lz - b.lz || a.lx - b.lx);
  const indexEnd = LOD_HEADER + sorted.length * LOD_ENTRY;
  const out = new Uint8Array(indexEnd + sorted.reduce((sum, image) => sum + image.png.length, 0));
  const view = new DataView(out.buffer);
  out.set([66, 67, 76, 80], 0); // "BCLP"
  out[4] = 1; out[5] = header.rotation; out[6] = header.level;
  view.setInt32(8, header.px, true); view.setInt32(12, header.pz, true);
  view.setUint16(16, sorted.length, true); view.setUint16(18, LOD_ENTRY, true);
  hexToBytes(header.registryHash, 8, out, 20); hexToBytes(header.atlasHash, 8, out, 28);
  let offset = indexEnd;
  const seen = new Set<number>();
  sorted.forEach((image, i) => {
    const e = LOD_HEADER + i * LOD_ENTRY;
    if (image.lx < 0 || image.lx >= LOD_PACK_UNITS || image.lz < 0 || image.lz >= LOD_PACK_UNITS || seen.has(image.lz * LOD_PACK_UNITS + image.lx)) throw new Error("Bad pack entry");
    seen.add(image.lz * LOD_PACK_UNITS + image.lx);
    out[e] = image.lx; out[e + 1] = image.lz;
    view.setInt32(e + 4, image.ox, true); view.setInt32(e + 8, image.oy, true);
    view.setUint16(e + 12, image.w, true); view.setUint16(e + 14, image.h, true);
    view.setUint32(e + 16, offset, true); view.setUint32(e + 20, image.png.length, true);
    hexToBytes(image.contentHash, 16, out, e + 24); hexToBytes(image.sourceHash, 16, out, e + 40); hexToBytes(image.inputHash, 8, out, e + 56);
    out.set(image.png, offset);
    offset += image.png.length;
  });
  return out;
}

/**
 * Validates a pack (optionally against the expected position) and returns where each image is.
 * `size`: the whole pack's size when `bytes` holds only its header and index (the server checks a
 * pack that way before reading its images).
 */
export function parseLodPack(bytes: Uint8Array, expect?: { rotation: number; level: number; px: number; pz: number }, size = bytes.length): { header: LodPackHeader; entries: LodEntry[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < LOD_HEADER || bytes[0] !== 66 || bytes[1] !== 67 || bytes[2] !== 76 || bytes[3] !== 80 || bytes[4] !== 1) throw new Error("Not a BCLP v1 pack");
  const header: LodPackHeader = {
    rotation: bytes[5], level: bytes[6], px: view.getInt32(8, true), pz: view.getInt32(12, true),
    registryHash: bytesToHex(bytes, 20, 8), atlasHash: bytesToHex(bytes, 28, 8),
  };
  const count = view.getUint16(16, true);
  if (header.rotation > 3 || header.level > LOD_MAX_LEVEL || count > LOD_PACK_UNITS * LOD_PACK_UNITS || view.getUint16(18, true) !== LOD_ENTRY) throw new Error("Bad pack header");
  if (expect && (expect.rotation !== header.rotation || expect.level !== header.level || expect.px !== header.px || expect.pz !== header.pz)) throw new Error("Pack header does not match its position");
  const indexEnd = LOD_HEADER + count * LOD_ENTRY;
  if (bytes.length < indexEnd || size < indexEnd) throw new Error("Truncated pack index");
  const entries: LodEntry[] = [], seen = new Set<number>();
  for (let i = 0; i < count; i++) {
    const e = LOD_HEADER + i * LOD_ENTRY;
    const entry: LodEntry = {
      lx: bytes[e], lz: bytes[e + 1], ox: view.getInt32(e + 4, true), oy: view.getInt32(e + 8, true),
      w: view.getUint16(e + 12, true), h: view.getUint16(e + 14, true), offset: view.getUint32(e + 16, true), length: view.getUint32(e + 20, true),
      contentHash: bytesToHex(bytes, e + 24, 16), sourceHash: bytesToHex(bytes, e + 40, 16), inputHash: bytesToHex(bytes, e + 56, 8),
    };
    const local = entry.lz * LOD_PACK_UNITS + entry.lx;
    if (entry.lx >= LOD_PACK_UNITS || entry.lz >= LOD_PACK_UNITS || seen.has(local) || !entry.w || !entry.h || !entry.length || entry.offset < indexEnd || entry.offset + entry.length > size) {
      throw new Error("Bad pack entry");
    }
    seen.add(local);
    entries.push(entry);
  }
  return { header, entries };
}

/** Size of the part a pack version hashes (header + index). */
export const lodIndexBytes = (bytes: Uint8Array) => LOD_HEADER + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(16, true) * LOD_ENTRY;

/**
 * The renderer's merge() on the CPU: a unit's four children (units one level down, or tiles at
 * level 1) composited back to front at half their resolution. Placement, image box, child order and
 * sampling follow merge() exactly, so a baked unit equals the one the renderer would build:
 * nearest sampling there takes, for the texel at (I, M) of the unit's band (from the unit origin,
 * M downwards), the child texel at (2I + 1, 2M) of the child band — the 1/64-texel nudge of the quad
 * shader moves the sample point, which lies on a corner shared by four child texels, into that one.
 * Returns null for a unit without children.
 */
export function mergeUnitImage(level: number, ux: number, uz: number, child: (dx: number, dz: number) => LodImage | null): LodImage | null {
  const span = 1 << level, childSpan = span >> 1, band = lodBand(level);
  const [uox, uoy] = tileOrigin(ux * span, uz * span);
  const placed: { image: LodImage; x: number; y: number; order: number }[] = [];
  for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
    const image = child(dx, dz);
    if (!image) continue;
    const cx = ux * 2 + dx, cz = uz * 2 + dz, [ox, oy] = tileOrigin(cx * childSpan, cz * childSpan);
    placed.push({ image, x: ox - uox + image.ox, y: oy - uoy + image.oy, order: cx + cz });
  }
  if (!placed.length) return null;
  let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
  for (const p of placed) {
    sx0 = Math.min(sx0, p.x); sy0 = Math.min(sy0, p.y);
    sx1 = Math.max(sx1, p.x + p.image.w / p.image.band); sy1 = Math.max(sy1, p.y + p.image.h / p.image.band);
  }
  const x0 = Math.floor(sx0 * band), y0 = Math.floor(sy0 * band);
  const w = Math.max(1, Math.ceil(sx1 * band) - x0), h = Math.max(1, Math.ceil(sy1 * band) - y0);
  const out = new Uint8Array(w * h * 4);
  placed.sort((a, b) => a.order - b.order);
  for (const { image, x, y } of placed) {
    if (image.band !== band * 2) throw new Error("A child must be one band finer than its unit");
    const cx0 = Math.round(x * image.band), cy0 = Math.round(y * image.band); // child top-left in child texels
    // Unit texels (I, M) whose sample (2I + 1, 2M) falls inside the child.
    const i0 = Math.max(x0, Math.ceil((cx0 - 1) / 2)), i1 = Math.min(x0 + w - 1, Math.floor((cx0 + image.w - 2) / 2));
    const m0 = Math.max(y0, Math.ceil(cy0 / 2)), m1 = Math.min(y0 + h - 1, Math.floor((cy0 + image.h - 1) / 2));
    for (let M = m0; M <= m1; M++) {
      const childRow = image.h - 1 - (2 * M - cy0), outRow = h - 1 - (M - y0); // rows bottom-up
      for (let I = i0; I <= i1; I++) {
        const s = (childRow * image.w + 2 * I + 1 - cx0) * 4, a = image.pixels[s + 3];
        if (!a) continue;
        const d = (outRow * w + I - x0) * 4;
        if (a === 255) { out[d] = image.pixels[s]; out[d + 1] = image.pixels[s + 1]; out[d + 2] = image.pixels[s + 2]; out[d + 3] = 255; continue; }
        const keep = 1 - a / 255;
        for (let c = 0; c < 4; c++) out[d + c] = Math.min(255, Math.round(image.pixels[s + c] + out[d + c] * keep));
      }
    }
  }
  return { pixels: out, w, h, ox: x0 / band, oy: y0 / band, band };
}
