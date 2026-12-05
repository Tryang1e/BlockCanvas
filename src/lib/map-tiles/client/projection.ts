/**
 * 2:1 "pixel isometric" view of the world, camera looking down at 30° from one of four corners.
 *
 * The world is first rotated by `rotation` quarter turns around +y (x' = rotated x, z' = rotated z),
 * then projected the same way for every rotation:
 *
 *   sx = x' - z'                      (screen right)
 *   sy = (x' + z') / 2 - y * V        (screen down), V = sqrt(2) * cos(30°)
 *   depth = D * (x' + z') + y / 2     (larger = closer to the camera), D = cos(30°) / sqrt(2)
 *
 * A block's top face is a 2x1 diamond. Tile origins land on integer screen units (64 * (tx' - tz'),
 * 32 * (tx' + tz')), so baked textures share one texel grid at every band — and merged units of
 * 2^L x 2^L tiles do too — so no resampling happens at seams. In rotated space only up (+y), +x' and
 * +z' faces can face the camera.
 */
export const TILE_BLOCKS = 64;
export const V = Math.SQRT2 * Math.cos(Math.PI / 6);
export const D = Math.cos(Math.PI / 6) / Math.SQRT2;
export const VIEW_DIR = [D, 0.5, D] as const; // unit vector toward the camera, in rotated space

/**
 * Texels per screen unit. 8 shows 16px block textures 1:1 on a top face. Tiles are baked at bands
 * >= TILE_MIN_BAND; smaller bands are merged units of 2^level x 2^level tiles (see bandLevel).
 */
export const BANDS = [1 / 64, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 0.5, 1, 2, 4, 8] as const;
export type Band = (typeof BANDS)[number];
export const TILE_MIN_BAND = 0.5;
/** Merge level for a band: 0 for per-tile bands, L for units of 2^L x 2^L tiles baked at 0.5 / 2^L. */
export const bandLevel = (band: number) => (band >= TILE_MIN_BAND ? 0 : Math.round(Math.log2(TILE_MIN_BAND / band)));

export type Rotation = 0 | 1 | 2 | 3;

/** World (x, z) -> rotated (x', z'); x' = -z, z' = x for one quarter turn. */
export function rotateXZ(x: number, z: number, r: Rotation): [number, number] {
  switch (r) {
    case 1: return [-z, x];
    case 2: return [-x, -z];
    case 3: return [z, -x];
    default: return [x, z];
  }
}
export function unrotateXZ(x: number, z: number, r: Rotation): [number, number] {
  switch (r) {
    case 1: return [z, -x];
    case 2: return [-x, -z];
    case 3: return [-z, x];
    default: return [x, z];
  }
}
/** World tile index -> rotated tile index (the rotated tile's minimum corner). */
export function rotateTile(tx: number, tz: number, r: Rotation): [number, number] {
  switch (r) {
    case 1: return [-tz - 1, tx];
    case 2: return [-tx - 1, -tz - 1];
    case 3: return [tz, -tx - 1];
    default: return [tx, tz];
  }
}
export function unrotateTile(tx: number, tz: number, r: Rotation): [number, number] {
  switch (r) {
    case 1: return [tz, -tx - 1];
    case 2: return [-tx - 1, -tz - 1];
    case 3: return [-tz - 1, tx];
    default: return [tx, tz];
  }
}
/** Allocation-free halves of rotateTile / unrotateTile, for per-frame loops over thousands of tiles. */
export const rotateTileX = (tx: number, tz: number, r: Rotation) => (r === 0 ? tx : r === 1 ? -tz - 1 : r === 2 ? -tx - 1 : tz);
export const rotateTileZ = (tx: number, tz: number, r: Rotation) => (r === 0 ? tz : r === 1 ? tx : r === 2 ? -tz - 1 : -tx - 1);
export const unrotateTileX = (tx: number, tz: number, r: Rotation) => (r === 0 ? tx : r === 1 ? tz : r === 2 ? -tx - 1 : -tz - 1);
export const unrotateTileZ = (tx: number, tz: number, r: Rotation) => (r === 0 ? tz : r === 1 ? -tx - 1 : r === 2 ? -tz - 1 : tx);
/** Tile-local position (0..64) -> rotated tile-local position (0..64). */
export function rotateLocal(x: number, z: number, r: Rotation): [number, number] {
  switch (r) {
    case 1: return [TILE_BLOCKS - z, x];
    case 2: return [TILE_BLOCKS - x, TILE_BLOCKS - z];
    case 3: return [z, TILE_BLOCKS - x];
    default: return [x, z];
  }
}

export const screenX = (x: number, z: number) => x - z;
export const screenY = (x: number, y: number, z: number) => (x + z) / 2 - y * V;
export const depthOf = (x: number, y: number, z: number) => D * (x + z) + y / 2;

/** Screen-unit origin of a (rotated) tile index: its block (0, 0) corner at y = 0. */
export function tileOrigin(tx: number, tz: number): [number, number] {
  return [TILE_BLOCKS * (tx - tz), (TILE_BLOCKS / 2) * (tx + tz)];
}

/** Rotated ground (x', z') under a screen point for an assumed height y. */
export function groundAt(sx: number, sy: number, y: number): [number, number] {
  const sum = 2 * (sy + y * V);
  return [(sum + sx) / 2, (sum - sx) / 2];
}

/** Band for a scale in device pixels per screen unit, with 1.2x hysteresis around the current band. */
export function chooseBand(scale: number, current?: Band): Band {
  if (current !== undefined) {
    const low = current === BANDS[0] ? 0 : current / 1.2, high = current === BANDS[BANDS.length - 1] ? Infinity : current * 2 * 1.2;
    if (scale >= low && scale < high) return current;
  }
  let band: Band = BANDS[0];
  for (const candidate of BANDS) if (candidate <= scale) band = candidate;
  return band;
}

/**
 * Inclusive rotated tile range whose blocks (heights in [yLo, yHi]) may appear inside the screen
 * rectangle [sx0, sx1] x [sy0, sy1]. Conservative; callers further filter by tile screen boxes.
 */
export function tileRangeForScreen(sx0: number, sy0: number, sx1: number, sy1: number, yLo: number, yHi: number) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const sx of [sx0, sx1]) for (const sy of [sy0, sy1]) for (const y of [yLo, yHi]) {
    const [x, z] = groundAt(sx, sy, y);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { tx0: Math.floor(minX / TILE_BLOCKS), tx1: Math.floor(maxX / TILE_BLOCKS), tz0: Math.floor(minZ / TILE_BLOCKS), tz1: Math.floor(maxZ / TILE_BLOCKS) };
}

/** Screen-unit bounding box of a block of `span` x `span` rotated tiles with heights in [yLo, yHi]. */
export function tileScreenBox(tx: number, tz: number, yLo: number, yHi: number, span = 1) {
  const [ox, oy] = tileOrigin(tx, tz), size = TILE_BLOCKS * span;
  return { sx0: ox - size, sx1: ox + size, sy0: oy - (yHi + 1) * V, sy1: oy + size - yLo * V };
}
