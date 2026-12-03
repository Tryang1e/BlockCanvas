/**
 * Reader for region responses (/api/map-tiles/{world}/region/{rx}/{rz}): the stored BCTP pack
 * (native/map-extract/README.md) — 32-byte header, one 32-byte index entry per tile, then the stored
 * compressed tiles. It only locates tiles; each tile's bytes are decoded later exactly like a
 * single-tile response.
 */
export const REGION_TILES = 8;
const HEADER = 32, ENTRY = 32;
const ENCODINGS: Record<number, "br" | "gzip"> = { 1: "br", 2: "gzip" };

/** `top`: the Y just above the tile's highest block (entry bytes 2-3 minus 32768), null when not recorded (0). */
export type PackTile = { tx: number; tz: number; top: number | null; offset: number; length: number; hash: string };
export type ParsedPack = { encoding: "br" | "gzip"; tiles: PackTile[] };

/** Validates the pack against the requested region and returns where each tile's bytes are. */
export function parsePack(buffer: ArrayBuffer, rx: number, rz: number): ParsedPack {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (bytes.length < HEADER || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "BCTP" || bytes[4] !== 1 || !ENCODINGS[bytes[5]]) {
    throw new Error("Not a BCTP v1 pack");
  }
  const count = view.getUint16(6, true);
  if (count > REGION_TILES * REGION_TILES || view.getUint16(16, true) !== ENTRY || view.getInt32(8, true) !== rx || view.getInt32(12, true) !== rz) {
    throw new Error("Pack header does not match the region");
  }
  const indexEnd = HEADER + count * ENTRY;
  if (bytes.length < indexEnd) throw new Error("Truncated pack index");
  const tiles: PackTile[] = [], seen = new Set<number>();
  for (let i = 0; i < count; i++) {
    const e = HEADER + i * ENTRY, lx = bytes[e], lz = bytes[e + 1];
    const offset = view.getUint32(e + 4, true), length = view.getUint32(e + 8, true);
    if (lx >= REGION_TILES || lz >= REGION_TILES || !length || offset < indexEnd || offset + length > bytes.length || seen.has(lz * REGION_TILES + lx)) {
      throw new Error("Invalid pack entry");
    }
    seen.add(lz * REGION_TILES + lx);
    let hash = "";
    for (let k = e + 16; k < e + 32; k++) hash += bytes[k].toString(16).padStart(2, "0");
    const top = view.getUint16(e + 2, true);
    tiles.push({ tx: rx * REGION_TILES + lx, tz: rz * REGION_TILES + lz, top: top ? top - 32768 : null, offset, length, hash });
  }
  return { encoding: ENCODINGS[bytes[5]], tiles };
}
