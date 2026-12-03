import { open, stat, lstat } from "node:fs/promises";
import path from "node:path";
import { gunzip, inflate } from "node:zlib";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { blockColor } from "./colors";
import { encodeRegionTerrain, TERRAIN_GRID_SIZE, TERRAIN_STEP } from "./terrain-data";
import { MAX_NBT_BYTES, NbtParseError, isNbtCompound, isNbtLongArray, parseNbt, type NbtCompound, type NbtValue } from "./nbt";

export type NativeMapErrorCode = "OVERLOADED" | "INVALID_REGION" | "UNSUPPORTED_COMPRESSION" | "INVALID_CHUNK" | "SOURCE_CHANGED";
export class NativeMapRenderError extends Error {
  constructor(public readonly code: NativeMapErrorCode, message: string) { super(message); this.name = "NativeMapRenderError"; }
}

type Tile = { png: Buffer; modifiedAt: number; groundY: number };
type CachedTile = Tile & { size: number };
type QueueItem = { run: () => Promise<Tile>; resolve: (tile: Tile) => void; reject: (error: unknown) => void };
type RenderState = { active: boolean; queue: QueueItem[]; inflight: Map<string, Promise<Tile>>; cache: Map<string, CachedTile>; bytes: number };
const processState = globalThis as typeof globalThis & { __bcNativeMapRendererV1?: RenderState };
const state: RenderState = processState.__bcNativeMapRendererV1 ??= { active: false, queue: [], inflight: new Map(), cache: new Map(), bytes: 0 };
const TILE_SIZE = 512;
const MAX_COMPRESSED_CHUNK = 16 * 1024 * 1024;
const MAX_REGION_BYTES = 512 * 1024 * 1024;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const RENDER_VERSION = "surface-1";

function key(file: string, modifiedAt: number, size: number) { return `${RENDER_VERSION}\0${file}\0${modifiedAt}\0${size}`; }
function pump() {
  if (state.active) return;
  const item = state.queue.shift();
  if (!item) return;
  state.active = true;
  void item.run().then(item.resolve, item.reject).finally(() => { state.active = false; pump(); });
}
function enqueue(run: () => Promise<Tile>): Promise<Tile> {
  if (state.queue.length >= 64) return Promise.reject(new NativeMapRenderError("OVERLOADED", "The map render queue is full"));
  return new Promise((resolve, reject) => { state.queue.push({ run, resolve, reject }); pump(); });
}
function remember(cacheKey: string, tile: CachedTile) {
  const existing = state.cache.get(cacheKey);
  if (existing) state.bytes -= existing.png.length;
  state.cache.delete(cacheKey);
  state.cache.set(cacheKey, tile);
  state.bytes += tile.png.length;
  while (state.bytes > MAX_CACHE_BYTES || state.cache.size > 256) {
    const oldest = state.cache.keys().next().value;
    if (oldest === undefined) break;
    state.bytes -= state.cache.get(oldest)!.png.length;
    state.cache.delete(oldest);
  }
}

function regionLocation(regionFile: string) {
  const file = path.resolve(regionFile);
  const match = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(path.basename(file));
  if (!match || !match.slice(1).every(value => Number.isSafeInteger(Number(value)) && Math.abs(Number(value)) <= 60_000)) {
    throw new NativeMapRenderError("INVALID_REGION", "Invalid region filename");
  }
  return { file, regionX: Number(match[1]), regionZ: Number(match[2]) };
}

/** Entire 512-block region; X increases right, Z increases down. Disk contents are never modified. */
export async function renderRegionTile(regionFile: string, options: { cache?: boolean } = {}): Promise<Tile> {
  const { file, regionX, regionZ } = regionLocation(regionFile);
  const info = await stat(file); // ENOENT is intentionally preserved for the tile API.
  if (!info.isFile() || info.size < 8192 || info.size > MAX_REGION_BYTES) throw new NativeMapRenderError("INVALID_REGION", "Invalid region file size");
  // The durable overview worker checks MCA + external MCC revisions itself. Its fresh render
  // must not reuse this older in-process cache, whose key intentionally covers only the MCA.
  if (options.cache === false) return enqueue(() => render(file, regionX, regionZ, false));
  const cacheKey = key(file, info.mtimeMs, info.size);
  const cached = state.cache.get(cacheKey);
  if (cached) {
    state.cache.delete(cacheKey);
    state.cache.set(cacheKey, cached);
    return { png: cached.png, modifiedAt: cached.modifiedAt, groundY: cached.groundY };
  }
  const existing = state.inflight.get(cacheKey);
  if (existing) return existing;
  const job = enqueue(() => render(file, regionX, regionZ))
    .finally(() => { state.inflight.delete(cacheKey); });
  state.inflight.set(cacheKey, job);
  return job;
}

async function unpack(bytes: Buffer, compression: number): Promise<Buffer> {
  if (compression === 3) {
    if (bytes.length > MAX_NBT_BYTES) throw new NativeMapRenderError("INVALID_CHUNK", "Chunk exceeds the byte limit");
    return bytes;
  }
  if (compression !== 1 && compression !== 2) throw new NativeMapRenderError("UNSUPPORTED_COMPRESSION", "Unsupported chunk compression");
  return new Promise((resolve, reject) => {
    const decompress = compression === 1 ? gunzip : inflate;
    decompress(bytes, { maxOutputLength: MAX_NBT_BYTES }, (error, result) => {
      if (error) reject(new NativeMapRenderError("INVALID_CHUNK", "Chunk decompression failed"));
      else resolve(result);
    });
  });
}

/** Minecraft's modern padded-long palette layout; values never straddle a 64-bit word. */
export function packedPaletteIndex(bytes: Buffer, bits: number, index: number): number {
  if (!Number.isInteger(bits) || bits < 4 || bits > 12 || !Number.isInteger(index) || index < 0 || index >= 4096) {
    throw new NativeMapRenderError("INVALID_CHUNK", "Invalid packed block index");
  }
  const perLong = Math.floor(64 / bits);
  const word = Math.floor(index / perLong) * 8;
  if (word + 8 > bytes.length) throw new NativeMapRenderError("INVALID_CHUNK", "Truncated packed block states");
  const shift = (index % perLong) * bits;
  const mask = (1 << bits) - 1;
  if (shift >= 32) return (bytes.readUInt32BE(word) >>> (shift - 32)) & mask;
  const low = bytes.readUInt32BE(word + 4) >>> shift;
  return (shift + bits <= 32 ? low : low | (bytes.readUInt32BE(word) << (32 - shift))) & mask;
}

function surface(root: NbtCompound, slot: number, rgba: Buffer, heights: Int16Array) {
  const chunk = isNbtCompound(root.Level) ? root.Level : root;
  const sections = chunk.sections ?? chunk.Sections;
  if (!Array.isArray(sections)) return;
  if (sections.length > 512) throw new NativeMapRenderError("INVALID_CHUNK", "Too many chunk sections");
  const ordered = sections.filter(isNbtCompound).sort((a, b) => Number(b.Y) - Number(a.Y));
  const remaining = new Uint8Array(256).fill(1);
  let missing = 256;
  const baseX = (slot & 31) * 16;
  const baseZ = (slot >>> 5) * 16;
  for (const section of ordered) {
    if (!missing) break;
    if (typeof section.Y !== "number" || !Number.isInteger(section.Y) || section.Y < -128 || section.Y > 127) continue;
    const states = isNbtCompound(section.block_states) ? section.block_states : null;
    if (!states) continue; // Light-only boundary sections have no block palette.
    const palette = states.palette;
    if (!Array.isArray(palette) || !palette.length || palette.length > 4096) throw new NativeMapRenderError("INVALID_CHUNK", "Invalid block palette");
    const colors = palette.map((block: NbtValue) => {
      // 26.x uses strings for simple states and {id, properties} for non-default states.
      // Heterogeneous NBT lists wrap a string in a compound with an empty-name entry.
      const name = typeof block === "string" ? block : isNbtCompound(block) ? block.Name ?? block.id ?? block[""] : undefined;
      if (typeof name !== "string") throw new NativeMapRenderError("INVALID_CHUNK", "Invalid palette block name");
      return blockColor(name);
    });
    if (colors.every(color => color === null)) continue;
    const bits = Math.max(4, Math.ceil(Math.log2(palette.length)));
    const packed = isNbtLongArray(states.data) ? states.data.bytes : null;
    if (palette.length > 1 && (!packed || packed.length < Math.ceil(4096 / Math.floor(64 / bits)) * 8)) {
      throw new NativeMapRenderError("INVALID_CHUNK", "Missing block state data");
    }
    for (let column = 0; column < 256; column++) {
      if (!remaining[column]) continue;
      for (let y = 15; y >= 0; y--) {
        const index = palette.length === 1 ? 0 : packedPaletteIndex(packed!, bits, (y << 8) | column);
        if (index >= colors.length) throw new NativeMapRenderError("INVALID_CHUNK", "Palette index is out of range");
        const color = colors[index];
        if (color === null) continue;
        const pixel = (baseZ + (column >>> 4)) * TILE_SIZE + baseX + (column & 15);
        const offset = pixel * 4;
        rgba[offset] = (color >>> 16) & 255;
        rgba[offset + 1] = (color >>> 8) & 255;
        rgba[offset + 2] = color & 255;
        rgba[offset + 3] = 255;
        heights[pixel] = section.Y * 16 + y;
        remaining[column] = 0;
        missing--;
        break;
      }
    }
  }
}

async function readRegionSurface(file: string, regionX: number, regionZ: number) {
  const handle = await open(file, "r");
  try {
    const startInfo = await handle.stat();
    if (startInfo.size < 8192 || startInfo.size > MAX_REGION_BYTES) throw new NativeMapRenderError("INVALID_REGION", "Invalid region file size");
    const header = Buffer.alloc(8192);
    if ((await handle.read(header, 0, 8192, 0)).bytesRead !== 8192) throw new NativeMapRenderError("INVALID_REGION", "Truncated region header");
    const rgba = Buffer.alloc(TILE_SIZE * TILE_SIZE * 4);
    const heights = new Int16Array(TILE_SIZE * TILE_SIZE);
    const prefix = Buffer.alloc(5);
    for (let slot = 0; slot < 1024; slot++) {
      if (slot % 8 === 0) await yieldTurn();
      const sector = header.readUIntBE(slot * 4, 3);
      const sectors = header[slot * 4 + 3];
      if (sector === 0 && sectors === 0) continue;
      const position = sector * 4096;
      if (sector < 2 || sectors === 0 || position + 5 > startInfo.size) throw new NativeMapRenderError("INVALID_REGION", "Invalid region chunk offset");
      if ((await handle.read(prefix, 0, 5, position)).bytesRead !== 5) throw new NativeMapRenderError("INVALID_CHUNK", "Missing chunk header");
      const length = prefix.readUInt32BE(0);
      const compression = prefix[4];
      let bytes: Buffer;
      if (compression & 128) {
        if (length !== 1) throw new NativeMapRenderError("INVALID_CHUNK", "Invalid external chunk marker");
        const external = path.join(path.dirname(file), `c.${regionX * 32 + (slot & 31)}.${regionZ * 32 + (slot >>> 5)}.mcc`);
        const externalInfo = await lstat(external);
        if (!externalInfo.isFile() || externalInfo.isSymbolicLink() || externalInfo.size > MAX_COMPRESSED_CHUNK) {
          throw new NativeMapRenderError("INVALID_CHUNK", "Invalid external chunk file");
        }
        const externalHandle = await open(external, "r");
        try {
          bytes = Buffer.alloc(externalInfo.size);
          if ((await externalHandle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) throw new NativeMapRenderError("INVALID_CHUNK", "Truncated external chunk");
        } finally { await externalHandle.close(); }
      } else {
        if (length <= 1 || length - 1 > MAX_COMPRESSED_CHUNK || length + 4 > sectors * 4096 || position + 4 + length > startInfo.size) {
          throw new NativeMapRenderError("INVALID_CHUNK", "Invalid chunk length");
        }
        bytes = Buffer.alloc(length - 1);
        if ((await handle.read(bytes, 0, bytes.length, position + 5)).bytesRead !== bytes.length) throw new NativeMapRenderError("INVALID_CHUNK", "Truncated chunk body");
      }
      try {
        surface(parseNbt(await unpack(bytes, compression & 127)), slot, rgba, heights);
      } catch (error) {
        if (error instanceof NbtParseError) throw new NativeMapRenderError("INVALID_CHUNK", error.message);
        throw error;
      }
    }
    // Median top surface height is shared by the PNG and the distant 3D terrain.
    const histogram = new Uint32Array(4097); let solidColumns = 0;
    for (let pixel = 0; pixel < heights.length; pixel++) {
      if (!rgba[pixel * 4 + 3]) continue;
      histogram[heights[pixel] + 2048]++; solidColumns++;
    }
    let groundY = 64, seen = 0;
    if (solidColumns) for (let index = 0; index < histogram.length; index++) {
      seen += histogram[index];
      if (seen >= Math.ceil(solidColumns / 2)) { groundY = index - 2048 + 1; break; }
    }
    const endInfo = await handle.stat();
    const finalInfo = await lstat(file);
    for (const info of [endInfo, finalInfo]) if (info.mtimeMs !== startInfo.mtimeMs || info.ctimeMs !== startInfo.ctimeMs || info.size !== startInfo.size || info.ino !== startInfo.ino || info.dev !== startInfo.dev) {
      throw new NativeMapRenderError("SOURCE_CHANGED", "Region changed while reading");
    }
    return { rgba, heights, groundY, modifiedAt: startInfo.mtimeMs, size: startInfo.size };
  } finally { await handle.close(); }
}

async function render(file: string, regionX: number, regionZ: number, cache = true): Promise<Tile> {
  const { rgba, heights, groundY, modifiedAt, size } = await readRegionSurface(file, regionX, regionZ);
  // PNG shading is deliberately separate: 3D lighting uses the unshaded surface colours.
  for (let pixel = 0; pixel < heights.length; pixel++) {
    if (!rgba[pixel * 4 + 3]) continue;
    const height = heights[pixel];
    const north = pixel >= TILE_SIZE && rgba[(pixel - TILE_SIZE) * 4 + 3] ? heights[pixel - TILE_SIZE] : height;
    const west = pixel % TILE_SIZE && rgba[(pixel - 1) * 4 + 3] ? heights[pixel - 1] : height;
    const shade = Math.max(0.72, Math.min(1.17, 0.98 + (height - north) * 0.025 + (height - west) * 0.018));
    for (let channel = 0; channel < 3; channel++) rgba[pixel * 4 + channel] = Math.min(255, Math.round(rgba[pixel * 4 + channel] * shade));
  }
  const { default: sharp } = await import("sharp");
  const png = await sharp(rgba, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
  const tile = { png, modifiedAt, groundY }, info = await stat(file);
  if (cache && info.mtimeMs === modifiedAt && info.size === size) remember(key(file, modifiedAt, size), { ...tile, size });
  return tile;
}

/** A worker-owned, uncached surface extraction. The persistent store checks MCA and MCC revisions. */
export async function renderRegionTerrain(regionFile: string): Promise<{ bytes: Buffer; modifiedAt: number; groundY: number }> {
  const { file, regionX, regionZ } = regionLocation(regionFile);
  const surface = await readRegionSurface(file, regionX, regionZ);
  const count = TERRAIN_GRID_SIZE * TERRAIN_GRID_SIZE, heights = new Int16Array(count), colors = new Uint8Array(count * 4);
  for (let z = 0; z < TERRAIN_GRID_SIZE; z++) {
    if (z % 16 === 0) await yieldTurn();
    for (let x = 0; x < TERRAIN_GRID_SIZE; x++) {
      let selected = -1;
      for (let dz = 0; dz < TERRAIN_STEP; dz++) for (let dx = 0; dx < TERRAIN_STEP; dx++) {
        const pixel = (z * TERRAIN_STEP + dz) * TILE_SIZE + x * TERRAIN_STEP + dx;
        if (surface.rgba[pixel * 4 + 3] && (selected < 0 || surface.heights[pixel] > surface.heights[selected])) selected = pixel;
      }
      if (selected < 0) continue;
      const cell = z * TERRAIN_GRID_SIZE + x;
      heights[cell] = surface.heights[selected] + 1;
      for (let channel = 0; channel < 4; channel++) colors[cell * 4 + channel] = surface.rgba[selected * 4 + channel];
    }
  }
  return { bytes: Buffer.from(encodeRegionTerrain({ regionX, regionZ, gridSize: TERRAIN_GRID_SIZE, step: TERRAIN_STEP,
    groundY: surface.groundY, modifiedAt: surface.modifiedAt, heights, colors })), modifiedAt: surface.modifiedAt, groundY: surface.groundY };
}
