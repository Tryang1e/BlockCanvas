import { MESH_HEADER_BYTES, MESH_MAX_INDICES, MESH_MAX_VERTICES, MESH_VERTEX_BYTES } from "./client-3d";
import { ZONE_MAX_BYTES, validZoneCoordinate, zoneHashHex } from "./zone-mesh";
import { cacheBodyReads, decodeCacheBody, encodeCacheBody } from "./browser-cache-codec";

export type MeshCacheKey = { scope: string; world: string; x: number; z: number; assetsRevision: string; pageRevision?: string };
export type CachedMesh = { revision: string; buffer: ArrayBuffer };
type Metadata = { id: string; world: string; revision: string; bytes: number; accessedAt: number; encoding?: "gzip"; decodedBytes?: number };
type Access = { world: string; revision: string; accessedAt: number };
type CacheOptions = { name?: string; maxBytes?: number; maxEntries?: number };
type PendingWrite = { latest: object; pending: number };
type SharedCacheState = { generation: number; users: number; pendingWrites: number; writes: Map<string, PendingWrite> };

const DATABASE = "blockcanvas-map-mesh-v1";
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_PENDING_WRITES = 64;
const MAX_MESH_BYTES = MESH_HEADER_BYTES + MESH_MAX_VERTICES * MESH_VERTEX_BYTES + MESH_MAX_INDICES * 4;
const HASH = /^[a-f0-9]{64}$/;
// Revocation and competing writes can use different connections to the same cache.
const invalidations = new Map<string, SharedCacheState>();

function validKey(key: MeshCacheKey) {
  return HASH.test(key.scope) && HASH.test(key.assetsRevision) && key.world.length > 0 && key.world.length <= 128 &&
    [key.x, key.z].every(value => Number.isInteger(value) && Math.abs(value) <= 1_875_000) &&
    (key.pageRevision === undefined || (HASH.test(key.pageRevision) && validZoneCoordinate(key.x) && validZoneCoordinate(key.z)));
}
const worldKey = (scope: string, world: string) => JSON.stringify([scope, world]);
const entryKey = (key: MeshCacheKey) => JSON.stringify([key.scope, key.world, key.x, key.z, key.assetsRevision, ...(key.pageRevision ? ["zone-v1", key.pageRevision] : [])]);
const onSuccess = (transaction: IDBTransaction, action: () => void) => () => {
  try { action(); } catch { try { transaction.abort(); } catch { /* Already completed. */ } }
};

function validMetadata(value: unknown): value is Metadata {
  if (!value || typeof value !== "object") return false;
  const entry = value as Metadata;
  return typeof entry.id === "string" && typeof entry.world === "string" && HASH.test(entry.revision) &&
    Number.isInteger(entry.bytes) && entry.bytes >= 1 && entry.bytes <= ZONE_MAX_BYTES &&
    (entry.encoding === "gzip" ? Number.isInteger(entry.decodedBytes) && entry.decodedBytes! >= MESH_HEADER_BYTES &&
      entry.decodedBytes! <= ZONE_MAX_BYTES && entry.bytes < entry.decodedBytes! :
      entry.encoding === undefined && entry.decodedBytes === undefined && entry.bytes >= MESH_HEADER_BYTES) &&
    Number.isFinite(entry.accessedAt) && entry.accessedAt >= 0;
}

/** This is only a storage envelope check. The worker must validate every mesh before rendering. */
function validBody(buffer: unknown, key: MeshCacheKey): buffer is ArrayBuffer {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < MESH_HEADER_BYTES || buffer.byteLength > (key.pageRevision ? ZONE_MAX_BYTES : MAX_MESH_BYTES)) return false;
  const header = new DataView(buffer);
  if (key.pageRevision) return buffer.byteLength >= 256 &&
    ((header.getUint32(0, true) === 0x315a4342 && header.getUint32(4, true) === 1) || (header.getUint32(0, true) === 0x325a4342 && header.getUint32(4, true) === 2)) &&
    header.getUint32(8, true) === buffer.byteLength && header.getInt32(12, true) === key.x && header.getInt32(16, true) === key.z &&
    zoneHashHex(new Uint8Array(buffer), 48) === key.pageRevision && zoneHashHex(new Uint8Array(buffer), 80) === key.assetsRevision;
  return header.getUint32(0, true) === 0x324d4342 && header.getInt32(16, true) === key.x && header.getInt32(20, true) === key.z;
}

/**
 * A best-effort private cache, never an authorization source. Callers must validate the revision
 * with a fresh authorized manifest or HTTP response before displaying it. Browser eviction is allowed.
 * Await put() before transferring/detaching its input buffer to a decoding worker.
 */
export class BrowserMeshCache {
  private database: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase | null> | null = null;
  private finishOpening: (() => void) | null = null;
  private closed = false;
  private unavailable = false;
  private accessClock = 0;
  private transactions = new Set<IDBTransaction>();
  private accesses = new Map<string, Access>();
  private accessTimer: ReturnType<typeof setTimeout> | null = null;
  private flushingAccesses = false;
  private readonly invalidation: SharedCacheState;
  private writes = new Map<object, { id: string; state: PendingWrite }>();
  private readonly name: string;
  private readonly maxBytes: number;
  private readonly maxEntries: number;

  constructor(options: CacheOptions = {}) {
    this.name = options.name || DATABASE;
    this.invalidation = invalidations.get(this.name) || { generation: 0, users: 0, pendingWrites: 0, writes: new Map() };
    this.invalidation.users++; invalidations.set(this.name, this.invalidation);
    this.maxBytes = Number.isFinite(options.maxBytes) ? Math.max(MESH_HEADER_BYTES, Math.min(MAX_BYTES, Math.floor(options.maxBytes!))) : MAX_BYTES;
    this.maxEntries = Number.isFinite(options.maxEntries) ? Math.max(1, Math.min(MAX_ENTRIES, Math.floor(options.maxEntries!))) : MAX_ENTRIES;
  }

  private accessedAt(previous = 0) { return this.accessClock = Math.max(Date.now(), this.accessClock + 1, previous + 1); }

  private releaseWrite(token: object) {
    const write = this.writes.get(token);
    if (!write) return;
    this.writes.delete(token); this.invalidation.pendingWrites--;
    // Retain the latest token while older compressors are still pending, even after
    // that newer writer finishes or closes. Otherwise an old revision could revive.
    if (--write.state.pending === 0 && this.invalidation.writes.get(write.id) === write.state) this.invalidation.writes.delete(write.id);
  }

  private open(): Promise<IDBDatabase | null> {
    if (this.closed || this.unavailable) return Promise.resolve(null);
    let factory: IDBFactory | undefined;
    try { factory = globalThis.indexedDB; } catch { this.unavailable = true; }
    if (!factory) return Promise.resolve(null);
    if (this.database) return Promise.resolve(this.database);
    if (this.opening) return this.opening;
    this.opening = new Promise(resolve => {
      let settled = false;
      const done = (database: IDBDatabase | null) => {
        if (settled) { database?.close(); return; }
        settled = true;
        clearTimeout(timeout);
        this.finishOpening = null;
        if (!database) this.unavailable = true;
        this.database = database;
        resolve(database);
      };
      const timeout = setTimeout(() => done(null), 2000);
      this.finishOpening = () => done(null);
      try {
        const request = factory.open(this.name, 1);
        request.onupgradeneeded = () => {
          if (this.closed || settled) { request.transaction?.abort(); return; }
          const metadata = request.result.createObjectStore("metadata", { keyPath: "id" });
          metadata.createIndex("world", "world");
          request.result.createObjectStore("bodies");
        };
        request.onerror = request.onblocked = () => done(null);
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => this.close();
          database.onclose = () => { if (this.database === database) { this.database = null; this.opening = null; } };
          done(this.closed ? (database.close(), null) : database);
        };
      } catch { done(null); }
    });
    return this.opening;
  }

  private async transaction<T>(fallback: T, action: (transaction: IDBTransaction, result: (value: T) => void) => void,
    mode: IDBTransactionMode = "readwrite", stores = ["metadata", "bodies"]): Promise<T> {
    const database = await this.open();
    if (!database || this.closed) return fallback;
    return new Promise(resolve => {
      let transaction: IDBTransaction;
      try {
        // Meshes are recoverable cache data. A durable disk flush must not block each chunk.
        if (mode === "readwrite") {
          try { transaction = database.transaction(stores, mode, { durability: "relaxed" }); }
          catch { transaction = database.transaction(stores, mode); }
        } else transaction = database.transaction(stores, mode);
      }
      catch { resolve(fallback); return; }
      this.transactions.add(transaction);
      let result = fallback;
      const timeout = setTimeout(() => { try { transaction.abort(); } catch { /* Already completed. */ } }, 4000);
      const finish = (value: T) => { clearTimeout(timeout); this.transactions.delete(transaction); resolve(value); };
      transaction.oncomplete = () => finish(this.closed ? fallback : result);
      transaction.onabort = () => finish(fallback);
      try { action(transaction, value => { result = value; }); }
      catch { try { transaction.abort(); } catch { finish(fallback); } }
    });
  }

  private scheduleAccesses() {
    if (this.closed || this.accessTimer || this.flushingAccesses || !this.accesses.size) return;
    this.accessTimer = setTimeout(() => { this.accessTimer = null; void this.flushAccesses(); }, 500);
    this.accessTimer.unref?.();
  }

  private touch(key: MeshCacheKey, revision: string, previous: number) {
    const id = entryKey(key);
    if (!this.accesses.has(id) && this.accesses.size >= MAX_ENTRIES) this.accesses.delete(this.accesses.keys().next().value!);
    this.accesses.set(id, { world: worldKey(key.scope, key.world), revision, accessedAt: this.accessedAt(previous) });
    this.scheduleAccesses();
  }

  private async flushAccesses() {
    if (this.closed || this.flushingAccesses || !this.accesses.size) return;
    this.flushingAccesses = true;
    const pending = [...this.accesses].slice(0, 128);
    try {
      await this.transaction(undefined, transaction => {
        const metadata = transaction.objectStore("metadata");
        for (const [id, access] of pending) {
          const request = metadata.get(id);
          request.onsuccess = onSuccess(transaction, () => {
            const entry: unknown = request.result;
            // A delayed touch cannot recreate an eviction or overwrite a newer mesh revision.
            if (validMetadata(entry) && entry.id === id && entry.world === access.world && entry.revision === access.revision && entry.accessedAt < access.accessedAt) {
              metadata.put({ ...entry, accessedAt: access.accessedAt });
            }
          });
        }
      }, "readwrite", ["metadata"]);
    } finally {
      for (const [id, access] of pending) if (this.accesses.get(id) === access) this.accesses.delete(id);
      this.flushingAccesses = false;
      this.scheduleAccesses();
    }
  }

  private recent(entry: Metadata): Metadata {
    const access = this.accesses.get(entry.id);
    return access && access.world === entry.world && access.revision === entry.revision
      ? { ...entry, accessedAt: Math.max(entry.accessedAt, access.accessedAt) } : entry;
  }

  async get(key: MeshCacheKey): Promise<CachedMesh | null> {
    if (!validKey(key)) return null;
    const generation = this.invalidation.generation, current = () => !this.closed && generation === this.invalidation.generation;
    return cacheBodyReads.run(null, current, async (): Promise<CachedMesh | null> => {
      type Stored = { metadata: Metadata; buffer: ArrayBuffer };
      const stored = await this.transaction<Stored | null>(null, (transaction, result) => {
        const metadata = transaction.objectStore("metadata"), bodies = transaction.objectStore("bodies"), id = entryKey(key);
        const request = metadata.get(id);
        request.onsuccess = onSuccess(transaction, () => {
          const entry: unknown = request.result;
          if (!validMetadata(entry) || entry.id !== id || entry.world !== worldKey(key.scope, key.world) || (key.pageRevision && entry.revision !== key.pageRevision)) return;
          const body = bodies.get(id);
          body.onsuccess = onSuccess(transaction, () => {
            if (!(body.result instanceof ArrayBuffer) || body.result.byteLength !== entry.bytes) return;
            result({ metadata: entry, buffer: body.result });
          });
        });
      }, "readonly");
      if (!stored || !current()) return null;
      // Never hold an IDB transaction open while waiting for the native codec.
      const buffer = stored.metadata.encoding === "gzip"
        ? await decodeCacheBody(stored.buffer, stored.metadata.decodedBytes!, key.pageRevision ? ZONE_MAX_BYTES : MAX_MESH_BYTES, current)
        : stored.buffer;
      if (!current() || !validBody(buffer, key)) return null;
      this.touch(key, stored.metadata.revision, stored.metadata.accessedAt);
      return { revision: stored.metadata.revision, buffer };
    });
  }

  /** Batch validators read only metadata; recover one body after server authorization. */
  async getRevision(key: MeshCacheKey): Promise<string | null> {
    return (await this.getRevisions([key]))[0];
  }

  /** One small read transaction for an entire request batch; no payload clones or write lock. */
  async getRevisions(keys: readonly MeshCacheKey[]): Promise<(string | null)[]> {
    const empty = keys.map(() => null);
    if (!keys.length || keys.length > 64 || !keys.some(validKey)) return empty;
    return this.transaction<(string | null)[]>(empty, (transaction, result) => {
      const values: (string | null)[] = keys.map(() => null), metadata = transaction.objectStore("metadata");
      result(values);
      keys.forEach((key, index) => {
        if (!validKey(key)) return;
        const id = entryKey(key), request = metadata.get(id);
        request.onsuccess = onSuccess(transaction, () => {
          const entry: unknown = request.result;
          if (validMetadata(entry) && entry.id === id && entry.world === worldKey(key.scope, key.world) && (!key.pageRevision || entry.revision === key.pageRevision)) values[index] = entry.revision;
        });
      });
    }, "readonly", ["metadata"]);
  }

  async put(key: MeshCacheKey, value: CachedMesh): Promise<void> {
    if (this.closed || this.invalidation.pendingWrites >= MAX_PENDING_WRITES || !validKey(key) || !HASH.test(value.revision) || (key.pageRevision && key.pageRevision !== value.revision) || !validBody(value.buffer, key)) return;
    const id = entryKey(key), token = {}, generation = this.invalidation.generation;
    const state = this.invalidation.writes.get(id) || { latest: token, pending: 0 };
    state.latest = token; state.pending++;
    this.invalidation.writes.set(id, state); this.invalidation.pendingWrites++;
    this.writes.set(token, { id, state });
    const current = () => !this.closed && generation === this.invalidation.generation && this.writes.has(token) && state.latest === token;
    try {
      if (!await this.open() || !current()) return;
      const stored = await encodeCacheBody(value.buffer, current);
      if (!current() || stored.buffer.byteLength > this.maxBytes) return;
      const store = () => this.transaction(false, (transaction, result) => {
        const metadata = transaction.objectStore("metadata"), bodies = transaction.objectStore("bodies"), id = entryKey(key);
        const request = metadata.getAll();
        request.onsuccess = onSuccess(transaction, () => {
          if (!current()) { transaction.abort(); return; }
          // Read only small metadata records; eviction never deserializes every cached mesh.
          const entries: Metadata[] = [];
          for (const entry of request.result) {
            if (validMetadata(entry)) { if (entry.id !== id) entries.push(this.recent(entry)); }
            else if (typeof entry?.id === "string") { metadata.delete(entry.id); bodies.delete(entry.id); }
          }
          entries.sort((a, b) => a.accessedAt - b.accessedAt || a.id.localeCompare(b.id));
          let bytes = entries.reduce((sum, entry) => sum + entry.bytes, stored.buffer.byteLength), count = entries.length + 1;
          for (const entry of entries) {
            if (bytes <= this.maxBytes && count <= this.maxEntries) break;
            metadata.delete(entry.id); bodies.delete(entry.id); bytes -= entry.bytes; count--;
          }
          metadata.put({ id, world: worldKey(key.scope, key.world), revision: value.revision, bytes: stored.buffer.byteLength, accessedAt: this.accessedAt(),
            ...(stored.encoding ? { encoding: stored.encoding, decodedBytes: stored.decodedBytes } : {}) } satisfies Metadata);
          bodies.put(stored.buffer, id);
          result(true);
        });
      });
      if (await store() || !current()) return;
      // A browser quota may be lower than our budget. Free old entries, then retry once.
      await this.transaction(undefined, transaction => {
        const metadata = transaction.objectStore("metadata"), bodies = transaction.objectStore("bodies");
        const request = metadata.getAll();
        request.onsuccess = onSuccess(transaction, () => {
          if (!current()) { transaction.abort(); return; }
          const entries = (request.result as Metadata[]).filter(validMetadata).map(entry => this.recent(entry)).sort((a, b) => a.accessedAt - b.accessedAt);
          let freed = 0;
          for (const entry of entries) {
            if (freed >= Math.max(stored.buffer.byteLength, this.maxBytes / 4)) break;
            metadata.delete(entry.id); bodies.delete(entry.id); freed += entry.bytes;
          }
        });
      });
      if (current()) await store();
    } finally { this.releaseWrite(token); }
  }

  async delete(key: MeshCacheKey): Promise<void> {
    if (this.closed || !validKey(key)) return;
    this.invalidation.generation++;
    this.accesses.delete(entryKey(key));
    await this.transaction(undefined, transaction => {
      const id = entryKey(key);
      transaction.objectStore("metadata").delete(id); transaction.objectStore("bodies").delete(id);
    });
  }

  async deleteWorld(scope: string, world: string): Promise<void> {
    if (this.closed || !HASH.test(scope) || !world || world.length > 128) return;
    this.invalidation.generation++;
    for (const [id, access] of this.accesses) if (access.world === worldKey(scope, world)) this.accesses.delete(id);
    await this.transaction(undefined, transaction => {
      const metadata = transaction.objectStore("metadata"), bodies = transaction.objectStore("bodies");
      const request = metadata.index("world").openCursor(worldKey(scope, world));
      request.onsuccess = onSuccess(transaction, () => {
        const cursor = request.result;
        if (!cursor) return;
        bodies.delete(cursor.primaryKey); cursor.delete(); cursor.continue();
      });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const token of this.writes.keys()) this.releaseWrite(token);
    if (--this.invalidation.users === 0 && invalidations.get(this.name) === this.invalidation) invalidations.delete(this.name);
    if (this.accessTimer) clearTimeout(this.accessTimer);
    this.accessTimer = null;
    this.accesses.clear();
    this.finishOpening?.();
    for (const transaction of this.transactions) { try { transaction.abort(); } catch { /* Already completed. */ } }
    this.transactions.clear();
    this.database?.close(); this.database = null;
  }
}
