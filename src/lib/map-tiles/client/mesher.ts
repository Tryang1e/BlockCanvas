/**
 * BCT1 tile decoding and mesh building for the browser renderer (runs in a Web Worker; pure, no DOM).
 * Formats: native/map-extract/README.md (tiles) and scripts/map-client-assets.mjs (registry v2).
 */
import { blendTileTints, swampGrassColor, tileRim, type NeighbourRims, type TileRim } from "./biome-colors";
import {
  EDGE_FILLED, EDGE_NEEDS_CORNERS, EDGE_NEEDS_SIDE, EDGE_NEEDS_SURFACE, EDGE_NEEDS_WALL, EDGE_SURFACE, EDGE_UNIFORM, EDGE_WET, OPPOSITE_SIDE, SIDE_SLOTS,
  edgeBits, edgeColumn, edgeLevel, packEdgeWater, type EdgeWater,
} from "./edge-water";
import { faceLightAt, readFaceLights, type FaceLights } from "./face-light";
import { FULL, cornerY, fluidAmount, fluidCorners, fluidHeight } from "./fluid-surface";
import { D, TILE_BLOCKS, V, type Rotation } from "./projection";

export type ClientRegistry = {
  format: 2;
  atlasSize: number; cellStride: number; cellSize: number; cellColumns: number;
  directions: string[];
  unknownModel: number;
  geometries: number[][];
  models: (number | number[])[][];
  states: Record<string, number>;
  /** Biome id -> [grass, foliage, dry foliage, water] RGB, plus a 5th entry 1 when grass uses the swamp noise. */
  biomes: Record<string, readonly number[]>;
};

export type DecodedTile = {
  tx: number; tz: number; minY: number; height: number;
  states: string[]; biomes: string[];
  /** Column data: for column c (= z * 64 + x), records live at recordStart[c] .. recordStart[c + 1]. */
  recordStart: Uint32Array;
  /** 8 bytes per record: y i16, palette u16, faces u8, light u8, biome u8, flags u8. */
  records: DataView;
  /** Version 2: lights of the faces of records whose open faces are not all lit alike (face-light.ts); else null. */
  faceLights: FaceLights | null;
};

export class TileFormatError extends Error {}

export function decodeTile(buffer: ArrayBuffer): DecodedTile {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  const version = bytes[4];
  if (buffer.byteLength < 24 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "BCT1" || (version !== 1 && version !== 2)) throw new TileFormatError("Not a BCT1 tile");
  const tile = { tx: view.getInt32(8, true), tz: view.getInt32(12, true), minY: view.getInt16(16, true), height: view.getUint16(18, true) };
  const decoder = new TextDecoder();
  let o = 20;
  const readStrings = () => {
    const count = view.getUint16(o, true); o += 2;
    const list: string[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const length = view.getUint16(o, true); o += 2;
      if (o + length > buffer.byteLength) throw new TileFormatError("Truncated palette");
      list[i] = decoder.decode(bytes.subarray(o, o + length)); o += length;
    }
    return list;
  };
  const states = readStrings(), biomes = readStrings();
  // First pass: column boundaries; records are copied once into a compact array.
  const columns = TILE_BLOCKS * TILE_BLOCKS, recordStart = new Uint32Array(columns + 1), offsets = new Uint32Array(columns);
  let total = 0, scan = o;
  for (let c = 0; c < columns; c++) {
    let count = 0, shift = 0, byte;
    do {
      if (scan >= buffer.byteLength) throw new TileFormatError("Truncated column");
      byte = bytes[scan++]; count |= (byte & 127) << shift; shift += 7;
    } while (byte & 128);
    recordStart[c] = total; offsets[c] = scan; total += count; scan += count * 8;
  }
  recordStart[columns] = total;
  if (scan > buffer.byteLength) throw new TileFormatError("Truncated column");
  const packed = new Uint8Array(total * 8);
  for (let c = 0; c < columns; c++) {
    const n = recordStart[c + 1] - recordStart[c];
    if (n) packed.set(bytes.subarray(offsets[c], offsets[c] + n * 8), recordStart[c] * 8);
  }
  // Version 2: the face-light list follows the columns.
  let faceLights: FaceLights | null = null;
  if (version === 2) {
    try { const read = readFaceLights(bytes, scan, total, r => packed[r * 8 + 4]); faceLights = read.lights; scan = read.end; }
    catch (error) { throw new TileFormatError(error instanceof Error ? error.message : "Damaged face lights"); }
  }
  if (scan !== buffer.byteLength) throw new TileFormatError("Tile has trailing bytes");
  return { ...tile, states, biomes, recordStart, records: new DataView(packed.buffer), faceLights };
}

export type TileMesh = {
  /** Interleaved vertices, 20 bytes: x, y, z float32 (tile-local blocks, world y); u, v uint16 norm; r, g, b, a uint8 norm. */
  vertices: ArrayBuffer;
  /** Triangles of opaque and cut-out faces, then blended faces. */
  indices: Uint32Array;
  opaqueCount: number;
  blendCount: number;
  /** Screen-unit bounds relative to the tile origin, and depth range (projection.ts). */
  bounds: { sx0: number; sx1: number; sy0: number; sy1: number; d0: number; d1: number; y0: number; y1: number };
  faces: number;
};

export const VERTEX_BYTES = 20;
const SHADE_TOP = 1, SHADE_BOTTOM = 0.5, SHADE_X = 0.6, SHADE_Z = 0.8;
/** Shade by registry shade mode (material bits 21-23): 1 none (model `shade: false`), 2..7 like an up, down, north, south, west, east face. */
const SHADE_BY_MODE = [0, 1, SHADE_TOP, SHADE_BOTTOM, SHADE_Z, SHADE_Z, SHADE_X, SHADE_X];
const VIEW_X = D, VIEW_Y = 0.5, VIEW_Z = D; // unit vector toward the camera (projection.ts VIEW_DIR)
/**
 * visitFaces view for meshes drawn from any free-camera angle (camera.ts: any yaw, pitch 30° to 90°):
 * corners stay unrotated and every face such a camera can see is kept — all but the ones facing down
 * more steeply than the lowest pitch looks up at them (bottom faces).
 */
export const ANY_VIEW = 4;
export type FaceView = Rotation | typeof ANY_VIEW;
const LOW_PITCH_SIN = 0.5, LOW_PITCH_COS = Math.sqrt(3) / 2;

// Record flags (native/map-extract/README.md): bit0 topmost block of its column, bit1 waterlogged.
const RECORD_TOP = 1, RECORD_WATERLOGGED = 2;
const FACE_UP = 1, FACE_DOWN = 2;
/** The four side faces: face-mask bit, then the neighbouring column's dx, dz (north -z, south +z, west -x, east +x). */
const SIDES = [4, 0, -1, 8, 0, 1, 16, -1, 0, 32, 1, 0];
// Per-state kinds: fluids (their stacked side faces need full height), water-like fluids, and blocks
// that always hold water without a waterlogged property (the extractor cannot flag those).
const KIND_FLUID = 1, KIND_WATER = 2, KIND_FILLED = 4;
const FLUID_STATE = /^minecraft:(water|lava|bubble_column)(\[|$)/;
const WATER_STATE = /^minecraft:(water|bubble_column)(\[|$)/;
const WATER_FILLED_STATE = /^minecraft:(seagrass|tall_seagrass|kelp|kelp_plant)(\[|$)/;
const WATER_SOURCE = "minecraft:water[level=0]";

/** Prepared registry lookups for repeated meshing (state string -> model index, decoded materials). */
export class MeshContext {
  readonly registry: ClientRegistry;
  /** Model of a still water source, drawn inside waterlogged blocks; -1 when the registry has none. */
  readonly waterModel: number;
  private readonly stateCache = new Map<string, number>();
  private readonly kindCache = new Map<string, number>();
  private readonly biomeCache = new Map<string, readonly number[] | null>();
  constructor(registry: ClientRegistry) {
    if (registry.format !== 2) throw new TileFormatError("Unsupported client registry");
    this.registry = registry;
    this.waterModel = registry.states[WATER_SOURCE] ?? -1;
  }
  model(state: string): number {
    let index = this.stateCache.get(state);
    if (index === undefined) { index = this.registry.states[state] ?? this.registry.unknownModel; this.stateCache.set(state, index); }
    return index;
  }
  kind(state: string): number {
    let kind = this.kindCache.get(state);
    if (kind === undefined) {
      kind = (FLUID_STATE.test(state) ? KIND_FLUID : 0) | (WATER_STATE.test(state) ? KIND_WATER : 0) | (WATER_FILLED_STATE.test(state) ? KIND_FILLED : 0);
      this.kindCache.set(state, kind);
    }
    return kind;
  }
  biome(name: string): readonly number[] | null {
    let colors = this.biomeCache.get(name);
    if (colors === undefined) { colors = this.registry.biomes[name] ?? this.registry.biomes["minecraft:plains"] ?? null; this.biomeCache.set(name, colors); }
    return colors;
  }
}

/** The tile's rim for its neighbours: edge-column biomes for the biome blend, edge water for their water faces. */
export function computeTileRim(tile: DecodedTile, context: MeshContext): TileRim {
  return { ...tileRim(tile, name => context.biome(name)?.[4] === 1), water: computeEdgeWater(tile, context) };
}

/** Record lookups shared by visitFaces and computeEdgeWater. */
function recordLookups(tile: DecodedTile, context: MeshContext) {
  const kinds = new Uint8Array(tile.states.map(state => context.kind(state)));
  const records = tile.records, start = tile.recordStart;
  /** Record of column c at height y (columns are stored top-down), or -1 when none is stored. */
  const recordAt = (c: number, y: number) => {
    let lo = start[c], hi = start[c + 1] - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, my = records.getInt16(mid * 8, true);
      if (my === y) return mid;
      if (my > y) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  };
  const isWater = (r: number) => (kinds[records.getUint16(r * 8 + 2, true)] & KIND_WATER) !== 0;
  /** A block with water inside it: waterlogged, or seagrass/kelp. */
  const waterFilled = (r: number) => (kinds[records.getUint16(r * 8 + 2, true)] & KIND_FILLED) !== 0 || (records.getUint8(r * 8 + 7) & RECORD_WATERLOGGED) !== 0;
  const holdsWater = (r: number) => isWater(r) || waterFilled(r);
  /** Water with an open top face: a surface a waterlogged block beside it lines up with. */
  const isSurface = (r: number) => isWater(r) && (records.getUint8(r * 8 + 4) & FACE_UP) !== 0;
  return { kinds, recordAt, isWater, waterFilled, holdsWater, isSurface };
}

const inTile = (x: number, z: number) => x >= 0 && z >= 0 && x < TILE_BLOCKS && z < TILE_BLOCKS;

/** Fluid code flag of lava (fluid-surface.ts codes are water's otherwise). */
const LAVA = 16;
/** Offer bits beyond side 0..3 of edge cell (bx, bz) at height y (edge-water.ts), -1 when unknown. */
type EdgeOffer = (side: number, bx: number, bz: number, y: number) => number;

/**
 * Fluid levels for sloped surfaces (fluid-surface.ts). `fluidCode` gives each record's code: its fluid's amount
 * (1..8), or FULL when the same fluid continues above it, plus LAVA for lava; 0 for a record without fluid
 * (water-filled blocks hold a source). `filledSurface` tells whether a water-filled block open on top shows its
 * own water surface.
 */
function fluidLookups(tile: DecodedTile, lookups: ReturnType<typeof recordLookups>, edgeOffer: EdgeOffer) {
  const { kinds, recordAt, waterFilled, holdsWater, isSurface } = lookups;
  const records = tile.records, amounts = Uint8Array.from(tile.states, fluidAmount);
  const codes = new Uint8Array(tile.recordStart[TILE_BLOCKS * TILE_BLOCKS]).fill(255);
  const filledSurface = (r: number, c: number, bx: number, bz: number, y: number) => {
    if (records.getUint8(r * 8 + 7) & RECORD_TOP) return true;
    const above = recordAt(c, y + 1);
    if (above >= 0) return !holdsWater(above);
    // Nothing stored above: either more water (stored only toward its open faces) or air under an
    // overhang. A neighbouring water surface at this height means the latter.
    for (let s = 0; s < SIDES.length; s += 3) {
      const x = bx + SIDES[s + 1], z = bz + SIDES[s + 2];
      if (inTile(x, z)) { const beside = recordAt(z * TILE_BLOCKS + x, y); if (beside >= 0 && isSurface(beside)) return true; }
      else { const offer = edgeOffer(s / 3, bx, bz, y); if (offer > 0 && (offer & EDGE_SURFACE)) return true; }
    }
    return false;
  };
  const isLava = (r: number) => { const kind = kinds[records.getUint16(r * 8 + 2, true)]; return (kind & KIND_FLUID) !== 0 && (kind & KIND_WATER) === 0; };
  const fluidCode = (r: number, c: number, bx: number, bz: number, y: number) => {
    let code = codes[r];
    if (code !== 255) return code;
    const palette = records.getUint16(r * 8 + 2, true), kind = kinds[palette], mask = records.getUint8(r * 8 + 4);
    code = 0;
    if (kind & KIND_FLUID) {
      const water = (kind & KIND_WATER) !== 0, above = recordAt(c, y + 1);
      // Nothing stored above a fluid closed on top: more of it (a solid block there would be stored, its underside open).
      const same = above >= 0 ? (water ? holdsWater(above) : isLava(above)) : (mask & FACE_UP) === 0;
      if (amounts[palette]) code = (same ? FULL : amounts[palette]) | (water ? 0 : LAVA);
    } else if (waterFilled(r)) {
      // Open on top yet showing no surface of its own: its water continues above.
      code = (mask & FACE_UP) && !filledSurface(r, c, bx, bz, y) ? FULL : 8;
    }
    codes[r] = code;
    return code;
  };
  /**
   * Fluid code of the cell at height y of column c (tile-local x, z): its record's, else FULL of the fluid stored right
   * above it when that record is closed below. The extractor stores every face toward open space (native/map-extract),
   * so that cell is neither air (the fluid above would be open below) nor a block (stored, open on top): more of the
   * fluid, closed all round. 0 otherwise.
   */
  const cellCode = (c: number, x: number, z: number, y: number) => {
    const r = recordAt(c, y);
    if (r >= 0) return fluidCode(r, c, x, z, y);
    const above = recordAt(c, y + 1);
    if (above < 0 || (records.getUint8(above * 8 + 4) & FACE_DOWN)) return 0;
    const kind = kinds[records.getUint16(above * 8 + 2, true)];
    return kind & KIND_FLUID ? FULL | (kind & KIND_WATER ? 0 : LAVA) : 0;
  };
  return { fluidCode, filledSurface, cellCode };
}

/**
 * The tile's edge water (edge-water.ts): for every record of the outermost columns, what it offers the
 * neighbour across that side (wet, water-filled, surface) and which of its own faces wait on that
 * neighbour, mirroring the edge cases of visitFaces. Null when no edge record holds or needs water.
 */
export function computeEdgeWater(tile: DecodedTile, context: MeshContext): EdgeWater | null {
  const lookups = recordLookups(tile, context), { recordAt, isWater, waterFilled, isSurface } = lookups;
  const { fluidCode, cellCode } = fluidLookups(tile, lookups, () => -1);
  /** Whether every water cell beside (bx, bz) at height y inside the tile has fluid code `code` (EDGE_UNIFORM). */
  const uniformAround = (bx: number, bz: number, y: number, code: number) => {
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const x = bx + dx, z = bz + dz;
      if ((!dx && !dz) || !inTile(x, z)) continue;
      const other = cellCode(z * TILE_BLOCKS + x, x, z, y);
      if (other && !(other & LAVA) && other !== code) return false;
    }
    return true;
  };
  const records = tile.records, start = tile.recordStart, drawsWater = context.waterModel >= 0;
  /** A water surface at height y in a neighbouring column inside the tile. */
  const surfaceInTile = (bx: number, bz: number, y: number) => {
    for (let s = 0; s < SIDES.length; s += 3) {
      const x = bx + SIDES[s + 1], z = bz + SIDES[s + 2];
      if (!inTile(x, z)) continue;
      const beside = recordAt(z * TILE_BLOCKS + x, y);
      if (beside >= 0 && isSurface(beside)) return true;
    }
    return false;
  };
  return packEdgeWater((push, side, position) => {
    const c = edgeColumn(side, position), bx = c % TILE_BLOCKS, bz = (c / TILE_BLOCKS) | 0, outward = SIDES[side * 3];
    for (let r = start[c]; r < start[c + 1]; r++) {
      const y = records.getInt16(r * 8, true), mask = records.getUint8(r * 8 + 4), flags = records.getUint8(r * 8 + 7);
      const water = isWater(r), filled = waterFilled(r);
      if (!water && !filled) continue;
      let bits = EDGE_WET | (filled ? EDGE_FILLED : 0) | (isSurface(r) ? EDGE_SURFACE : 0);
      if (mask & outward) bits |= (filled && drawsWater ? EDGE_NEEDS_SIDE : 0) | (water ? EDGE_NEEDS_WALL : 0);
      if (filled && drawsWater && (mask & FACE_UP) && !(flags & RECORD_TOP) && recordAt(c, y + 1) < 0 && !surfaceInTile(bx, bz, y)) bits |= EDGE_NEEDS_SURFACE;
      // A surface's corners average the water beyond; water continuing above has no surface (a waterlogged
      // block that waits on a neighbouring surface, EDGE_NEEDS_SURFACE, is redrawn when one arrives anyway).
      const code = fluidCode(r, c, bx, bz, y);
      if ((mask & FACE_UP) && (code & 15) < FULL) bits |= EDGE_NEEDS_CORNERS | (uniformAround(bx, bz, y, code) ? EDGE_UNIFORM : 0);
      push(y, bits, code & 15);
      // Water left out right below it (cellCode) is listed too: surfaces beyond the edge slope up to it as well.
      if (recordAt(c, y - 1) < 0) { const below = cellCode(c, bx, bz, y - 1); if (below && !(below & LAVA)) push(y - 1, EDGE_WET, below & 15); }
    }
  });
}

type Bounds = TileMesh["bounds"];
const openBounds = (): Bounds => ({ sx0: Infinity, sx1: -Infinity, sy0: Infinity, sy1: -Infinity, d0: Infinity, d1: -Infinity, y0: Infinity, y1: -Infinity });
function addCorner(b: Bounds, x: number, y: number, z: number) {
  const sx = x - z, sy = (x + z) / 2 - y * V, depth = D * (x + z) + y / 2;
  if (sx < b.sx0) b.sx0 = sx; if (sx > b.sx1) b.sx1 = sx; if (sy < b.sy0) b.sy0 = sy; if (sy > b.sy1) b.sy1 = sy;
  if (depth < b.d0) b.d0 = depth; if (depth > b.d1) b.d1 = depth; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
}
const closeBounds = (b: Bounds, faces: number): Bounds => (faces ? b : { sx0: 0, sx1: 0, sy0: 0, sy1: 0, d0: 0, d1: 0, y0: 0, y1: 0 });

/** One face handed to visitFaces callbacks. The same object is overwritten for every face. */
export type VisibleFace = {
  /** x', y, z' of 4 corners in rotated tile-local space (projection.ts rotateLocal); unrotated x, y, z for ANY_VIEW. */
  corners: Float64Array;
  /** Atlas u, v (0..1) of the 4 corners. */
  uvs: Float64Array;
  /** Vertex colour: direction shade x biome tint x light, clamped to 0..1. */
  r: number; g: number; b: number;
  /** 0 opaque, 1 cut-out (alpha-tested), 2 blended. */
  alpha: number;
  cell: number;
};

/**
 * Calls `visit` for every face of the tile that can face the camera in `rotation` (any free camera for
 * ANY_VIEW), in record order.
 * Shared by the GPU mesh builder and the far-view rasterizer so both shade identically.
 *
 * Beyond the records' own models it follows the game where the tile format is silent:
 * - biome tints are blended over 5x5 columns (biome-colors.ts), so borders fade like in game; the
 *   windows reach into the neighbouring tiles whose rims are given (`rims`, by neighbourSlot);
 * - waterlogged blocks (record flag) and seagrass/kelp also draw their water, and water faces that
 *   meet such a block are dropped (the block's water continues the body); on the tile edge the
 *   neighbours' edge water (rims, edge-water.ts) stands in for the cells beyond, else more water is assumed;
 * - a fluid cell that is covered (no visible surface) fills its whole block, so stacked water or
 *   lava sides show no gaps under each level's 14/16 surface height;
 * - a fluid surface slopes between corner heights averaged with its neighbours like the game
 *   (fluid-surface.ts), so water of different levels meets without a gap; across a tile edge the
 *   neighbours' edge water gives their levels;
 * - version 2 tiles light each face from its own side (face-light.ts); others light a whole block alike.
 */
export function visitFaces(tile: DecodedTile, context: MeshContext, rotation: FaceView, visit: (face: VisibleFace) => void, rims: NeighbourRims | null = null) {
  const { registry, waterModel } = context;
  const stride = registry.cellStride, cellSize = registry.cellSize, columns = registry.cellColumns, atlas = registry.atlasSize;
  const paletteModels = tile.states.map(state => context.model(state));
  const lookups = recordLookups(tile, context), { kinds, recordAt, waterFilled } = lookups;
  // 4 tint colours per tile biome (-1 = none), then the per-column blend.
  const paletteTints = new Int32Array(tile.biomes.length * 4).fill(-1), paletteSwamp = new Uint8Array(tile.biomes.length);
  tile.biomes.forEach((name, b) => {
    const colors = context.biome(name);
    if (!colors) return;
    for (let t = 0; t < 4; t++) paletteTints[b * 4 + t] = colors[t] ?? -1;
    paletteSwamp[b] = colors[4] === 1 ? 1 : 0;
  });
  const { columnBiome, columnTints } = blendTileTints(tile, paletteTints, paletteSwamp, rims ? { rims, colors: name => context.biome(name) } : null);
  const face: VisibleFace = { corners: new Float64Array(12), uvs: new Float64Array(8), r: 1, g: 1, b: 1, alpha: 0, cell: 0 };
  const { corners, uvs } = face;
  const records = tile.records, start = tile.recordStart;
  // Edge water of the four side neighbours (undefined where unknown) and the offer beyond a side.
  const sideWater = SIDE_SLOTS.map(slot => rims?.[slot]?.water);
  /** Offer bits (edge-water.ts) of the cell beyond side `side` of edge column (bx, bz) at height y; -1 when unknown. */
  const edgeOffer = (side: number, bx: number, bz: number, y: number) => edgeBits(sideWater[side], OPPOSITE_SIDE[side], side < 2 ? bx : bz, y);
  const { fluidCode, filledSurface, cellCode } = fluidLookups(tile, lookups, edgeOffer);
  // Fluid surface corners (fluid-surface.ts).
  const around = new Float64Array(9), surface = new Float64Array(4);
  /** Height of the cell at tile-local (x, z), height y, for a surface of water (lava 0) or lava (LAVA); -1 when it holds neither. */
  const heightAt = (x: number, z: number, y: number, lava: number) => {
    if (inTile(x, z)) {
      const code = cellCode(z * TILE_BLOCKS + x, x, z, y);
      return code && (code & LAVA) === lava ? fluidHeight(code & 15) : -1;
    }
    const outX = x < 0 || x >= TILE_BLOCKS, outZ = z < 0 || z >= TILE_BLOCKS;
    if (lava || (outX && outZ)) return -1; // lava has no edge levels; a diagonal tile is not known
    const side = outZ ? (z < 0 ? 0 : 1) : (x < 0 ? 2 : 3), water = sideWater[side], opposite = OPPOSITE_SIDE[side], position = side < 2 ? x : z;
    let level = edgeLevel(water, opposite, position, y);
    // A water-filled block there whose surface shows only beside one (listed as full): it shows one where this
    // tile's cell across from it is a surface, as its own tile finds with this tile's edge water.
    if (level === FULL && (edgeBits(water, opposite, position, y) & EDGE_NEEDS_SURFACE)) {
      const ax = side === 2 ? 0 : side === 3 ? TILE_BLOCKS - 1 : x, az = side === 0 ? 0 : side === 1 ? TILE_BLOCKS - 1 : z;
      const across = recordAt(az * TILE_BLOCKS + ax, y);
      if (across >= 0 && lookups.isSurface(across)) level = 8;
    }
    return level ? fluidHeight(level) : -1;
  };
  /** Block-local corner heights (north-west, north-east, south-west, south-east) of the fluid surface of record r; null without a fluid. */
  const surfaceCorners = (r: number, c: number, bx: number, bz: number, y: number) => {
    const code = fluidCode(r, c, bx, bz, y), lava = code & LAVA, h = fluidHeight(code & 15);
    if (!code || h >= 1) return null;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) around[(dz + 1) * 3 + dx + 1] = dx || dz ? heightAt(bx + dx, bz + dz, y, lava) : h;
    fluidCorners(h, around, surface);
    for (let k = 0; k < 4; k++) surface[k] = cornerY(surface[k]);
    return surface;
  };
  // Per-face light of version 2 tiles: the list entry of the current record (-1 = none).
  const faceLights = tile.faceLights;
  let lightEntry = -1, nextLight = 0, recordMask = 0, recordLevel = 0;

  // Tint source of the current record: the column blend, or its own biome when it differs from the
  // column's top biome (e.g. a cave biome under the surface).
  let tintColors = columnTints, tintBase = 0, swampGrass = -1;
  const emit = (modelIndex: number, mask: number, bx: number, by: number, bz: number, fullHeight: boolean, surfaceY: Float64Array | null) => {
    const model = registry.models[modelIndex];
    const geometry = registry.geometries[model[0] as number];
    const fixed = Array.isArray(model[model.length - 1]) ? model[model.length - 1] as number[] : null;
    for (let f = 0, g = 0; g < geometry.length; f++, g += 21) {
      const cull = geometry[g + 20];
      if (cull >= 0 && (mask & (1 << cull)) === 0) continue;
      const px = geometry[g] / 256, py = geometry[g + 1] / 256, pz = geometry[g + 2] / 256;
      const ux = geometry[g + 3] / 256 - px, uy = geometry[g + 4] / 256 - py, uz = geometry[g + 5] / 256 - pz;
      const vx = geometry[g + 6] / 256 - px, vy = geometry[g + 7] / 256 - py, vz = geometry[g + 8] / 256 - pz;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      if (length < 1e-9) continue;
      nx /= length; ny /= length; nz /= length;
      // Camera test in rotated space: n' = R(n); see rotateXZ.
      const rx = rotation === 1 ? -nz : rotation === 2 ? -nx : rotation === 3 ? nz : nx;
      const rz = rotation === 1 ? nx : rotation === 2 ? -nz : rotation === 3 ? -nx : nz;
      if (rotation === ANY_VIEW ? Math.max(ny, LOW_PITCH_COS * Math.hypot(nx, nz) + LOW_PITCH_SIN * ny) <= 1e-4 : rx * VIEW_X + ny * VIEW_Y + rz * VIEW_Z <= 1e-4) continue; // never faces the camera in this view
      const material = model[1 + f] as number;
      const cell = material & 4095, tint = (material >> 12) & 7, alpha = (material >> 15) & 3, emissive = (material >> 17) & 15, shadeMode = (material >> 21) & 7;
      // By direction like the game, unless the model says otherwise (crossed plants shade like tops).
      let shade = shadeMode ? SHADE_BY_MODE[shadeMode] : nx * nx * SHADE_X + nz * nz * SHADE_Z + ny * ny * (ny > 0 ? SHADE_TOP : SHADE_BOTTOM);
      let level = recordLevel;
      if (lightEntry >= 0 && cull >= 0) { const light = faceLightAt(faceLights!, lightEntry, recordMask, cull); if (light >= 0) level = Math.max(light >> 4, light & 15) / 15; }
      shade *= Math.max(0.35 + 0.65 * level, emissive / 15);
      let tr = 1, tg = 1, tb = 1;
      const rgb = tint === 5 ? (fixed?.[f] ?? 0xffffff) : tint === 0 ? -1 : tint === 1 && swampGrass >= 0 ? swampGrass : tintColors[tintBase + tint - 1];
      if (rgb >= 0) { tr = ((rgb >> 16) & 255) / 255; tg = ((rgb >> 8) & 255) / 255; tb = (rgb & 255) / 255; }
      const cx = (cell % columns) * stride + 1, cy = Math.floor(cell / columns) * stride + 1;
      for (let k = 0; k < 4; k++) {
        const gx = geometry[g + k * 3], gy = geometry[g + k * 3 + 1], gz = geometry[g + k * 3 + 2];
        const top = gy > 0 ? (fullHeight ? 1 : surfaceY ? surfaceY[(gz >= 128 ? 2 : 0) + (gx >= 128 ? 1 : 0)] : gy / 256) : gy / 256;
        const wx = bx + gx / 256, y = by + top, wz = bz + gz / 256;
        corners[k * 3] = rotation === 1 ? TILE_BLOCKS - wz : rotation === 2 ? TILE_BLOCKS - wx : rotation === 3 ? wz : wx;
        corners[k * 3 + 1] = y;
        corners[k * 3 + 2] = rotation === 1 ? wx : rotation === 2 ? TILE_BLOCKS - wz : rotation === 3 ? TILE_BLOCKS - wx : wz;
        uvs[k * 2] = (cx + geometry[g + 12 + k * 2] / 256 * cellSize) / atlas;
        uvs[k * 2 + 1] = (cy + geometry[g + 13 + k * 2] / 256 * cellSize) / atlas;
      }
      face.r = Math.min(1, shade * tr); face.g = Math.min(1, shade * tg); face.b = Math.min(1, shade * tb);
      face.alpha = alpha; face.cell = cell;
      visit(face);
    }
  };

  for (let c = 0; c < TILE_BLOCKS * TILE_BLOCKS; c++) {
    const bx = c % TILE_BLOCKS, bz = (c / TILE_BLOCKS) | 0;
    for (let r = start[c]; r < start[c + 1]; r++) {
      const at = r * 8, by = records.getInt16(at, true), palette = records.getUint16(at + 2, true), mask = records.getUint8(at + 4);
      const light = records.getUint8(at + 5), biome = records.getUint8(at + 6), flags = records.getUint8(at + 7);
      const kind = kinds[palette] ?? 0;
      recordMask = mask; recordLevel = Math.max(light >> 4, light & 15) / 15;
      if (faceLights !== null && nextLight < faceLights.records.length && faceLights.records[nextLight] === r) lightEntry = nextLight++;
      else lightEntry = -1;
      if (biome === columnBiome[c]) { tintColors = columnTints; tintBase = c * 4; swampGrass = -1; }
      else {
        tintColors = paletteTints; tintBase = biome * 4;
        swampGrass = paletteSwamp[biome] ? swampGrassColor(tile.tx * TILE_BLOCKS + bx, tile.tz * TILE_BLOCKS + bz) : -1;
      }
      let own = mask, full = false, surfaceY: Float64Array | null = null;
      if (kind & KIND_FLUID) {
        if (kind & KIND_WATER) {
          // Water meeting a waterlogged block: that block's own water continues the body.
          if (own & FACE_UP) { const above = recordAt(c, by + 1); if (above >= 0 && waterFilled(above)) own &= ~FACE_UP; }
          for (let s = 0; s < SIDES.length; s += 3) {
            if (!(own & SIDES[s])) continue;
            const x = bx + SIDES[s + 1], z = bz + SIDES[s + 2];
            if (inTile(x, z)) { const beside = recordAt(z * TILE_BLOCKS + x, by); if (beside >= 0 && waterFilled(beside)) own &= ~SIDES[s]; }
            else { const offer = edgeOffer(s / 3, bx, bz, by); if (offer > 0 && (offer & EDGE_FILLED)) own &= ~SIDES[s]; }
          }
        }
        // Only a cell with a visible surface stops at its level height, sloped like the game; a covered one fills the block.
        full = (own & FACE_UP) === 0;
        if (!full) surfaceY = surfaceCorners(r, c, bx, bz, by);
      }
      emit(paletteModels[palette] ?? registry.unknownModel, own, bx, by, bz, full, surfaceY);
      if (waterModel < 0 || !((kind & KIND_FILLED) || (flags & RECORD_WATERLOGGED))) continue;
      // The block's water: a surface where nothing wet is above it, sides toward dry cells of this tile.
      let water = 0;
      if ((mask & FACE_UP) && filledSurface(r, c, bx, bz, by)) water |= FACE_UP;
      for (let s = 0; s < SIDES.length; s += 3) {
        if (!(mask & SIDES[s])) continue;
        const x = bx + SIDES[s + 1], z = bz + SIDES[s + 2];
        if (!inTile(x, z)) {
          // Beyond the tile: the neighbour's edge water when known, else assume more water.
          const offer = edgeOffer(s / 3, bx, bz, by);
          if (offer >= 0 && !(offer & EDGE_WET)) water |= SIDES[s];
          continue;
        }
        // Water beside a waterlogged block always faces it, so it is stored; nothing stored means a dry cell.
        const beside = recordAt(z * TILE_BLOCKS + x, by);
        if (beside < 0 || !lookups.holdsWater(beside)) water |= SIDES[s];
      }
      if (water) emit(waterModel, water, bx, by, bz, (water & FACE_UP) === 0, water & FACE_UP ? surfaceCorners(r, c, bx, bz, by) : null);
    }
  }
}

/**
 * Builds the visible-face mesh of one decoded tile for one view rotation. Positions are written in
 * rotated tile-local space (projection.ts rotateLocal), so the bake shader is the same for every
 * rotation; only faces that can face the camera in that rotation are kept.
 */
export function buildTileMesh(tile: DecodedTile, context: MeshContext, rotation: Rotation = 0, rims: NeighbourRims | null = null): TileMesh {
  // Growable output; worst case 4 vertices per face.
  let capacity = 4096, vertexCount = 0;
  let vbuf = new ArrayBuffer(capacity * VERTEX_BYTES), vf = new Float32Array(vbuf), vu16 = new Uint16Array(vbuf), vu8 = new Uint8Array(vbuf);
  const opaque: number[] = [], blend: number[] = [];
  const grow = () => {
    capacity *= 2;
    const next = new ArrayBuffer(capacity * VERTEX_BYTES); new Uint8Array(next).set(vu8);
    vbuf = next; vf = new Float32Array(vbuf); vu16 = new Uint16Array(vbuf); vu8 = new Uint8Array(vbuf);
  };
  const bounds = openBounds();
  let faces = 0;
  visitFaces(tile, context, rotation, face => {
    if (vertexCount + 4 > capacity) grow();
    const base = vertexCount, { corners, uvs } = face;
    const r = Math.round(face.r * 255), g = Math.round(face.g * 255), b = Math.round(face.b * 255), a = face.alpha === 1 ? 254 : 255;
    for (let k = 0; k < 4; k++) {
      const x = corners[k * 3], y = corners[k * 3 + 1], z = corners[k * 3 + 2];
      const fo = vertexCount * 5, bo = vertexCount * 20;
      vf[fo] = x; vf[fo + 1] = y; vf[fo + 2] = z;
      vu16[(bo >> 1) + 6] = Math.round(Math.min(1, Math.max(0, uvs[k * 2])) * 65535); vu16[(bo >> 1) + 7] = Math.round(Math.min(1, Math.max(0, uvs[k * 2 + 1])) * 65535);
      vu8[bo + 16] = r; vu8[bo + 17] = g; vu8[bo + 18] = b; vu8[bo + 19] = a;
      addCorner(bounds, x, y, z);
      vertexCount++;
    }
    (face.alpha === 2 ? blend : opaque).push(base, base + 1, base + 2, base, base + 2, base + 3);
    faces++;
  }, rims);
  const indices = new Uint32Array(opaque.length + blend.length);
  indices.set(opaque); indices.set(blend, opaque.length);
  const vertices = vbuf.slice(0, vertexCount * VERTEX_BYTES);
  return { vertices, indices, opaqueCount: opaque.length, blendCount: blend.length, bounds: closeBounds(bounds, faces), faces };
}

// ------------------------------------------------------------------ far-view rasterizer
/**
 * Per atlas cell: alpha-weighted mean r, g, b (straight, 0..1), mean alpha, and coverage (share of
 * texels with alpha >= 0.5, the bake shader's cut-out threshold).
 */
export const CELL_COLOR_STRIDE = 5;

/** Averages every atlas cell's inner texels (straight-alpha RGBA, as from getImageData). */
export function computeCellColors(pixels: Uint8ClampedArray | Uint8Array, registry: ClientRegistry): Float32Array {
  const { atlasSize, cellStride, cellSize, cellColumns } = registry;
  const cells = cellColumns * Math.floor(atlasSize / cellStride), area = cellSize * cellSize;
  const out = new Float32Array(cells * CELL_COLOR_STRIDE);
  for (let cell = 0; cell < cells; cell++) {
    const cx = (cell % cellColumns) * cellStride + 1, cy = Math.floor(cell / cellColumns) * cellStride + 1;
    let r = 0, g = 0, b = 0, a = 0, covered = 0;
    for (let y = 0; y < cellSize; y++) {
      for (let x = 0, i = ((cy + y) * atlasSize + cx) * 4; x < cellSize; x++, i += 4) {
        const alpha = pixels[i + 3] / 255;
        r += pixels[i] * alpha; g += pixels[i + 1] * alpha; b += pixels[i + 2] * alpha; a += alpha;
        if (pixels[i + 3] >= 128) covered++;
      }
    }
    const o = cell * CELL_COLOR_STRIDE;
    if (a > 0) { out[o] = r / a / 255; out[o + 1] = g / a / 255; out[o + 2] = b / a / 255; }
    out[o + 3] = a / area; out[o + 4] = covered / area;
  }
  return out;
}

export type TileImage = {
  /** Premultiplied RGBA8, w x h texels, rows bottom-up like a baked texture. */
  pixels: ArrayBuffer; w: number; h: number;
  /** Screen-unit offset of the image's top-left from the tile origin; texels per screen unit. */
  ox: number; oy: number; band: number;
  bounds: Bounds; faces: number;
};

// Scratch edge equations for fillQuad (one quad at a time), and corner triples tried for its depth plane.
const EDGE_X = new Float64Array(4), EDGE_Y = new Float64Array(4), EDGE_C = new Float64Array(4), EDGE_TIE = new Uint8Array(4);
const PLANE_CORNERS = [[0, 1, 2], [0, 2, 3], [1, 2, 3]] as const;

/**
 * Point-samples one projected planar quad (texel space, y down; P holds X, Y, depth per corner) into
 * the image, like the GPU bake: texel centres, larger depth wins, blended faces composite over.
 * Texel centres exactly on an edge belong to one side only (top-left style rule), so neighbouring
 * blended faces never cover a texel twice.
 */
function fillQuad(P: Float64Array, w: number, h: number, depth: Float32Array, color: Float32Array, r: number, g: number, b: number, a: number, blend: boolean) {
  let area = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let k = 0; k < 4; k++) {
    const j = (k + 1) & 3, x = P[k * 3], y = P[k * 3 + 1];
    area += x * P[j * 3 + 1] - P[j * 3] * y;
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (Math.abs(area) < 1e-9) return;
  const c0 = Math.max(0, Math.ceil(minX - 0.5)), c1 = Math.min(w - 1, Math.floor(maxX - 0.5));
  const r0 = Math.max(0, Math.ceil(minY - 0.5)), r1 = Math.min(h - 1, Math.floor(maxY - 0.5));
  if (c0 > c1 || r0 > r1) return;
  const s = area > 0 ? 1 : -1;
  for (let k = 0; k < 4; k++) {
    // Inside: EDGE_X * px + EDGE_Y * py + EDGE_C > 0 (the inward normal is (EDGE_X, EDGE_Y)).
    const j = (k + 1) & 3, xk = P[k * 3], yk = P[k * 3 + 1], dx = P[j * 3] - xk, dy = P[j * 3 + 1] - yk;
    EDGE_X[k] = -s * dy; EDGE_Y[k] = s * dx; EDGE_C[k] = -(EDGE_X[k] * xk + EDGE_Y[k] * yk);
    // A texel centre on the edge goes to the face whose inward normal points down (or right when horizontal).
    EDGE_TIE[k] = EDGE_Y[k] > 0 || (EDGE_Y[k] === 0 && EDGE_X[k] > 0) ? 1 : 0;
  }
  // Depth is affine over the (planar) quad: plane through three non-collinear corners.
  let gx = 0, gy = 0, ox = P[0], oy = P[1], od = P[2], solved = false;
  for (const [i, j, k] of PLANE_CORNERS) {
    const xi = P[i * 3], yi = P[i * 3 + 1], di = P[i * 3 + 2];
    const ax = P[j * 3] - xi, ay = P[j * 3 + 1] - yi, ad = P[j * 3 + 2] - di;
    const bx = P[k * 3] - xi, by = P[k * 3 + 1] - yi, bd = P[k * 3 + 2] - di;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-12) continue;
    gx = (ad * by - ay * bd) / det; gy = (ax * bd - ad * bx) / det; ox = xi; oy = yi; od = di; solved = true;
    break;
  }
  if (!solved) return;
  for (let row = r0; row <= r1; row++) {
    const py = row + 0.5;
    for (let col = c0; col <= c1; col++) {
      const px = col + 0.5;
      let inside = true;
      for (let k = 0; k < 4; k++) {
        const e = EDGE_X[k] * px + EDGE_Y[k] * py + EDGE_C[k];
        if (e < 0 || (e === 0 && !EDGE_TIE[k])) { inside = false; break; }
      }
      if (!inside) continue;
      const d = od + gx * (px - ox) + gy * (py - oy), i = row * w + col;
      if (d <= depth[i]) continue;
      const o = i * 4;
      if (blend) {
        const keep = 1 - a;
        color[o] = r + color[o] * keep; color[o + 1] = g + color[o + 1] * keep; color[o + 2] = b + color[o + 2] * keep; color[o + 3] = a + color[o + 3] * keep;
      } else {
        depth[i] = d; color[o] = r; color[o + 1] = g; color[o + 2] = b; color[o + 3] = 1;
      }
    }
  }
}

/**
 * Draws one tile straight into an image at `band` texels per screen unit, on the CPU (in a worker).
 * Used where a block face is about one texel or less (TILE_MIN_BAND and merged far views): it
 * matches the GPU bake's texel grid, depth order and blending, but each face takes its texture's
 * average colour, so no mesh is uploaded or baked (a far tile mesh is ~0.8 MiB; this is ~10 KiB).
 */
export function rasterizeTile(tile: DecodedTile, context: MeshContext, cellColors: Float32Array, rotation: Rotation, band: number, rims: NeighbourRims | null = null): TileImage {
  // Image box from the records' height range, with a block of margin for models overhanging their cell.
  let yMin = Infinity, yMax = -Infinity;
  const total = tile.recordStart[TILE_BLOCKS * TILE_BLOCKS];
  for (let r = 0; r < total; r++) { const y = tile.records.getInt16(r * 8, true); if (y < yMin) yMin = y; if (y > yMax) yMax = y; }
  if (!total) { yMin = 0; yMax = 0; }
  const x0 = Math.floor(-(TILE_BLOCKS + 1) * band), x1 = Math.ceil((TILE_BLOCKS + 1) * band);
  const y0 = Math.floor((-(yMax + 2) * V - 0.5) * band), y1 = Math.ceil((TILE_BLOCKS + 0.5 - (yMin - 1) * V) * band);
  const w = x1 - x0, h = y1 - y0;
  const color = new Float32Array(w * h * 4), depth = new Float32Array(w * h).fill(-Infinity);
  const bounds = openBounds(), P = new Float64Array(12), blended: number[] = [];
  let faces = 0;
  visitFaces(tile, context, rotation, face => {
    const { corners } = face;
    for (let k = 0; k < 4; k++) {
      const x = corners[k * 3], y = corners[k * 3 + 1], z = corners[k * 3 + 2];
      addCorner(bounds, x, y, z);
      P[k * 3] = (x - z) * band - x0; P[k * 3 + 1] = ((x + z) / 2 - y * V) * band - y0; P[k * 3 + 2] = D * (x + z) + y / 2;
    }
    faces++;
    const c = face.cell * CELL_COLOR_STRIDE;
    const tr = cellColors[c] ?? 1, tg = cellColors[c + 1] ?? 0, tb = cellColors[c + 2] ?? 1, ta = cellColors[c + 3] ?? 1, coverage = cellColors[c + 4] ?? 1;
    if (face.alpha === 2) {
      // Same as the bake shader's blend pass: alpha clamped to 0.35..0.9, drawn after every opaque face.
      const a = Math.min(0.9, Math.max(0.35, ta));
      blended.push(...P, tr * face.r * a, tg * face.g * a, tb * face.b * a, a);
      return;
    }
    if (face.alpha === 1 && coverage < 0.5) return; // mostly see-through cut-out (the shader's alpha test)
    fillQuad(P, w, h, depth, color, tr * face.r, tg * face.g, tb * face.b, 1, false);
  }, rims);
  for (let f = 0; f < blended.length; f += 16) {
    P.set(blended.slice(f, f + 12));
    fillQuad(P, w, h, depth, color, blended[f + 12], blended[f + 13], blended[f + 14], blended[f + 15], true);
  }
  const pixels = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const src = row * w * 4, dst = (h - 1 - row) * w * 4;
    for (let i = 0; i < w * 4; i++) pixels[dst + i] = Math.round(Math.min(1, color[src + i]) * 255);
  }
  return { pixels: pixels.buffer, w, h, ox: x0 / band, oy: y0 / band, band, bounds: closeBounds(bounds, faces), faces };
}
