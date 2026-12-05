import { cameraBasis, pixelsPerBlock, MAX_VISIBLE_CHUNKS, type ChunkHeightBounds, type View3D } from "./client-3d";

export const MEMORY_CAP_BYTES = 16 * 1024 * 1024;
export const MAX_COUNT = MAX_VISIBLE_CHUNKS;
type SelectorExports = {
  memory: WebAssembly.Memory;
  map_selector_abi(): number;
  map_selector_capacity(): number;
  map_selector_ptr(kind: number): number;
  map_selector_reset(count: number): number;
  map_selector_select(count: number): number;
};
type Indices = number | number[];

/** Pure synchronous ABI wrapper. Loading, integrity checks, and fallback belong to the worker. */
export class WasmSavedChunkSelector {
  private readonly exports: SelectorExports;
  private readonly buffer: ArrayBuffer;
  private readonly coordinates: Int32Array;
  private readonly heights: Float64Array;
  private readonly parameters: Float64Array;
  private readonly output: Float64Array;
  private count = 0;
  private indices = new Map<string, Indices>();

  constructor(instance: WebAssembly.Instance) {
    const value = instance.exports as unknown as SelectorExports;
    if (!(value.memory instanceof WebAssembly.Memory) ||
      !["map_selector_abi", "map_selector_capacity", "map_selector_ptr", "map_selector_reset", "map_selector_select"].every(key => typeof instance.exports[key] === "function") ||
      value.map_selector_abi() !== 1 || value.map_selector_capacity() !== MAX_COUNT) throw new Error("Invalid map selector ABI");
    const buffer = value.memory.buffer;
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > MEMORY_CAP_BYTES) throw new Error("Invalid map selector memory");
    const lengths = [MAX_COUNT * 8, MAX_COUNT * 16, 12 * 8, MAX_COUNT * 24];
    const offsets = lengths.map((length, kind) => {
      const pointer = value.map_selector_ptr(kind);
      if (!Number.isSafeInteger(pointer) || pointer < 0 || pointer % 8 || pointer + length > buffer.byteLength) throw new Error("Invalid map selector range");
      return pointer;
    });
    for (let i = 0; i < offsets.length; i++) for (let j = 0; j < i; j++) {
      if (offsets[i] < offsets[j] + lengths[j] && offsets[j] < offsets[i] + lengths[i]) throw new Error("Overlapping map selector ranges");
    }
    this.exports = value; this.buffer = buffer;
    this.coordinates = new Int32Array(buffer, offsets[0], MAX_COUNT * 2);
    this.heights = new Float64Array(buffer, offsets[1], MAX_COUNT * 2);
    this.parameters = new Float64Array(buffer, offsets[2], 12);
    this.output = new Float64Array(buffer, offsets[3], MAX_COUNT * 3);
  }

  private currentMemory() {
    if (this.exports.memory.buffer !== this.buffer || !this.buffer.byteLength) throw new Error("Map selector memory changed");
  }

  setChunks(chunks: readonly [number, number][], heights: ChunkHeightBounds = new Map()) {
    this.currentMemory();
    if (chunks.length > MAX_COUNT) throw new Error("Chunk manifest too large");
    const indices = new Map<string, Indices>();
    for (let i = 0; i < chunks.length; i++) {
      const [x, z] = chunks[i];
      if (!Number.isInteger(x) || !Number.isInteger(z) || Math.abs(x) > 1_875_000 || Math.abs(z) > 1_875_000) throw new Error("Invalid chunk coordinate");
      const key = `${x}:${z}`, previous = indices.get(key);
      if (previous === undefined) indices.set(key, i);
      else if (typeof previous === "number") indices.set(key, [previous, i]);
      else previous.push(i);
    }
    this.validateHeights(heights, indices);
    for (let i = 0; i < chunks.length; i++) { this.coordinates[i * 2] = chunks[i][0]; this.coordinates[i * 2 + 1] = chunks[i][1]; }
    if (this.exports.map_selector_reset(chunks.length) !== 1) throw new Error("Map selector rejected manifest");
    this.indices = indices; this.count = chunks.length;
    this.writeHeights(heights);
  }

  private validateHeights(updates: ChunkHeightBounds, indices = this.indices) {
    if (updates.size > indices.size) throw new Error("Too many chunk heights");
    for (const [key, pair] of updates) {
      if (!indices.has(key) || !pair || pair.length !== 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) ||
        Math.abs(pair[0]) > 4096 || Math.abs(pair[1]) > 4096 || pair[0] > pair[1]) throw new Error("Invalid chunk heights");
    }
  }

  private writeHeights(updates: ChunkHeightBounds) {
    for (const [key, [minY, maxY]] of updates) {
      const found = this.indices.get(key)!;
      if (typeof found === "number") { this.heights[found * 2] = minY; this.heights[found * 2 + 1] = maxY; }
      else for (const index of found) { this.heights[index * 2] = minY; this.heights[index * 2 + 1] = maxY; }
    }
  }

  updateHeights(updates: ChunkHeightBounds) {
    this.currentMemory(); this.validateHeights(updates); this.writeHeights(updates);
  }

  select(view: View3D, width: number, height: number): Float64Array {
    this.currentMemory();
    if (!view || ![view.x, view.y, view.z, view.zoom, view.yaw, view.pitch, width, height].every(Number.isFinite) ||
      width <= 0 || height <= 0 || (view.map !== "surface" && view.map !== "isometric")) throw new Error("Invalid selection view");
    const { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
    this.parameters.set([right[0], right[2], up[0], up[1], up[2], width / (2 * scale), height / (2 * scale),
      10 * (Math.abs(right[0]) + Math.abs(right[2])), 10 * (Math.abs(up[0]) + Math.abs(up[2])), view.x, view.y, view.z]);
    const count = this.exports.map_selector_select(this.count);
    if (!Number.isSafeInteger(count) || count < 0 || count > this.count) throw new Error("Map selector failed");
    // Never transfer the resident WebAssembly.Memory or expose it as mutable geometry.
    return this.output.slice(0, count * 3);
  }
}
