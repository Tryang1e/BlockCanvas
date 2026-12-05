import { cameraBasis, pixelsPerBlock, type View3D } from "./client-3d";

export const VIEW_TILE_SIDE = 512;
export const VIEW_TILE_CACHE_BYTES = 64 * 1024 * 1024;
export const VIEW_TILE_MAX_COUNT = 256;

const MAX_RASTER_SIDE = 32768;
const TERRAIN_PIXELS_PER_BLOCK = 16;

/** Keep native screen resolution while zoomed out, then magnify a 16 px/block raster.
 * The renderer keeps its CSS projection size; only its terrain drawing buffer shrinks.
 */
export function terrainRasterSize(zoom: number, width: number, height: number, devicePixelRatio: number): { pixelWidth: number; pixelHeight: number } {
  if (![zoom, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return { pixelWidth: 1, pixelHeight: 1 };
  const scale = pixelsPerBlock(zoom);
  if (!(scale > 0) || !Number.isFinite(scale)) return { pixelWidth: 1, pixelHeight: 1 };
  const nativeRatio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? Math.min(2, devicePixelRatio) : 1;
  const ratio = Math.min(nativeRatio, TERRAIN_PIXELS_PER_BLOCK / scale, MAX_RASTER_SIDE / width, MAX_RASTER_SIDE / height);
  return { pixelWidth: Math.max(1, Math.min(MAX_RASTER_SIDE, Math.floor(width * ratio))),
    pixelHeight: Math.max(1, Math.min(MAX_RASTER_SIDE, Math.floor(height * ratio))) };
}

/** Binding includes world, authorization scope, source/assets revision and lighting. */
export type CachedViewFrame = {
  view: View3D; width: number; height: number; pixelWidth: number; pixelHeight: number; binding: string;
};
/** Physical pixels with the WebGL bottom-left origin, including edge tiles. */
export type ViewTileRect = { x: number; y: number; width: number; height: number };
export type ViewTileTransform = { scaleX: number; scaleY: number; translateX: number; translateY: number };

function validSize(width: number, height: number) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
    width <= MAX_RASTER_SIDE && height <= MAX_RASTER_SIDE;
}
function validFrame(frame: CachedViewFrame) {
  return typeof frame.binding === "string" && frame.binding.length > 0 && validSize(frame.pixelWidth, frame.pixelHeight) &&
    Number.isFinite(frame.width) && frame.width > 0 && Number.isFinite(frame.height) && frame.height > 0 &&
    [frame.view.x, frame.view.y, frame.view.z, frame.view.zoom, frame.view.yaw, frame.view.pitch].every(Number.isFinite) &&
    ["surface", "isometric"].includes(frame.view.map);
}

export function viewTileBand(view: Pick<View3D, "zoom">) { return Math.floor(view.zoom); }
export function cachedViewKey(frame: CachedViewFrame) {
  return JSON.stringify([frame.binding, frame.view.map, frame.view.x, frame.view.y, frame.view.z,
    frame.view.zoom, frame.view.yaw, frame.view.pitch, frame.width, frame.height, frame.pixelWidth, frame.pixelHeight]);
}
export function compatibleCachedView(from: CachedViewFrame, to: CachedViewFrame) { return viewTileTransform(from, to) !== null; }

/** Reprojection is exact for orthographic pan/zoom, including tall geometry.
 * A different rotation is never represented by flattening the previous image.
 * Above 16 CSS px/block every zoom shares the terrain raster band, so its dots
 * can be magnified across distant zoom levels without discarding block geometry.
 */
export function viewTileTransform(from: CachedViewFrame, to: CachedViewFrame, maxZoomDistance = 1): ViewTileTransform | null {
  if (!validFrame(from) || !validFrame(to) || from.binding !== to.binding || from.view.map !== to.view.map ||
    !Number.isFinite(maxZoomDistance) || maxZoomDistance < 0) return null;
  const sameMagnifiedBand = from.view.zoom >= 3 && to.view.zoom >= 3;
  if (!sameMagnifiedBand && Math.abs(from.view.zoom - to.view.zoom) > maxZoomDistance) return null;
  if (from.view.map === "isometric") {
    const yawDistance = Math.abs(((from.view.yaw - to.view.yaw) % 360 + 540) % 360 - 180);
    if (yawDistance > 1e-7 || Math.abs(from.view.pitch - to.view.pitch) > 1e-7) return null;
  }
  const { right, up } = cameraBasis(to.view), scale = pixelsPerBlock(to.view.zoom), oldScale = pixelsPerBlock(from.view.zoom);
  if (!(scale > 0) || !(oldScale > 0) || !Number.isFinite(scale) || !Number.isFinite(oldScale)) return null;
  const dx = from.view.x - to.view.x, dy = from.view.y - to.view.y, dz = from.view.z - to.view.z;
  const scaleX = scale * to.pixelWidth / to.width / (oldScale * from.pixelWidth / from.width);
  const scaleY = scale * to.pixelHeight / to.height / (oldScale * from.pixelHeight / from.height);
  const translateX = to.pixelWidth / 2 - from.pixelWidth / 2 * scaleX +
    (right[0] * dx + right[1] * dy + right[2] * dz) * scale * to.pixelWidth / to.width;
  const translateY = to.pixelHeight / 2 - from.pixelHeight / 2 * scaleY +
    (up[0] * dx + up[1] * dy + up[2] * dz) * scale * to.pixelHeight / to.height;
  return [scaleX, scaleY, translateX, translateY].every(Number.isFinite) ? { scaleX, scaleY, translateX, translateY } : null;
}

/** Center-first copies stop at both the caller's GPU budget and a tile-count cap. */
export function planViewTiles(width: number, height: number, maxBytes = VIEW_TILE_CACHE_BYTES): ViewTileRect[] {
  if (!validSize(width, height) || !Number.isFinite(maxBytes) || maxBytes <= 0) return [];
  const budget = Math.min(VIEW_TILE_CACHE_BYTES, Math.floor(maxBytes));
  const candidates: ViewTileRect[] = [];
  for (let y = 0; y < height; y += VIEW_TILE_SIDE) for (let x = 0; x < width; x += VIEW_TILE_SIDE)
    candidates.push({ x, y, width: Math.min(VIEW_TILE_SIDE, width - x), height: Math.min(VIEW_TILE_SIDE, height - y) });
  const distance = (tile: ViewTileRect) => (tile.x + tile.width / 2 - width / 2) ** 2 + (tile.y + tile.height / 2 - height / 2) ** 2;
  candidates.sort((a, b) => distance(a) - distance(b) || a.y - b.y || a.x - b.x);
  const tiles: ViewTileRect[] = []; let bytes = 0;
  for (const tile of candidates) {
    const size = tile.width * tile.height * 4;
    if (bytes + size > budget) continue;
    tiles.push(tile); bytes += size;
    if (tiles.length >= VIEW_TILE_MAX_COUNT) break;
  }
  return tiles;
}

export function transformedViewTile(rect: ViewTileRect, from: CachedViewFrame, to: CachedViewFrame): ViewTileRect | null {
  const transform = viewTileTransform(from, to);
  if (!transform || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return null;
  return { x: rect.x * transform.scaleX + transform.translateX, y: rect.y * transform.scaleY + transform.translateY,
    width: rect.width * transform.scaleX, height: rect.height * transform.scaleY };
}

/** Union area prevents overlapping/duplicate tiles from pretending to fill a viewport. */
export function viewTileCoverage(rects: readonly ViewTileRect[], from: CachedViewFrame, to: CachedViewFrame) {
  if (!viewTileTransform(from, to)) return 0;
  const projected = rects.map(rect => transformedViewTile(rect, from, to)).filter((rect): rect is ViewTileRect => rect !== null);
  return viewTileUnionCoverage(projected, to.pixelWidth, to.pixelHeight);
}

/** Rectangles may come from different cached frames after reprojection. */
export function viewTileUnionCoverage(rects: readonly ViewTileRect[], width: number, height: number) {
  if (!validSize(width, height)) return 0;
  const clipped: ViewTileRect[] = [];
  for (const projected of rects) {
    if (![projected.x, projected.y, projected.width, projected.height].every(Number.isFinite) || projected.width <= 0 || projected.height <= 0) continue;
    const x = Math.max(0, projected.x), y = Math.max(0, projected.y);
    const right = Math.min(width, projected.x + projected.width), top = Math.min(height, projected.y + projected.height);
    if (right > x && top > y) clipped.push({ x, y, width: right - x, height: top - y });
  }
  const edges = [...new Set(clipped.flatMap(rect => [rect.x, rect.x + rect.width]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i + 1 < edges.length; i++) {
    const left = edges[i], right = edges[i + 1];
    const intervals = clipped.filter(rect => rect.x < right && rect.x + rect.width > left)
      .map(rect => [rect.y, rect.y + rect.height]).sort((a, b) => a[0] - b[0]);
    let bottom = 0, top = 0, length = 0;
    for (const interval of intervals) {
      if (interval[0] > top) { length += top - bottom; bottom = interval[0]; top = interval[1]; }
      else top = Math.max(top, interval[1]);
    }
    area += (length + top - bottom) * (right - left);
  }
  return Math.min(1, area / (width * height));
}
export function rectanglesCoverViewport(rects: readonly ViewTileRect[], width: number, height: number) {
  return viewTileUnionCoverage(rects, width, height) >= 1 - 1e-9;
}

/** Drawing this list in reverse order makes closer zoom levels replace previews. */
export function eligibleCachedViews<T extends { frame: CachedViewFrame }>(entries: readonly T[], target: CachedViewFrame): T[] {
  return entries.filter(entry => viewTileTransform(entry.frame, target) !== null)
    .sort((a, b) => Math.abs(a.frame.view.zoom - target.view.zoom) - Math.abs(b.frame.view.zoom - target.view.zoom));
}

/** Full coverage wins first; within equally covered candidates prefer native zoom. */
export function chooseCachedView<T extends { frame: CachedViewFrame; tiles: readonly ViewTileRect[] }>(entries: readonly T[], target: CachedViewFrame): T | null {
  let selected: T | null = null, bestCoverage = 0, bestDistance = Infinity;
  for (const entry of entries) {
    const coverage = viewTileCoverage(entry.tiles, entry.frame, target), distance = Math.abs(entry.frame.view.zoom - target.view.zoom);
    if (coverage > bestCoverage + 1e-9 || coverage > 0 && Math.abs(coverage - bestCoverage) <= 1e-9 && distance < bestDistance) {
      selected = entry; bestCoverage = coverage; bestDistance = distance;
    }
  }
  return selected;
}
