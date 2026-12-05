import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Worker } from "node:worker_threads";
import type { NativeChunkMesh } from "./mesh";
import { encodeChunkMesh } from "./mesh-binary";
import { chunkRevision, validateMapSource } from "./revision";
import { getBlockAssets } from "./block-assets";
import { createNativeMapWorker } from "./worker-runtime";
import { MeshEncodingLane, type MeshEncoding } from "./mesh-encoding";
import { currentSourceIdentity, validSourceStamp, type MapSourceStamp } from "./source-stamp";
import { geometryRevision } from "./zone-mesh-encoder";
import { awaitMapTask as waitFor, throwIfMapAborted } from "./request-abort";
import { PreparationScheduler } from "./preparation-scheduler";

const ENGINE = "models-2";
const ID = /^[a-f0-9]{64}$/;
// Each revision check may read a 16 MiB external chunk in the web process.
const MAX_SOURCE_CHECKS = 4;
const METADATA_CHECKS_PER_SECOND = 64;
const METADATA_CHECKS_PER_REQUEST = 32;
const METADATA_CHECK_BYTES = 256 * 1024;
const RESTORE_BATCH_SIZE = 64;
const RESTORE_LOAD_CONCURRENCY = 2;
const RESTORE_MIN_GAP_MS = 100;
type RecordEntry = {
  version: 1; id: string; regionFile: string; chunkX: number; chunkZ: number;
  revision: string; assetsRevision: string; modifiedAt: number; updatedAt: number; lastAccess: number;
  bytes: number; state: "ready" | "queued" | "error"; retryAt?: number; error?: string;
  primary?: "br"; br?: EncodedEntry; gzip?: EncodedEntry;
  minY?: number; maxY?: number; sourceStamp?: MapSourceStamp; heightProof?: string;
  geometryRevision?: string;
  background?: boolean;
  viewerPrepared?: boolean;
};
type EncodedEntry = { bytes: number; hash: string };
type Render = (entry: Pick<RecordEntry, "id" | "regionFile" | "chunkX" | "chunkZ">) => Promise<NativeChunkMesh>;
type RenderedBody = { bytes: Buffer; assetsRevision?: string };
export type StoredMesh = { status: "ready"; bytes: Buffer; rawBytes: number; encoding: MeshEncoding; modifiedAt: number; revision: string; assetsRevision: string }
  | { status: "not-modified"; revision: string; assetsRevision: string }
  | { status: "queued" | "busy" | "missing" | "error" };
export type MeshRequestOptions = { ifNoneMatch?: string | null; encoding?: MeshEncoding };
export type MeshMetadata = { assetsRevision: string; metadata: [number, number, number, number, string][] };
export type PreparedMesh = { status: "ready" | "queued" | "busy" | "capacity" | "missing" | "error" };
export type PreparedMapArtifact = {
  id: string; regionFile: string; chunkX: number; chunkZ: number; revision: string; assetsRevision: string;
  geometryRevision?: string; sourceStamp: MapSourceStamp; file: string; encoding: "br" | "identity";
  bytes: number; rawBytes: number; hash?: string;
};
export type PreparedMapChange = { regionFile: string; chunkX: number; chunkZ: number; missing: boolean };
type Options = { cacheDir: string; sourceRoot: string; render?: Render; assetsRevision?: string; maxEntries?: number; maxBytes?: number; maxQueue?: number; backgroundGapMs?: number; backgroundDutyPercent?: number; restoreAutoStart?: boolean };
function errorCode(error: unknown) { return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "RENDER_FAILED"; }
function missing(error: unknown) { return ["ENOENT", "ENOTDIR", "CHUNK_MISSING"].includes(errorCode(error)); }
function encodedValid(value: EncodedEntry | undefined) { return !!value && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= 28_100_064 && ID.test(value.hash); }
function storedBytes(entry: RecordEntry) { return (entry.primary === "br" ? 0 : entry.bytes) + (entry.br?.bytes || 0) + (entry.gzip?.bytes || 0); }
function payloadHash(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }
function matchesTag(header: string | null | undefined, assetsRevision: string, revision: string) {
  if (!header || header.length > 1024) return false;
  const tag = `"${assetsRevision}:${revision}"`;
  return header.split(",").some(value => value.trim().replace(/^W\//, "") === tag);
}
function heightProof(entry: Pick<RecordEntry, "revision" | "assetsRevision" | "minY" | "maxY" | "sourceStamp">) {
  return createHash("sha256").update(JSON.stringify([entry.revision, entry.assetsRevision, entry.minY, entry.maxY, entry.sourceStamp])).digest("hex");
}
function validHeights(entry: RecordEntry) {
  return typeof entry.minY === "number" && typeof entry.maxY === "number" && Number.isFinite(entry.minY) && Number.isFinite(entry.maxY) &&
    entry.minY >= -4096 && entry.maxY <= 4096 && entry.minY <= entry.maxY && validSourceStamp(entry.sourceStamp) && entry.heightProof === heightProof(entry);
}
function validPayload(bytes: Buffer, entry: RecordEntry): boolean {
  if (bytes.length < 64) return false;
  const version = bytes.readUInt32LE(4), textured = version === 2, stride = textured ? 64 : 36;
  if (bytes.length !== entry.bytes || (version !== 1 && version !== 2) || bytes.toString("ascii", 0, 4) !== (textured ? "BCM2" : "BCM1") ||
    bytes.readInt32LE(16) !== entry.chunkX || bytes.readInt32LE(20) !== entry.chunkZ) return false;
  const vertices = bytes.readUInt32LE(8), indices = bytes.readUInt32LE(12);
  if (vertices > (textured ? 400_000 : 100_000) || indices > (textured ? 600_000 : 300_000) || indices % 3 || bytes.length !== 64 + vertices * stride + indices * 4 ||
    ![bytes.readFloatLE(24), bytes.readFloatLE(28), bytes.readFloatLE(32), bytes.readDoubleLE(40)].every(Number.isFinite)) return false;
  if (bytes.readFloatLE(24) < -4096 || bytes.readFloatLE(28) > 4096 || bytes.readFloatLE(24) > bytes.readFloatLE(28)) return false;
  for (let offset = 64; offset < 64 + vertices * stride; offset += 4) if (!Number.isFinite(bytes.readFloatLE(offset))) return false;
  for (let offset = 64 + vertices * stride; offset < bytes.length; offset += 4) if (bytes.readUInt32LE(offset) >= vertices) return false;
  return true;
}

class MeshWorker {
  private worker: Worker | null = null;
  async render(entry: Parameters<Render>[0]): Promise<RenderedBody> {
    if (!this.worker) {
      this.worker = createNativeMapWorker();
      const created = this.worker;
      const invalidate = () => { if (this.worker === created) this.worker = null; };
      created.on("error", invalidate); created.on("exit", invalidate);
    }
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timeout); worker.off("message", onMessage); worker.off("error", onError); worker.off("exit", onExit); };
      const fail = (code: string) => {
        cleanup(); this.worker = null; void worker.terminate();
        reject(Object.assign(new Error(code), { code }));
      };
      const onError = () => fail("WORKER_FAILED");
      const onExit = () => fail("WORKER_EXITED");
      const onMessage = (message: { id: string; ok: boolean; bytes?: Uint8Array; assetsRevision?: string; code?: string }) => {
        if (message.id !== entry.id) return;
        cleanup();
        if (message.ok && message.bytes instanceof Uint8Array && message.bytes.byteLength >= 64 && message.bytes.byteLength <= 28_000_064 &&
          message.bytes.byteOffset === 0 && message.bytes.byteLength === message.bytes.buffer.byteLength) {
          resolve({ bytes: Buffer.from(message.bytes.buffer, message.bytes.byteOffset, message.bytes.byteLength), assetsRevision: message.assetsRevision });
        }
        else reject(Object.assign(new Error(message.code || "RENDER_FAILED"), { code: message.code || "RENDER_FAILED" }));
      };
      const timeout = setTimeout(() => fail("WORKER_TIMEOUT"), 30_000);
      worker.once("error", onError); worker.once("exit", onExit); worker.on("message", onMessage);
      worker.postMessage({ ...entry, kind: "mesh-binary" });
      worker.unref();
    });
  }
  async close() { const worker = this.worker; this.worker = null; if (worker) await worker.terminate(); }
}

/** Private bounded disk cache and durable single-worker queue. API authorization happens before every lookup. */
export class NativeMapStore {
  private readonly entries = new Map<string, RecordEntry>();
  private readonly preparedListeners = new Set<(change: PreparedMapChange) => void>();
  private readonly checks = new Map<string, Promise<StoredMesh>>();
  private readonly pending = new Set<string>();
  private readonly evicting = new Set<string>();
  private readonly queue: RecordEntry[] = [];
  private readonly worker = new MeshWorker();
  private readonly encodingLane = new MeshEncodingLane();
  private readonly encodingJobs = new Map<string, Promise<Buffer>>();
  private readonly ready: Promise<void>;
  private restoreFiles: string[] = [];
  private restoreIds: string[] = [];
  private readonly restoredIds = new Set<string>();
  private readonly restoreLoads = new Map<string, Promise<RecordEntry | null>>();
  private readonly restoreMissing = new Map<string, number>();
  private readonly restoreRejected = new Set<string>();
  private restoreCursor = 0;
  private restoreCleanupCursor = 0;
  private restoreEvictions: RecordEntry[] | null = null;
  private restoreEvictionCursor = 0;
  private restoreBytes = 0;
  private restoreComplete = false;
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;
  private restoring: Promise<void> | null = null;
  private restoreError = false;
  private readonly metadataLoadCursors = new Map<string, number>();
  private active: Promise<void> | null = null;
  private backgroundInspection: Promise<PreparedMesh> | null = null;
  private readonly preparationScheduler = new PreparationScheduler(() => Date.now());
  private backgroundNextAt = 0;
  private backgroundTimer: ReturnType<typeof setTimeout> | null = null;
  private foregroundUntil = 0;
  private changeCursor: IterableIterator<RecordEntry> | null = null;
  private changePending: RecordEntry | null = null;
  private readonly changeIdentities = new Map<string, { checkedAt: number; identity: string | null }>();
  private readonly metadataChecks = new Map<string, Promise<boolean>>();
  private readonly metadataMisses = new Map<string, { revision: string; stamp: string }>();
  private metadataCheckTimes: number[] = [];
  private pruning: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly limit: number;
  private readonly byteLimit: number;
  private readonly queueLimit: number;
  private readonly render: (entry: Parameters<Render>[0]) => Promise<RenderedBody>;
  private assetsRevision = createHash("sha256").update("injected-map-renderer").digest("hex");
  constructor(private readonly options: Options) {
    if (options.assetsRevision !== undefined) {
      if (!ID.test(options.assetsRevision)) throw new Error("Invalid map asset revision");
      this.assetsRevision = options.assetsRevision;
    }
    this.limit = options.maxEntries ?? 32_768;
    this.byteLimit = options.maxBytes ?? 2 * 1024 * 1024 * 1024;
    this.queueLimit = options.maxQueue ?? 64;
    const render = options.render;
    this.render = render ? async entry => {
      const mesh = await render(entry);
      return { bytes: encodeChunkMesh(mesh), assetsRevision: mesh.assetsRevision };
    } : entry => this.worker.render(entry);
    this.ready = this.initialize();
    // Instrumentation may construct the store before the first scanner/API awaits it.
    // Keep initialization failure observable to callers without an unhandled rejection.
    void this.ready.catch(() => {});
  }
  private async initialize() {
    // The atlas layout is part of geometry identity; a resource update cannot reuse old UV rectangles.
    if (!this.options.render) this.assetsRevision = (await getBlockAssets()).revision;
    await mkdir(this.options.cacheDir, { recursive: true, mode: 0o700 });
    this.restoreFiles = await readdir(this.options.cacheDir);
    this.restoreIds = this.restoreFiles.filter(file => /^[a-f0-9]{64}\.json$/.test(file)).map(file => file.slice(0, 64));
    this.restoreComplete = this.restoreIds.length === 0 && !this.restoreFiles.some(file => /^[a-f0-9]{64}\.(?:json|bcm)/.test(file));
    if (!this.restoreComplete) this.scheduleRestore(0);
  }
  private file(id: string, suffix: string) {
    if (!ID.test(id)) throw new Error("Invalid cache key");
    return path.join(this.options.cacheDir, `${id}${suffix}`);
  }
  private async atomic(file: string, data: string | Buffer) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, data, { mode: 0o600 }); await rename(temporary, file); }
    finally { await unlink(temporary).catch(() => {}); }
  }
  private save(entry: RecordEntry) {
    // Until every pre-existing representation is accounted for, startup is read-only.
    return this.restoreComplete ? this.atomic(this.file(entry.id, ".json"), JSON.stringify(entry)) : Promise.resolve();
  }
  private scheduleRestore(delay: number) {
    if (this.closed || this.restoreComplete || this.restoreTimer || this.options.restoreAutoStart === false) return;
    this.restoreTimer = setTimeout(() => { this.restoreTimer = null; void this.restoreTick().catch(() => {}); }, delay);
    this.restoreTimer.unref?.();
  }
  restorationStatus() {
    return { complete: this.restoreComplete, checked: this.restoreCursor, total: this.restoreIds.length, loaded: this.entries.size, error: this.restoreError };
  }
  /** One bounded startup turn; also provides deterministic scheduling for verification. */
  restoreTick(): Promise<void> {
    if (this.restoring) return this.restoring;
    let started = 0;
    this.restoring = (async () => {
      await this.ready;
      if (this.closed || this.restoreComplete) return;
      started = performance.now();
      let inspected = 0;
      while (this.restoreCursor < this.restoreIds.length && inspected < RESTORE_BATCH_SIZE && performance.now() - started < 25) {
        if (this.closed) return;
        const batch: Promise<RecordEntry | null | undefined>[] = [];
        for (let offset = 0; offset < RESTORE_LOAD_CONCURRENCY && this.restoreCursor + offset < this.restoreIds.length &&
          inspected < RESTORE_BATCH_SIZE && performance.now() - started < 25; offset++) {
          batch.push(this.restoreEntry(this.restoreIds[this.restoreCursor + offset])); inspected++;
        }
        const loaded = await Promise.all(batch);
        // A foreground read may consume a shared slot. Only the contiguous completed
        // prefix advances; a deferred item is retried without skipping later metadata.
        let completed = 0;
        while (completed < loaded.length && loaded[completed] !== undefined) completed++;
        this.restoreCursor += completed;
        if (!completed) return;
      }
      if (this.restoreCursor < this.restoreIds.length || this.closed) return;
      // Only after the complete metadata inventory is known may orphan files be removed.
      for (let count = 0; this.restoreCleanupCursor < this.restoreFiles.length && count < 4096; count++) {
        if (this.closed || performance.now() - started >= 25) return;
        const file = this.restoreFiles[this.restoreCleanupCursor++], id = file.slice(0, 64), entry = this.entries.get(id);
        const temporary = /^[a-f0-9]{64}\.(?:json|bcm(?:\.br|\.gz)?)\.[a-f0-9-]{36}\.tmp$/.test(file);
        const representation = /^[a-f0-9]{64}\.bcm(?:\.br|\.gz)?$/.test(file);
        if (temporary || this.restoreRejected.has(id) && /^[a-f0-9]{64}\.(?:json|bcm(?:\.br|\.gz)?)$/.test(file) || representation &&
          (!entry || file.endsWith(".bcm") && entry.primary === "br" || file.endsWith(".br") && !entry.br || file.endsWith(".gz") && !entry.gzip)) {
          await unlink(path.join(this.options.cacheDir, file)).catch(() => {});
        }
      }
      if (this.restoreCleanupCursor < this.restoreFiles.length || this.closed) return;
      if (!await this.pruneRestoration()) return;
      this.restoreComplete = true; this.restoreFiles = []; this.restoredIds.clear(); this.restoreMissing.clear(); this.restoreRejected.clear();
      this.restoreEvictions = null;
      this.pump();
    })().catch(error => { this.restoreError = true; throw error; }).finally(() => {
      this.restoring = null;
      const elapsed = started ? performance.now() - started : 0, duty = Math.max(1, Math.min(50, this.options.backgroundDutyPercent ?? 20));
      this.scheduleRestore(Math.max(RESTORE_MIN_GAP_MS, elapsed * (100 / duty - 1)));
    });
    return this.restoring;
  }
  private async pruneRestoration() {
    if (!this.restoreEvictions) {
      this.restoreBytes = [...this.entries.values()].reduce((sum, entry) => sum + storedBytes(entry), 0);
      this.restoreEvictions = [...this.entries.values()].sort((a, b) => a.lastAccess - b.lastAccess);
    }
    const started = performance.now(); let removed = 0;
    while (this.restoreEvictionCursor < this.restoreEvictions.length) {
      if (this.entries.size <= this.limit && this.restoreBytes <= this.byteLimit) return true;
      if (this.closed || removed >= 32 || removed > 0 && performance.now() - started >= 25) return false;
      const entry = this.restoreEvictions[this.restoreEvictionCursor++];
      // Existing queued jobs retain the same protection as ordinary cache pruning.
      if (this.entries.get(entry.id) !== entry || this.pending.has(entry.id) || this.hasEncodingJob(entry.id)) continue;
      this.evicting.add(entry.id); this.entries.delete(entry.id); this.restoreBytes -= storedBytes(entry);
      try { await this.removeFiles(entry.id); } finally { this.evicting.delete(entry.id); }
      removed++;
    }
    return true;
  }
  /** Shared foreground/background metadata reads: no pending queue and at most two filesystem readers. */
  private restoreEntry(id: string): Promise<RecordEntry | null | undefined> {
    const cached = this.entries.get(id);
    if (cached) return Promise.resolve(cached);
    const existing = this.restoreLoads.get(id); if (existing) return existing;
    if (this.restoreComplete || this.restoredIds.has(id) || (this.restoreMissing.get(id) ?? 0) > Date.now()) return Promise.resolve(null);
    if (this.closed || this.restoreLoads.size >= RESTORE_LOAD_CONCURRENCY) return Promise.resolve(undefined);
    const load = (async () => {
      let exists = false;
      try {
        const metadata = await lstat(this.file(id, ".json"));
        exists = true;
        if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 4096) throw new Error("Invalid cache metadata");
        const raw = await readFile(this.file(id, ".json"));
        if (raw.length > 4096) throw new Error("Invalid cache metadata");
        const entry: RecordEntry = JSON.parse(raw.toString("utf8"));
        if (entry.version !== 1 || entry.id !== id || !ID.test(entry.revision) || entry.assetsRevision !== this.assetsRevision || !["ready", "queued", "error"].includes(entry.state) ||
          ![entry.bytes, entry.lastAccess, entry.modifiedAt, entry.updatedAt].every(n => Number.isFinite(n) && n >= 0) || entry.bytes > 28_000_064 ||
          this.key(entry.regionFile, entry.chunkX, entry.chunkZ) !== id) throw new Error("Invalid cache metadata");
        if ((entry.primary !== undefined && entry.primary !== "br") || (entry.primary === "br" && !encodedValid(entry.br)) ||
          (entry.br !== undefined && !encodedValid(entry.br)) || (entry.gzip !== undefined && !encodedValid(entry.gzip))) throw new Error("Invalid encoded cache metadata");
        if (!validHeights(entry)) { delete entry.minY; delete entry.maxY; delete entry.sourceStamp; delete entry.heightProof; }
        await validateMapSource(this.options.sourceRoot, entry.regionFile, entry.chunkX, entry.chunkZ);
        if (this.closed || this.entries.size >= this.limit) { this.restoreRejected.add(id); return null; }
        const newer = this.entries.get(id); if (newer) return newer;
        this.entries.set(id, entry);
        if (entry.state === "queued" && this.queue.length < this.queueLimit) {
          this.pending.add(id); this.queue.push(entry);
        }
        return entry;
      } catch {
        if (exists) this.restoreRejected.add(id);
        else {
          this.restoreMissing.delete(id); this.restoreMissing.set(id, Date.now() + 1000);
          if (this.restoreMissing.size > 4096) this.restoreMissing.delete(this.restoreMissing.keys().next().value!);
        }
        return null;
      } finally {
        if (exists) this.restoredIds.add(id);
      }
    })().finally(() => this.restoreLoads.delete(id));
    this.restoreLoads.set(id, load); return load;
  }
  private key(regionFile: string, chunkX: number, chunkZ: number) { return createHash("sha256").update(`${ENGINE}\0${this.assetsRevision}\0${path.resolve(regionFile)}\0${chunkX}\0${chunkZ}`).digest("hex"); }
  private async removeFiles(id: string) { await Promise.all([".json", ".bcm", ".bcm.br", ".bcm.gz"].map(suffix => unlink(this.file(id, suffix)).catch(() => {}))); }
  private prune(reserve = 0) {
    if (!this.restoreComplete) return Promise.resolve();
    const operation = this.pruning.catch(() => {}).then(() => this.pruneEntries(reserve));
    this.pruning = operation;
    return operation;
  }
  private async pruneEntries(reserve: number) {
    let bytes = [...this.entries.values()].reduce((sum, entry) => sum + storedBytes(entry), 0);
    const oldest = [...this.entries.values()].filter(entry => !this.pending.has(entry.id) && !this.hasEncodingJob(entry.id)).sort((a, b) => a.lastAccess - b.lastAccess);
    for (const entry of oldest) {
      if (this.entries.size + reserve <= this.limit && bytes <= this.byteLimit) break;
      if (this.entries.get(entry.id) !== entry || this.pending.has(entry.id)) continue;
      this.evicting.add(entry.id);
      this.entries.delete(entry.id); bytes -= storedBytes(entry);
      try { await this.removeFiles(entry.id); } finally { this.evicting.delete(entry.id); }
    }
  }
  /** Viewer preparation may replace cold cache entries, while retaining background CPU pacing. */
  private reserveViewerCapacity(entry: RecordEntry, encodedBytes: number): Promise<boolean> {
    const operation = this.pruning.catch(() => {}).then(async () => {
      if (!this.restoreComplete || this.closed || this.entries.get(entry.id) !== entry) return false;
      const total = () => [...this.entries.values()].reduce((sum, item) => sum + (item.id === entry.id ? 0 : storedBytes(item)), encodedBytes);
      let bytes = total(), started = performance.now(), removed = 0;
      const candidates = [...this.entries.values()].filter(item => item.id !== entry.id).sort((a, b) => a.lastAccess - b.lastAccess);
      for (const victim of candidates) {
        if (this.entries.size <= this.limit && bytes <= this.byteLimit) break;
        if (this.closed || this.entries.get(entry.id) !== entry) return false;
        if (this.entries.get(victim.id) !== victim || this.pending.has(victim.id) || this.hasEncodingJob(victim.id)) continue;
        this.evicting.add(victim.id); this.entries.delete(victim.id); bytes -= storedBytes(victim);
        try { await this.removeFiles(victim.id); } finally { this.evicting.delete(victim.id); }
        removed++;
        if (removed >= 32 || performance.now() - started >= 25) {
          const elapsed = performance.now() - started, duty = Math.max(1, Math.min(50, this.options.backgroundDutyPercent ?? 20));
          await new Promise(resolve => setTimeout(resolve, Math.max(100, elapsed * (100 / duty - 1))));
          started = performance.now(); removed = 0; bytes = total();
        }
      }
      return !this.closed && this.entries.get(entry.id) === entry && this.entries.size <= this.limit && total() <= this.byteLimit;
    });
    this.pruning = operation.then(() => {});
    return operation;
  }
  private pump() {
    if (this.closed || this.active || !this.restoreComplete) return;
    const foreground = this.queue.findIndex(entry => !entry.background);
    if (foreground < 0 && this.queue.length && Date.now() < Math.max(this.backgroundNextAt, this.foregroundUntil)) {
      if (!this.backgroundTimer) {
        this.backgroundTimer = setTimeout(() => { this.backgroundTimer = null; this.pump(); }, Math.max(this.backgroundNextAt, this.foregroundUntil) - Date.now());
        this.backgroundTimer.unref?.();
      }
      return;
    }
    const entry = this.queue.splice(foreground < 0 ? 0 : foreground, 1)[0];
    if (!entry) return;
    const started = Date.now(), background = !!entry.background;
    this.active = this.process(entry).finally(() => {
      if (background) {
        const duty = Math.max(1, Math.min(50, this.options.backgroundDutyPercent ?? 20));
        this.backgroundNextAt = Date.now() + Math.max(this.options.backgroundGapMs ?? 500, (Date.now() - started) * (100 / duty - 1));
      }
      this.pending.delete(entry.id); this.active = null; this.pump();
    });
  }
  private async process(entry: RecordEntry) {
    try {
      // An old representation publication cannot overwrite the next revision's files.
      await Promise.allSettled([...this.encodingJobs].filter(([key]) => key.startsWith(`${entry.id}:`)).map(([, job]) => job));
      await validateMapSource(this.options.sourceRoot, entry.regionFile, entry.chunkX, entry.chunkZ);
      const before = await chunkRevision(entry.regionFile, entry.chunkX, entry.chunkZ);
      if (entry.background) this.preparationScheduler.started(`raw:${entry.id}`, entry.viewerPrepared ? "visible" : "background");
      else this.preparationScheduler.forget(`raw:${entry.id}`);
      const { bytes, assetsRevision } = await this.render(entry);
      const after = await chunkRevision(entry.regionFile, entry.chunkX, entry.chunkZ);
      if (before.revision !== after.revision) throw Object.assign(new Error("Source changed"), { code: "SOURCE_CHANGED" });
      if (!validPayload(bytes, { ...entry, bytes: bytes.length })) throw new Error("Invalid rendered mesh");
      const version = bytes.readUInt32LE(4);
      if (!this.options.render && (version !== 2 || assetsRevision !== this.assetsRevision)) throw new Error("Worker returned a different asset revision");
      // Current textured meshes use Brotli as their canonical disk representation. BCM1 remains readable for old caches.
      const compressed = version === 2 ? await this.encodingLane.encode(bytes, "br") : null;
      const preparedGzip = compressed && entry.background ? await this.encodingLane.encode(bytes, "gzip") : null;
      const encodedBytes = (compressed?.length ?? bytes.length) + (preparedGzip?.length || 0);
      if (encodedBytes > this.byteLimit) throw Object.assign(new Error("Mesh exceeds cache budget"), { code: entry.background ? "CACHE_FULL" : "CACHE_BUDGET" });
      if (entry.viewerPrepared && !await this.reserveViewerCapacity(entry, encodedBytes)) throw Object.assign(new Error("Viewer cache capacity unavailable"), { code: "CACHE_FULL" });
      if (entry.background && !entry.viewerPrepared && ([...this.entries.values()].reduce((sum, item) => sum + (item.id === entry.id ? 0 : storedBytes(item)), 0) + encodedBytes > this.byteLimit || this.entries.size > this.limit)) {
        throw Object.assign(new Error("Background cache capacity reached"), { code: "CACHE_FULL" });
      }
      await this.atomic(this.file(entry.id, compressed ? ".bcm.br" : ".bcm"), compressed || bytes);
      if (preparedGzip) await this.atomic(this.file(entry.id, ".bcm.gz"), preparedGzip);
      Object.assign(entry, { state: "ready", revision: after.revision, modifiedAt: bytes.readDoubleLE(40), bytes: bytes.length, updatedAt: Date.now(), error: undefined, retryAt: undefined,
        primary: compressed ? "br" : undefined, br: compressed ? { bytes: compressed.length, hash: payloadHash(compressed) } : undefined,
        gzip: preparedGzip ? { bytes: preparedGzip.length, hash: payloadHash(preparedGzip) } : undefined,
        minY: bytes.readFloatLE(24), maxY: bytes.readFloatLE(28), sourceStamp: after.sourceStamp });
      entry.heightProof = heightProof(entry);
      entry.geometryRevision = geometryRevision(bytes);
      await this.save(entry);
      this.notifyPrepared(entry.regionFile, entry.chunkX, entry.chunkZ);
      await unlink(this.file(entry.id, compressed ? ".bcm" : ".bcm.br")).catch(() => {});
      if (!preparedGzip) await unlink(this.file(entry.id, ".bcm.gz")).catch(() => {});
    } catch (error) {
      entry.state = "error"; entry.error = errorCode(error);
      entry.retryAt = Date.now() + (entry.error === "CACHE_FULL" ? entry.viewerPrepared ? 1000 : 300_000 : entry.error === "SOURCE_CHANGED" ? 1000 : 30_000);
      await this.save(entry).catch(() => {});
    } finally {
      this.preparationScheduler.forget(`raw:${entry.id}`);
      // A pending item is excluded from eviction until its result is completely published.
      this.pending.delete(entry.id);
      await this.prune().catch(() => {});
    }
  }
  private hasEncodingJob(id: string) { return [...this.encodingJobs.keys()].some(key => key.startsWith(`${id}:`)); }

  private async readEncoded(entry: RecordEntry, encoding: "br" | "gzip"): Promise<Buffer | null> {
    const metadata = entry[encoding];
    if (!encodedValid(metadata)) return null;
    try {
      const file = this.file(entry.id, encoding === "br" ? ".bcm.br" : ".bcm.gz"), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== metadata!.bytes) return null;
      const bytes = await readFile(file);
      return bytes.length === metadata!.bytes && payloadHash(bytes) === metadata!.hash ? bytes : null;
    } catch { return null; }
  }

  private async readRaw(entry: RecordEntry): Promise<Buffer> {
    if (entry.primary === "br") {
      const compressed = await this.readEncoded(entry, "br");
      if (!compressed) throw new Error("Invalid canonical mesh");
      return this.encodingLane.decode(compressed);
    }
    try {
      const file = this.file(entry.id, ".bcm"), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.bytes) throw new Error("Invalid cached mesh");
      return await readFile(file);
    } catch (error) {
      // A parallel Brotli request may have completed the atomic raw-cache migration.
      if ((entry as RecordEntry).primary === "br") return this.readRaw(entry);
      throw error;
    }
  }

  private async refreshStamp(entry: RecordEntry, stamp: MapSourceStamp) {
    if (!validHeights(entry) || JSON.stringify(entry.sourceStamp) === JSON.stringify(stamp)) return;
    entry.sourceStamp = stamp; entry.heightProof = heightProof(entry);
    await this.save(entry);
  }

  onPreparedChange(listener: (change: PreparedMapChange) => void) {
    this.preparedListeners.add(listener);
    return () => { this.preparedListeners.delete(listener); };
  }

  private notifyPrepared(regionFile: string, chunkX: number, chunkZ: number, missing = false) {
    for (const listener of this.preparedListeners) {
      try { listener({ regionFile, chunkX, chunkZ, missing }); } catch { /* A derived cache cannot break chunk publication. */ }
    }
  }

  async artifactAssetsRevision() { await this.ready; return this.assetsRevision; }

  /** Internal immutable input description; no MCA hashing or payload decoding occurs here. */
  async preparedArtifact(regionFile: string, chunkX: number, chunkZ: number): Promise<PreparedMapArtifact | null> {
    await this.ready;
    const entry = await this.restoreEntry(this.key(regionFile, chunkX, chunkZ));
    if (this.closed || !entry || entry.state !== "ready" || !validHeights(entry) || this.pending.has(entry.id)) return null;
    const compressed = entry.primary === "br";
    if (compressed && !encodedValid(entry.br)) return null;
    return { id: entry.id, regionFile: entry.regionFile, chunkX, chunkZ, revision: entry.revision, assetsRevision: entry.assetsRevision,
      geometryRevision: entry.geometryRevision, sourceStamp: { ...entry.sourceStamp! }, file: this.file(entry.id, compressed ? ".bcm.br" : ".bcm"),
      encoding: compressed ? "br" : "identity", bytes: compressed ? entry.br!.bytes : entry.bytes, rawBytes: entry.bytes, hash: compressed ? entry.br!.hash : undefined };
  }

  /** A zone can inspect its four saved inputs during CPU cooldown without starting preparation. */
  async currentPreparedArtifact(regionFile: string, chunkX: number, chunkZ: number, regionIdentity: string | null, visible: boolean): Promise<PreparedMapArtifact | null> {
    if (!regionIdentity) return null;
    const input = await this.preparedArtifact(regionFile, chunkX, chunkZ);
    if (!input || input.sourceStamp.region !== regionIdentity) return null;
    try {
      await validateMapSource(this.options.sourceRoot, regionFile, chunkX, chunkZ);
      if (input.sourceStamp.external !== undefined &&
        await currentSourceIdentity(path.join(path.dirname(regionFile), `c.${chunkX}.${chunkZ}.mcc`)) !== input.sourceStamp.external) return null;
      const info = await lstat(input.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== input.bytes || !this.preparedArtifactCurrent(input)) return null;
      if (visible) this.entries.get(input.id)!.lastAccess = Date.now();
      return input;
    } catch { return null; }
  }

  preparedArtifactCurrent(input: PreparedMapArtifact) {
    const entry = this.entries.get(input.id);
    return !this.closed && !!entry && entry.state === "ready" && !this.pending.has(input.id) && entry.revision === input.revision &&
      entry.assetsRevision === input.assetsRevision && validHeights(entry) && JSON.stringify(entry.sourceStamp) === JSON.stringify(input.sourceStamp) &&
      entry.bytes === input.rawBytes && (input.encoding === "br" ? entry.primary === "br" && entry.br?.hash === input.hash && entry.br?.bytes === input.bytes : entry.primary !== "br");
  }

  /** Only the exact body rejected by the assembly worker is eligible for regeneration. */
  async invalidatePreparedArtifact(input: PreparedMapArtifact, notify = true) {
    if (!this.preparedArtifactCurrent(input)) return false;
    const entry = this.entries.get(input.id)!;
    entry.state = "error"; entry.error = "CORRUPT_CACHE"; entry.retryAt = 0;
    await this.save(entry);
    if (notify) this.notifyPrepared(entry.regionFile, entry.chunkX, entry.chunkZ);
    return true;
  }

  rememberGeometryRevision(input: PreparedMapArtifact, revision: string) {
    if (ID.test(revision) && this.preparedArtifactCurrent(input)) this.entries.get(input.id)!.geometryRevision = revision;
  }

  /** Derived zone assembly shares the renderer's single CPU lane and background duty budget. */
  async runArtifactPreparation<T>(operation: () => Promise<T>, visible = false): Promise<{ value: T } | null> {
    await this.ready;
    if (this.closed) return null;
    const lane = visible ? "visible" : "background", key = `assembly:${lane}`;
    this.preparationScheduler.request(key, lane);
    if (this.closed || this.active || this.queue.length || this.checks.size || this.backgroundInspection ||
      Date.now() < Math.max(this.backgroundNextAt, this.foregroundUntil)) return null;
    if (!this.preparationScheduler.allowed(lane)) return null;
    const started = Date.now();
    this.preparationScheduler.started(key, lane);
    const work = Promise.resolve().then(operation);
    this.active = work.then(() => {}, () => {}).finally(() => {
      const duty = Math.max(1, Math.min(50, this.options.backgroundDutyPercent ?? 20));
      this.backgroundNextAt = Date.now() + Math.max(this.options.backgroundGapMs ?? 500, (Date.now() - started) * (100 / duty - 1));
      this.active = null; this.pump();
    });
    return { value: await work };
  }

  private encoded(entry: RecordEntry, raw: Buffer, encoding: "br" | "gzip"): Promise<Buffer> {
    const jobKey = `${entry.id}:${entry.revision}:${encoding}`, current = this.encodingJobs.get(jobKey);
    if (current) return current;
    const job = (async () => {
      const bytes = await this.encodingLane.encode(raw, encoding);
      if (!this.restoreComplete || this.entries.get(entry.id) !== entry || this.pending.has(entry.id)) return bytes;
      await this.atomic(this.file(entry.id, encoding === "br" ? ".bcm.br" : ".bcm.gz"), bytes);
      if (this.entries.get(entry.id) !== entry || this.pending.has(entry.id)) return bytes;
      entry[encoding] = { bytes: bytes.length, hash: payloadHash(bytes) };
      // Lazily migrate existing BCM2 files after their full validation, without re-rendering the world.
      if (encoding === "br" && raw.readUInt32LE(4) === 2) entry.primary = "br";
      await this.save(entry);
      if (entry.primary === "br") await unlink(this.file(entry.id, ".bcm")).catch(() => {});
      return bytes;
    })().finally(async () => { this.encodingJobs.delete(jobKey); await this.prune().catch(() => {}); });
    this.encodingJobs.set(jobKey, job);
    return job;
  }

  async get(regionFile: string, chunkX: number, chunkZ: number, options: MeshRequestOptions = {}): Promise<StoredMesh> {
    await this.ready;
    if (this.closed) return { status: "busy" };
    this.foregroundUntil = Date.now() + 1000;
    const id = this.key(regionFile, chunkX, chunkZ);
    const queued = this.entries.get(id);
    if (queued?.background && this.pending.has(id)) { queued.background = false; this.pump(); }
    const encoding = options.encoding === "br" || options.encoding === "gzip" ? options.encoding : "identity";
    const checkKey = `${id}:${encoding}:${(options.ifNoneMatch || "").slice(0, 1024)}`;
    const existing = this.checks.get(checkKey);
    if (existing) return existing;
    if (this.checks.size >= Math.min(this.queueLimit, MAX_SOURCE_CHECKS)) return { status: "busy" };
    const check = this.inspect(id, regionFile, chunkX, chunkZ, { ...options, encoding }).finally(() => this.checks.delete(checkKey));
    this.checks.set(checkKey, check);
    return check;
  }

  /** Background-only preparation: no response body and no eviction to make room for unseen terrain. */
  async prepare(regionFile: string, chunkX: number, chunkZ: number): Promise<PreparedMesh> {
    return this.prepareRequest(regionFile, chunkX, chunkZ, false);
  }

  /** Saved chunks requested by a visible zone may replace LRU entries without bypassing CPU limits. */
  async prepareVisible(regionFile: string, chunkX: number, chunkZ: number): Promise<PreparedMesh> {
    return this.prepareRequest(regionFile, chunkX, chunkZ, true);
  }

  private async prepareRequest(regionFile: string, chunkX: number, chunkZ: number, visible: boolean): Promise<PreparedMesh> {
    await this.ready;
    if (this.closed) return { status: "busy" };
    const id = this.key(regionFile, chunkX, chunkZ);
    if (this.pending.has(id)) {
      const entry = this.entries.get(id); if (visible && entry?.background) entry.viewerPrepared = true;
      return { status: "queued" };
    }
    const requestKey = `raw:${id}`;
    this.preparationScheduler.request(requestKey, visible ? "visible" : "background");
    if (this.backgroundInspection) return { status: "busy" };
    if (this.checks.size || this.active || this.queue.length || Date.now() < Math.max(this.backgroundNextAt, this.foregroundUntil)) return { status: "busy" };
    const operation = this.prepareEntry(id, regionFile, chunkX, chunkZ, visible).then(result => {
      if (result.status !== "busy") this.preparationScheduler.forget(requestKey);
      return result;
    }).finally(() => { this.backgroundInspection = null; });
    this.backgroundInspection = operation;
    return operation;
  }

  private async prepareEntry(id: string, regionFile: string, chunkX: number, chunkZ: number, visible: boolean): Promise<PreparedMesh> {
    try {
      await validateMapSource(this.options.sourceRoot, regionFile, chunkX, chunkZ);
      const cached = await this.restoreEntry(id);
      if (cached === undefined) return { status: "busy" };
      if (!visible && cached?.error === "CACHE_FULL" && (cached.retryAt || 0) > Date.now()) return { status: "capacity" };
      const ready = (): PreparedMesh => { if (visible && cached) cached.lastAccess = Date.now(); return { status: "ready" }; };
      const payloadExists = async () => {
        if (!cached || !validHeights(cached)) return false;
        const info = await lstat(this.file(id, cached.primary === "br" ? ".bcm.br" : ".bcm")).catch(() => null);
        return !!info?.isFile() && !info.isSymbolicLink() && info.size === (cached.primary === "br" ? cached.br?.bytes : cached.bytes);
      };
      if (cached?.state === "ready" && validHeights(cached) && await currentSourceIdentity(regionFile) === cached.sourceStamp!.region &&
        (cached.sourceStamp!.external === undefined || await currentSourceIdentity(path.join(path.dirname(regionFile), `c.${chunkX}.${chunkZ}.mcc`)) === cached.sourceStamp!.external) && await payloadExists()) return ready();
      const source = await chunkRevision(regionFile, chunkX, chunkZ);
      if (cached?.state === "ready" && cached.revision === source.revision && await payloadExists()) {
        await this.refreshStamp(cached, source.sourceStamp); return ready();
      }
      if (cached?.state === "error" && cached.revision === source.revision && (cached.retryAt || 0) > Date.now() && !(visible && cached.error === "CACHE_FULL")) return { status: "error" };
      if (!this.restoreComplete) return { status: "busy" };
      // Reserve worst-case space for new entries. Replacements may use their own existing space,
      // and actual encoded growth is checked before publication without evicting another entry.
      const occupied = [...this.entries.values()].reduce((sum, entry) => sum + storedBytes(entry), 0);
      if (!visible && !cached && (this.entries.size >= this.limit || occupied + Math.min(56_200_128, this.byteLimit) > this.byteLimit)) return { status: "capacity" };
      if (this.closed || this.pending.has(id) || this.active || this.queue.length || this.checks.size || Date.now() < this.foregroundUntil) return { status: "busy" };
      if (!this.preparationScheduler.allowed(visible ? "visible" : "background")) return { status: "busy" };
      const entry: RecordEntry = { version: 1, id, regionFile: path.resolve(regionFile), chunkX, chunkZ, assetsRevision: this.assetsRevision, ...source,
        updatedAt: Date.now(), lastAccess: visible ? Date.now() : cached?.lastAccess ?? Date.now(), bytes: cached?.bytes ?? 0, state: "queued", background: true, viewerPrepared: visible,
        primary: cached?.primary, br: cached?.br, gzip: cached?.gzip };
      this.entries.set(id, entry); this.pending.add(id);
      if (visible && !await this.reserveViewerCapacity(entry, storedBytes(entry))) {
        if (cached) this.entries.set(id, cached); else this.entries.delete(id);
        this.pending.delete(id); return { status: "capacity" };
      }
      try { await this.save(entry); } catch (error) { this.entries.delete(id); this.pending.delete(id); throw error; }
      this.queue.push(entry); this.pump();
      return { status: "queued" };
    } catch (error) {
      if (missing(error)) this.notifyPrepared(regionFile, chunkX, chunkZ, true);
      return { status: missing(error) ? "missing" : "error" };
    }
  }

  async preparationCapacity() {
    await this.ready;
    return { entries: this.entries.size, bytes: [...this.entries.values()].reduce((sum, entry) => sum + storedBytes(entry), 0), maxEntries: this.limit, maxBytes: this.byteLimit, restoring: !this.restoreComplete };
  }

  /** A bounded maintenance lane notices edits even while the initial cold-world sweep is unfinished. */
  async nextChangedPreparation(directories: ReadonlySet<string>): Promise<{ regionFile: string; chunkX: number; chunkZ: number } | null> {
    await this.ready;
    if (!this.restoreComplete) return null;
    let reads = 0;
    const identity = async (file: string) => {
      const existing = this.changeIdentities.get(file);
      if (existing && Date.now() - existing.checkedAt < 5000) return existing.identity;
      if (reads >= 4) return undefined;
      reads++;
      const value = await currentSourceIdentity(file);
      this.changeIdentities.delete(file); this.changeIdentities.set(file, { checkedAt: Date.now(), identity: value });
      if (this.changeIdentities.size > 256) this.changeIdentities.delete(this.changeIdentities.keys().next().value!);
      return value;
    };
    this.changeCursor ??= this.entries.values();
    for (let checked = 0; checked < 128; checked++) {
      const entry = this.changePending ?? this.changeCursor.next().value;
      this.changePending = null;
      if (!entry) { this.changeCursor = null; return null; }
      if (this.entries.get(entry.id) !== entry || entry.state !== "ready" || !directories.has(path.dirname(entry.regionFile)) || !validHeights(entry)) continue;
      const region = await identity(entry.regionFile);
      if (region === undefined) { this.changePending = entry; return null; }
      if (region !== entry.sourceStamp!.region) return { regionFile: entry.regionFile, chunkX: entry.chunkX, chunkZ: entry.chunkZ };
      if (entry.sourceStamp!.external !== undefined) {
        const external = await identity(path.join(path.dirname(entry.regionFile), `c.${entry.chunkX}.${entry.chunkZ}.mcc`));
        if (external === undefined) { this.changePending = entry; return null; }
        if (external !== entry.sourceStamp!.external) return { regionFile: entry.regionFile, chunkX: entry.chunkX, chunkZ: entry.chunkZ };
      }
    }
    return null;
  }
  private async inspect(id: string, regionFile: string, chunkX: number, chunkZ: number, options: MeshRequestOptions): Promise<StoredMesh> {
    try {
      await validateMapSource(this.options.sourceRoot, regionFile, chunkX, chunkZ);
      const source = await chunkRevision(regionFile, chunkX, chunkZ);
      const cached = await this.restoreEntry(id);
      if (cached) cached.lastAccess = Date.now();
      // A valid browser copy needs no renderer payload, even when that server payload was evicted.
      if (matchesTag(options.ifNoneMatch, this.assetsRevision, source.revision)) {
        if (cached?.state === "ready" && cached.revision === source.revision) await this.refreshStamp(cached, source.sourceStamp);
        return { status: "not-modified", revision: source.revision, assetsRevision: this.assetsRevision };
      }
      if (cached === undefined) return { status: "busy" };
      if (this.evicting.has(id)) return { status: "busy" };
      if (this.pending.has(id)) return { status: "queued" };
      if (cached?.state === "ready" && cached.revision === source.revision) {
        try {
          const encoding = options.encoding || "identity";
          let bytes = encoding === "identity" ? null : await this.readEncoded(cached, encoding);
          let raw: Buffer | null = null;
          if (!bytes || !validHeights(cached)) {
            raw = await this.readRaw(cached);
            if (!validPayload(raw, cached)) throw new Error("Invalid cached mesh");
          }
          if (!validHeights(cached) || JSON.stringify(cached.sourceStamp) !== JSON.stringify(source.sourceStamp)) {
            Object.assign(cached, { minY: raw?.readFloatLE(24) ?? cached.minY, maxY: raw?.readFloatLE(28) ?? cached.maxY, sourceStamp: source.sourceStamp });
            cached.heightProof = heightProof(cached);
            await this.save(cached);
          }
          bytes ??= encoding === "identity" ? raw! : await this.encoded(cached, raw!, encoding);
          return { status: "ready", bytes, rawBytes: cached.bytes, encoding, modifiedAt: cached.modifiedAt, revision: cached.revision, assetsRevision: this.assetsRevision };
        } catch { /* Evicted/corrupt payloads are regenerated in the worker. */ }
      }
      if (cached?.state === "error" && cached.revision === source.revision && (cached.retryAt ?? 0) > Date.now()) return { status: "error" };
      if (!this.restoreComplete) return { status: "busy" };
      if (this.pending.size >= this.queueLimit || this.evicting.has(id)) return { status: "busy" };
      const entry: RecordEntry = { version: 1, id, regionFile: path.resolve(regionFile), chunkX, chunkZ, assetsRevision: this.assetsRevision, ...source,
        updatedAt: Date.now(), lastAccess: Date.now(), bytes: cached?.bytes ?? 0, state: "queued",
        primary: cached?.primary, br: cached?.br, gzip: cached?.gzip };
      // Reserve capacity synchronously before the first write: parallel clients cannot overfill it.
      this.entries.set(id, entry); this.pending.add(id);
      await this.prune();
      if (this.entries.size > this.limit) {
        this.entries.delete(id); this.pending.delete(id); return { status: "busy" };
      }
      // Persist first, so a process restart can resume every accepted job.
      try { await this.save(entry); }
      catch (error) { this.entries.delete(id); this.pending.delete(id); throw error; }
      this.queue.push(entry); this.pump();
      return { status: "queued" };
    } catch (error) {
      if (missing(error)) this.notifyPrepared(regionFile, chunkX, chunkZ, true);
      return { status: missing(error) ? "missing" : "error" };
    }
  }

  private revalidateHeight(entry: RecordEntry, observed: MapSourceStamp, budget: { inspections: number; deadline: number }): Promise<boolean> {
    const miss = this.metadataMisses.get(entry.id);
    if (miss?.revision === entry.revision && miss.stamp === JSON.stringify(observed)) return Promise.resolve(false);
    const existing = this.metadataChecks.get(entry.id);
    if (existing) return existing;
    const now = performance.now();
    this.metadataCheckTimes = this.metadataCheckTimes.filter(time => now - time < 1000);
    // Foreground payloads and rendering take priority. Hint recovery cannot create a render job.
    if (this.closed || budget.inspections >= METADATA_CHECKS_PER_REQUEST || budget.deadline && now >= budget.deadline ||
      this.checks.size || this.active || this.queue.length || this.backgroundInspection ||
      this.metadataChecks.size >= 2 || this.metadataCheckTimes.length >= METADATA_CHECKS_PER_SECOND) return Promise.resolve(false);
    // Only new I/O consumes a request's budget. Negative hits, deduplication and a fast valid
    // prefix must not permanently starve later unchanged chunks in the same manifest.
    budget.inspections++; budget.deadline ||= now + 25;
    this.metadataCheckTimes.push(now);
    const previousStamp = entry.sourceStamp, previousProof = entry.heightProof, revision = entry.revision;
    const check = (async () => {
      try {
        const source = await chunkRevision(entry.regionFile, entry.chunkX, entry.chunkZ, METADATA_CHECK_BYTES);
        if (this.closed || this.entries.get(entry.id) !== entry || entry.state !== "ready" || entry.revision !== revision ||
          entry.sourceStamp !== previousStamp || entry.heightProof !== previousProof || !validHeights(entry)) return false;
        if (source.revision !== revision) {
          this.metadataMisses.delete(entry.id);
          this.metadataMisses.set(entry.id, { revision, stamp: JSON.stringify(source.sourceStamp) });
          if (this.metadataMisses.size > 4096) this.metadataMisses.delete(this.metadataMisses.keys().next().value!);
          return false;
        }
        // Same compressed chunk bytes prove that the existing mesh bounds still apply, even
        // when another chunk changed the region. Keep this refresh in memory: no fsync per hint.
        entry.sourceStamp = source.sourceStamp; entry.heightProof = heightProof(entry);
        this.metadataMisses.delete(entry.id);
        return true;
      } catch { return false; }
    })().finally(() => this.metadataChecks.delete(entry.id));
    this.metadataChecks.set(entry.id, check);
    return check;
  }

  /** Caller authorizes the world first. Only unchanged, consistently read sources provide hints. */
  async getMetadata(directory: string, chunks: readonly [number, number][], signal?: AbortSignal, freshSources = false): Promise<MeshMetadata> {
    await waitFor(this.ready, signal);
    const result: MeshMetadata = { assetsRevision: this.assetsRevision, metadata: [] };
    if (this.closed || chunks.length > 131_072) return result;
    const resolved = await waitFor(Promise.all([realpath(this.options.sourceRoot), realpath(directory)]).catch(() => null), signal);
    if (!resolved) return result;
    const [root, canonical] = resolved;
    const relative = path.relative(root, canonical);
    const info = await waitFor(lstat(canonical).catch(() => null), signal);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || path.relative(path.resolve(directory), canonical) !== "" || !info?.isDirectory() || info.isSymbolicLink()) return result;
    if (!this.restoreComplete && chunks.length) {
      const started = performance.now(); let inspected = 0, scanned = 0;
      let cursor = (this.metadataLoadCursors.get(canonical) ?? 0) % chunks.length;
      try {
        while (scanned < Math.min(1024, chunks.length) && inspected < 32 && performance.now() - started < 25) {
          throwIfMapAborted(signal);
          const [x, z] = chunks[cursor]; cursor = (cursor + 1) % chunks.length; scanned++;
          if (![x, z].every(n => Number.isInteger(n) && Math.abs(n) <= 1_875_000)) continue;
          const id = this.key(path.join(canonical, `r.${Math.floor(x / 32)}.${Math.floor(z / 32)}.mca`), x, z);
          if (this.entries.has(id) || this.restoredIds.has(id) || (this.restoreMissing.get(id) ?? 0) > Date.now()) continue;
          const entry = await waitFor(this.restoreEntry(id), signal);
          if (entry === undefined) break;
          inspected++;
        }
      } finally {
        this.metadataLoadCursors.delete(canonical); this.metadataLoadCursors.set(canonical, cursor);
        if (this.metadataLoadCursors.size > 128) this.metadataLoadCursors.delete(this.metadataLoadCursors.keys().next().value!);
      }
    }
    throwIfMapAborted(signal);
    const requested = new Set(chunks.map(([x, z]) => `${x}:${z}`));
    const candidates = [...this.entries.values()].filter(entry => entry.state === "ready" && path.dirname(entry.regionFile) === canonical &&
      requested.has(`${entry.chunkX}:${entry.chunkZ}`) && validHeights(entry));
    const identities = new Map<string, Promise<string | null>>();
    const identity = (file: string) => {
      let promise = identities.get(file);
      if (!promise) { promise = currentSourceIdentity(file); identities.set(file, promise); }
      return promise;
    };
    let next = 0;
    const budget = { inspections: 0, deadline: 0 };
    await waitFor(Promise.all(Array.from({ length: Math.min(2, candidates.length) }, async () => {
      for (;;) {
        if (signal?.aborted) return;
        const entry = candidates[next++];
        if (!entry) return;
        const stamp = entry.sourceStamp!;
        const region = await identity(entry.regionFile);
        if (!region) continue;
        const external = stamp.external === undefined ? undefined : await identity(path.join(canonical, `c.${entry.chunkX}.${entry.chunkZ}.mcc`));
        if (external === null) continue;
        if (region !== stamp.region || external !== stamp.external) {
          // A global lease may not borrow a metadata revalidation begun in an older source epoch.
          // Ordinary requests can recover unchanged chunks; a bound request conservatively omits them.
          if (freshSources) continue;
          if (!await this.revalidateHeight(entry, { region, ...(external === undefined ? {} : { external }) }, budget)) continue;
        }
        if (this.entries.get(entry.id) !== entry || entry.state !== "ready" || !validHeights(entry)) continue;
        result.metadata.push([entry.chunkX, entry.chunkZ, entry.minY!, entry.maxY!, entry.revision]);
      }
    })), signal);
    return result;
  }

  async close() {
    this.closed = true;
    this.preparationScheduler.clear();
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = null;
    if (this.restoreTimer) clearTimeout(this.restoreTimer);
    this.restoreTimer = null;
    await this.ready;
    await this.restoring?.catch(() => {});
    await Promise.allSettled([...this.restoreLoads.values()]);
    await this.backgroundInspection?.catch(() => {});
    await Promise.allSettled([...this.metadataChecks.values()]);
    // A lookup accepted before close may still be persisting its queue entry.
    await Promise.allSettled([...this.checks.values()]);
    if (this.active) await this.active;
    await Promise.allSettled([...this.encodingJobs.values()]);
    await this.pruning.catch(() => {});
    await this.worker.close();
  }
}

export function nativeMapCacheLimits(env: Record<string, string | undefined>) {
  const integer = (value: string | undefined, fallback: number, minimum: number, maximum: number) => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
  };
  return {
    maxBytes: integer(env.BLOCKCANVAS_MAP_CACHE_MIB, 2048, 64, 16_384) * 1024 * 1024,
    maxEntries: integer(env.BLOCKCANVAS_MAP_CACHE_ENTRIES, 32_768, 128, 131_072),
  };
}

export function nativeMapPrebuildBudget(env: Record<string, string | undefined>) {
  const bounded = (value: string | undefined, fallback: number, minimum: number, maximum: number) => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
  };
  return {
    backgroundDutyPercent: bounded(env.BLOCKCANVAS_MAP_PREBUILD_DUTY_PERCENT, 20, 1, 50),
    backgroundGapMs: bounded(env.BLOCKCANVAS_MAP_PREBUILD_GAP_MS, 500, 100, 60_000),
  };
}

const globalStore = globalThis as typeof globalThis & { __bcNativeMeshStoreV4?: NativeMapStore };
export function getNativeMapStore(sourceRoot: string): NativeMapStore {
  if (process.env.BLOCKCANVAS_MAP_COMPILER === "1") throw new Error("Map preparation belongs to compiler");
  return globalStore.__bcNativeMeshStoreV4 ??= new NativeMapStore({
    cacheDir: path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache"), sourceRoot,
    ...nativeMapCacheLimits(process.env),
    ...nativeMapPrebuildBudget(process.env),
  });
}
