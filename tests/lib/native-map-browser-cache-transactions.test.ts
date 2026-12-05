import test from "node:test";
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { BrowserMeshCache, type MeshCacheKey } from "../../src/lib/native-map/browser-mesh-cache.ts";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import { decodeZonePage } from "../../src/lib/native-map/zone-mesh.ts";
import { expandQuadInstances } from "../../src/lib/native-map/quad-instances.ts";

const base: MeshCacheKey = { scope: "a".repeat(64), world: "void", x: 10, z: -4, assetsRevision: "b".repeat(64) };
const revision = "c".repeat(64), revised = "d".repeat(64);
const id = (key: MeshCacheKey) => JSON.stringify([key.scope, key.world, key.x, key.z, key.assetsRevision, ...(key.pageRevision ? ["zone-v1", key.pageRevision] : [])]);
const world = (key: MeshCacheKey) => JSON.stringify([key.scope, key.world]);
const body = (key: MeshCacheKey, bytes = 64) => {
  const value = new ArrayBuffer(bytes), header = new DataView(value);
  header.setUint32(0, 0x324d4342, true); header.setInt32(16, key.x, true); header.setInt32(20, key.z, true);
  return value;
};

/** Transaction test double: enforces readonly writes, atomic aborts and request/commit ordering. */
class MemoryDatabase {
  metadata = new Map<string, unknown>();
  bodies = new Map<string, unknown>();
  calls: { stores: string[]; mode: string; durability?: string }[] = [];
  operations: { store: string; operation: string }[] = [];
  rejectOptions = false;
  failBodyWrites = 0;
  close() { }
  transaction(stores: string[], mode: string, options?: { durability: string }) {
    this.calls.push({ stores, mode, durability: options?.durability });
    if (options && this.rejectOptions) throw new TypeError("Old browser transaction overload");
    const maps = { metadata: new Map(this.metadata), bodies: new Map(this.bodies) };
    let active = true, pending = 0;
    const transaction = {
      oncomplete: null as (() => void) | null, onabort: null as (() => void) | null,
      abort() { if (active) { active = false; queueMicrotask(() => transaction.onabort?.()); } },
      objectStore: (name: string) => {
        assert.ok(stores.includes(name), "A transaction must declare each accessed store");
        const map = maps[name as keyof typeof maps];
        const request = (operation: string, action: () => unknown, write = false) => {
          assert.ok(active, "No requests after transaction completion");
          if (write && mode === "readonly") throw new Error("ReadonlyError");
          this.operations.push({ store: name, operation });
          pending++;
          const result = { result: undefined as unknown, onsuccess: null as (() => void) | null };
          queueMicrotask(() => {
            if (!active) return;
            result.result = action(); result.onsuccess?.(); pending--; finish();
          });
          return result;
        };
        return {
          get: (key: string) => request("get", () => structuredClone(map.get(key))),
          getAll: () => request("getAll", () => structuredClone([...map.values()])),
          put: (value: unknown, key?: string) => {
            if (name === "bodies" && this.failBodyWrites > 0) { this.failBodyWrites--; throw new DOMException("Test quota", "QuotaExceededError"); }
            return request("put", () => { map.set(key ?? (value as { id: string }).id, structuredClone(value)); }, true);
          },
          delete: (key: string) => request("delete", () => { map.delete(key); }, true),
          index: (index: string) => {
            assert.equal(index, "world");
            return { openCursor: (query: string) => {
              const keys = [...map].filter(([, value]) => (value as { world: string }).world === query).map(([key]) => key);
              let position = 0;
              const cursor = (): unknown => position >= keys.length ? null : {
                primaryKey: keys[position],
                delete: () => { const key = keys[position]; return request("delete", () => map.delete(key), true); },
                continue: () => request("continue", () => { position++; pendingCursor.result = cursor(); pendingCursor.onsuccess?.(); }),
              };
              const pendingCursor = request("openCursor", cursor);
              return pendingCursor;
            } };
          },
        };
      },
    };
    const finish = () => queueMicrotask(() => {
      if (!active || pending) return;
      active = false;
      if (mode === "readwrite") {
        if (stores.includes("metadata")) this.metadata = maps.metadata;
        if (stores.includes("bodies")) this.bodies = maps.bodies;
      }
      transaction.oncomplete?.();
    });
    finish();
    return transaction;
  }
  seed(key: MeshCacheKey, token = revision, accessedAt = 1) {
    this.metadata.set(id(key), { id: id(key), world: world(key), revision: token, bytes: 64, accessedAt });
    this.bodies.set(id(key), body(key));
  }
}

function cacheFor(database: MemoryDatabase, options: { maxEntries?: number; maxBytes?: number } = {}) {
  const cache = new BrowserMeshCache(options);
  Reflect.set(cache, "database", database);
  // Keep the fixture independent of the browser's open/version-upgrade mechanism.
  Reflect.set(cache, "open", async () => database as unknown as IDBDatabase);
  return cache;
}

test("eight cache validators use one readonly metadata transaction and never clone mesh bodies", async () => {
  const database = new MemoryDatabase(), keys = Array.from({ length: 8 }, (_, index) => ({ ...base, x: base.x + index }));
  keys.forEach(key => database.seed(key));
  const cache = cacheFor(database);
  try {
    assert.deepEqual(await cache.getRevisions(keys), keys.map(() => revision));
    assert.deepEqual(database.calls, [{ stores: ["metadata"], mode: "readonly", durability: undefined }]);
    assert.deepEqual(database.operations, keys.map(() => ({ store: "metadata", operation: "get" })));
    assert.equal(await cache.getRevision({ ...base, scope: "e".repeat(64) }), null);
    assert.equal(await cache.getRevision({ ...base, assetsRevision: "f".repeat(64) }), null);
  } finally { cache.close(); }
});

test("batch validator keeps order, rejects corrupt identities and bounds the query count", async () => {
  const database = new MemoryDatabase(), other = { ...base, x: 11 };
  database.seed(base); database.seed(other, revised);
  const metadata = database.metadata.get(id(other)) as Record<string, unknown>;
  database.metadata.set(id(other), { ...metadata, world: world({ ...other, scope: "e".repeat(64) }) });
  const cache = cacheFor(database);
  try {
    assert.deepEqual(await cache.getRevisions([other, base, { ...base, x: 12 }, base]), [null, revision, null, revision]);
    const before = database.calls.length;
    assert.deepEqual(await cache.getRevisions(Array(65).fill(base)), Array(65).fill(null));
    assert.deepEqual(await cache.getRevisions([]), []);
    assert.equal(database.calls.length, before);
  } finally { cache.close(); }
});

test("body recovery is readonly and pending LRU touches protect a recently read mesh before a write", async () => {
  const database = new MemoryDatabase(), b = { ...base, x: 11 }, c = { ...base, x: 12 };
  database.seed(base, revision, 1); database.seed(b, revision, 2);
  const cache = cacheFor(database, { maxEntries: 2, maxBytes: 256 });
  try {
    const restored = await cache.get(base);
    assert.equal(restored?.revision, revision);
    assert.deepEqual(database.calls, [{ stores: ["metadata", "bodies"], mode: "readonly", durability: undefined }]);
    assert.ok(database.operations.every(operation => operation.operation === "get"));
    await cache.put(c, { revision, buffer: body(c) });
    assert.ok(database.bodies.has(id(base)), "Hot mesh survives even before the debounced LRU flush");
    assert.ok(!database.bodies.has(id(b)), "Least recently read mesh is evicted");
    assert.ok(database.bodies.has(id(c)));
    assert.equal(database.calls.at(-1)?.durability, "relaxed");
  } finally { cache.close(); }
});

test("delayed touches update metadata only and cannot overwrite a newer revision or resurrect deletion", async () => {
  const database = new MemoryDatabase(), b = { ...base, x: 11 }, c = { ...base, x: 12 };
  database.seed(base); database.seed(b); database.seed(c);
  const cache = cacheFor(database);
  try {
    await cache.get(base); await cache.get(b); await cache.get(c);
    database.seed(base, revised, 5);
    database.metadata.delete(id(b)); database.bodies.delete(id(b));
    const before = database.calls.length;
    await sleep(550);
    assert.equal(database.calls.length, before + 1, "Three reads share one LRU write transaction");
    assert.deepEqual(database.calls.at(-1), { stores: ["metadata"], mode: "readwrite", durability: "relaxed" });
    assert.equal((database.metadata.get(id(base)) as { revision: string }).revision, revised);
    assert.equal(database.metadata.has(id(b)), false);
    assert.ok((database.metadata.get(id(c)) as { accessedAt: number }).accessedAt > 1);
  } finally { cache.close(); }
});

test("corrupt bodies remain misses and compatible writes work when relaxed durability is unsupported", async () => {
  const database = new MemoryDatabase(); database.seed(base);
  database.bodies.set(id(base), body({ ...base, x: 12 }));
  database.rejectOptions = true;
  const cache = cacheFor(database);
  try {
    assert.equal(await cache.get(base), null);
    await cache.put(base, { revision: revised, buffer: body(base) });
    assert.equal((await cache.get(base))?.revision, revised);
    assert.ok(database.calls.some(call => call.mode === "readwrite" && call.durability === undefined));
  } finally { cache.close(); }
});

test("closing during readonly recovery returns a miss and cancels deferred LRU writes", async () => {
  const database = new MemoryDatabase(); database.seed(base);
  const cache = cacheFor(database);
  const pending = cache.get(base); cache.close();
  assert.equal(await pending, null);
  assert.deepEqual(await cache.getRevisions([base]), [null]);
  assert.equal(database.calls.length, 0);
});

const zoneBody = (key: MeshCacheKey, bytes = 1280) => {
  const result = new ArrayBuffer(bytes), data = new DataView(result), raw = new Uint8Array(result);
  data.setUint32(0, 0x315a4342, true); data.setUint32(4, 1, true); data.setUint32(8, bytes, true);
  data.setInt32(12, key.x, true); data.setInt32(16, key.z, true);
  raw.set(Buffer.from(key.pageRevision!, "hex"), 48); raw.set(Buffer.from(key.assetsRevision, "hex"), 80);
  return result;
};

test("two zone pages and a legacy chunk at the same coordinates have distinct persistent namespaces", async () => {
  const database = new MemoryDatabase(), first = { ...base, pageRevision: revision }, second = { ...base, pageRevision: revised };
  const cache = cacheFor(database);
  try {
    await cache.put(base, { revision, buffer: body(base) });
    await cache.put(first, { revision, buffer: zoneBody(first) });
    await cache.put(second, { revision: revised, buffer: zoneBody(second) });
    assert.equal(database.metadata.size, 3); assert.equal(database.bodies.size, 3);
    assert.equal((await cache.get(base))?.buffer.byteLength, 64);
    assert.equal((await cache.get(first))?.revision, revision); assert.equal((await cache.get(second))?.revision, revised);
    assert.deepEqual(await cache.getRevisions([second, base, first]), [revised, revision, revision]);
    assert.equal(await cache.get({ ...first, scope: "e".repeat(64) }), null);
  } finally { cache.close(); }
});

test("zone pages and chunks share a single LRU byte budget without duplicate namespace accounting", async () => {
  const database = new MemoryDatabase(), first = { ...base, pageRevision: revision }, second = { ...base, pageRevision: revised };
  const cache = cacheFor(database, { maxBytes: 1344, maxEntries: 3 });
  try {
    await cache.put(first, { revision, buffer: zoneBody(first) });
    await cache.put(base, { revision, buffer: body(base) });
    await cache.get(base);
    await cache.put(second, { revision: revised, buffer: zoneBody(second) });
    assert.equal(await cache.get(first), null, "The older zone is evicted to admit the new page");
    assert.ok(await cache.get(base), "A recently read chunk survives the same shared LRU eviction");
    assert.ok(await cache.get(second)); assert.equal(database.metadata.size, 2);
    assert.equal([...database.metadata.values()].reduce((sum: number, entry) => sum + (entry as { bytes: number }).bytes, 0), 1344);
  } finally { cache.close(); }
});

test("world revocation purges every zone page and chunk for only that viewer", async () => {
  const database = new MemoryDatabase(), first = { ...base, pageRevision: revision }, second = { ...base, pageRevision: revised }, other = { ...first, scope: "e".repeat(64) };
  const cache = cacheFor(database);
  try {
    await cache.put(base, { revision, buffer: body(base) });
    for (const key of [first, second, other]) await cache.put(key, { revision: key.pageRevision, buffer: zoneBody(key) });
    await cache.get(first); await cache.get(other);
    await cache.deleteWorld(base.scope, base.world);
    assert.equal(await cache.get(base), null); assert.equal(await cache.get(first), null); assert.equal(await cache.get(second), null);
    assert.ok(await cache.get(other)); assert.equal(database.metadata.size, 1); assert.equal(database.bodies.size, 1);
  } finally { cache.close(); }
});

test("zone cache rejects wrong page/atlas hashes, coordinate ranges, and corrupted persisted revisions", async () => {
  const database = new MemoryDatabase(), key = { ...base, pageRevision: revision };
  const cache = cacheFor(database);
  try {
    await cache.put(key, { revision, buffer: zoneBody({ ...key, pageRevision: revised }) });
    await cache.put(key, { revision, buffer: zoneBody({ ...key, assetsRevision: "e".repeat(64) }) });
    const outOfRange = { ...key, x: 937_501 };
    await cache.put(outOfRange, { revision, buffer: zoneBody(outOfRange) });
    assert.equal(database.metadata.size, 0);
    await cache.put(key, { revision, buffer: zoneBody(key) });
    database.metadata.set(id(key), { ...(database.metadata.get(id(key)) as object), revision: revised });
    assert.equal(await cache.getRevision(key), null); assert.equal(await cache.get(key), null);
  } finally { cache.close(); }
});

test("compact wire bodies persist once and reopen without expansion beside legacy pages", async () => {
  const database = new MemoryDatabase(), raw = Buffer.alloc(64 + 4 * 64 + 6 * 4);
  raw.write("BCM2"); raw.writeUInt32LE(2, 4); raw.writeUInt32LE(4, 8); raw.writeUInt32LE(6, 12);
  raw.writeInt32LE(base.x * 2, 16); raw.writeInt32LE(base.z * 2, 20);
  new Uint32Array(raw.buffer, raw.byteOffset + 320, 6).set([0, 1, 2, 0, 2, 3]);
  const pages = [false, true].map(compact => encodeZonePages({ zoneX: base.x, zoneZ: base.z, assetsRevision: base.assetsRevision, compact,
    members: [{ buffer: raw, revision: geometryRevision(raw) }] }).pages[0]);
  const first = cacheFor(database);
  for (const page of pages) await first.put({ ...base, pageRevision: page.revision }, { revision: page.revision, buffer: page.bytes.buffer as ArrayBuffer });
  first.close(); const reopened = cacheFor(database);
  try {
    for (const page of pages) {
      const cached = await reopened.get({ ...base, pageRevision: page.revision }); assert.ok(cached);
      assert.deepEqual(new Uint8Array(cached.buffer), page.bytes);
      const decoded = decodeZonePage(cached.buffer, { compact: true });
      assert.equal(decoded.quadsOnly, true, "Canonical old and new wire formats both return only the GPU representation");
      if (page.format === 2) assert.equal(decoded.quads?.data.buffer, cached.buffer);
      else assert.notEqual(decoded.quads?.data.buffer, cached.buffer, "Packing old wire data must not modify its persistent source body");
      const expanded = expandQuadInstances(decoded.quads!), original = decodeZonePage(cached.buffer, { compact: false });
      assert.deepEqual(expanded.vertices, original.vertices);
      assert.deepEqual(expanded.indices, original.indices);
      assert.deepEqual(expanded.slots, original.slots);
    }
    assert.equal([...database.metadata.values()].reduce((sum: number, entry) => sum + (entry as { bytes: number }).bytes, 0), pages.reduce((sum, page) => sum + page.bytes.length, 0));
    await reopened.deleteWorld(base.scope, base.world); assert.equal(database.bodies.size, 0);
  } finally { reopened.close(); }
});

test("lossless compressed zone pages share the unchanged stored-byte budget with legacy bodies after reopen", async () => {
  const database = new MemoryDatabase(), first = { ...base, pageRevision: revision }, second = { ...base, pageRevision: revised };
  const one = zoneBody(first, 256 * 1024), two = zoneBody(second, 256 * 1024);
  const cache = cacheFor(database, { maxBytes: 4096, maxEntries: 3 });
  await cache.put(base, { revision, buffer: body(base) });
  await cache.put(first, { revision, buffer: one });
  await cache.put(second, { revision: revised, buffer: two });
  const metadata = [...database.metadata.values()] as { bytes: number; decodedBytes?: number; encoding?: string }[];
  assert.equal(metadata.length, 3, "More than half a MiB of detail fits in a 4KiB test budget without evicting the legacy mesh");
  assert.ok(metadata.reduce((sum, entry) => sum + entry.bytes, 0) <= 4096);
  assert.equal(metadata.filter(entry => entry.encoding === "gzip" && entry.decodedBytes === 256 * 1024).length, 2);
  for (const [key, bytes] of database.bodies) assert.equal((bytes as ArrayBuffer).byteLength, (database.metadata.get(key) as { bytes: number }).bytes);
  cache.close();
  const reopened = cacheFor(database, { maxBytes: 4096, maxEntries: 3 });
  try {
    assert.deepEqual(new Uint8Array((await reopened.get(first))!.buffer), new Uint8Array(one));
    assert.deepEqual(new Uint8Array((await reopened.get(second))!.buffer), new Uint8Array(two));
    assert.ok(await reopened.get(base));
    assert.equal(await reopened.get({ ...first, scope: "e".repeat(64) }), null);
    assert.deepEqual(await reopened.getRevisions([first, second]), [revision, revised]);
  } finally { reopened.close(); }
});

test("compressed storage corruption and invalid expansion metadata never reach the geometry worker", async () => {
  const database = new MemoryDatabase(), key = { ...base, pageRevision: revision };
  const cache = cacheFor(database);
  try {
    await cache.put(key, { revision, buffer: zoneBody(key, 64 * 1024) });
    const original = structuredClone(database.metadata.get(id(key))) as Record<string, unknown>;
    assert.equal(original.encoding, "gzip");
    for (const patch of [{ encoding: "unknown" }, { decodedBytes: 64 * 1024 * 1024 }, { decodedBytes: 16 * 1024 }, { bytes: 3 }]) {
      database.metadata.set(id(key), { ...original, ...patch });
      assert.equal(await cache.get(key), null);
    }
    database.metadata.set(id(key), original);
    const payload = database.bodies.get(id(key)) as ArrayBuffer;
    new Uint8Array(payload)[0] = 0;
    assert.equal(await cache.get(key), null);
    await cache.put(key, { revision, buffer: zoneBody(key, 64 * 1024) });
    assert.ok(await cache.get(key), "A fresh authorized page repairs the corrupt cache entry");
  } finally { cache.close(); }
});

test("incompressible oversized input does not evict useful cached detail; compressed quota retry remains atomic", async () => {
  const database = new MemoryDatabase(), key = { ...base, pageRevision: revision }, noisy = { ...base, x: 11 };
  const cache = cacheFor(database, { maxBytes: 4096 });
  try {
    await cache.put(key, { revision, buffer: zoneBody(key, 64 * 1024) });
    const random = body(noisy, 32 * 1024); randomFillSync(new Uint8Array(random, 64));
    await cache.put(noisy, { revision, buffer: random });
    assert.equal(await cache.get(noisy), null); assert.ok(await cache.get(key));
    database.failBodyWrites = 1;
    const next = { ...key, pageRevision: revised };
    await cache.put(next, { revision: revised, buffer: zoneBody(next, 96 * 1024) });
    assert.deepEqual(new Uint8Array((await cache.get(next))!.buffer), new Uint8Array(zoneBody(next, 96 * 1024)));
    for (const [entryId, metadata] of database.metadata) {
      assert.equal((database.bodies.get(entryId) as ArrayBuffer).byteLength, (metadata as { bytes: number }).bytes,
        "An aborted compressed write cannot commit only its metadata");
    }
  } finally { cache.close(); }
});

test("revocation from another connection during compression cannot recreate deleted private world data", async () => {
  const database = new MemoryDatabase(), cache = cacheFor(database), purger = cacheFor(database), original = globalThis.CompressionStream;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  globalThis.CompressionStream = class {
    readable: ReadableStream; writable: WritableStream;
    constructor() {
      const stream = new TransformStream({ async transform(chunk, controller) { await blocked; controller.enqueue(chunk); } });
      this.readable = stream.readable; this.writable = stream.writable;
    }
  } as typeof CompressionStream;
  try {
    const pending = cache.put(base, { revision, buffer: body(base, 32 * 1024) });
    await sleep(0);
    await purger.deleteWorld(base.scope, base.world);
    purger.close();
    release(); await pending;
    assert.equal(database.metadata.size, 0); assert.equal(database.bodies.size, 0);
  } finally { release(); globalThis.CompressionStream = original; cache.close(); purger.close(); }
});

test("a slower old compression cannot overwrite a newer cached chunk revision", async () => {
  const database = new MemoryDatabase(), cache = cacheFor(database), original = globalThis.CompressionStream;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  globalThis.CompressionStream = class {
    readable: ReadableStream; writable: WritableStream;
    constructor() {
      const stream = new TransformStream({ async transform(chunk, controller) { await blocked; controller.enqueue(chunk); } });
      this.readable = stream.readable; this.writable = stream.writable;
    }
  } as typeof CompressionStream;
  try {
    const stale = cache.put(base, { revision, buffer: body(base, 32 * 1024) });
    await sleep(0);
    await cache.put(base, { revision: revised, buffer: body(base) });
    release(); await stale;
    const restored = await cache.get(base);
    assert.equal(restored?.revision, revised); assert.equal(restored?.buffer.byteLength, 64);
  } finally { release(); globalThis.CompressionStream = original; cache.close(); }
});

test("a newer revision survives an older compressor on another connection, even after the newer connection closes", async () => {
  for (const closeNewer of [false, true]) {
    const database = new MemoryDatabase(), older = cacheFor(database), newer = cacheFor(database), original = globalThis.CompressionStream;
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    globalThis.CompressionStream = class {
      readable: ReadableStream; writable: WritableStream;
      constructor() {
        const stream = new TransformStream({ async transform(chunk, controller) { await blocked; controller.enqueue(chunk); } });
        this.readable = stream.readable; this.writable = stream.writable;
      }
    } as typeof CompressionStream;
    try {
      const stale = older.put(base, { revision, buffer: body(base, 32 * 1024) });
      await sleep(0);
      await newer.put(base, { revision: revised, buffer: body(base) });
      assert.equal(await newer.getRevision(base), revised);
      if (closeNewer) newer.close();
      release(); await stale;
      const restored = await older.get(base);
      assert.equal(restored?.revision, revised); assert.equal(restored?.buffer.byteLength, 64);
      const state = Reflect.get(older, "invalidation") as { pendingWrites: number; writes: Map<string, unknown> };
      assert.equal(state.pendingWrites, 0); assert.equal(state.writes.size, 0, "Settled writers cannot retain one tombstone per cached entry");
    } finally { release(); globalThis.CompressionStream = original; older.close(); newer.close(); }
  }
});

test("closing a pending newer connection cannot revive an older write and cleanup is idempotent", async () => {
  const database = new MemoryDatabase(), older = cacheFor(database), newer = cacheFor(database), original = globalThis.CompressionStream;
  let releaseCompression!: () => void, releaseOpen!: () => void;
  const compressed = new Promise<void>(resolve => { releaseCompression = resolve; }), opened = new Promise<void>(resolve => { releaseOpen = resolve; });
  globalThis.CompressionStream = class {
    readable: ReadableStream; writable: WritableStream;
    constructor() {
      const stream = new TransformStream({ async transform(chunk, controller) { await compressed; controller.enqueue(chunk); } });
      this.readable = stream.readable; this.writable = stream.writable;
    }
  } as typeof CompressionStream;
  Reflect.set(newer, "open", async () => { await opened; return database as unknown as IDBDatabase; });
  try {
    const stale = older.put(base, { revision, buffer: body(base, 32 * 1024) });
    await sleep(0);
    const latest = newer.put(base, { revision: revised, buffer: body(base) });
    const state = Reflect.get(older, "invalidation") as { pendingWrites: number; writes: Map<string, unknown> };
    assert.equal(state.pendingWrites, 2); assert.equal(state.writes.size, 1);
    newer.close(); newer.close();
    assert.equal(state.pendingWrites, 1); assert.equal(state.writes.size, 1, "An older pending writer retains the newer cancellation marker");
    releaseCompression(); releaseOpen(); await Promise.all([stale, latest]);
    assert.equal(database.metadata.size, 0); assert.equal(database.bodies.size, 0);
    assert.equal(state.pendingWrites, 0); assert.equal(state.writes.size, 0);
    await older.put(base, { revision: revised, buffer: body(base) });
    assert.equal(await older.getRevision(base), revised, "New requests can cache normally after both earlier writers settle");
  } finally { releaseCompression(); releaseOpen(); globalThis.CompressionStream = original; older.close(); newer.close(); }
});

test("pending write arbitration is bounded across connections and closing releases only that connection's tokens", async () => {
  const database = new MemoryDatabase(), first = cacheFor(database), second = cacheFor(database);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  for (const cache of [first, second]) Reflect.set(cache, "open", async () => { await blocked; return database as unknown as IDBDatabase; });
  const pending: Promise<void>[] = [];
  try {
    for (let index = 0; index < 80; index++) {
      const key = { ...base, x: base.x + index };
      pending.push((index % 2 ? first : second).put(key, { revision, buffer: body(key) }));
    }
    const state = Reflect.get(first, "invalidation") as { generation: number; pendingWrites: number; writes: Map<string, unknown> };
    assert.equal(state.pendingWrites, 64); assert.equal(state.writes.size, 64);
    first.close(); assert.equal(state.pendingWrites, 32); assert.equal(state.writes.size, 32);
    const generation = state.generation;
    await first.delete(base); await first.deleteWorld(base.scope, base.world);
    assert.equal(state.generation, generation, "Closed cache methods cannot invalidate a live connection");
    second.close(); assert.equal(state.pendingWrites, 0); assert.equal(state.writes.size, 0);
    release(); await Promise.all(pending);
    assert.equal(state.pendingWrites, 0); assert.equal(state.writes.size, 0);
    assert.equal(database.metadata.size, 0, "No late open completion revives a closed writer");
    const reopened = cacheFor(database);
    try {
      await reopened.put(base, { revision: revised, buffer: body(base) });
      assert.equal(await reopened.getRevision(base), revised);
    } finally { reopened.close(); }
  } finally { release(); await Promise.all(pending); first.close(); second.close(); }
});
