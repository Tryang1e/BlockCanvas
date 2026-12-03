import { chunkHeightBounds, decodeChunkMesh, MAX_VISIBLE_CHUNKS, surfaceHeights, visibleSavedChunks, type ChunkMetadata, type View3D } from "./client-3d";
import { packSelectedChunks, validateSelectionView, type MeshWorkerRequest, type MeshWorkerResponse, type ProcessedMesh } from "./mesh-processing-core";
import { decodeZonePage, type DecodedZonePage } from "./zone-mesh";

type Pending<T> = { id: number; resolve: (value: T) => void; reject: (reason: Error) => void; timer?: ReturnType<typeof setTimeout> };
type Selection = Pending<Float64Array> & { generation: number; view: View3D; width: number; height: number };
type DecodeTask = (Pending<ProcessedMesh> & { kind: "decode" }) | (Pending<DecodedZonePage> & { kind: "decode-zone" });
const aborted = () => new DOMException("Map processing superseded", "AbortError");
const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function packHeightHints(metadata: readonly ChunkMetadata[], allowed: ReadonlySet<string>) {
  if (metadata.length > allowed.size) throw new Error("Too many chunk heights");
  const included = new Set<string>(), data = new Float32Array(metadata.length * 4);
  for (let i = 0; i < metadata.length; i++) {
    const [x, z, minY, maxY] = metadata[i], key = `${x}:${z}`;
    if (![x, z].every(Number.isInteger) || ![minY, maxY].every(n => Number.isFinite(n) && Math.abs(n) <= 4096) || minY > maxY || !allowed.has(key) || included.has(key)) throw new Error("Invalid chunk heights");
    included.add(key); data.set([x, z, minY, maxY], i * 4);
  }
  return data;
}

/** Geometry validation and coverage sorting stay off the animation thread. */
export class MapMeshProcessor {
  private worker: Worker | null = null;
  private disposed = false;
  private nextId = 0;
  private generation = 0;
  private chunks: readonly [number, number][] = [];
  private allowed = new Set<string>();
  private heights = new Map<string, readonly [number, number]>();
  private decodes = new Map<number, DecodeTask>();
  private selection: Selection | null = null;
  private queuedSelection: Selection | null = null;
  private selectionStats = { backend: "javascript", elapsedMs: 0, inputCount: 0 };

  stats() { return { ...this.selectionStats, worker: !!this.worker }; }

  constructor() {
    try {
      this.worker = new Worker(new URL("./mesh-worker.ts", import.meta.url), { type: "module", name: "map-mesh" });
      this.worker.onmessage = (event: MessageEvent<MeshWorkerResponse>) => this.receive(event.data);
      this.worker.onerror = (event) => { event.preventDefault(); this.failWorker(new Error("Map worker failed")); };
      this.worker.onmessageerror = () => this.failWorker(new Error("Map worker response unavailable"));
    } catch { /* Browsers that disallow workers use the bounded asynchronous fallback. */ }
  }

  setChunks(chunks: readonly [number, number][], metadata: readonly ChunkMetadata[] = []) {
    if (this.disposed) return;
    if (chunks.length > MAX_VISIBLE_CHUNKS) throw new Error("Chunk manifest too large");
    const packed = new Int32Array(chunks.length * 2);
    for (let i = 0; i < chunks.length; i++) {
      const [x, z] = chunks[i];
      if (!Number.isInteger(x) || !Number.isInteger(z) || Math.abs(x) > 1_875_000 || Math.abs(z) > 1_875_000) throw new Error("Invalid chunk coordinate");
      packed[i * 2] = x; packed[i * 2 + 1] = z;
    }
    const allowed = new Set(chunks.map(([x, z]) => `${x}:${z}`));
    const heightData = packHeightHints(metadata, allowed);
    this.generation++;
    this.chunks = chunks;
    this.allowed = allowed;
    this.heights = new Map(chunkHeightBounds(metadata));
    this.selection?.reject(aborted());
    this.queuedSelection?.reject(aborted()); this.queuedSelection = null;
    if (this.worker) this.post({ kind: "chunks", coordinates: packed, heights: heightData }, [packed.buffer, heightData.buffer]);
  }

  /**
   * Narrow current coverage as authorized meshes arrive, without retransferring the manifest.
   * The caller validates scope/revision freshness; setChunks clears all hints at a new boundary.
   * Invalid input is rejected atomically, and no-op updates do not cancel useful selection work.
   */
  updateHeights(metadata: readonly ChunkMetadata[]): boolean {
    if (this.disposed || metadata.length === 0) return false;
    const data = packHeightHints(metadata, this.allowed);
    const changed = metadata.some(([x, z, minY, maxY]) => {
      const previous = this.heights.get(`${x}:${z}`);
      return !previous || previous[0] !== minY || previous[1] !== maxY;
    });
    if (!changed) return false;
    for (const [x, z, minY, maxY] of metadata) this.heights.set(`${x}:${z}`, [minY, maxY]);
    this.generation++;
    this.selection?.reject(aborted());
    this.queuedSelection?.reject(aborted()); this.queuedSelection = null;
    if (this.worker) this.post({ kind: "heights", heights: data }, [data.buffer]);
    return true;
  }

  /** Transfers ownership of buffer; persist it before calling this method. */
  decode(buffer: ArrayBuffer): Promise<ProcessedMesh> {
    if (this.disposed) return Promise.reject(aborted());
    if (this.decodes.size >= 2) return Promise.reject(new Error("Map decoder busy"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const task = { id, resolve, reject, kind: "decode" as const } as Pending<ProcessedMesh> & { kind: "decode" };
      this.decodes.set(id, task);
      if (this.worker) {
        task.timer = setTimeout(() => this.failWorker(new Error("Map worker timed out")), 30_000);
        this.post({ kind: "decode", id, buffer }, [buffer]);
      } else void this.decodeFallback(buffer, task);
    });
  }

  /** One merged page decode, sharing the existing two-job limit with legacy chunk decoding. */
  decodeZone(buffer: ArrayBuffer, compact = true): Promise<DecodedZonePage> {
    if (this.disposed) return Promise.reject(aborted());
    if (this.decodes.size >= 2) return Promise.reject(new Error("Map decoder busy"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const task = { id, resolve, reject, kind: "decode-zone" as const } as Pending<DecodedZonePage> & { kind: "decode-zone" };
      this.decodes.set(id, task);
      if (this.worker) {
        task.timer = setTimeout(() => this.failWorker(new Error("Map worker timed out")), 30_000);
        this.post({ kind: "decode-zone", id, buffer, compact }, [buffer]);
      } else void this.decodeZoneFallback(buffer, task, compact);
    });
  }

  /** Triples [chunkX, chunkZ, distance] sorted nearest first; only the latest queued view survives. */
  select(view: View3D, width: number, height: number): Promise<Float64Array> {
    if (this.disposed) return Promise.reject(aborted());
    try { validateSelectionView(view, width, height); } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const task: Selection = { id: ++this.nextId, generation: this.generation, view: { ...view }, width, height, resolve, reject };
      if (this.selection) {
        this.queuedSelection?.reject(aborted());
        this.queuedSelection = task;
      } else this.startSelection(task);
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.failWorker(aborted());
    this.chunks = [];
    this.allowed.clear();
    this.heights = new Map();
  }

  private post(request: MeshWorkerRequest, transfer: ArrayBuffer[]) {
    try { this.worker?.postMessage(request, transfer); }
    catch { this.failWorker(new Error("Map worker request unavailable")); }
  }

  private startSelection(task: Selection) {
    this.selection = task;
    if (this.worker) {
      task.timer = setTimeout(() => this.failWorker(new Error("Map worker timed out")), 30_000);
      this.post({ kind: "select", id: task.id, view: task.view, width: task.width, height: task.height }, []);
    } else void this.selectFallback(task);
  }

  private finishSelection(task: Selection, coordinates?: Float64Array, error?: Error) {
    if (this.selection !== task) return;
    clearTimeout(task.timer);
    this.selection = null;
    if (error) task.reject(error);
    else if (task.generation !== this.generation || this.disposed) task.reject(aborted());
    else task.resolve(coordinates!);
    const next = this.queuedSelection; this.queuedSelection = null;
    if (next && !this.disposed) this.startSelection(next);
  }

  private receive(response: MeshWorkerResponse) {
    if (!response || !Number.isSafeInteger(response.id)) { this.failWorker(new Error("Invalid map worker response")); return; }
    const task = this.decodes.get(response.id);
    if (task) {
      clearTimeout(task.timer); this.decodes.delete(task.id);
      if (task.kind === "decode" && response.kind === "decode") task.resolve(response.result);
      else if (task.kind === "decode-zone" && response.kind === "decode-zone") task.resolve(response.result);
      else task.reject(new Error(response.kind === "error" ? response.message : "Invalid decode response"));
    } else if (this.selection?.id === response.id) {
      if (response.kind === "select" && (response.backend === "wasm" || response.backend === "javascript") &&
        Number.isFinite(response.elapsedMs) && response.elapsedMs! >= 0 && Number.isSafeInteger(response.inputCount) &&
        response.inputCount! >= 0 && response.inputCount! <= MAX_VISIBLE_CHUNKS) {
        this.selectionStats = { backend: response.backend, elapsedMs: response.elapsedMs!, inputCount: response.inputCount! };
      }
      this.finishSelection(this.selection, response.kind === "select" ? response.coordinates : undefined,
        response.kind === "select" ? undefined : new Error(response.kind === "error" ? response.message : "Invalid selection response"));
    } else if (response.kind === "error" && response.id === 0) this.failWorker(new Error(response.message));
  }

  private failWorker(error: Error) {
    this.worker?.terminate(); this.worker = null;
    this.selectionStats = { backend: "javascript", elapsedMs: 0, inputCount: this.chunks.length };
    for (const task of this.decodes.values()) { clearTimeout(task.timer); task.reject(error); }
    this.decodes.clear();
    if (this.selection) { clearTimeout(this.selection.timer); this.selection.reject(error); this.selection = null; }
    this.queuedSelection?.reject(error); this.queuedSelection = null;
  }

  private async decodeFallback(buffer: ArrayBuffer, task: Pending<ProcessedMesh>) {
    try {
      await yieldTask();
      if (this.disposed || !this.decodes.has(task.id)) return;
      const mesh = decodeChunkMesh(buffer);
      await yieldTask();
      if (this.disposed || !this.decodes.has(task.id)) return;
      task.resolve({ mesh, heights: surfaceHeights(mesh) });
    } catch (error) { task.reject(error instanceof Error ? error : new Error("Mesh processing failed")); }
    finally { this.decodes.delete(task.id); }
  }

  private async decodeZoneFallback(buffer: ArrayBuffer, task: Pending<DecodedZonePage>, compact: boolean) {
    try {
      await yieldTask();
      if (this.disposed || !this.decodes.has(task.id)) return;
      const page = decodeZonePage(buffer, { compact });
      await yieldTask();
      if (this.disposed || !this.decodes.has(task.id)) return;
      task.resolve(page);
    } catch (error) { task.reject(error instanceof Error ? error : new Error("Zone processing failed")); }
    finally { this.decodes.delete(task.id); }
  }

  private async selectFallback(task: Selection) {
    try {
      // Sort small runs, then merge while yielding. The fallback never sorts 131k entries in one task.
      const chunks = this.chunks, heights = this.heights, runs: { x: number; z: number; distance: number }[][] = [];
      for (let i = 0; i < chunks.length; i += 2048) {
        await yieldTask();
        if (this.selection !== task || task.generation !== this.generation || this.disposed) { this.finishSelection(task, undefined, aborted()); return; }
        runs.push(visibleSavedChunks(task.view, task.width, task.height, chunks.slice(i, i + 2048), heights));
      }
      while (runs.length > 1) {
        const merged: typeof runs = [];
        for (let run = 0; run < runs.length; run += 2) {
          if (!runs[run + 1]) { merged.push(runs[run]); continue; }
          const a = runs[run], b = runs[run + 1], output: typeof a = [];
          let i = 0, j = 0;
          while (i < a.length || j < b.length) {
            output.push(j === b.length || (i < a.length && a[i].distance <= b[j].distance) ? a[i++] : b[j++]);
            if (output.length % 4096 === 0) {
              await yieldTask();
              if (this.selection !== task || task.generation !== this.generation || this.disposed) { this.finishSelection(task, undefined, aborted()); return; }
            }
          }
          merged.push(output);
        }
        runs.splice(0, runs.length, ...merged);
      }
      this.finishSelection(task, packSelectedChunks(runs[0] || []));
    } catch (error) { this.finishSelection(task, undefined, error instanceof Error ? error : new Error("Map selection failed")); }
  }
}
