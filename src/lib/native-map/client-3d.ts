/** Pure camera math and the bounded BCM2 browser decoder. No server modules belong here. */
export type Vec3 = [number, number, number];
export type View3D = { x: number; y: number; z: number; zoom: number; yaw: number; pitch: number; map: "surface" | "isometric" };
export type ChunkMesh = {
  quads?: import("./quad-instances").QuadInstances;
  chunkX: number; chunkZ: number; minY: number; maxY: number; groundY: number; modifiedAt: number;
  vertices: Float32Array; indices: Uint32Array; bytes: number; stride: 9 | 16;
};
export const MESH_HEADER_BYTES = 64;
export const MESH_VERTEX_BYTES = 64;
export const MESH_MAX_VERTICES = 400_000;
export const MESH_MAX_INDICES = 600_000;
export const MESH_CACHE_BYTES = 384 * 1024 * 1024;
export const MAX_VISIBLE_CHUNKS = 131_072;
export const MAX_OVERVIEW_REGIONS = 25;
export const OVERVIEW_ZOOM = 1.5;
// Match Lodeway's settled zoom-out limit: one CSS pixel per projected block.
// Keep this independent of viewport size, yaw and pitch so rotating never zooms.
export const MIN_MAP_ZOOM = -1;
export const MAX_3D_ZOOM = 8;
export const MAP_CHUNK_REFRESH_MS = 10_000;
export const MAP_DEFAULT_BYTES_PER_SECOND = 4 * 1024 * 1024;

export type ChunkLoadEstimate = { state: "calculating" } | { state: "waiting" } | { state: "estimated"; seconds: number };

/** Estimate visible new geometry from actual GPU-ready arrivals, including network and server waiting time. */
export class ChunkLoadProgress {
  private startedAt = 0;
  private lastProgressAt = 0;
  private arrivals: number[] = [];
  private seen = new Set<string>();

  reset(now: number) {
    this.startedAt = this.lastProgressAt = now;
    this.arrivals = [];
    this.seen.clear();
  }

  ready(key: string, now: number, wasAlreadyReady: boolean) {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (wasAlreadyReady) return;
    // Requests are paced to at most ten per second; keep a hard cap as well as the time window.
    this.arrivals = this.arrivals.filter(time => time > now - 30_000).slice(-511);
    this.arrivals.push(now);
    this.lastProgressAt = now;
  }

  estimate(remaining: number, now: number): ChunkLoadEstimate | null {
    if (!Number.isFinite(remaining) || remaining <= 0) return null;
    this.arrivals = this.arrivals.filter(time => time > now - 30_000);
    if (now - this.lastProgressAt >= 15_000) return { state: "waiting" };
    const duration = Math.min(30_000, Math.max(0, now - this.startedAt));
    if (this.arrivals.length < 3 || duration < 2000) return { state: "calculating" };
    return { state: "estimated", seconds: Math.ceil(remaining * duration / (this.arrivals.length * 1000)) };
  }
}

export function chunkLoadEstimateLabel(estimate: ChunkLoadEstimate | null) {
  if (!estimate) return "";
  if (estimate.state === "calculating") return "예상 시간 계산 중";
  if (estimate.state === "waiting") return "청크 수신 대기 중";
  const seconds = estimate.seconds;
  const duration = seconds < 60 ? `${Math.max(1, Math.ceil(seconds))}초`
    : seconds < 3600 ? `${Math.ceil(seconds / 60)}분` : `${Math.ceil(seconds / 360) / 10}시간`;
  return `남은 시간 약 ${duration} (예상)`;
}

export const pixelsPerBlock = (zoom: number) => 2 ** (zoom + 1);
export const normalizeYaw = (yaw: number) => ((yaw % 360) + 360) % 360;
export const orbitPitch = (pitch: number) => Math.max(30, Math.min(90, pitch));
export const boundedCoordinate = (value: number) => Math.max(-30_000_000, Math.min(30_000_000, value));

/** Keep close-view depth precision while extending the same clip range for wide-view picking and rendering. */
export function cameraDepthExtent(view: Pick<View3D, "zoom">) {
  const zoom = Number.isFinite(view.zoom) ? view.zoom : 0;
  return 8192 * Math.max(1, Math.min(4, 2 ** (-zoom - 1)));
}

// Keep streaming intersections finite even if an external caller supplies an invalid camera angle.
function navigationSin(view: Pick<View3D, "pitch" | "map">) {
  const sine = Math.sin((view.map === "surface" ? 90 : orbitPitch(view.pitch)) * Math.PI / 180);
  return Math.abs(sine) < .15 ? (sine < 0 ? -.15 : .15) : sine;
}

export function mapDragMode(button: number, altKey: boolean, map: View3D["map"] = "isometric"): "pan" | "orbit" | null {
  if (map === "surface") return button === 0 ? "pan" : null;
  return button === 1 || (button === 0 && altKey) ? "orbit" : button === 0 ? "pan" : null;
}

export function selectAfterMapDrag(mode: "pan" | "orbit", moved: boolean, pointerCount: number) {
  return mode === "pan" && !moved && pointerCount === 1;
}

export function suppressMiddleMouseDefault(event: { button: number; preventDefault: () => void }) {
  if (event.button === 1) event.preventDefault();
}

export function orbitAngles(view: Pick<View3D, "yaw" | "pitch">, dx: number, dy: number) {
  return { yaw: normalizeYaw(view.yaw - dx * .4), pitch: orbitPitch(view.pitch + dy * .3) };
}

export type OrbitSurface = { minX: number; minZ: number; maxX: number; maxZ: number; y: number };

/** Conservative center-ray test before visiting a chunk's 256 detailed surface heights. */
export function orbitChunkIntersectsPivotRay(view: View3D, x: number, z: number, minY: number, maxY: number) {
  if (![view.x, view.y, view.z, x, z, minY, maxY].every(Number.isFinite) || minY > maxY) return false;
  const { back } = cameraBasis(view);
  // A tiny outward margin keeps boundary hits at large world coordinates conservative.
  const margin = 1e-6;
  const origins = [view.x, view.y, view.z], minimums = [x * 16 - margin, minY - margin, z * 16 - margin];
  const maximums = [x * 16 + 16 + margin, maxY + margin, z * 16 + 16 + margin];
  const depthExtent = cameraDepthExtent(view);
  let near = -depthExtent, far = depthExtent;
  for (let axis = 0; axis < 3; axis++) {
    const direction = back[axis], origin = origins[axis];
    if (direction === 0) {
      if (origin < minimums[axis] || origin > maximums[axis]) return false;
      continue;
    }
    const first = (minimums[axis] - origin) / direction, second = (maximums[axis] - origin) / direction;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
    if (far < near) return false;
  }
  return far > -depthExtent && near < depthExtent;
}

/** Move the target only along its center ray, preserving every screen coordinate before the orbit starts. */
export function orbitSurfacePivot(view: View3D, surfaces: Iterable<OrbitSurface>, fallbackY = 64) {
  const { back } = cameraBasis(view), depthExtent = cameraDepthExtent(view);
  let closest = -Infinity, selected: { x: number; y: number; z: number } | null = null;
  for (const surface of surfaces) {
    if (!Number.isFinite(surface.y)) continue;
    const depth = (surface.y - view.y) / back[1];
    if (Math.abs(depth) >= depthExtent || depth <= closest) continue;
    const x = view.x + back[0] * depth, z = view.z + back[2] * depth;
    if (x < surface.minX || x >= surface.maxX || z < surface.minZ || z >= surface.maxZ) continue;
    closest = depth; selected = { x, y: surface.y, z };
  }
  if (selected) return selected;
  const depth = (fallbackY - view.y) / back[1];
  if (!Number.isFinite(depth) || Math.abs(depth) >= depthExtent) return { x: view.x, y: view.y, z: view.z };
  return { x: view.x + back[0] * depth, y: fallbackY, z: view.z + back[2] * depth };
}

export function wheelZoomDelta(deltaY: number, deltaMode: number, height: number) {
  if (!Number.isFinite(deltaY)) return 0;
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, height) : 1);
  return -Math.max(-.25, Math.min(.25, pixels / 600));
}

export function decodeChunkMesh(buffer: ArrayBuffer): ChunkMesh {
  if (buffer.byteLength < MESH_HEADER_BYTES) throw new Error("Incomplete mesh header");
  const data = new DataView(buffer);
  const legacy = data.getUint32(0, true) === 0x314d4342 && data.getUint32(4, true) === 1;
  if (!legacy && (data.getUint32(0, true) !== 0x324d4342 || data.getUint32(4, true) !== 2)) throw new Error("Unsupported mesh format");
  const stride = legacy ? 9 : 16;
  const vertexCount = data.getUint32(8, true), indexCount = data.getUint32(12, true);
  if (vertexCount > (legacy ? 100_000 : MESH_MAX_VERTICES) || indexCount > (legacy ? 300_000 : MESH_MAX_INDICES) || indexCount % 3 !== 0) throw new Error("Mesh limit exceeded");
  const indexOffset = MESH_HEADER_BYTES + vertexCount * stride * 4;
  if (buffer.byteLength !== indexOffset + indexCount * 4) throw new Error("Invalid mesh size");
  const minY = data.getFloat32(24, true), maxY = data.getFloat32(28, true), groundY = data.getFloat32(32, true), modifiedAt = data.getFloat64(40, true);
  if (![minY, maxY, groundY, modifiedAt].every(Number.isFinite) || minY > maxY || minY < -4096 || maxY > 4096 || groundY < minY || groundY > maxY) throw new Error("Invalid mesh bounds");
  const vertices = new Float32Array(buffer, MESH_HEADER_BYTES, vertexCount * stride);
  const indices = new Uint32Array(buffer, indexOffset, indexCount);
  for (let i = 0; i < vertices.length; i += stride) {
    const x = vertices[i], y = vertices[i + 1], z = vertices[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || x < (legacy ? 0 : -2) || x > (legacy ? 16 : 18) || z < (legacy ? 0 : -2) || z > (legacy ? 16 : 18) || y < minY || y > maxY) throw new Error("Invalid mesh position");
    for (let j = 3; j < 9; j++) if (!Number.isFinite(vertices[i + j]) || vertices[i + j] < (j < 6 ? -1 : 0) || vertices[i + j] > 1) throw new Error("Invalid mesh attributes");
    if (!legacy) {
      for (let j = 9; j < 11; j++) if (!Number.isFinite(vertices[i + j]) || Math.abs(vertices[i + j]) > 4096) throw new Error("Invalid texture coordinates");
      for (let j = 11; j < 16; j++) if (!Number.isFinite(vertices[i + j]) || vertices[i + j] < 0 || vertices[i + j] > 1) throw new Error("Invalid texture attributes");
      if (vertices[i + 11] + vertices[i + 13] > 1.000001 || vertices[i + 12] + vertices[i + 14] > 1.000001) throw new Error("Invalid texture rectangle");
    }
  }
  for (const index of indices) if (index >= vertexCount) throw new Error("Invalid mesh index");
  const chunkX = data.getInt32(16, true), chunkZ = data.getInt32(20, true);
  if (Math.abs(chunkX) > 1_875_000 || Math.abs(chunkZ) > 1_875_000 || modifiedAt < 0) throw new Error("Invalid mesh location");
  return { chunkX, chunkZ, minY, maxY, groundY, modifiedAt, vertices, indices, bytes: buffer.byteLength, stride };
}

/** Rasterize upward mesh faces at block centers; a chunk-center roof must not move the whole camera to roof height. */
export function surfaceHeights(mesh: Pick<ChunkMesh, "vertices" | "indices"> & { stride?: 9 | 16 }): Float32Array {
  const heights = new Float32Array(256); heights.fill(Number.NaN);
  const vertices = mesh.vertices, indices = mesh.indices, stride = mesh.stride ?? 9;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * stride, b = indices[i + 1] * stride, c = indices[i + 2] * stride;
    if (vertices[a + 4] < .9) continue;
    const ax = vertices[a], az = vertices[a + 2], bx = vertices[b], bz = vertices[b + 2], cx = vertices[c], cz = vertices[c + 2];
    const y = vertices[a + 1];
    if (Math.abs(y - vertices[b + 1]) > .001 || Math.abs(y - vertices[c + 1]) > .001) continue;
    const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (Math.abs(area) < 1e-8) continue;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(15, Math.ceil(Math.max(ax, bx, cx)) - 1);
    const minZ = Math.max(0, Math.floor(Math.min(az, bz, cz))), maxZ = Math.min(15, Math.ceil(Math.max(az, bz, cz)) - 1);
    for (let z = minZ; z <= maxZ; z++) for (let x = minX; x <= maxX; x++) {
      const offset = x + z * 16;
      if (heights[offset] >= y) continue;
      const px = x + .5, pz = z + .5;
      const u = ((bx - px) * (cz - pz) - (bz - pz) * (cx - px)) / area;
      const v = ((cx - px) * (az - pz) - (cz - pz) * (ax - px)) / area;
      const w = 1 - u - v;
      if (u >= -1e-6 && v >= -1e-6 && w >= -1e-6) heights[offset] = y;
    }
  }
  return heights;
}

export function surfaceHeightAt(heights: Float32Array, x: number, z: number, fallback: number) {
  const localX = ((Math.floor(x) % 16) + 16) % 16, localZ = ((Math.floor(z) % 16) + 16) % 16;
  const height = heights[localX + localZ * 16];
  return Number.isFinite(height) ? height : fallback;
}

export function cameraBasis(view: Pick<View3D, "yaw" | "pitch" | "map">) {
  if (view.map === "surface") return { right: [1, 0, 0] as Vec3, up: [0, 0, -1] as Vec3, back: [0, 1, 0] as Vec3 };
  const yaw = view.yaw * Math.PI / 180, pitch = orbitPitch(view.pitch) * Math.PI / 180;
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  return { right: [cy, 0, -sy] as Vec3, up: [-sy * sp, cp, -cy * sp] as Vec3, back: [sy * cp, sp, cy * cp] as Vec3 };
}

/** Matrix acts on camera-relative positions, keeping precision near the Minecraft world border. */
export function cameraMatrix(view: View3D, width: number, height: number): Float32Array {
  const { right, up, back } = cameraBasis(view), scale = pixelsPerBlock(view.zoom), depthExtent = cameraDepthExtent(view);
  const matrix = new Float32Array(16);
  for (let axis = 0; axis < 3; axis++) {
    matrix[axis * 4] = right[axis] * scale * 2 / Math.max(1, width);
    matrix[axis * 4 + 1] = up[axis] * scale * 2 / Math.max(1, height);
    matrix[axis * 4 + 2] = -back[axis] / depthExtent;
  }
  matrix[15] = 1;
  return matrix;
}

export function projectPoint(view: View3D, width: number, height: number, x: number, y: number, z: number) {
  const basis = cameraBasis(view), scale = pixelsPerBlock(view.zoom), delta = [x - view.x, y - view.y, z - view.z];
  const dot = (vector: Vec3) => vector[0] * delta[0] + vector[1] * delta[1] + vector[2] * delta[2];
  return { x: width / 2 + dot(basis.right) * scale, y: height / 2 - dot(basis.up) * scale, depth: dot(basis.back) };
}

/** Point on the camera target's screen plane, valid even when looking horizontally or upside down. */
export function screenPointOnTarget(view: View3D, width: number, height: number, px: number, py: number) {
  const { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
  const sx = (px - width / 2) / scale, sy = (height / 2 - py) / scale;
  return { x: view.x + right[0] * sx + up[0] * sy, y: view.y + right[1] * sx + up[1] * sy, z: view.z + right[2] * sx + up[2] * sy };
}

/** Dragged terrain follows the cursor exactly; no ground-plane division or altitude snapping. */
export function panInScreenPlane(view: View3D, dx: number, dy: number) {
  const { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
  return {
    x: boundedCoordinate(view.x + (-right[0] * dx + up[0] * dy) / scale),
    y: view.y + (-right[1] * dx + up[1] * dy) / scale,
    z: boundedCoordinate(view.z + (-right[2] * dx + up[2] * dy) / scale),
  };
}

/** Streaming-only horizontal intersection; its horizon approximation never controls user input. */
export function groundAtScreen(view: View3D, width: number, height: number, px: number, py: number, groundY = view.y) {
  const point = screenPointOnTarget(view, width, height, px, py), { back } = cameraBasis(view);
  const distance = (groundY - point.y) / navigationSin(view);
  return { x: boundedCoordinate(point.x + back[0] * distance), z: boundedCoordinate(point.z + back[2] * distance) };
}

export function minimum3DZoom(width: number, height: number, view: Pick<View3D, "yaw" | "pitch" | "map">): number {
  const yaw = (view.map === "surface" ? 0 : view.yaw) * Math.PI / 180, sine = Math.abs(navigationSin(view));
  const wide = Math.abs(Math.cos(yaw)) * width + Math.abs(Math.sin(yaw)) * height / sine;
  const deep = Math.abs(Math.sin(yaw)) * width + Math.abs(Math.cos(yaw)) * height / sine;
  let zoom = 0;
  while (zoom < MAX_3D_ZOOM && (Math.ceil(wide / (16 * pixelsPerBlock(zoom))) + 2) * (Math.ceil(deep / (16 * pixelsPerBlock(zoom))) + 2) > MAX_VISIBLE_CHUNKS) zoom += .25;
  return zoom;
}

export function zoomAtPointer(view: View3D, width: number, height: number, zoom: number, px: number, py: number, minZoom = MIN_MAP_ZOOM) {
  const next = { ...view, zoom: Math.max(minZoom, Math.min(MAX_3D_ZOOM, zoom)) };
  if (next.zoom === view.zoom) return { zoom: next.zoom, x: view.x, y: view.y, z: view.z };
  const before = screenPointOnTarget(view, width, height, px, py);
  const after = screenPointOnTarget(next, width, height, px, py);
  return { zoom: next.zoom, x: boundedCoordinate(view.x + before.x - after.x), y: view.y + before.y - after.y, z: boundedCoordinate(view.z + before.z - after.z) };
}

function visibleCells(view: View3D, width: number, height: number, size: number, limit: number, groundY: number) {
  const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => groundAtScreen(view, width, height, x, y, groundY));
  const center = groundAtScreen(view, width, height, width / 2, height / 2, groundY);
  const lowX = Math.floor(Math.min(...corners.map((point) => point.x)) / size), highX = Math.floor(Math.max(...corners.map((point) => point.x)) / size);
  const lowZ = Math.floor(Math.min(...corners.map((point) => point.z)) / size), highZ = Math.floor(Math.max(...corners.map((point) => point.z)) / size);
  const chunks: { x: number; z: number; distance: number }[] = [];
  const centerX = Math.floor(center.x / size), centerZ = Math.floor(center.z / size), radius = Math.ceil(Math.sqrt(limit) / 2);
  const needsGuard = (highX - lowX + 1) * (highZ - lowZ + 1) > limit;
  for (let z = needsGuard ? Math.max(lowZ, centerZ - radius) : lowZ; z <= (needsGuard ? Math.min(highZ, centerZ + radius) : highZ); z++) {
    for (let x = needsGuard ? Math.max(lowX, centerX - radius) : lowX; x <= (needsGuard ? Math.min(highX, centerX + radius) : highX); x++) {
      chunks.push({ x, z, distance: (x * size + size / 2 - center.x) ** 2 + (z * size + size / 2 - center.z) ** 2 });
    }
  }
  return chunks.sort((a, b) => a.distance - b.distance).slice(0, limit);
}

export function visibleChunks(view: View3D, width: number, height: number, groundY = view.y) {
  return visibleCells(view, width, height, 16, MAX_VISIBLE_CHUNKS, groundY);
}

export type SavedChunkBounds = { minX: number; maxX: number; minZ: number; maxZ: number };
export type ChunkMetadata = [x: number, z: number, minY: number, maxY: number, revision: string];
export type ChunkHeightBounds = ReadonlyMap<string, readonly [number, number]>;
export type SavedChunkSnapshot = { source: "saved"; available: boolean; updatedAt: number | null; chunks: [number, number][]; bounds: SavedChunkBounds; bytesPerSecond: number; concurrency: number; metadata?: ChunkMetadata[]; assetsRevision?: string; cacheScope?: string; sourceRevision?: string; batchSize?: number; zoneSize?: 2 };
const MAX_CHUNK_COORDINATE = 1_875_000;
const MAX_MESH_HEIGHT = 4096;
// Server decodeVoxels accepts section Y -128..127; model protrusion adds at most two blocks.
const UNKNOWN_HEIGHT = [-2050, 2050] as const;
const REVISION = /^[a-f0-9]{64}$/;

/** Only current, server-validated hints may narrow visibility; unknown chunks retain full bounds. */
export function chunkHeightBounds(metadata: readonly ChunkMetadata[] = []): ChunkHeightBounds {
  const heights = new Map<string, readonly [number, number]>();
  for (const [x, z, minY, maxY] of metadata) heights.set(`${x}:${z}`, [minY, maxY]);
  return heights;
}

export function containsSavedBounds(outer: SavedChunkBounds, inner: SavedChunkBounds) {
  return outer.minX <= inner.minX && outer.maxX >= inner.maxX && outer.minZ <= inner.minZ && outer.maxZ >= inner.maxZ;
}
export function savedBoundsKey(bounds: SavedChunkBounds) { return `${bounds.minX}:${bounds.maxX}:${bounds.minZ}:${bounds.maxZ}`; }

/** Transient responses retain authorized geometry, but never cause a tight retry loop. */
export function mapRetryDelay(status: number, retryAfter: string | null, now: number) {
  const header = retryAfter?.trim(), seconds = header ? Number(header) : NaN;
  const deadline = header && !Number.isFinite(seconds) ? Date.parse(header) : NaN;
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(deadline) ? deadline - now : status === 202 ? 1000 : 3000;
  return Math.max(1000, Math.min(15_000, delay));
}

/** Full geometric footprint only: constant-size corner math, never a chunk allocation or request. */
export function fullSavedChunkBounds(view: View3D, width: number, height: number): SavedChunkBounds {
  const corners = UNKNOWN_HEIGHT.flatMap(y => [[-32, -32], [width + 32, -32], [-32, height + 32], [width + 32, height + 32]]
    .map(([x, z]) => groundAtScreen(view, width, height, x, z, y)));
  // Region alignment avoids a new manifest request for every block of a drag.
  const lower = (value: number) => Math.max(-MAX_CHUNK_COORDINATE, Math.floor(value / 512) * 32);
  const upper = (value: number) => Math.min(MAX_CHUNK_COORDINATE, Math.floor(value / 512) * 32 + 31);
  return { minX: lower(Math.min(...corners.map(p => p.x))), maxX: upper(Math.max(...corners.map(p => p.x))),
    minZ: lower(Math.min(...corners.map(p => p.z))), maxZ: upper(Math.max(...corners.map(p => p.z))) };
}

/** Include every possible model height, then bound each manifest separately from GPU rendering. */
export function savedChunkBounds(view: View3D, width: number, height: number): { bounds: SavedChunkBounds; limited: boolean } {
  const raw = fullSavedChunkBounds(view, width, height);
  const originalX = raw.maxX - raw.minX + 1, originalZ = raw.maxZ - raw.minZ + 1;
  let spanX = Math.min(512, originalX), spanZ = Math.min(512, originalZ);
  if (spanX * spanZ > MAX_VISIBLE_CHUNKS) {
    const scale = Math.sqrt(MAX_VISIBLE_CHUNKS / (spanX * spanZ));
    spanX = Math.max(1, Math.floor(spanX * scale)); spanZ = Math.max(1, Math.floor(spanZ * scale));
  }
  const limited = spanX < originalX || spanZ < originalZ;
  const minX = Math.max(raw.minX, Math.min(raw.maxX - spanX + 1, Math.floor(view.x / 16) - Math.floor(spanX / 2)));
  const minZ = Math.max(raw.minZ, Math.min(raw.maxZ - spanZ + 1, Math.floor(view.z / 16) - Math.floor(spanZ / 2)));
  return { bounds: { minX, maxX: minX + spanX - 1, minZ, maxZ: minZ + spanZ - 1 }, limited };
}

/** Saved-file manifests are independent of the Minecraft process and never authorize world generation. */
export function decodeSavedChunks(value: unknown): SavedChunkSnapshot {
  if (!value || typeof value !== "object") throw new Error("Invalid saved chunk snapshot");
  const data = value as Record<string, unknown>;
  const bounds = data.bounds as SavedChunkBounds | undefined;
  if (data.source !== "saved" || typeof data.available !== "boolean" || !Array.isArray(data.chunks) || data.chunks.length > MAX_VISIBLE_CHUNKS ||
    !bounds || ![bounds.minX, bounds.maxX, bounds.minZ, bounds.maxZ].every(n => Number.isInteger(n) && Math.abs(n) <= MAX_CHUNK_COORDINATE) ||
    bounds.maxX < bounds.minX || bounds.maxZ < bounds.minZ || bounds.maxX - bounds.minX >= 512 || bounds.maxZ - bounds.minZ >= 512 ||
    (bounds.maxX - bounds.minX + 1) * (bounds.maxZ - bounds.minZ + 1) > MAX_VISIBLE_CHUNKS) throw new Error("Invalid saved chunk list");
  if (!data.available) return { source: "saved", available: false, updatedAt: null, chunks: [], bounds, bytesPerSecond: MAP_DEFAULT_BYTES_PER_SECOND, concurrency: 2 };
  if (typeof data.updatedAt !== "number" || !Number.isFinite(data.updatedAt) || data.updatedAt < 0) throw new Error("Invalid saved chunk timestamp");
  const chunks: [number, number][] = [], seen = new Set<string>();
  for (const pair of data.chunks) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((coordinate) => Number.isInteger(coordinate) && Math.abs(coordinate) <= MAX_CHUNK_COORDINATE) ||
      pair[0] < bounds.minX || pair[0] > bounds.maxX || pair[1] < bounds.minZ || pair[1] > bounds.maxZ) throw new Error("Invalid saved chunk coordinate");
    const key = `${pair[0]}:${pair[1]}`;
    if (!seen.has(key)) { seen.add(key); chunks.push([pair[0], pair[1]]); }
  }
  let metadata: ChunkMetadata[] | undefined;
  if (data.metadata !== undefined) {
    if (!Array.isArray(data.metadata) || data.metadata.length > chunks.length || typeof data.assetsRevision !== "string" || !REVISION.test(data.assetsRevision)) throw new Error("Invalid chunk metadata");
    metadata = [];
    const included = new Set<string>();
    for (const value of data.metadata) {
      if (!Array.isArray(value) || value.length !== 5 || ![value[0], value[1]].every(Number.isInteger) ||
        ![value[2], value[3]].every(n => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= MAX_MESH_HEIGHT) || value[2] > value[3] ||
        typeof value[4] !== "string" || !REVISION.test(value[4])) throw new Error("Invalid chunk metadata entry");
      const key = `${value[0]}:${value[1]}`;
      if (!seen.has(key) || included.has(key)) throw new Error("Invalid chunk metadata location");
      included.add(key); metadata.push([value[0], value[1], value[2], value[3], value[4]]);
    }
  }
  if (data.assetsRevision !== undefined && (typeof data.assetsRevision !== "string" || !REVISION.test(data.assetsRevision))) throw new Error("Invalid map asset revision");
  if (data.cacheScope !== undefined && (typeof data.cacheScope !== "string" || !REVISION.test(data.cacheScope))) throw new Error("Invalid map cache scope");
  if (data.sourceRevision !== undefined && (typeof data.sourceRevision !== "string" || !REVISION.test(data.sourceRevision))) throw new Error("Invalid map source revision");
  if (data.batchSize !== undefined && (typeof data.batchSize !== "number" || !Number.isInteger(data.batchSize) || data.batchSize < 1 || data.batchSize > 8)) throw new Error("Invalid map batch size");
  if (data.zoneSize !== undefined && data.zoneSize !== 2) throw new Error("Invalid map zone size");
  return { source: "saved", available: true, updatedAt: data.updatedAt, chunks, bounds,
    bytesPerSecond: typeof data.bytesPerSecond === "number" && Number.isFinite(data.bytesPerSecond) ? Math.max(64 * 1024, Math.min(16 * 1024 * 1024, data.bytesPerSecond)) : MAP_DEFAULT_BYTES_PER_SECOND,
    concurrency: typeof data.concurrency === "number" && Number.isFinite(data.concurrency) ? Math.max(1, Math.min(2, Math.floor(data.concurrency))) : 2,
    ...(metadata ? { metadata } : {}), ...(typeof data.assetsRevision === "string" ? { assetsRevision: data.assetsRevision } : {}),
    ...(typeof data.cacheScope === "string" ? { cacheScope: data.cacheScope } : {}),
    ...(typeof data.sourceRevision === "string" ? { sourceRevision: data.sourceRevision } : {}),
    ...(typeof data.batchSize === "number" ? { batchSize: data.batchSize } : {}), ...(data.zoneSize === 2 ? { zoneSize: 2 as const } : {}) };
}

/** Filter saved coordinates; no zoom level substitutes coarse geometry. */
export function visibleSavedChunks(view: View3D, width: number, height: number, chunks: readonly [number, number][], heights?: ChunkHeightBounds) {
  const { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
  const halfWidth = width / (2 * scale), halfHeight = height / (2 * scale);
  const xExtent = 10 * (Math.abs(right[0]) + Math.abs(right[2]));
  const zExtent = 10 * (Math.abs(up[0]) + Math.abs(up[2]));
  const knownHeights = heights?.size ? heights : undefined;
  const result: { x: number; z: number; distance: number }[] = [];
  for (const [x, z] of chunks) {
    const [minY, maxY] = knownHeights?.get(`${x}:${z}`) || UNKNOWN_HEIGHT;
    const minHeight = Math.min(up[1] * (minY - view.y), up[1] * (maxY - view.y));
    const maxHeight = Math.max(up[1] * (minY - view.y), up[1] * (maxY - view.y));
    const dx = x * 16 + 8 - view.x, dz = z * 16 + 8 - view.z;
    const sx = right[0] * dx + right[2] * dz, sy = up[0] * dx + up[2] * dz;
    if (sx + xExtent < -halfWidth || sx - xExtent > halfWidth || sy + maxHeight + zExtent < -halfHeight || sy + minHeight - zExtent > halfHeight) continue;
    result.push({ x, z, distance: dx * dx + dz * dz });
  }
  return result.sort((a, b) => a.distance - b.distance);
}

export function visibleOverviewRegions(view: View3D, width: number, height: number, groundY = view.y) {
  return visibleCells(view, width, height, 512, MAX_OVERVIEW_REGIONS, groundY);
}

export function lightingFor(mode: "server" | "day" | "night", serverTime?: number) {
  const time = mode === "night" ? 18000 : mode === "day" || !Number.isFinite(serverTime) ? 6000 : ((serverTime! % 24000) + 24000) % 24000;
  const angle = time / 24000 * Math.PI * 2, sunlight = Math.sin(angle);
  const daylight = Math.max(0, Math.min(1, (sunlight + .12) / .6));
  const direction: Vec3 = sunlight >= 0 ? [Math.cos(angle) * .8, Math.max(.15, sunlight), .35] : [-Math.cos(angle) * .8, Math.max(.15, -sunlight), -.35];
  const length = Math.hypot(...direction);
  return { daylight, direction: direction.map((value) => value / length) as Vec3, fallback: mode === "server" && !Number.isFinite(serverTime) };
}
