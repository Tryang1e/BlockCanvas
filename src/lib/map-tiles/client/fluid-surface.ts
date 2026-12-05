/**
 * Fluid surfaces like the game's LiquidBlockRenderer: a fluid cell with a visible top draws it through four
 * corner heights averaged from the cell and its neighbours, so cells of different levels meet in a slope
 * instead of a step (between two cells of the same fluid no side face is drawn, so a step would leave a gap).
 *
 * Heights are in the game's getHeight terms: amount / 9 (a source is 8/9), 1 when the same fluid is above,
 * and -1 for a neighbour that is not this fluid. The game counts a non-solid neighbour as 0; the map does
 * not know air from a solid block beside a tile edge, so it leaves both out, everywhere, and the two tiles
 * of a border then agree on their shared corners.
 */

/** Height code of a cell whose same fluid continues above it (the cell is full). */
export const FULL = 9;

const BUBBLE_COLUMN = /^minecraft:bubble_column(\[|$)/;
const LEVELLED_FLUID = /^minecraft:(water|lava)(\[|$)/;
const LEVEL = /[[,]level=(\d+)[\],]/;

/** Game fluid amount of a water, lava or bubble column state: a source 8, flowing 8 - level, falling 8; 0 when it holds none. */
export function fluidAmount(state: string): number {
  if (BUBBLE_COLUMN.test(state)) return 8;
  if (!LEVELLED_FLUID.test(state)) return 0;
  const level = Number(LEVEL.exec(state)?.[1] ?? 0);
  return level === 0 || level >= 8 ? 8 : 8 - level;
}

/** Height of a cell from its code: an amount 1..8, FULL, or 0 for a cell without this fluid (-1). */
export function fluidHeight(code: number): number {
  return code >= FULL ? 1 : code > 0 ? code / 9 : -1;
}

function corner(h: number, h1: number, h2: number, diagonal: number): number {
  if (h1 >= 1 || h2 >= 1) return 1;
  let sum = 0, weight = 0;
  const add = (v: number) => { if (v >= 0.8) { sum += v * 10; weight += 10; } else if (v >= 0) { sum += v; weight += 1; } };
  if (h1 > 0 || h2 > 0) {
    if (diagonal >= 1) return 1;
    add(diagonal);
  }
  add(h); add(h1); add(h2);
  return sum / weight;
}

/**
 * Top corner heights of a fluid cell of height `h` (below 1): out = [north-west, north-east, south-west, south-east].
 * `around` holds the 3x3 neighbourhood's heights at the cell's level, index (dz + 1) * 3 + (dx + 1).
 */
export function fluidCorners(h: number, around: ArrayLike<number>, out: Float64Array) {
  const north = around[1], west = around[3], east = around[5], south = around[7];
  out[0] = corner(h, north, west, around[0]);
  out[1] = corner(h, north, east, around[2]);
  out[2] = corner(h, south, west, around[6]);
  out[3] = corner(h, south, east, around[8]);
}

/**
 * Block-local Y of a corner height. The map's fluid models put a source surface at 14/16, a little under the
 * game's 8/9, so heights scale to keep still water where it was; a full corner reaches the top of the block.
 */
export function cornerY(height: number): number {
  return height >= 1 ? 1 : Math.round(height * (63 / 64) * 4096) / 4096;
}
