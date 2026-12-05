import type { ResolvedBlockModel, ModelFace } from "./model-resolver";
import { biomeTintAt, type ChunkBiomeTints } from "./biome-tints";
import { exteriorCellsJS, type ExteriorCellComputer } from "./exterior-cells";

export const TEXTURED_MESH_MAX_VERTICES = 400_000;
export const TEXTURED_MESH_MAX_INDICES = 600_000;
export type ModelGeometry = {
  positions: number[]; normals: number[]; colors: number[]; uvs: number[];
  atlasRects: number[]; emissive: number[]; indices: number[];
};
export type ModelMeshOptions = {
  surfaceOnly?: boolean;
  /** Proven world minimum Y, never the lowest occupied section or a height estimate. */
  floorY?: number;
  /** Optional bounded accelerator; null/failed results preserve the reference path. */
  exteriorCells?: ExteriorCellComputer;
};
type Direction = "east" | "west" | "up" | "down" | "south" | "north";
const directions: Direction[] = ["east", "west", "up", "down", "south", "north"];
const offsets: Record<Direction, [number, number, number]> = { east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1] };
function fail(message: string): never { throw Object.assign(new Error(message), { code: "MESH_TOO_LARGE" }); }

/** Full block faces can share triangles while their UVs still repeat once for every block. */
function cubeFaces(model: ResolvedBlockModel): Map<Direction, ModelFace> | null {
  if (!model.occluding || model.faces.length !== 6) return null;
  const faces = new Map<Direction, ModelFace>();
  for (const face of model.faces) {
    const dir = face.cullface;
    if (!dir || faces.has(dir)) return null;
    const n = offsets[dir], axis = n.findIndex(value => value !== 0), plane = n[axis] > 0 ? 1 : 0;
    if (face.positions.length !== 12 || face.uv.length !== 8 || face.normal.some((value, i) => Math.abs(value - n[i]) > 1e-6)) return null;
    const corners = new Set<string>();
    for (let i = 0; i < 4; i++) {
      if (Math.abs(face.positions[i * 3 + axis] - plane) > 1e-6) return null;
      const pair = [0, 1, 2].filter(a => a !== axis).map(a => face.positions[i * 3 + a]);
      if (pair.some(value => Math.abs(value) > 1e-6 && Math.abs(value - 1) > 1e-6)) return null;
      corners.add(pair.map(Math.round).join(","));
    }
    if (corners.size !== 4) return null;
    // Non-unit UV rectangles (for example a custom cropped cube) must retain their per-block quads.
    const uv = face.uv;
    if (Math.abs(Math.max(uv[0], uv[2], uv[4], uv[6]) - Math.min(uv[0], uv[2], uv[4], uv[6]) - 1) > 1e-6 ||
        Math.abs(Math.max(uv[1], uv[3], uv[5], uv[7]) - Math.min(uv[1], uv[3], uv[5], uv[7]) - 1) > 1e-6) return null;
    faces.set(dir, face);
  }
  return faces;
}

type CompiledFace = { face: ModelFace; uvAxes: [number, number]; positions: number[]; uv: number[]; normal: number[]; cullface: ModelFace["cullface"] };
type CompiledModel = { occluding: boolean; faces: CompiledFace[]; cubes: Map<Direction, CompiledFace> | null };
let compiledModels = new WeakMap<ResolvedBlockModel, CompiledModel>();
let compiledModelCount = 0;
const sameValues = (current: readonly number[], previous: readonly number[]) => current.length === previous.length && current.every((value, i) => Object.is(value, previous[i]));

function compileModel(model: ResolvedBlockModel): CompiledModel {
  const cached = compiledModels.get(model);
  // Resolved asset models are shared by chunks. Also tolerate callers editing a
  // fixture/model in place: none of the geometry-dependent analysis may go stale.
  if (cached && cached.occluding === model.occluding && cached.faces.length === model.faces.length && cached.faces.every((entry, i) => {
    const face = model.faces[i];
    return entry.face === face && entry.cullface === face.cullface && sameValues(face.positions, entry.positions) && sameValues(face.uv, entry.uv) && sameValues(face.normal, entry.normal);
  })) return cached;
  const faces = model.faces.map(face => {
    const uvAxes: [number, number] = [-1, -1], p = face.positions, uv = face.uv;
    // Match the original last-matching-axis rule, including rotated/cropped UVs.
    for (let component = 0; component < 2; component++) for (let vertex = 1; vertex < 4; vertex++) {
      if (Math.abs(uv[vertex * 2 + component] - uv[component]) < 1e-6) continue;
      for (let axis = 0; axis < 3; axis++) {
        if (Math.abs(p[vertex * 3 + axis] - p[axis]) > 1e-6 && Math.abs(uv[vertex * 2 + 1 - component] - uv[1 - component]) < 1e-6) uvAxes[component] = axis;
      }
    }
    return { face, uvAxes, positions: p.slice(), uv: uv.slice(), normal: face.normal.slice(), cullface: face.cullface };
  });
  const cube = cubeFaces(model), cubes = cube ? new Map<Direction, CompiledFace>() : null;
  if (cube) for (const [direction, face] of cube) cubes!.set(direction, faces.find(entry => entry.face === face)!);
  const result = { occluding: model.occluding, faces, cubes };
  // Weak ownership plus an admission cap prevents a long-lived worker retaining
  // unbounded analysis even if another caller keeps every asset model alive.
  if (compiledModelCount >= 8192) { compiledModels = new WeakMap(); compiledModelCount = 0; }
  compiledModels.set(model, result); compiledModelCount++;
  return result;
}

/** Mesh saved block states without heightfield approximation. Zero means invisible/air. */
export function meshBlockModels(voxels: Uint32Array, height: number, baseY: number, models: readonly ResolvedBlockModel[], biomes?: ChunkBiomeTints, options: ModelMeshOptions = {}): ModelGeometry {
  if (!Number.isInteger(height) || height < 0 || height > 4096 || voxels.length !== height * 256 || !Number.isInteger(baseY)) {
    throw Object.assign(new Error("Invalid block volume"), { code: "INVALID_CHUNK" });
  }
  const out: ModelGeometry = { positions: [], normals: [], colors: [], uvs: [], atlasRects: [], emissive: [], indices: [] };
  const compiled = models.map(compileModel), cubes = compiled.map(model => model.cubes);
  const get = (x: number, y: number, z: number) => x < 0 || y < 0 || z < 0 || x >= 16 || y >= height || z >= 16 ? 0 : voxels[x + z * 16 + y * 256];
  const hidden = (id: number, next: number) => !!next && (models[next - 1]?.occluding || next === id);
  const atWorldFloor = Number.isSafeInteger(options.floorY) && options.floorY === baseY;
  let exterior: Uint8Array | null = null;
  if (options.surfaceOnly === true) {
    try { exterior = options.exteriorCells?.(voxels, height, models, atWorldFloor) ?? null; }
    catch { /* Optional acceleration cannot prevent an authorized mesh from loading. */ }
    if (!(exterior instanceof Uint8Array) || exterior.length !== voxels.length)
      exterior = exteriorCellsJS(voxels, height, models, atWorldFloor);
  }
  const exposed = (x: number, y: number, z: number) => x < 0 || x >= 16 || z < 0 || z >= 16 || y >= height ? true :
    y < 0 ? !atWorldFloor : !!exterior?.[x + z * 16 + y * 256];
  const origin = [0, 0, 0], scale = [1, 1, 1];
  const colorAt = (face: ModelFace, x: number, y: number, z: number) => biomes && face.biomeTint ? biomeTintAt(biomes, face.biomeTint, x, y + baseY, z) : null;
  const emit = ({ face, uvAxes }: CompiledFace, color: number | null = null) => {
    const first = out.positions.length / 3;
    if (first + 4 > TEXTURED_MESH_MAX_VERTICES || out.indices.length + 6 > TEXTURED_MESH_MAX_INDICES) fail("Block models exceed the chunk mesh limit");
    const p = face.positions, uv = face.uv;
    const scaleU = uvAxes[0] < 0 ? 1 : scale[uvAxes[0]], scaleV = uvAxes[1] < 0 ? 1 : scale[uvAxes[1]];
    for (let vertex = 0; vertex < 4; vertex++) {
      for (let axis = 0; axis < 3; axis++) out.positions.push(origin[axis] + p[vertex * 3 + axis] * scale[axis]);
      out.normals.push(...face.normal);
      if (color === null) out.colors.push(...face.tint); else out.colors.push((color >>> 16 & 255) / 255, (color >>> 8 & 255) / 255, (color & 255) / 255);
      out.uvs.push(uv[vertex * 2] * scaleU, uv[vertex * 2 + 1] * scaleV);
      out.atlasRects.push(...face.atlas); out.emissive.push(face.emissive);
    }
    out.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  };
  // One bounded occupancy scan replaces six full-height air scans. These row
  // masks only skip zeros; the face masks and greedy traversal order stay exact.
  const cubeRows = new Uint16Array(height * 16), partialRows = new Uint16Array(height * 16);
  const cubeZ = new Uint16Array(height), partialZ = new Uint16Array(height), cubeY: number[] = [], partialY: number[] = [];
  let cubeX = 0, cubeDepth = 0;
  for (let y = 0; y < height; y++) {
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const id = voxels[y * 256 + z * 16 + x];
      if (!id) continue;
      if (cubes[id - 1]) { cubeRows[y * 16 + z] |= 1 << x; cubeZ[y] |= 1 << z; cubeX |= 1 << x; cubeDepth |= 1 << z; }
      else { partialRows[y * 16 + z] |= 1 << x; partialZ[y] |= 1 << z; }
    }
    if (cubeZ[y]) cubeY.push(y);
    if (partialZ[y]) partialY.push(y);
  }
  // Merge only complete opaque cubes; partial blocks keep their original vanilla model elements.
  const dims = [16, height, 16];
  for (const direction of directions) {
    const delta = offsets[direction], axis = delta.findIndex(value => value !== 0), u = (axis + 1) % 3, v = (axis + 2) % 3;
    const mask = new Uint32Array(dims[u] * dims[v]);
    const tintMask = biomes ? new Int32Array(mask.length) : null;
    const rowStarts = new Uint16Array(dims[v]), rowEnds = new Uint16Array(dims[v]);
    const mark = (x: number, y: number, z: number) => {
      const id = get(x, y, z);
      if (hidden(id, get(x + delta[0], y + delta[1], z + delta[2]))) return;
      if (exterior && !exposed(x + delta[0], y + delta[1], z + delta[2])) return;
      const i = u === 0 ? x : u === 1 ? y : z, j = v === 0 ? x : v === 1 ? y : z;
      mask[i + j * dims[u]] = id;
      if (tintMask) tintMask[i + j * dims[u]] = colorAt(cubes[id - 1]!.get(direction)!.face, x, y, z) ?? -1;
      rowStarts[j] = Math.min(rowStarts[j], i); rowEnds[j] = Math.max(rowEnds[j], i + 1);
    };
    for (let slice = 0; slice < dims[axis]; slice++) {
      if (axis === 0 ? !(cubeX & (1 << slice)) : axis === 1 ? !cubeZ[slice] : !(cubeDepth & (1 << slice))) continue;
      // Every previously emitted rectangle was cleared, so mask is already zero.
      rowStarts.fill(dims[u]); rowEnds.fill(0);
      if (axis === 0) {
        for (const y of cubeY) for (let bits = cubeZ[y]; bits; bits &= bits - 1) {
          const z = 31 - Math.clz32(bits & -bits);
          if (cubeRows[y * 16 + z] & (1 << slice)) mark(slice, y, z);
        }
      } else if (axis === 1) {
        for (let rows = cubeZ[slice]; rows; rows &= rows - 1) {
          const z = 31 - Math.clz32(rows & -rows);
          for (let bits = cubeRows[slice * 16 + z]; bits; bits &= bits - 1) mark(31 - Math.clz32(bits & -bits), slice, z);
        }
      } else {
        for (const y of cubeY) for (let bits = cubeRows[y * 16 + slice]; bits; bits &= bits - 1) mark(31 - Math.clz32(bits & -bits), y, slice);
      }
      for (let j = 0; j < dims[v]; j++) for (let i = rowStarts[j]; i < rowEnds[j];) {
        const offset = i + j * dims[u], id = mask[offset];
        if (!id) { i++; continue; }
        let width = 1, rows = 1;
        while (i + width < dims[u] && mask[offset + width] === id && (!tintMask || tintMask[offset + width] === tintMask[offset])) width++;
        outer: while (j + rows < dims[v]) {
          for (let k = 0; k < width; k++) if (mask[offset + rows * dims[u] + k] !== id || tintMask && tintMask[offset + rows * dims[u] + k] !== tintMask[offset]) break outer;
          rows++;
        }
        origin[0] = origin[2] = 0; origin[1] = baseY; scale.fill(1);
        origin[axis] += slice; origin[u] += i; origin[v] += j; scale[u] = width; scale[v] = rows;
        const tint = tintMask?.[offset]; emit(cubes[id - 1]!.get(direction)!, tint === undefined || tint < 0 ? null : tint);
        for (let row = 0; row < rows; row++) mask.fill(0, offset + row * dims[u], offset + row * dims[u] + width);
        i += width;
      }
    }
  }
  scale.fill(1);
  for (const y of partialY) for (let rows = partialZ[y]; rows; rows &= rows - 1) {
    const z = 31 - Math.clz32(rows & -rows);
    for (let bits = partialRows[y * 16 + z]; bits; bits &= bits - 1) {
      const x = 31 - Math.clz32(bits & -bits);
      const id = get(x, y, z);
      if (!id || cubes[id - 1]) continue;
      const model = models[id - 1];
      if (!model) throw Object.assign(new Error("Invalid block state index"), { code: "INVALID_CHUNK" });
      // Non-occluding models retain all original elements once their cell is exposed.
      // An opaque model without mergeable/cullface quads cannot itself be flooded;
      // keep its original geometry if any neighboring space is outside.
      if (exterior && !exterior[x + z * 16 + y * 256] &&
          (!model.occluding || !directions.some(direction => {
            const delta = offsets[direction]; return exposed(x + delta[0], y + delta[1], z + delta[2]);
          }))) continue;
      origin[0] = x; origin[1] = y + baseY; origin[2] = z;
      for (const entry of compiled[id - 1].faces) {
        const face = entry.face;
        if (face.cullface) {
          const delta = offsets[face.cullface];
          if (hidden(id, get(x + delta[0], y + delta[1], z + delta[2]))) continue;
          // Cropped UVs can keep an opaque full cube out of the greedy path.
          // Its declared cullface still follows the same exterior visibility rule.
          if (exterior && model.occluding && !exposed(x + delta[0], y + delta[1], z + delta[2])) continue;
        }
        emit(entry, colorAt(face, x, y, z));
      }
    }
  }
  return out;
}
