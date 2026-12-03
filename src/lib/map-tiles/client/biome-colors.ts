/**
 * Biome tint helpers for the tile mesher, matching the game client:
 * - swamp grass: two fixed colours picked by Minecraft's BIOME_INFO_NOISE (Biome.java,
 *   GrassColorModifier.SWAMP), so swamps get the same patches as in game;
 * - biome blend: every tint is the average over a (2r+1)^2 square of columns, like the client's
 *   "Biome Blend" option (default r = 2, 5x5). Without it, biome borders show as hard 4-block steps.
 * - neighbour rims: the blend window reaches r columns into the neighbouring tiles. Tiles are meshed
 *   one at a time, so each tile's edge-column biomes travel as a small TileRim that the renderer hands
 *   to its neighbours' meshing; rimRegionMixed tells it which built tiles a newly known rim changes.
 */
import type { EdgeWater } from "./edge-water";
import { TILE_BLOCKS } from "./projection";

export const SWAMP_GRASS_DARK = 0x4c763c, SWAMP_GRASS_LIGHT = 0x6a7039;
/** The game's default blend radius (Options.biomeBlendRadius = 2, i.e. 5x5). */
export const BIOME_BLEND_RADIUS = 2;

// ------------------------------------------------------------------ swamp noise
// java.util.Random-compatible LCG (LegacyRandomSource), used once to build the permutation table.
// BigInt() calls rather than literals: the app's TypeScript target is below ES2020.
const MULTIPLIER = BigInt(0x5deece66d), ADDEND = BigInt(0xb), MASK48 = (BigInt(1) << BigInt(48)) - BigInt(1);
class LegacyRandom {
  private seed: bigint;
  constructor(seed: bigint) { this.seed = (seed ^ MULTIPLIER) & MASK48; }
  next(bits: number) {
    this.seed = (this.seed * MULTIPLIER + ADDEND) & MASK48;
    return Number(BigInt.asIntN(32, this.seed >> BigInt(48 - bits)));
  }
  nextInt(bound: number) {
    if ((bound & (bound - 1)) === 0) return Number((BigInt(bound) * BigInt(this.next(31))) >> BigInt(31));
    let bits: number, value: number;
    do { bits = this.next(31); value = bits % bound; } while (bits - value + (bound - 1) > 0x7fffffff);
    return value;
  }
  nextDouble() { this.next(26); this.next(27); } // only the draw count matters here (offsets are unused)
}

// SimplexNoise (net.minecraft.world.level.levelgen.synth), 2D variant.
const GRADIENT = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0, 1], [0, -1]];
const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
let permutation: Uint8Array | null = null;

function biomeInfoPermutation() {
  if (permutation) return permutation;
  // 26.3: BIOME_INFO_NOISE = new SimplexNoise(new WorldgenRandom(new LegacyRandomSource(2345L)), true).
  // Its get(x, z) matches this port to float precision (checked against the 26.3 server jar; the mesher
  // test keeps a few of those reference values).
  const random = new LegacyRandom(BigInt(2345)), p = new Uint8Array(256);
  random.nextDouble(); random.nextDouble(); random.nextDouble(); // xo, yo, zo
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 0; i < 256; i++) {
    const j = random.nextInt(256 - i), k = p[i];
    p[i] = p[j + i]; p[j + i] = k;
  }
  return (permutation = p);
}

function corner(index: number, x: number, y: number) {
  let d = 0.5 - x * x - y * y;
  if (d < 0) return 0;
  d *= d;
  const g = GRADIENT[index];
  return d * d * (g[0] * x + g[1] * y);
}

/** Biome.BIOME_INFO_NOISE.get(x, y); the game rounds it to a float, this returns the double. */
export function biomeInfoNoise(x: number, y: number) {
  const p = biomeInfoPermutation();
  const s = (x + y) * F2, i = Math.floor(x + s), j = Math.floor(y + s);
  const t = (i + j) * G2, h = x - (i - t), k = y - (j - t);
  const l = h > k ? 1 : 0, m = 1 - l;
  const n = h - l + G2, o = k - m + G2, q = h - 1 + 2 * G2, r = k - 1 + 2 * G2;
  const a = i & 255, b = j & 255;
  const g0 = p[(a + p[b]) & 255] % 12, g1 = p[(a + l + p[(b + m) & 255]) & 255] % 12, g2 = p[(a + 1 + p[(b + 1) & 255]) & 255] % 12;
  return 70 * (corner(g0, h, k) + corner(g1, n, o) + corner(g2, q, r));
}

/** Grass colour of a swamp-modified biome at block (x, z). */
export function swampGrassColor(x: number, z: number) {
  return biomeInfoNoise(x * 0.0225, z * 0.0225) < -0.1 ? SWAMP_GRASS_DARK : SWAMP_GRASS_LIGHT;
}

// ------------------------------------------------------------------ neighbour rims
/**
 * Rim depth: a neighbour's columns enter the windows of the columns within BIOME_BLEND_RADIUS of the
 * shared edge, and those windows reach another BIOME_BLEND_RADIUS inward; rimRegionMixed needs both.
 */
export const RIM_DEPTH = 2 * BIOME_BLEND_RADIUS;
/** Rim cell of a column without blocks: its biome is unknown, so it stays out of the averages. */
export const RIM_EMPTY = 255;
const RIM_BAND = RIM_DEPTH * TILE_BLOCKS;
export const RIM_CELLS = 4 * RIM_BAND;
/** neighbourSlot of the tile itself. */
export const CENTRE_SLOT = 4;

/** Top-record biomes of a tile's outer RIM_DEPTH rows and columns, as handed to its neighbours. */
export type TileRim = {
  /** Biome names in the rim; swamp[i] is 1 when names[i] takes the swamp grass noise. */
  names: string[];
  swamp: number[];
  /** Name index per rim column (rimIndex), RIM_EMPTY without blocks; null when every column is names[0] (or, with no names, empty). */
  cells: Uint8Array | null;
  /** Wet cells of the outermost columns (edge-water.ts): null when there are none, undefined when not computed. */
  water?: EdgeWater | null;
};
/** A tile's 3x3 neighbourhood of rims by neighbourSlot, null where unknown. Blending ignores the centre. */
export type NeighbourRims = readonly (TileRim | null)[];

/** Neighbourhood slot of the tile offset (dx, dz), each in -1..1. */
export const neighbourSlot = (dx: number, dz: number) => (dz + 1) * 3 + dx + 1;

/** Index into TileRim.cells of tile column (x, z), or -1 when the column is not on the rim. */
export function rimIndex(x: number, z: number) {
  if (z < RIM_DEPTH) return z * TILE_BLOCKS + x;
  if (z >= TILE_BLOCKS - RIM_DEPTH) return RIM_BAND + (TILE_BLOCKS - 1 - z) * TILE_BLOCKS + x;
  if (x < RIM_DEPTH) return 2 * RIM_BAND + x * TILE_BLOCKS + z;
  if (x >= TILE_BLOCKS - RIM_DEPTH) return 3 * RIM_BAND + (TILE_BLOCKS - 1 - x) * TILE_BLOCKS + z;
  return -1;
}

/** Name index of rim column (x, z), or RIM_EMPTY. */
export function rimCell(rim: TileRim, x: number, z: number) {
  return rim.cells ? rim.cells[rimIndex(x, z)] : rim.names.length ? 0 : RIM_EMPTY;
}

/** The fields of a decoded tile the blend reads. */
export type TintTile = { tx: number; tz: number; biomes: string[]; recordStart: Uint32Array; records: DataView };

/** The rim of a decoded tile; `isSwamp` tells which biome names take the swamp grass noise. */
export function tileRim(tile: TintTile, isSwamp: (name: string) => boolean): TileRim {
  const cells = new Uint8Array(RIM_CELLS).fill(RIM_EMPTY), names: string[] = [], swamp: number[] = [];
  const nameOf = new Int16Array(256).fill(-1);
  let uniform = true;
  for (let z = 0; z < TILE_BLOCKS; z++) {
    for (let x = 0; x < TILE_BLOCKS; x++) {
      const i = rimIndex(x, z), c = z * TILE_BLOCKS + x;
      if (i < 0) continue;
      if (tile.recordStart[c] === tile.recordStart[c + 1]) { uniform = false; continue; }
      const biome = tile.records.getUint8(tile.recordStart[c] * 8 + 6);
      let n = nameOf[biome];
      if (n < 0) {
        // A palette holds at most 256 biomes and 255 is RIM_EMPTY, so a 256th name would share index 254.
        n = nameOf[biome] = Math.min(names.length, RIM_EMPTY - 1);
        if (names.length < RIM_EMPTY) { const name = tile.biomes[biome] ?? ""; names.push(name); swamp.push(isSwamp(name) ? 1 : 0); }
      }
      cells[i] = n;
      if (n) uniform = false;
    }
  }
  return { names, swamp, cells: uniform || !names.length ? null : cells };
}

/**
 * Whether the neighbour at (dx, dz) can change any blended tint of the centre tile of `rims`. Its
 * columns only enter the windows of centre columns within the blend radius of that side; those windows
 * cover RIM_DEPTH centre columns plus the radius beyond (parts of the other neighbours too). When every
 * known filled column there has one biome without swamp noise, each such window averages to that
 * biome's colours with or without the neighbour. Unknown tiles count as absent; the centre must be set.
 */
export function rimRegionMixed(rims: NeighbourRims, dx: number, dz: number): boolean {
  const r = BIOME_BLEND_RADIUS;
  const lo = (d: number) => (d > 0 ? TILE_BLOCKS - RIM_DEPTH : -r), hi = (d: number) => (d < 0 ? RIM_DEPTH - 1 : TILE_BLOCKS - 1 + r);
  let first: string | null = null;
  for (let z = lo(dz); z <= hi(dz); z++) {
    const oz = z < 0 ? -1 : z >= TILE_BLOCKS ? 1 : 0;
    for (let x = lo(dx); x <= hi(dx); x++) {
      const ox = x < 0 ? -1 : x >= TILE_BLOCKS ? 1 : 0, rim = rims[neighbourSlot(ox, oz)];
      if (!rim) continue;
      const i = rimCell(rim, x - ox * TILE_BLOCKS, z - oz * TILE_BLOCKS);
      if (i === RIM_EMPTY) continue;
      if (rim.swamp[i]) return true;
      if (first === null) first = rim.names[i];
      else if (rim.names[i] !== first) return true;
    }
  }
  return false;
}

/**
 * Whether tints built with the neighbour rims `built` (rim ids by neighbourSlot, 0 = none) differ from
 * tints built with the rims known now (`ids`, `rims`; the centre rim must be set). A rim used then that
 * changed or went away always counts; a new rim counts only where it can change a tint (rimRegionMixed).
 * `memo` caches rimRegionMixed per slot across calls with the same rims (-1 = not computed).
 */
export function rimsChangeTints(built: ArrayLike<number>, ids: ArrayLike<number>, rims: NeighbourRims, memo: Int8Array = new Int8Array(9).fill(-1)) {
  for (let slot = 0; slot < 9; slot++) {
    if (slot === CENTRE_SLOT || built[slot] === ids[slot]) continue;
    if (built[slot] !== 0) return true;
    if (memo[slot] < 0) memo[slot] = rimRegionMixed(rims, (slot % 3) - 1, ((slot / 3) | 0) - 1) ? 1 : 0;
    if (memo[slot]) return true;
  }
  return false;
}

// ------------------------------------------------------------------ biome blend
const COLUMNS = TILE_BLOCKS * TILE_BLOCKS;
/** Widest blend grid: the tile plus RIM_DEPTH neighbour columns on every side. */
const MAX_GRID = TILE_BLOCKS + 2 * RIM_DEPTH, MAX_SIDE = MAX_GRID + 1;
// Scratch reused by every call (visitFaces is not re-entrant): 4 tint colours and a filled flag per grid
// column, then prefix sums of 13 channels (4 tints x r, g, b, then the column count).
const gridColors = new Int32Array(MAX_GRID * MAX_GRID * 4), gridFilled = new Uint8Array(MAX_GRID * MAX_GRID);
const sums = new Int32Array(13 * MAX_SIDE * MAX_SIDE);

export type TileTints = {
  /** Palette biome of each column's top record, or -1 for an empty column. */
  columnBiome: Int16Array;
  /** Blended [grass, foliage, dry foliage, water] per column (c * 4 + tint - 1); -1 where untinted. */
  columnTints: Int32Array;
};
/** Neighbour rims to blend with, and the [grass, foliage, dry foliage, water] colours of a biome name. */
export type BlendNeighbours = { rims: NeighbourRims; colors: (name: string) => readonly number[] | null };

function rimColors(rim: TileRim, colors: BlendNeighbours["colors"]) {
  const out = new Int32Array(rim.names.length * 4).fill(-1);
  rim.names.forEach((name, i) => { const c = colors(name); if (c) for (let t = 0; t < 4; t++) out[i * 4 + t] = c[t] ?? -1; });
  return out;
}

/**
 * Per-column blended tints for one tile. `paletteTints` holds 4 colours per tile biome palette entry
 * (-1 when the registry has none); `paletteSwamp` marks entries whose grass uses the swamp noise.
 * Windows reach into the neighbouring tiles through their rims; unknown neighbours and columns
 * without blocks stay out of the averages (without rims, windows simply stop at the tile edge).
 */
export function blendTileTints(
  tile: TintTile, paletteTints: Int32Array, paletteSwamp: Uint8Array,
  neighbours: BlendNeighbours | null = null, radius = BIOME_BLEND_RADIUS,
): TileTints {
  const columnBiome = new Int16Array(COLUMNS).fill(-1), columnTints = new Int32Array(COLUMNS * 4).fill(-1);
  let first = -1, uniform = true, swamp = false;
  for (let c = 0; c < COLUMNS; c++) {
    if (tile.recordStart[c] === tile.recordStart[c + 1]) continue;
    const biome = tile.records.getUint8(tile.recordStart[c] * 8 + 6);
    columnBiome[c] = biome;
    if (first < 0) first = biome; else if (biome !== first) uniform = false;
    if (paletteSwamp[biome]) swamp = true;
  }
  if (first < 0) return { columnBiome, columnTints };
  const x0 = tile.tx * TILE_BLOCKS, z0 = tile.tz * TILE_BLOCKS;
  const own = (c: number, biome: number, t: number) =>
    t === 0 && paletteSwamp[biome] ? swampGrassColor(x0 + (c % TILE_BLOCKS), z0 + ((c / TILE_BLOCKS) | 0)) : paletteTints[biome * 4 + t];
  // The grid holds the tile and r neighbour columns around it (grid column = tile column + r).
  const r = Math.max(0, Math.min(RIM_DEPTH, Math.floor(radius))), grid = TILE_BLOCKS + 2 * r;
  let marginMixed = false;
  if (r > 0) {
    const colorsOf = new Map<TileRim, Int32Array>();
    for (let gz = 0; gz < grid; gz++) {
      const z = gz - r, oz = z < 0 ? -1 : z >= TILE_BLOCKS ? 1 : 0;
      for (let gx = 0; gx < grid; gx++) {
        const x = gx - r, ox = x < 0 ? -1 : x >= TILE_BLOCKS ? 1 : 0;
        if (!ox && !oz) { gx += TILE_BLOCKS - 1; continue; } // the tile's own columns are filled below
        const g = gz * grid + gx, rim = neighbours?.rims[neighbourSlot(ox, oz)];
        gridFilled[g] = 0;
        if (!rim) continue;
        const i = rimCell(rim, x - ox * TILE_BLOCKS, z - oz * TILE_BLOCKS);
        if (i === RIM_EMPTY) continue;
        let colors = colorsOf.get(rim);
        if (!colors) colorsOf.set(rim, colors = rimColors(rim, neighbours!.colors));
        gridFilled[g] = 1;
        for (let t = 0; t < 4; t++) gridColors[g * 4 + t] = t === 0 && rim.swamp[i] ? swampGrassColor(x0 + x, z0 + z) : colors[i * 4 + t];
        if (rim.swamp[i] || rim.names[i] !== tile.biomes[first]) marginMixed = true;
      }
    }
  }
  if ((uniform && !swamp && !marginMixed) || r === 0) {
    for (let c = 0; c < COLUMNS; c++) {
      const biome = columnBiome[c];
      if (biome >= 0) for (let t = 0; t < 4; t++) columnTints[c * 4 + t] = own(c, biome, t);
    }
    return { columnBiome, columnTints };
  }
  // Untinted channels (no registry colours for some biome) are left unblended.
  for (let z = 0; z < TILE_BLOCKS; z++) {
    for (let x = 0; x < TILE_BLOCKS; x++) {
      const c = z * TILE_BLOCKS + x, g = (z + r) * grid + x + r, biome = columnBiome[c];
      gridFilled[g] = biome >= 0 ? 1 : 0;
      if (biome >= 0) for (let t = 0; t < 4; t++) gridColors[g * 4 + t] = own(c, biome, t);
    }
  }
  const side = grid + 1, plane = side * side;
  sums.fill(0, 0, 13 * plane);
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const g = gz * grid + gx, at = (gz + 1) * side + gx + 1, filled = gridFilled[g] !== 0;
      for (let ch = 0; ch < 13; ch++) {
        let value = 0;
        if (filled) {
          if (ch === 12) value = 1;
          else { const rgb = gridColors[g * 4 + ((ch / 3) | 0)]; value = rgb < 0 ? 0 : (rgb >> (16 - 8 * (ch % 3))) & 255; }
        }
        const o = ch * plane;
        sums[o + at] = value + sums[o + at - 1] + sums[o + at - side] - sums[o + at - side - 1];
      }
    }
  }
  const box = (o: number, xa: number, za: number, xb: number, zb: number) =>
    sums[o + (zb + 1) * side + xb + 1] - sums[o + za * side + xb + 1] - sums[o + (zb + 1) * side + xa] + sums[o + za * side + xa];
  for (let z = 0; z < TILE_BLOCKS; z++) {
    for (let x = 0; x < TILE_BLOCKS; x++) {
      const c = z * TILE_BLOCKS + x;
      if (columnBiome[c] < 0) continue;
      // Tile column x's window [x - r, x + r] is grid columns [x, x + 2r].
      const xb = x + 2 * r, zb = z + 2 * r, count = box(12 * plane, x, z, xb, zb), g = (z + r) * grid + x + r;
      for (let t = 0; t < 4; t++) {
        if (gridColors[g * 4 + t] < 0) continue;
        // Integer averages like ClientLevel.calculateBlockTint.
        const red = (box((t * 3) * plane, x, z, xb, zb) / count) | 0;
        const green = (box((t * 3 + 1) * plane, x, z, xb, zb) / count) | 0;
        const blue = (box((t * 3 + 2) * plane, x, z, xb, zb) / count) | 0;
        columnTints[c * 4 + t] = (red << 16) | (green << 8) | blue;
      }
    }
  }
  return { columnBiome, columnTints };
}
