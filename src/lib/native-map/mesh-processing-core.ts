import { decodeChunkMesh, MAX_VISIBLE_CHUNKS, surfaceHeights, visibleSavedChunks, type ChunkMesh, type View3D } from "./client-3d";
import { decodeZonePage, type DecodedZonePage } from "./zone-mesh";
import { packQuadInstances } from "./quad-instances";

export type ProcessedMesh = { mesh: ChunkMesh; heights: Float32Array };
export interface SavedChunkSelector {
  setChunks(chunks: readonly [number, number][], heights?: ReadonlyMap<string, readonly [number, number]>): void;
  updateHeights(heights: ReadonlyMap<string, readonly [number, number]>): void;
  select(view: View3D, width: number, height: number): Float64Array;
}
export type MeshWorkerRequest =
  | { kind: "chunks"; coordinates: Int32Array; heights?: Float32Array }
  | { kind: "heights"; heights: Float32Array }
  | { kind: "decode"; id: number; buffer: ArrayBuffer }
  | { kind: "decode-zone"; id: number; buffer: ArrayBuffer; compact?: boolean }
  | { kind: "select"; id: number; view: View3D; width: number; height: number };
export type MeshWorkerResponse =
  | { kind: "decode"; id: number; result: ProcessedMesh }
  | { kind: "decode-zone"; id: number; result: DecodedZonePage }
  | { kind: "select"; id: number; coordinates: Float64Array; backend?: "wasm" | "javascript"; elapsedMs?: number; inputCount?: number }
  | { kind: "error"; id: number; message: string };

export function packSelectedChunks(chunks: readonly { x: number; z: number; distance: number }[]): Float64Array {
  const coordinates = new Float64Array(chunks.length * 3);
  for (let i = 0; i < chunks.length; i++) {
    coordinates[i * 3] = chunks[i].x;
    coordinates[i * 3 + 1] = chunks[i].z;
    coordinates[i * 3 + 2] = chunks[i].distance;
  }
  return coordinates;
}

/** Each worker retains one manifest; camera requests never clone the whole list. */
export class MeshProcessingCore {
  private chunks: [number, number][] = [];
  private allowed = new Set<string>();
  private heights = new Map<string, readonly [number, number]>();
  private selector: SavedChunkSelector | null = null;

  /** Loading the optional accelerator never delays or reorders worker messages. */
  setSelector(selector: SavedChunkSelector): boolean {
    try {
      selector.setChunks(this.chunks, this.heights);
      this.selector = selector;
      return true;
    } catch { this.selector = null; return false; }
  }

  handle(input: MeshWorkerRequest): MeshWorkerResponse | null {
    const request = input as MeshWorkerRequest | null;
    try {
      if (!request || typeof request !== "object") throw new Error("Invalid worker request");
      if (request.kind === "chunks") {
        this.chunks = []; this.allowed = new Set(); this.heights = new Map();
        if (!(request.coordinates instanceof Int32Array) || request.coordinates.length % 2 || request.coordinates.length > MAX_VISIBLE_CHUNKS * 2) {
          this.chunks = [];
          throw new Error("Invalid chunk manifest");
        }
        const chunks: [number, number][] = [];
        for (let i = 0; i < request.coordinates.length; i += 2) {
          const x = request.coordinates[i], z = request.coordinates[i + 1];
          if (Math.abs(x) > 1_875_000 || Math.abs(z) > 1_875_000) {
            this.chunks = [];
            throw new Error("Invalid chunk coordinate");
          }
          chunks.push([x, z]);
        }
        const allowed = new Set(chunks.map(([x, z]) => `${x}:${z}`));
        const heights = request.heights === undefined ? new Map<string, readonly [number, number]>() : unpackHeights(request.heights, allowed);
        this.chunks = chunks;
        this.allowed = allowed;
        this.heights = heights;
        if (this.selector) this.setSelector(this.selector);
        return null;
      }
      if (request.kind === "heights") {
        const updates = unpackHeights(request.heights, this.allowed);
        for (const [key, bounds] of updates) this.heights.set(key, bounds);
        try { this.selector?.updateHeights(updates); } catch { this.selector = null; }
        return null;
      }
      if (!Number.isSafeInteger(request.id) || request.id < 1) throw new Error("Invalid worker request");
      if (request.kind === "decode") {
        if (!(request.buffer instanceof ArrayBuffer)) throw new Error("Invalid mesh buffer");
        const mesh = decodeChunkMesh(request.buffer);
        const quads = packQuadInstances(mesh);
        if (quads) mesh.quads = quads;
        return { kind: "decode", id: request.id, result: { mesh, heights: surfaceHeights(mesh) } };
      }
      if (request.kind === "decode-zone") {
        if (!(request.buffer instanceof ArrayBuffer) || request.compact !== undefined && typeof request.compact !== "boolean") throw new Error("Invalid zone buffer");
        // Heights are prepared server-side and copied into small owned arrays by the decoder.
        const page = decodeZonePage(request.buffer, { compact: request.compact !== false });
        return { kind: "decode-zone", id: request.id, result: page };
      }
      if (request.kind !== "select") throw new Error("Unknown worker request");
      validateSelectionView(request.view, request.width, request.height);
      const started = performance.now();
      let coordinates: Float64Array | undefined;
      if (this.selector) {
        try { coordinates = this.selector.select(request.view, request.width, request.height); }
        catch { this.selector = null; }
      }
      coordinates ??= packSelectedChunks(visibleSavedChunks(request.view, request.width, request.height, this.chunks, this.heights));
      return { kind: "select", id: request.id, coordinates, backend: this.selector ? "wasm" : "javascript",
        elapsedMs: performance.now() - started, inputCount: this.chunks.length };
    } catch (error) {
      // A rejected replacement manifest must never leave an old world's WASM data usable.
      if (request?.kind === "chunks") this.selector = null;
      return { kind: "error", id: request && typeof request === "object" && "id" in request && Number.isSafeInteger(request.id) ? request.id : 0, message: error instanceof Error ? error.message.slice(0, 200) : "Mesh processing failed" };
    }
  }
}

function unpackHeights(data: Float32Array, allowed: ReadonlySet<string>): Map<string, readonly [number, number]> {
  if (!(data instanceof Float32Array) || data.length % 4 || data.length > allowed.size * 4) throw new Error("Invalid chunk heights");
  const heights = new Map<string, readonly [number, number]>();
  for (let i = 0; i < data.length; i += 4) {
    const [x, z, minY, maxY] = data.subarray(i, i + 4), key = `${x}:${z}`;
    if (![x, z].every(Number.isInteger) || ![minY, maxY].every(n => Number.isFinite(n) && Math.abs(n) <= 4096) || minY > maxY || !allowed.has(key) || heights.has(key)) throw new Error("Invalid chunk height entry");
    heights.set(key, [minY, maxY]);
  }
  return heights;
}

export function validateSelectionView(view: View3D, width: number, height: number) {
  if (!view || ![view.x, view.y, view.z, view.zoom, view.yaw, view.pitch, width, height].every(Number.isFinite) ||
    width <= 0 || height <= 0 || (view.map !== "surface" && view.map !== "isometric")) throw new Error("Invalid selection view");
}

export function responseTransfers(response: MeshWorkerResponse): ArrayBuffer[] {
  if (response.kind === "select") return [response.coordinates.buffer as ArrayBuffer];
  if (response.kind === "error") return [];
  if (response.kind === "decode-zone") {
    const page = response.result;
    return [...new Set([page.vertices.buffer, page.indices.buffer, page.slots.buffer, ...(page.quads ? [page.quads.data.buffer] : []), ...page.members.map(member => member.heights.buffer)])] as ArrayBuffer[];
  }
  return [...new Set([response.result.mesh.vertices.buffer, response.result.mesh.indices.buffer, ...(response.result.mesh.quads ? [response.result.mesh.quads.data.buffer] : []), response.result.heights.buffer])] as ArrayBuffer[];
}
