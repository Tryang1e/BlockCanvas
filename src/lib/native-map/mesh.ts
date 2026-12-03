import { open, lstat } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import { gunzip, inflate } from "node:zlib";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { getBlockAssets } from "./block-assets";
import type { ResolvedBlockModel } from "./model-resolver";
import { meshBlockModels, TEXTURED_MESH_MAX_INDICES, TEXTURED_MESH_MAX_VERTICES } from "./model-mesh";
import { MAX_NBT_BYTES, isNbtCompound, isNbtLongArray, parseNbt, type NbtCompound, type NbtValue } from "./nbt";
import { decodeSectionBiomes, type ChunkBiomeTints } from "./biome-tints";
import { getServerExteriorCells } from "./wasm-exterior-server";
import { EXTERIOR_MIN_CELLS } from "./wasm-exterior";

export interface NativeChunkMesh {
  version: 1 | 2;
  chunkX: number;
  chunkZ: number;
  /** World Y bounds; maxY is exclusive, at the top face of the highest visible voxel. */
  minY: number;
  maxY: number;
  groundY: number;
  /** Chunk-local X/Z, absolute world Y; triangles use outward normals and CCW winding. */
  positions: number[];
  normals: number[];
  colors: number[];
  uvs?: number[];
  atlasRects?: number[];
  emissive?: number[];
  assetsRevision?: string;
  indices: number[];
  modifiedAt: number;
}

export type NativeChunkMeshErrorCode = "INVALID_REGION" | "INVALID_CHUNK" | "CHUNK_MISSING" | "UNSUPPORTED_COMPRESSION" | "SOURCE_CHANGED" | "MESH_TOO_LARGE";
export class NativeChunkMeshError extends Error {
  constructor(public readonly code: NativeChunkMeshErrorCode, message: string) { super(message); this.name = "NativeChunkMeshError"; }
}

const MAX_REGION_BYTES = 512 * 1024 * 1024;
const MAX_COMPRESSED_CHUNK = 16 * 1024 * 1024;
export const MAX_MESH_VERTICES = 100_000;
export const MAX_MESH_INDICES = 300_000;
export { TEXTURED_MESH_MAX_VERTICES, TEXTURED_MESH_MAX_INDICES };
const MAX_HEIGHT = 4096;
type Geometry = Pick<NativeChunkMesh, "positions" | "normals" | "colors" | "indices">;

function fail(code: NativeChunkMeshErrorCode, message: string): never { throw new NativeChunkMeshError(code, message); }
function sameVersion(a: Stats, b: Stats): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev;
}
async function unpack(bytes: Buffer, compression: number): Promise<Buffer> {
  if (compression === 3) return bytes;
  if (compression !== 1 && compression !== 2) fail("UNSUPPORTED_COMPRESSION", "Unsupported chunk compression");
  return new Promise((resolve, reject) => {
    (compression === 1 ? gunzip : inflate)(bytes, { maxOutputLength: MAX_NBT_BYTES }, (error, result) => {
      if (error) reject(new NativeChunkMeshError("INVALID_CHUNK", "Chunk decompression failed"));
      else resolve(result);
    });
  });
}

function paletteIndex(bytes: Buffer, bits: number, index: number): number {
  const perLong = Math.floor(64 / bits), offset = Math.floor(index / perLong) * 8;
  const shift = (index % perLong) * bits, mask = (1 << bits) - 1;
  if (offset + 8 > bytes.length) fail("INVALID_CHUNK", "Truncated block states");
  if (shift >= 32) return (bytes.readUInt32BE(offset) >>> (shift - 32)) & mask;
  const low = bytes.readUInt32BE(offset + 4) >>> shift;
  return (shift + bits <= 32 ? low : low | (bytes.readUInt32BE(offset) << (32 - shift))) & mask;
}

/** Preserve palette properties: shape/connection/rotation are part of the geometry, not just color. */
export function paletteBlockState(entry: NbtValue): { name: string; properties: Record<string, string> } {
  const value = typeof entry === "string" ? entry : isNbtCompound(entry) ? entry.Name ?? entry.id ?? entry[""] : undefined;
  if (typeof value !== "string" || value.length > 2048) fail("INVALID_CHUNK", "Invalid palette name");
  const match = /^([a-z0-9_.-]+:[a-z0-9_./-]+)(?:\[([^\]]*)\])?$/.exec(value);
  if (!match) fail("INVALID_CHUNK", "Invalid block identifier");
  const properties: Record<string, string> = Object.create(null);
  if (match[2]) for (const pair of match[2].split(",")) {
    const split = pair.indexOf("=");
    if (split < 1) fail("INVALID_CHUNK", "Invalid inline block property");
    properties[pair.slice(0, split)] = pair.slice(split + 1);
  }
  const raw = isNbtCompound(entry) ? entry.Properties ?? entry.properties : undefined;
  if (raw !== undefined && !isNbtCompound(raw)) fail("INVALID_CHUNK", "Invalid block properties");
  if (isNbtCompound(raw)) for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string" || value.length > 128 || key.length > 128) fail("INVALID_CHUNK", "Invalid block property");
    properties[key] = value;
  }
  if (Object.keys(properties).length > 64) fail("INVALID_CHUNK", "Too many block properties");
  return { name: match[1], properties };
}

/** Dense voxels use X + 16*Z + 256*Y. Zero is air; other values index resolved models. */
async function decodeVoxels(root: NbtCompound, resolve: (name: string, properties: Record<string, string>) => ResolvedBlockModel): Promise<{ voxels: Uint32Array; models: ResolvedBlockModel[]; baseY: number; height: number; minY: number; maxY: number; groundY: number; floorY?: number; biomeSections: ChunkBiomeTints["sections"] }> {
  const chunk = isNbtCompound(root.Level) ? root.Level : root;
  const raw = chunk.sections ?? chunk.Sections;
  if (!Array.isArray(raw) || raw.length > 512) fail("INVALID_CHUNK", "Invalid chunk sections");
  const occupied: { y: number; palette: number[]; data: Buffer | null; bits: number }[] = [];
  const models: ResolvedBlockModel[] = [], modelIds = new Map<string, number>();
  const seen = new Set<number>();
  const biomeSections: ChunkBiomeTints["sections"] = new Map();
  for (const section of raw) {
    if (!isNbtCompound(section)) fail("INVALID_CHUNK", "Invalid chunk section");
    const y = section.Y;
    if (typeof y !== "number" || !Number.isInteger(y) || y < -128 || y > 127 || seen.has(y)) fail("INVALID_CHUNK", "Invalid section height");
    seen.add(y);
    const biome = decodeSectionBiomes(section.biomes); if (biome) biomeSections.set(y, biome);
    if (!isNbtCompound(section.block_states)) continue; // Light-only boundary sections.
    const states = section.block_states, palette = states.palette;
    if (!Array.isArray(palette) || palette.length < 1 || palette.length > 4096) fail("INVALID_CHUNK", "Invalid block palette");
    const colors = palette.map((entry: NbtValue) => {
      const { name, properties } = paletteBlockState(entry);
      const key = `${name}[${Object.keys(properties).sort().map(key => `${key}=${properties[key]}`).join(",")}]`;
      const cached = modelIds.get(key);
      if (cached !== undefined) return cached;
      const model = resolve(name, properties);
      if (model.invisible || !model.faces.length) { modelIds.set(key, 0); return 0; }
      models.push(model); const id = models.length; modelIds.set(key, id); return id;
    });
    const bits = Math.max(4, Math.ceil(Math.log2(palette.length)));
    const data = isNbtLongArray(states.data) ? states.data.bytes : null;
    if (palette.length > 1 && (!data || data.length < Math.ceil(4096 / Math.floor(64 / bits)) * 8)) fail("INVALID_CHUNK", "Missing block states");
    if (colors.some((color) => color !== 0)) occupied.push({ y, palette: colors, data, bits });
  }
  if (!occupied.length) return { voxels: new Uint32Array(0), models, baseY: 0, height: 0, minY: 0, maxY: 0, groundY: 0, biomeSections };
  const baseY = Math.min(...occupied.map((section) => section.y)) * 16;
  // Modern chunk yPos records its minimum section, independently of occupied
  // sections and light-only padding. Never mistake a floating structure's base
  // for the world floor; legacy/malformed metadata keeps its visible underside.
  const floorY = typeof chunk.yPos === "number" && Number.isInteger(chunk.yPos) && chunk.yPos >= -128 && chunk.yPos <= 127 && chunk.yPos * 16 <= baseY
    ? chunk.yPos * 16 : undefined;
  const height = (Math.max(...occupied.map((section) => section.y)) + 1) * 16 - baseY;
  if (height > MAX_HEIGHT) fail("INVALID_CHUNK", "Chunk height exceeds the limit");
  const voxels = new Uint32Array(height * 256);
  let minY = Infinity, maxY = -Infinity;
  for (let si = 0; si < occupied.length; si++) {
    if (si % 4 === 0) await yieldTurn();
    const section = occupied[si], start = (section.y * 16 - baseY) * 256;
    if (section.palette.length === 1) {
      // A one-entry palette describes the whole section even when states.data
      // is omitted. Its non-air membership was checked before admission.
      voxels.fill(section.palette[0], start, start + 4096);
      minY = Math.min(minY, section.y * 16); maxY = Math.max(maxY, (section.y + 1) * 16);
      continue;
    }
    for (let index = 0; index < 4096; index++) {
      const pi = paletteIndex(section.data!, section.bits, index);
      if (pi >= section.palette.length) fail("INVALID_CHUNK", "Palette index is out of range");
      const color = section.palette[pi];
      voxels[start + index] = color;
      if (color) { const y = section.y * 16 + (index >>> 8); minY = Math.min(minY, y); maxY = Math.max(maxY, y + 1); }
    }
  }
  if (minY === Infinity) return { voxels: new Uint32Array(0), models, baseY: 0, height: 0, minY: 0, maxY: 0, groundY: 0, biomeSections };
  const top = (x: number, z: number): number | null => {
    for (let y = height - 1; y >= 0; y--) if (voxels[y * 256 + z * 16 + x]) return baseY + y + 1;
    return null;
  };
  let groundY = top(8, 8);
  if (groundY === null) {
    const nearby: number[] = [];
    for (let z = 6; z <= 10; z++) for (let x = 6; x <= 10; x++) { const y = top(x, z); if (y !== null) nearby.push(y); }
    groundY = nearby.length ? nearby.reduce((sum, y) => sum + y, 0) / nearby.length : maxY;
  }
  return { voxels, models, baseY, height, minY, maxY, groundY, floorY, biomeSections };
}

/** Merge coplanar faces of the same color; every occupied height remains in the mesh, including caves. */
export function greedyVoxelMesh(voxels: Uint32Array, height: number, baseY = 0): Geometry {
  if (!Number.isInteger(height) || height < 0 || height > MAX_HEIGHT || voxels.length !== height * 256 || !Number.isFinite(baseY)) fail("INVALID_CHUNK", "Invalid voxel volume");
  const output: Geometry = { positions: [], normals: [], colors: [], indices: [] };
  if (!height) return output;
  const dims = [16, height, 16], cursor = [0, 0, 0];
  const get = (x: number, y: number, z: number) => x < 0 || y < 0 || z < 0 || x >= 16 || y >= height || z >= 16 ? 0 : voxels[y * 256 + z * 16 + x];
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3, v = (d + 2) % 3;
    const mask = new Int32Array(dims[u] * dims[v]);
    for (let slice = -1; slice < dims[d]; slice++) {
      cursor[d] = slice;
      let n = 0;
      for (cursor[v] = 0; cursor[v] < dims[v]; cursor[v]++) for (cursor[u] = 0; cursor[u] < dims[u]; cursor[u]++) {
        const a = get(cursor[0], cursor[1], cursor[2]);
        cursor[d]++; const b = get(cursor[0], cursor[1], cursor[2]); cursor[d]--;
        mask[n++] = a && b ? 0 : a ? a : -b;
      }
      for (let j = 0; j < dims[v]; j++) for (let i = 0; i < dims[u];) {
        const offset = j * dims[u] + i, value = mask[offset];
        if (!value) { i++; continue; }
        let width = 1;
        while (i + width < dims[u] && mask[offset + width] === value) width++;
        let rows = 1;
        outer: while (j + rows < dims[v]) {
          for (let k = 0; k < width; k++) if (mask[offset + rows * dims[u] + k] !== value) break outer;
          rows++;
        }
        const first = output.positions.length / 3;
        if (first + 4 > MAX_MESH_VERTICES || output.indices.length + 6 > MAX_MESH_INDICES) fail("MESH_TOO_LARGE", "Chunk geometry exceeds the output limit");
        const point = [0, 0, 0], du = [0, 0, 0], dv = [0, 0, 0], normal = [0, 0, 0];
        point[d] = slice + 1; point[u] = i; point[v] = j; point[1] += baseY;
        du[u] = width; dv[v] = rows; normal[d] = value > 0 ? 1 : -1;
        const color = Math.abs(value) - 1;
        for (const [uu, vv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          output.positions.push(point[0] + du[0] * uu + dv[0] * vv, point[1] + du[1] * uu + dv[1] * vv, point[2] + du[2] * uu + dv[2] * vv);
          output.normals.push(...normal);
          output.colors.push(((color >>> 16) & 255) / 255, ((color >>> 8) & 255) / 255, (color & 255) / 255);
        }
        output.indices.push(...(value > 0 ? [first, first + 1, first + 2, first, first + 2, first + 3] : [first, first + 2, first + 1, first, first + 3, first + 2]));
        for (let row = 0; row < rows; row++) mask.fill(0, offset + row * dims[u], offset + row * dims[u] + width);
        i += width;
      }
    }
  }
  return output;
}

/** Read exactly one saved chunk. No source files are written and no Next.js runtime is required. */
export async function renderChunkMesh(regionFile: string, chunkX: number, chunkZ: number): Promise<NativeChunkMesh> {
  const file = path.resolve(regionFile), match = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(path.basename(file));
  if (!Number.isSafeInteger(chunkX) || !Number.isSafeInteger(chunkZ) || Math.abs(chunkX) > 1_920_000 || Math.abs(chunkZ) > 1_920_000 ||
      !match || Number(match[1]) !== Math.floor(chunkX / 32) || Number(match[2]) !== Math.floor(chunkZ / 32)) fail("INVALID_REGION", "Chunk does not belong to the region");
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 8192 || info.size > MAX_REGION_BYTES) fail("INVALID_REGION", "Invalid region file");
  const handle = await open(file, "r");
  let external: { file: string; info: Stats } | undefined;
  try {
    const start = await handle.stat();
    if (!sameVersion(info, start)) fail("SOURCE_CHANGED", "Region changed before reading");
    const slot = ((chunkZ % 32 + 32) % 32) * 32 + ((chunkX % 32 + 32) % 32);
    const header = Buffer.alloc(8192);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead !== header.length) fail("INVALID_REGION", "Truncated region header");
    const sector = header.readUIntBE(slot * 4, 3), sectors = header[slot * 4 + 3], offset = sector * 4096;
    if (!sector && !sectors) fail("CHUNK_MISSING", "Chunk has not been generated");
    if (sector < 2 || !sectors || offset + 5 > start.size) fail("INVALID_REGION", "Invalid chunk offset");
    const prefix = Buffer.alloc(5);
    if ((await handle.read(prefix, 0, 5, offset)).bytesRead !== 5) fail("INVALID_CHUNK", "Truncated chunk header");
    const length = prefix.readUInt32BE(0), compression = prefix[4];
    let bytes: Buffer;
    if (compression & 128) {
      if (length !== 1) fail("INVALID_CHUNK", "Invalid external chunk marker");
      const externalFile = path.join(path.dirname(file), `c.${chunkX}.${chunkZ}.mcc`), externalInfo = await lstat(externalFile);
      if (!externalInfo.isFile() || externalInfo.isSymbolicLink() || externalInfo.size < 1 || externalInfo.size > MAX_COMPRESSED_CHUNK) fail("INVALID_CHUNK", "Invalid external chunk");
      external = { file: externalFile, info: externalInfo };
      const chunkHandle = await open(externalFile, "r");
      try {
        if (!sameVersion(externalInfo, await chunkHandle.stat())) fail("SOURCE_CHANGED", "External chunk changed before reading");
        bytes = Buffer.alloc(externalInfo.size);
        if ((await chunkHandle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) fail("INVALID_CHUNK", "Truncated external chunk");
        if (!sameVersion(externalInfo, await chunkHandle.stat())) fail("SOURCE_CHANGED", "External chunk changed while reading");
      } finally { await chunkHandle.close(); }
    } else {
      if (length <= 1 || length - 1 > MAX_COMPRESSED_CHUNK || length + 4 > sectors * 4096 || offset + 4 + length > start.size) fail("INVALID_CHUNK", "Invalid chunk length");
      bytes = Buffer.alloc(length - 1);
      if ((await handle.read(bytes, 0, bytes.length, offset + 5)).bytesRead !== bytes.length) fail("INVALID_CHUNK", "Truncated chunk body");
    }
    const assets = await getBlockAssets();
    let volume: Awaited<ReturnType<typeof decodeVoxels>>;
    try { volume = await decodeVoxels(parseNbt(await unpack(bytes, compression & 127)), (name, properties) => assets.resolver.resolve(name, properties)); }
    catch (error) { if (error instanceof NativeChunkMeshError) throw error; fail("INVALID_CHUNK", "Invalid chunk NBT"); }
    const exteriorCells = volume.voxels.length >= EXTERIOR_MIN_CELLS ? await getServerExteriorCells() : null;
    const geometry = meshBlockModels(volume.voxels, volume.height, volume.baseY, volume.models,
      volume.biomeSections.size ? { sections: volume.biomeSections, chunkX, chunkZ } : undefined,
      { surfaceOnly: true, floorY: volume.floorY, exteriorCells: exteriorCells ?? undefined });
    let minY = Infinity, maxY = -Infinity;
    for (let index = 1; index < geometry.positions.length; index += 3) { minY = Math.min(minY, geometry.positions[index]); maxY = Math.max(maxY, geometry.positions[index]); }
    if (!Number.isFinite(minY)) minY = maxY = 0;
    if (!sameVersion(start, await handle.stat()) || !sameVersion(start, await lstat(file)) ||
        (external && !sameVersion(external.info, await lstat(external.file)))) fail("SOURCE_CHANGED", "Chunk source changed while rendering");
    return { version: 2, chunkX, chunkZ, minY, maxY, groundY: Math.max(minY, Math.min(maxY, volume.groundY)), assetsRevision: assets.revision,
      ...geometry, modifiedAt: Math.max(start.mtimeMs, external?.info.mtimeMs ?? 0) };
  } finally { await handle.close(); }
}
