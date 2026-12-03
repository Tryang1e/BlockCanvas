import type { RegionTerrainData } from "./terrain-data";

export type TerrainMeshStep = 2 | 4 | 8;
export type TerrainMesh = {
  regionX: number; regionZ: number; step: TerrainMeshStep; gridSize: number;
  vertices: Float32Array; indices: Uint32Array; heights: Float32Array;
  /** Geometry plus the retained height grid; the source BCT1 data is not included. */
  bytes: number; minY: number; maxY: number; groundY: number;
};
export const MAX_TERRAIN_VERTICES = 788_480;
export const MAX_TERRAIN_INDICES = 1_182_720;
const REGION_SIZE = 512, SOURCE_GRID = 256, SOURCE_STEP = 2;
type Axis = 0 | 1 | 2;
type Face = (axis: Axis, x0: number, x1: number, z0: number, z1: number, low: number, high: number, color: number, sign: number) => void;

function validate(surface: RegionTerrainData, step: TerrainMeshStep) {
  if (!surface || ![2, 4, 8].includes(step) || surface.gridSize !== SOURCE_GRID || surface.step !== SOURCE_STEP ||
      ![surface.regionX, surface.regionZ].every(value => Number.isInteger(value) && Math.abs(value) <= 60_000) ||
      !Number.isFinite(surface.groundY) || Math.abs(surface.groundY) > 4096 ||
      !Number.isFinite(surface.modifiedAt) || surface.modifiedAt < 0 ||
      !(surface.heights instanceof Int16Array) || surface.heights.length !== SOURCE_GRID ** 2 ||
      !(surface.colors instanceof Uint8Array) || surface.colors.length !== SOURCE_GRID ** 2 * 4) {
    throw new Error("Invalid terrain surface");
  }
  for (let i = 0; i < surface.heights.length; i++) {
    const alpha = surface.colors[i * 4 + 3];
    if ((alpha !== 0 && alpha !== 255) || (alpha && Math.abs(surface.heights[i]) > 4096)) throw new Error("Invalid terrain cell");
  }
}

/** Build a bounded heightfield LOD. Caves and overhangs remain the nearby voxel mesh's responsibility. */
export function buildTerrainMesh(surface: RegionTerrainData, step: TerrainMeshStep = 2): TerrainMesh {
  validate(surface, step);
  const gridSize = REGION_SIZE / step, cells = gridSize ** 2, ratio = step / SOURCE_STEP;
  const heights = new Float32Array(cells); heights.fill(Number.NaN);
  const colors = new Uint32Array(cells);
  // Retain a building's highest sample, including its color, rather than averaging its roof into the ground.
  for (let z = 0; z < gridSize; z++) for (let x = 0; x < gridSize; x++) {
    const target = z * gridSize + x;
    let highest = -Infinity, color = 0;
    for (let dz = 0; dz < ratio; dz++) for (let dx = 0; dx < ratio; dx++) {
      const source = (z * ratio + dz) * SOURCE_GRID + x * ratio + dx, offset = source * 4;
      const height = surface.heights[source];
      if (!surface.colors[offset + 3] || height <= highest) continue;
      highest = height;
      color = (surface.colors[offset] << 16) | (surface.colors[offset + 1] << 8) | surface.colors[offset + 2];
    }
    if (highest !== -Infinity) { heights[target] = highest; colors[target] = color; }
  }

  const visited = new Uint8Array(cells);
  const walk = (emit: Face) => {
    visited.fill(0);
    // Greedily merge only equal-height, equal-color tops. Missing cells are never covered by a merged face.
    for (let z = 0; z < gridSize; z++) for (let x = 0; x < gridSize; x++) {
      const index = z * gridSize + x, height = heights[index], color = colors[index];
      if (visited[index] || !Number.isFinite(height)) continue;
      let width = 1, depth = 1;
      const matches = (i: number) => !visited[i] && heights[i] === height && colors[i] === color;
      while (x + width < gridSize && matches(index + width)) width++;
      rows: while (z + depth < gridSize) {
        for (let dx = 0; dx < width; dx++) if (!matches(index + depth * gridSize + dx)) break rows;
        depth++;
      }
      for (let dz = 0; dz < depth; dz++) visited.fill(1, index + dz * gridSize, index + dz * gridSize + width);
      emit(1, x * step, (x + width) * step, z * step, (z + depth) * step, height, height, color, 1);
    }

    // Scan each X/Z boundary once; the higher cell supplies the exposed face and its color.
    for (const axis of [0, 2] as const) for (let boundary = 0; boundary <= gridSize; boundary++) {
      let start = 0, previousLow = 0, previousHigh = 0, previousColor = 0, previousSign = 0;
      const flush = (end: number) => {
        if (!previousSign) return;
        const plane = boundary * step;
        if (axis === 0) emit(0, plane, plane, start * step, end * step, previousLow, previousHigh, previousColor, previousSign);
        else emit(2, start * step, end * step, plane, plane, previousLow, previousHigh, previousColor, previousSign);
      };
      for (let position = 0; position <= gridSize; position++) {
        let low = 0, high = 0, color = 0, sign = 0;
        if (position < gridSize) {
          const left = axis === 0 ? position * gridSize + boundary - 1 : (boundary - 1) * gridSize + position;
          const right = axis === 0 ? position * gridSize + boundary : boundary * gridSize + position;
          const a = boundary > 0 ? heights[left] : Number.NaN, b = boundary < gridSize ? heights[right] : Number.NaN;
          const hasA = Number.isFinite(a), hasB = Number.isFinite(b);
          if (hasA && hasB && a !== b) {
            low = Math.min(a, b); high = Math.max(a, b); sign = a > b ? 1 : -1; color = colors[a > b ? left : right];
          } else if (hasA !== hasB) {
            high = hasA ? a : b; low = Math.min(surface.groundY, high);
            if (high > low) { sign = hasA ? 1 : -1; color = colors[hasA ? left : right]; }
          }
        }
        if (sign !== previousSign || low !== previousLow || high !== previousHigh || color !== previousColor) {
          flush(position); start = position;
          previousLow = low; previousHigh = high; previousColor = color; previousSign = sign;
        }
      }
      flush(gridSize);
    }
  };

  // Two passes allocate exactly the required typed arrays, avoiding large temporary JS number arrays.
  const maxQuads = 3 * cells + 2 * gridSize;
  let quads = 0, minY = Infinity, maxY = -Infinity;
  walk((_axis, _x0, _x1, _z0, _z1, low, high) => {
    if (++quads > maxQuads) throw new Error("Terrain mesh exceeds its face budget");
    minY = Math.min(minY, low); maxY = Math.max(maxY, high);
  });
  if (quads * 4 > MAX_TERRAIN_VERTICES || quads * 6 > MAX_TERRAIN_INDICES) throw new Error("Terrain mesh exceeds its output budget");
  const vertices = new Float32Array(quads * 4 * 9), indices = new Uint32Array(quads * 6);
  let vertexOffset = 0, indexOffset = 0;
  walk((axis, x0, x1, z0, z1, low, high, color, sign) => {
    const first = vertexOffset / 9, nx = axis === 0 ? sign : 0, ny = axis === 1 ? 1 : 0, nz = axis === 2 ? sign : 0;
    const r = ((color >>> 16) & 255) / 255, g = ((color >>> 8) & 255) / 255, b = (color & 255) / 255;
    const vertex = (x: number, y: number, z: number) => {
      vertices[vertexOffset++] = x; vertices[vertexOffset++] = y; vertices[vertexOffset++] = z;
      vertices[vertexOffset++] = nx; vertices[vertexOffset++] = ny; vertices[vertexOffset++] = nz;
      vertices[vertexOffset++] = r; vertices[vertexOffset++] = g; vertices[vertexOffset++] = b;
    };
    if (axis === 1) { vertex(x0, high, z0); vertex(x0, high, z1); vertex(x1, high, z1); vertex(x1, high, z0); }
    else if (axis === 0) { vertex(x0, low, z0); vertex(x0, high, z0); vertex(x0, high, z1); vertex(x0, low, z1); }
    else { vertex(x0, low, z0); vertex(x1, low, z0); vertex(x1, high, z0); vertex(x0, high, z0); }
    indices[indexOffset++] = first; indices[indexOffset++] = first + (sign > 0 ? 1 : 2); indices[indexOffset++] = first + (sign > 0 ? 2 : 1);
    indices[indexOffset++] = first; indices[indexOffset++] = first + (sign > 0 ? 2 : 3); indices[indexOffset++] = first + (sign > 0 ? 3 : 2);
  });
  if (vertexOffset !== vertices.length || indexOffset !== indices.length) throw new Error("Inconsistent terrain mesh size");
  return { regionX: surface.regionX, regionZ: surface.regionZ, step, gridSize, vertices, indices, heights,
    bytes: vertices.byteLength + indices.byteLength + heights.byteLength,
    minY: quads ? minY : surface.groundY, maxY: quads ? maxY : surface.groundY, groundY: surface.groundY };
}

/** World-coordinate lookup; an absent/outside cell uses the caller's fallback without wrapping into another region. */
export function surfaceHeightAtTerrain(
  mesh: Pick<TerrainMesh, "regionX" | "regionZ" | "step" | "heights" | "groundY">,
  worldX: number, worldZ: number, fallback = mesh.groundY,
): number {
  const x = worldX - mesh.regionX * REGION_SIZE, z = worldZ - mesh.regionZ * REGION_SIZE, gridSize = REGION_SIZE / mesh.step;
  if (![2, 4, 8].includes(mesh.step) || mesh.heights.length !== gridSize ** 2 ||
      !Number.isFinite(x) || !Number.isFinite(z) || x < 0 || z < 0 || x >= REGION_SIZE || z >= REGION_SIZE) return fallback;
  const height = mesh.heights[Math.floor(z / mesh.step) * gridSize + Math.floor(x / mesh.step)];
  return Number.isFinite(height) ? height : fallback;
}
