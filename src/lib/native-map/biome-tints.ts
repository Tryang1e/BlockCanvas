import { BIOME_COLOR_DATA } from "./biome-color-data";
import { isNbtCompound, isNbtLongArray, type NbtValue } from "./nbt";

export type BiomeTintKind = "grass" | "foliage" | "dry_foliage" | "water";
export type ChunkBiomeTints = { sections: Map<number, Uint8Array>; chunkX: number; chunkZ: number };
const ids = new Map<string, number>(BIOME_COLOR_DATA.map((row, index) => [row[0], index + 1]));
const invalid = (): never => { throw Object.assign(new Error("Invalid saved biome palette"), { code: "INVALID_CHUNK" }); };

/** Saved section biome cells use X + 4*Z + 16*Y. Zero preserves the old tint for unknown/custom biomes. */
export function decodeSectionBiomes(value: NbtValue | undefined): Uint8Array | null {
  if (value === undefined) return null;
  if (!isNbtCompound(value) || !Array.isArray(value.palette) || value.palette.length < 1 || value.palette.length > 64) return invalid();
  const palette = value.palette.map(entry => {
    if (typeof entry !== "string" || entry.length > 256 || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(entry)) return invalid();
    return ids.get(entry) ?? 0;
  });
  const result = new Uint8Array(64);
  if (palette.length === 1) { result.fill(palette[0]); return result; }
  const bits = Math.max(1, Math.ceil(Math.log2(palette.length))), perLong = Math.floor(64 / bits);
  if (!isNbtLongArray(value.data) || value.data.bytes.length !== Math.ceil(64 / perLong) * 8) return invalid();
  const bytes = value.data.bytes, mask = (1 << bits) - 1;
  for (let i = 0; i < 64; i++) {
    const offset = Math.floor(i / perLong) * 8, shift = (i % perLong) * bits;
    const low = bytes.readUInt32BE(offset + 4) >>> shift;
    const index = shift >= 32 ? (bytes.readUInt32BE(offset) >>> (shift - 32)) & mask :
      (shift + bits <= 32 ? low : low | bytes.readUInt32BE(offset) << (32 - shift)) & mask;
    if (index >= palette.length) return invalid(); result[i] = palette[index];
  }
  return result;
}

// 26.3 Biome.BIOME_INFO_NOISE uses SimplexNoise(LegacyRandomSource(2345), true).
// The true flag zeros offsets but still consumes the three nextDouble calls.
function swampPermutation() {
  const multiplier = BigInt("0x5deece66d"), addend = BigInt(11), mask = (BigInt(1) << BigInt(48)) - BigInt(1);
  let seed = (BigInt(2345) ^ multiplier) & mask;
  const next = (bits: number) => { seed = (seed * multiplier + addend) & mask; return Number(seed >> BigInt(48 - bits)); };
  for (let i = 0; i < 3; i++) { next(26); next(27); }
  const bounded = (bound: number) => {
    if ((bound & -bound) === bound) return Math.floor(bound * next(31) / 2147483648);
    let bits: number, value: number;
    do { bits = next(31); value = bits % bound; } while ((bits - value + bound - 1 | 0) < 0);
    return value;
  };
  const permutation = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0; i < 256; i++) { const j = i + bounded(256 - i), old = permutation[i]; permutation[i] = permutation[j]; permutation[j] = old; }
  return permutation;
}
const permutation = swampPermutation(), F2 = .5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
const gradients = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0, 1], [0, -1]];
export function swampGrassNoise(worldX: number, worldZ: number) {
  const x = worldX * .0225, z = worldZ * .0225, skew = (x + z) * F2, i = Math.floor(x + skew), j = Math.floor(z + skew), unskew = (i + j) * G2;
  const x0 = x - (i - unskew), z0 = z - (j - unskew), ix = x0 > z0 ? 1 : 0, iz = x0 > z0 ? 0 : 1;
  const p = (n: number) => permutation[n & 255];
  const corner = (index: number, a: number, b: number) => {
    let t = .5 - a * a - b * b; if (t < 0) return 0; t *= t;
    const gradient = gradients[index % 12]; return t * t * (gradient[0] * a + gradient[1] * b);
  };
  return Math.fround(70 * (corner(p(i + p(j)), x0, z0) + corner(p(i + ix + p(j + iz)), x0 - ix + G2, z0 - iz + G2) + corner(p(i + 1 + p(j + 1)), x0 - 1 + 2 * G2, z0 - 1 + 2 * G2)));
}

/** No neighboring chunks are loaded. Lookup uses the saved quart cell without client biome blending. */
export function biomeTintAt(field: ChunkBiomeTints, kind: BiomeTintKind, x: number, worldY: number, z: number): number | null {
  const sectionY = Math.floor(worldY / 16), data = field.sections.get(sectionY);
  if (!data) return null;
  const id = data[Math.floor(x / 4) + Math.floor(z / 4) * 4 + Math.floor((worldY - sectionY * 16) / 4) * 16];
  const row = BIOME_COLOR_DATA[id - 1]; if (!row) return null;
  if (kind === "grass") return row[5] ? swampGrassNoise(field.chunkX * 16 + x, field.chunkZ * 16 + z) < -.1 ? 5011004 : 6975545 : row[1];
  return row[kind === "foliage" ? 2 : kind === "dry_foliage" ? 3 : 4];
}
