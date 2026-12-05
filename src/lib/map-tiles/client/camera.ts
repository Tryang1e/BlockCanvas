/**
 * Free camera ("자유 회전"): projection.ts's orthographic view with any yaw and a pitch from the standard
 * 30° up to 90° (straight down). With yaw ψ and pitch θ:
 *
 *   x' = x cos ψ - z sin ψ,  z' = x sin ψ + z cos ψ     (ψ = 90° r is rotation r of rotateXZ)
 *   sx = x' - z'                                         (screen right)
 *   sy = sin θ (x' + z') - √2 cos θ · y                  (screen down)
 *   depth = (cos θ / √2)(x' + z') + sin θ · y            (larger = closer to the camera)
 *
 * At θ = 30° and ψ = 90° r this is projection.ts exactly (axesOf takes those coefficients exactly), so a
 * standard view and the free camera at its angles draw, pick and overlay the same. The screen axes stay
 * orthogonal and evenly scaled (√2 screen units per block in every direction), so a scale means the
 * same closeness at every angle.
 */
import { V, type Rotation } from "./projection";

/** Degrees. The lowest pitch is the standard views' (mesher.ts ANY_VIEW keeps the faces visible down to it). */
export const STANDARD_PITCH = 30, MAX_PITCH = 90;

/** Projection coefficients of a yaw and pitch: cos and sin of the yaw, sin of the pitch, √2 cos of the pitch. */
export type Axes = { c: number; s: number; sp: number; k: number };

/** Yaw in [0, 360). */
export function normalizeYaw(yaw: number): number {
  const y = yaw % 360;
  return y < 0 ? y + 360 : y === 0 ? 0 : y; // no -0
}

/** Pitch clamped to the free camera's range. */
export const clampPitch = (pitch: number) => Math.min(MAX_PITCH, Math.max(STANDARD_PITCH, pitch));

export function axesOf(yaw: number, pitch: number): Axes {
  const y = normalizeYaw(yaw);
  let c: number, s: number;
  // Quarter turns exactly: the standard views' projection must not drift by a rounding error.
  if (y === 0) { c = 1; s = 0; } else if (y === 90) { c = 0; s = 1; } else if (y === 180) { c = -1; s = 0; } else if (y === 270) { c = 0; s = -1; }
  else { const r = y * Math.PI / 180; c = Math.cos(r); s = Math.sin(r); }
  const sp = pitch === STANDARD_PITCH ? 0.5 : pitch === MAX_PITCH ? 1 : Math.sin(pitch * Math.PI / 180);
  const k = pitch === STANDARD_PITCH ? V : pitch === MAX_PITCH ? 0 : Math.SQRT2 * Math.cos(pitch * Math.PI / 180);
  return { c, s, sp, k };
}

/** Screen units (sx, sy) of world point (x, y, z). */
export function screenOf(x: number, y: number, z: number, a: Axes): [number, number] {
  const xr = x * a.c - z * a.s, zr = x * a.s + z * a.c;
  return [xr - zr, a.sp * (xr + zr) - a.k * y];
}

/** Depth of world point (x, y, z): larger is closer to the camera. */
export function depthAt(x: number, y: number, z: number, a: Axes): number {
  const xr = x * a.c - z * a.s, zr = x * a.s + z * a.c;
  return (a.k / 2) * (xr + zr) + a.sp * y;
}

/** World (x, z) on the horizontal plane at height `y` that shows at screen units (sx, sy). */
export function groundUnder(sx: number, sy: number, y: number, a: Axes): [number, number] {
  const sum = (sy + a.k * y) / a.sp, xr = (sum + sx) / 2, zr = (sum - sx) / 2;
  return [xr * a.c + zr * a.s, zr * a.c - xr * a.s];
}

/** The quarter turn nearest to a yaw: the standard view a free view goes back to. */
export function nearestRotation(yaw: number): Rotation {
  return (Math.round(normalizeYaw(yaw) / 90) % 4) as Rotation;
}

/** Signed turn (degrees, -180..180] taking yaw `from` to yaw `to` the short way. */
export function turnBetween(from: number, to: number): number {
  const d = normalizeYaw(to - from);
  return d > 180 ? d - 360 : d;
}

/** Whether a yaw and pitch are a standard view's (a quarter turn at the standard pitch), within `epsilon` degrees. */
export function isStandardAngle(yaw: number, pitch: number, epsilon = 1e-6): boolean {
  return Math.abs(pitch - STANDARD_PITCH) <= epsilon && Math.abs(turnBetween(nearestRotation(yaw) * 90, yaw)) <= epsilon;
}

/**
 * Tiles' worth of ground a free view may show at its lowest pitch. Free views draw every visible tile's
 * mesh each frame instead of baked images, so their cost follows the ground on screen; freeMinScale keeps
 * a free camera close enough for that (Lodeway likewise never zooms out past about a pixel per block).
 */
export const FREE_TILE_LIMIT = 100;

/**
 * Smallest scale (device pixels per screen unit) a free view may use on a width x height (device pixel)
 * canvas: there about FREE_TILE_LIMIT tiles of ground fill it at the standard pitch (1 screen unit² is
 * 1 / (2 sin θ) blocks² of ground; steeper views show less). At least 1 (a block face of 2 pixels or more).
 */
export function freeMinScale(width: number, height: number): number {
  return Math.max(1, Math.sqrt(Math.max(1, width) * Math.max(1, height) / (4096 * FREE_TILE_LIMIT)));
}
