/**
 * Edge water: the water-holding cells of a tile's outermost columns, kept in its rim
 * (biome-colors.ts TileRim.water) next to the edge biomes.
 *
 * Within a tile the mesher finishes the water of waterlogged blocks from the neighbouring columns
 * (mesher.ts visitFaces): a water side toward a dry cell, no wall where water meets a waterlogged
 * block, a surface lined up with a neighbouring surface. Across a tile edge it reads the neighbour's
 * offers here instead; without them it assumes more water, as before. The renderer compares one
 * tile's needs with a neighbour's offers to tell whether a neighbour arriving later changes faces.
 * Each entry also carries its cell's fluid level (fluid-surface.ts code: amount 1..8, FULL), which
 * slopes the water surfaces beside it across the edge.
 *
 * Sides follow the rim bands and the mesher's SIDES order: north (z = 0), south (z = 63), west (x = 0),
 * east (x = 63). The position along a side is x for north/south and z for west/east, so the two tiles
 * of a shared border use the same position. Each of the 4 x 64 side columns lists its entries
 * top-down, like the records they come from.
 */
import { CENTRE_SLOT, neighbourSlot, type NeighbourRims } from "./biome-colors";
import { TILE_BLOCKS } from "./projection";

/** Offer: the cell holds water (water, a bubble column, a waterlogged block, seagrass or kelp). */
export const EDGE_WET = 1;
/** Offer: water inside a block (waterlogged, seagrass or kelp); water facing it shows no wall. */
export const EDGE_FILLED = 2;
/** Offer: water with an open top face, a surface the neighbour's waterlogged block lines up with. */
export const EDGE_SURFACE = 4;
/** Need: a water-filled block open toward the neighbour; its water side shows unless that cell is wet. */
export const EDGE_NEEDS_SIDE = 8;
/** Need: water open toward the neighbour; that side goes when the neighbour cell is water-filled. */
export const EDGE_NEEDS_WALL = 16;
/** Need: a water-filled block whose own surface shows only if a neighbouring cell has one at its height. */
export const EDGE_NEEDS_SURFACE = 32;
/** Need: water open on top, whose surface corners also average the water beyond this side (fluid-surface.ts). */
export const EDGE_NEEDS_CORNERS = 64;
/**
 * With EDGE_NEEDS_CORNERS: every water cell beside it inside its tile has its level, so water of that same level
 * beyond the side leaves its corners as they are; other water there moves them.
 */
export const EDGE_UNIFORM = 128;
const NEEDS = EDGE_NEEDS_SIDE | EDGE_NEEDS_WALL | EDGE_NEEDS_SURFACE | EDGE_NEEDS_CORNERS;

export const EDGE_SIDES = 4;
export const EDGE_COLUMNS = EDGE_SIDES * TILE_BLOCKS;

export type EdgeWater = {
  /** Entries of side column k = side * 64 + position: start[k] .. start[k + 1] - 1. */
  start: Uint32Array;
  y: Int16Array;
  bits: Uint8Array;
  /** Fluid level of each entry's cell (fluid-surface.ts code). */
  level: Uint8Array;
};

/** neighbourSlot of the tile beyond each side. */
export const SIDE_SLOTS = [neighbourSlot(0, -1), neighbourSlot(0, 1), neighbourSlot(-1, 0), neighbourSlot(1, 0)];
/** The neighbour's side that faces back across the border. */
export const OPPOSITE_SIDE = [1, 0, 3, 2];

/** Tile-local column index (z * 64 + x) of side `side` at `position`. */
export function edgeColumn(side: number, position: number) {
  const last = TILE_BLOCKS - 1;
  return side === 0 ? position : side === 1 ? last * TILE_BLOCKS + position : side === 2 ? position * TILE_BLOCKS : position * TILE_BLOCKS + last;
}

/**
 * Bits of the entry at height y in side column (side, position): 0 when nothing wet is stored there,
 * -1 when the edge water is unknown (undefined: no rim, or a rim without edge water).
 */
export function edgeBits(water: EdgeWater | null | undefined, side: number, position: number, y: number): number {
  if (water === undefined) return -1;
  const at = edgeIndex(water, side, position, y);
  return at < 0 ? 0 : water!.bits[at];
}

/** Fluid level (fluid-surface.ts code) of the entry at height y in side column (side, position); 0 when there is none or it is unknown. */
export function edgeLevel(water: EdgeWater | null | undefined, side: number, position: number, y: number): number {
  const at = edgeIndex(water, side, position, y);
  return at < 0 ? 0 : water!.level[at];
}

function edgeIndex(water: EdgeWater | null | undefined, side: number, position: number, y: number): number {
  if (!water) return -1;
  const k = side * TILE_BLOCKS + position;
  let lo = water.start[k], hi = water.start[k + 1] - 1;
  while (lo <= hi) { // top-down: y decreases with the index
    const mid = (lo + hi) >> 1, my = water.y[mid];
    if (my === y) return mid;
    if (my > y) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

/** Packs per-side-column entries (visited in side, position order) into EdgeWater; null when there are none. */
export function packEdgeWater(entries: (push: (y: number, bits: number, level?: number) => void, side: number, position: number) => void): EdgeWater | null {
  const start = new Uint32Array(EDGE_COLUMNS + 1), ys: number[] = [], bits: number[] = [], levels: number[] = [];
  const push = (y: number, b: number, level = 0) => { if (b) { ys.push(y); bits.push(b); levels.push(level); } };
  for (let side = 0; side < EDGE_SIDES; side++) for (let position = 0; position < TILE_BLOCKS; position++) {
    start[side * TILE_BLOCKS + position] = ys.length;
    entries(push, side, position);
  }
  start[EDGE_COLUMNS] = ys.length;
  return ys.length ? { start, y: Int16Array.from(ys), bits: Uint8Array.from(bits), level: Uint8Array.from(levels) } : null;
}

/** Whether the neighbour's offers beyond `side` change a face that `own` waits on (vs. assuming more water). */
export function edgeSideChanges(own: EdgeWater, neighbour: EdgeWater | null | undefined, side: number) {
  if (neighbour === undefined) return false;
  const opposite = OPPOSITE_SIDE[side];
  for (let position = 0; position < TILE_BLOCKS; position++) {
    const k = side * TILE_BLOCKS + position;
    for (let e = own.start[k]; e < own.start[k + 1]; e++) {
      const need = own.bits[e];
      if (!(need & NEEDS)) continue;
      const offer = edgeBits(neighbour, opposite, position, own.y[e]);
      if ((need & EDGE_NEEDS_SIDE) && !(offer & EDGE_WET)) return true;
      if ((need & EDGE_NEEDS_WALL) && (offer & EDGE_FILLED)) return true;
      if ((need & EDGE_NEEDS_SURFACE) && (offer & EDGE_SURFACE)) return true;
      // Corners average the cell beyond and the two beside it (unknown water was left out).
      if (need & EDGE_NEEDS_CORNERS) {
        for (let q = Math.max(0, position - 1); q <= Math.min(TILE_BLOCKS - 1, position + 1); q++) {
          const at = edgeIndex(neighbour, opposite, q, own.y[e]);
          if (at >= 0 && (neighbour!.bits[at] & EDGE_WET) && (!(need & EDGE_UNIFORM) || neighbour!.level[at] !== own.level[e])) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Whether a side neighbour's edge water that arrived after `built` (rim ids by neighbourSlot, 0 = none)
 * changes the centre's water faces. Rims that changed or went away are always stale already
 * (rimsChangeTints). `memo` (by side, -1 = unknown) is shared between checks against the same rims.
 */
export function edgeWaterChanges(built: ArrayLike<number>, ids: ArrayLike<number>, rims: NeighbourRims, memo: Int8Array = new Int8Array(EDGE_SIDES).fill(-1)) {
  const own = rims[CENTRE_SLOT]?.water;
  if (!own) return false; // nothing on the centre's edge waits on a neighbour (or not known)
  for (let side = 0; side < EDGE_SIDES; side++) {
    const slot = SIDE_SLOTS[side];
    if (built[slot] !== 0 || ids[slot] === 0) continue;
    if (memo[side] < 0) memo[side] = edgeSideChanges(own, rims[slot]?.water, side) ? 1 : 0;
    if (memo[side]) return true;
  }
  return false;
}
