import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { NativeMapZoneStore } from "../../src/lib/native-map/zone-store.ts";
import { ZoneAssemblyWorker, type ZoneAssemblyInput } from "../../src/lib/native-map/zone-worker-runtime.ts";
import { SavedChunkIndex } from "../../src/lib/native-map/saved-chunks.ts";
import { currentSourceIdentity } from "../../src/lib/native-map/source-stamp.ts";
import { geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import { decodeZonePage } from "../../src/lib/native-map/zone-mesh.ts";
import { NativeMapStore, type PreparedMapArtifact, type PreparedMapChange } from "../../src/lib/native-map/store.ts";
import { awaitMapTask } from "../../src/lib/native-map/request-abort.ts";

const ASSETS = "a".repeat(64);
const require = createRequire(import.meta.url);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
function mesh(x: number, z: number, height = 65, timestamp = 1000) {
  const bytes = Buffer.alloc(64 + 4 * 64 + 6 * 4);
  bytes.writeUInt32LE(0x324d4342, 0); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(4, 8); bytes.writeUInt32LE(6, 12);
  bytes.writeInt32LE(x, 16); bytes.writeInt32LE(z, 20); bytes.writeFloatLE(0, 24); bytes.writeFloatLE(height, 28); bytes.writeFloatLE(height, 32); bytes.writeDoubleLE(timestamp, 40);
  const vertices = new Float32Array(bytes.buffer, bytes.byteOffset + 64, 64);
  for (const [i, [px, pz]] of [[0, 0], [0, 16], [16, 16], [16, 0]].entries()) vertices.set([px, height, pz, 0, 1, 0, .2, .3, .4, px, pz, .1, .1, .1, .1, 0], i * 16);
  new Uint32Array(bytes.buffer, bytes.byteOffset + 320, 6).set([0, 1, 2, 0, 2, 3]);
  return bytes;
}

async function fixture(t: { after(fn: () => Promise<void>): void }, coordinates: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1]]) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-zone-store-")));
  const directory = path.join(root, "world", "region"), cacheDir = path.join(root, "cache"), regionFile = path.join(directory, "r.0.0.mca");
  await Promise.all([mkdir(directory, { recursive: true }), mkdir(cacheDir)]);
  const entries = new Map<string, PreparedMapArtifact>(), listeners = new Set<(change: PreparedMapChange) => void>(), waiting = new Set<string>();
  const workers: ZoneAssemblyWorker[] = [], stores: NativeMapZoneStore[] = [];
  let assemblies = 0, prepares = 0, visiblePrepares = 0, admitted = true, beforeAssemble: ((input: ZoneAssemblyInput) => Promise<void>) | undefined;
  async function writeRegion(coords = coordinates, marker = 0) {
    const bytes = Buffer.alloc((coords.length + 2) * 4096);
    coords.forEach(([x, z], i) => { const slot = (x & 31) + (z & 31) * 32; bytes.writeUIntBE(i + 2, slot * 4, 3); bytes[slot * 4 + 3] = 1; bytes.writeUInt32BE(2, (i + 2) * 4096); bytes[(i + 2) * 4096 + 4] = 3; bytes[(i + 2) * 4096 + 5] = marker; });
    await writeFile(regionFile, bytes);
  }
  await writeRegion();
  async function put(x: number, z: number, height = 65, timestamp = 1000, external = false) {
    const bytes = mesh(x, z, height, timestamp), id = hash(`${x}:${z}`), file = path.join(cacheDir, `${id}.bcm`);
    await writeFile(file, bytes);
    const externalFile = path.join(directory, `c.${x}.${z}.mcc`);
    if (external) await writeFile(externalFile, `saved external ${height}`);
    entries.set(`${x}:${z}`, { id, file, regionFile, chunkX: x, chunkZ: z, revision: hash(bytes), geometryRevision: geometryRevision(bytes), assetsRevision: ASSETS,
      bytes: bytes.length, rawBytes: bytes.length, hash: hash(bytes), encoding: "identity", sourceStamp: { region: (await currentSourceIdentity(regionFile))!, ...(external ? { external: (await currentSourceIdentity(externalFile))! } : {}) } });
  }
  for (const [x, z] of coordinates) await put(x, z);
  const source = {
    onPreparedChange(listener: (change: PreparedMapChange) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    artifactAssetsRevision: async () => ASSETS,
    prepare: async (_file: string, x: number, z: number) => {
      prepares++; if (waiting.has(`${x}:${z}`)) return { status: "queued" };
      const entry = entries.get(`${x}:${z}`); if (!entry) return { status: "missing" };
      entry.sourceStamp.region = (await currentSourceIdentity(regionFile))!;
      if (entry.sourceStamp.external !== undefined) entry.sourceStamp.external = (await currentSourceIdentity(path.join(directory, `c.${x}.${z}.mcc`)))!;
      return { status: "ready" };
    },
    preparedArtifact: async (_file: string, x: number, z: number) => { const entry = entries.get(`${x}:${z}`); return entry ? { ...entry, sourceStamp: { ...entry.sourceStamp } } : null; },
    currentPreparedArtifact: async () => null,
    invalidatePreparedArtifact: async () => false,
    preparedArtifactCurrent(input: PreparedMapArtifact) { const entry = entries.get(`${input.chunkX}:${input.chunkZ}`); return !!entry && entry.revision === input.revision && entry.geometryRevision === input.geometryRevision && JSON.stringify(entry.sourceStamp) === JSON.stringify(input.sourceStamp); },
    rememberGeometryRevision(input: PreparedMapArtifact, revision: string) { const entry = entries.get(`${input.chunkX}:${input.chunkZ}`); if (entry) entry.geometryRevision = revision; },
    runArtifactPreparation: async <T>(operation: () => Promise<T>) => admitted ? { value: await operation() } : null,
  } as unknown as NativeMapStore;
  source.prepareVisible = (file, x, z) => { visiblePrepares++; return source.prepare(file, x, z); };
  function create(options: Partial<ConstructorParameters<typeof NativeMapZoneStore>[0]> = {}) {
    const worker = new ZoneAssemblyWorker(); workers.push(worker);
    const zones = new NativeMapZoneStore({ sourceRoot: root, cacheDir, store: source, autoStart: false, compressedStorage: false,
      assemble: async input => { assemblies++; await beforeAssemble?.(input); return worker.assemble(input); }, ...options });
    stores.push(zones); return zones;
  }
  async function tick(zones: NativeMapZoneStore) {
    // The production scheduler waits 500 ms between attempts. Advance only that scheduling gate.
    for (const job of (zones as unknown as { queue: Map<string, { retryAt: number }> }).queue.values()) job.retryAt = 0;
    await zones.tick();
  }
  const changed = (x = 0, z = 0) => { for (const listener of listeners) listener({ regionFile, chunkX: x, chunkZ: z, missing: !entries.has(`${x}:${z}`) }); };
  t.after(async () => {
    for (const zones of stores) await zones.close(); for (const worker of workers) await worker.close();
    const relative = path.relative(await realpath(tmpdir()), root); assert.ok(relative.startsWith("bc-zone-store-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  });
  return { root, directory, regionFile, cacheDir, entries, waiting, source, create, tick, put, writeRegion, changed,
    get assemblies() { return assemblies; }, get prepares() { return prepares; }, get visiblePrepares() { return visiblePrepares; }, set admitted(value: boolean) { admitted = value; }, set beforeAssemble(value: typeof beforeAssemble) { beforeAssemble = value; } };
}

async function ready(f: Awaited<ReturnType<typeof fixture>>, zones: NativeMapZoneStore, x = 0, z = 0) {
  await zones.manifest(f.directory, [{ x, z }]); await f.tick(zones);
  const descriptor = (await zones.manifest(f.directory, [{ x, z }])).zones[0]; assert.equal(descriptor.status, "ready"); return descriptor;
}

test("under-quota publication and retired-page cleanup never enumerate the entire zone inventory", async t => {
  const f = await fixture(t), zones = f.create(), before = await ready(f, zones);
  const probe = zones as unknown as { records: Map<string, unknown>; prune(): Promise<void>; needsIdentityFile(revision: string): boolean };
  const values = probe.records.values;
  probe.records.values = () => { throw new Error("Unexpected full inventory enumeration"); };
  try {
    await probe.prune(); assert.equal(probe.needsIdentityFile(before.pages![0].revision), true);
    await f.put(0, 0, 83); f.changed(); await f.tick(zones);
    const after = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
    assert.equal(after.status, "ready"); assert.notEqual(after.revision, before.revision);
    assert.equal(f.assemblies, 2); assert.equal(probe.needsIdentityFile(before.pages![0].revision), false);
    await assert.rejects(lstat(path.join(f.cacheDir, "zones", "pages", `${before.pages![0].revision}.bcz`)), { code: "ENOENT" });
  } finally { probe.records.values = values; }
});

test("resident compact page requests do not restore nonexistent legacy manifests", async t => {
  const f = await fixture(t), zones = f.create({ quadStorage: true });
  await zones.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2); await f.tick(zones);
  const descriptor = (await zones.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2)).zones[0];
  assert.equal(descriptor.status, "ready");
  const probe = zones as unknown as { readRecord(id: string): Promise<unknown> };
  const original = probe.readRecord; let reads = 0;
  probe.readRecord = id => { reads++; return original.call(probe, id); };
  for (let i = 0; i < 8; i++) assert.equal((await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "gzip")).status, "ready");
  assert.equal(reads, 0, "Eight warm page requests should require zero manifest disk probes");
});

test("concurrent immutable page requests share disk/hash work without one cancelled waiter affecting another", async t => {
  const f = await fixture(t), zones = f.create(), descriptor = await ready(f, zones), revision = descriptor.pages![0].revision;
  const file = path.join(f.cacheDir, "zones", "pages", `${revision}.bcz.gz`), started = gate(), entered = gate(), release = gate();
  const probe = zones as unknown as { readRepresentation(...args: unknown[]): Promise<Buffer>; representationReads: Map<string, Promise<Buffer>> };
  const originalRepresentation = probe.readRepresentation, fs = require("node:fs/promises"), originalRead = fs.readFile;
  let calls = 0, reads = 0;
  probe.readRepresentation = (...args) => { if (++calls === 2) entered.release(); return originalRepresentation.apply(probe, args); };
  fs.readFile = async (...args: unknown[]) => {
    if (String(args[0]) === file) { reads++; started.release(); await release.promise; }
    return Reflect.apply(originalRead, fs, args);
  }; syncBuiltinESMExports();
  const first = zones.page(f.directory, 0, 0, revision, "gzip"), second = zones.page(f.directory, 0, 0, revision, "gzip");
  try {
    await entered.promise; await started.promise; assert.equal(reads, 1); assert.equal(probe.representationReads.size, 1);
    const controller = new AbortController(), wait = awaitMapTask(first, controller.signal);
    const rejected = assert.rejects(wait, { name: "AbortError" }); controller.abort(); await rejected;
    release.release(); assert.equal((await second).status, "ready"); await first;
    assert.equal(probe.representationReads.size, 0, "Payloads are not retained after the current readers finish");
    assert.equal((await zones.page(f.directory, 0, 0, revision, "gzip")).status, "ready"); assert.equal(reads, 2);
  } finally {
    release.release(); await Promise.allSettled([first, second]); probe.readRepresentation = originalRepresentation;
    fs.readFile = originalRead; syncBuiltinESMExports();
  }
});

test("coalesced bodies still recheck source invalidation per caller and failed reads are retryable", async t => {
  const f = await fixture(t), zones = f.create(), descriptor = await ready(f, zones), revision = descriptor.pages![0].revision;
  const file = path.join(f.cacheDir, "zones", "pages", `${revision}.bcz.gz`), started = gate(), entered = gate(), release = gate();
  const probe = zones as unknown as { readRepresentation(...args: unknown[]): Promise<Buffer>; representationReads: Map<string, Promise<Buffer>> };
  const originalRepresentation = probe.readRepresentation, fs = require("node:fs/promises"), originalRead = fs.readFile;
  let calls = 0;
  probe.readRepresentation = (...args) => { if (++calls === 2) entered.release(); return originalRepresentation.apply(probe, args); };
  fs.readFile = async (...args: unknown[]) => {
    if (String(args[0]) === file) { started.release(); await release.promise; }
    return Reflect.apply(originalRead, fs, args);
  }; syncBuiltinESMExports();
  const first = zones.page(f.directory, 0, 0, revision, "gzip"), second = zones.page(f.directory, 0, 0, revision, "gzip");
  try {
    await entered.promise; await started.promise; f.changed(); release.release();
    assert.equal((await first).status, "stale"); assert.equal((await second).status, "stale"); assert.equal(probe.representationReads.size, 0);
  } finally {
    release.release(); await Promise.allSettled([first, second]); probe.readRepresentation = originalRepresentation;
    fs.readFile = originalRead; syncBuiltinESMExports();
  }
  await f.tick(zones);
  const bytes = await readFile(file); bytes[bytes.length - 1] ^= 1; await writeFile(file, bytes);
  assert.equal((await zones.page(f.directory, 0, 0, revision, "gzip")).status, "queued");
  assert.equal(probe.representationReads.size, 0); await f.tick(zones);
  assert.equal((await zones.page(f.directory, 0, 0, revision, "gzip")).status, "ready");
});

test("coverage-bound zone catalogs bypass identity promises from an older source epoch", async t => {
  const f = await fixture(t, [[0, 0]]), zones = f.create(); await ready(f, zones);
  f.source.getMetadata = async () => ({ assetsRevision: ASSETS, metadata: [] });
  const oldIdentity = await currentSourceIdentity(f.regionFile);
  await f.writeRegion([[0, 0]], 9);
  const identities = (zones as unknown as { identities: Map<string, { at: number; value: Promise<string | null> }> }).identities;
  identities.set(f.regionFile, { at: Date.now(), value: Promise.resolve(oldIdentity) });
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready", "Existing short-lived hints are deliberately reproduced");
  assert.deepEqual((await zones.getMetadata(f.directory, [[0, 0]], undefined, true)).metadata, []);
  assert.notEqual((await zones.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 1, true)).zones[0].status, "ready");
});

test("coverage-bound missing zones require real absence rather than a transient source-check failure", async t => {
  const f = await fixture(t, []), zones = f.create(); await unlink(f.regionFile);
  await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 1, true)).zones[0].status, "missing");
  await f.writeRegion([[0, 0]]);
  const fs = require("node:fs/promises"), original = fs.realpath;
  t.mock.method(fs, "realpath", (...args: unknown[]) => {
    if (String(args[0]) === f.regionFile) return Promise.reject(Object.assign(new Error("Transient source failure"), { code: "EACCES" }));
    return Reflect.apply(original, fs, args);
  }); syncBuiltinESMExports();
  try { assert.notEqual((await zones.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 1, true)).zones[0].status, "missing"); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

type RestoredRecord = { id: string; revision: string; dirty?: boolean };
type RestoreProbe = {
  ready: Promise<void>; inventory: Promise<void>; inventoryComplete: boolean;
  readRecord(id: string): Promise<RestoredRecord | null>; restoreInventory(): Promise<void>;
  records: Map<string, RestoredRecord>; restoring: Map<string, unknown>;
  maintenanceTimer: ReturnType<typeof setTimeout> | null; pauseMaintenance(ms: number): Promise<void>;
};
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function deferInventory(zones: NativeMapZoneStore) {
  const probe = zones as unknown as RestoreProbe, wait = gate(), run = probe.restoreInventory.bind(zones);
  probe.restoreInventory = async () => { await wait.promise; await run(); };
  return { probe, release: wait.release };
}

test("startup serves one saved zone before inventory finishes and defers new writes and orphan pruning until quota is known", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), initial = f.create(), descriptor = await ready(f, initial);
  await initial.close();
  const orphan = path.join(f.cacheDir, "zones", "pages", `${"f".repeat(64)}.bcz`); await writeFile(orphan, "orphan");
  const restarted = f.create(), inventory = deferInventory(restarted); let reads = 0, ticking: Promise<void> | undefined;
  const read = inventory.probe.readRecord.bind(restarted);
  inventory.probe.readRecord = async id => { reads++; return read(id); };
  try {
    const restored = (await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
    assert.equal(restored.status, "ready"); assert.equal(restored.revision, descriptor.revision);
    assert.equal(reads, 1, "The first request must read only its own manifest"); assert.equal(inventory.probe.inventoryComplete, false);
    assert.equal((await restarted.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity")).status, "ready");
    assert.equal((await restarted.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].status, "queued");
    ticking = f.tick(restarted); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.assemblies, 1, "Unknown disk quota must block new artifact publication");
    assert.equal(await readFile(orphan, "utf8"), "orphan", "Uninventoried files are not presumed orphaned");
    inventory.release(); await ticking;
    assert.equal(inventory.probe.inventoryComplete, true); assert.equal(f.assemblies, 2);
    assert.equal((await restarted.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].status, "ready");
    await assert.rejects(readFile(orphan), { code: "ENOENT" });
  } finally { inventory.release(); await ticking; }
});

test("lazy zone restoration deduplicates the same id and bounds independent disk reads to two", async t => {
  const f = await fixture(t, [[0, 0], [2, 0], [4, 0]]), initial = f.create();
  await ready(f, initial); await ready(f, initial, 1); await ready(f, initial, 2); await initial.close();
  const restarted = f.create(), inventory = deferInventory(restarted), reading = gate(), started = gate();
  let reads = 0; const read = inventory.probe.readRecord.bind(restarted);
  inventory.probe.readRecord = async id => { if (++reads === 2) started.release(); await reading.promise; return read(id); };
  const first = restarted.manifest(f.directory, [{ x: 0, z: 0 }]), duplicate = restarted.manifest(f.directory, [{ x: 0, z: 0 }]);
  const second = restarted.manifest(f.directory, [{ x: 1, z: 0 }]);
  try {
    await started.promise;
    assert.equal((await restarted.manifest(f.directory, [{ x: 2, z: 0 }])).zones[0].status, "busy");
    assert.equal(reads, 2); assert.equal(inventory.probe.restoring.size, 2);
    reading.release();
    const results = await Promise.all([first, duplicate, second]);
    assert.ok(results.every(result => result.zones[0].status === "ready")); assert.equal(reads, 2);
  } finally { reading.release(); inventory.release(); await Promise.allSettled([first, duplicate, second]); }
});

test("cancelling a manifest request stops its remaining zones without cancelling a shared restore", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), initial = f.create(); await ready(f, initial); await initial.close();
  const restarted = f.create(), inventory = deferInventory(restarted), reading = gate(), started = gate(), controller = new AbortController();
  let reads = 0; const read = inventory.probe.readRecord.bind(restarted);
  inventory.probe.readRecord = async id => { reads++; started.release(); await reading.promise; return read(id); };
  const aborted = restarted.manifest(f.directory, [{ x: 0, z: 0 }, { x: 1, z: 0 }], controller.signal);
  const rejected = assert.rejects(aborted, { name: "AbortError" });
  const shared = restarted.manifest(f.directory, [{ x: 0, z: 0 }]);
  try {
    await started.promise; controller.abort(); reading.release(); await rejected;
    assert.equal((await shared).zones[0].status, "ready"); assert.equal(reads, 1);
  } finally { reading.release(); inventory.release(); await Promise.allSettled([rejected, shared]); }
});

test("a prepared change during lazy restore cannot resurrect the old zone as clean", async t => {
  const f = await fixture(t, [[0, 0]]), initial = f.create(), original = await ready(f, initial); await initial.close();
  const restarted = f.create(), inventory = deferInventory(restarted), reading = gate(), started = gate();
  const read = inventory.probe.readRecord.bind(restarted);
  inventory.probe.readRecord = async id => { const record = await read(id); started.release(); await reading.promise; return record; };
  const request = restarted.manifest(f.directory, [{ x: 0, z: 0 }]);
  try {
    await started.promise; await f.put(0, 0, 80); f.changed(); await Promise.resolve(); reading.release();
    assert.equal((await request).zones[0].status, "queued");
    assert.equal([...inventory.probe.records.values()][0].dirty, true);
    inventory.release(); await f.tick(restarted);
    const updated = (await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
    assert.equal(updated.status, "ready"); assert.notEqual(updated.revision, original.revision);
  } finally { reading.release(); inventory.release(); await request; }
});

test("an in-memory replacement wins over an older lazy record that finishes later", async t => {
  const f = await fixture(t, [[0, 0]]), initial = f.create(); await ready(f, initial); await initial.close();
  const restarted = f.create(), inventory = deferInventory(restarted), reading = gate(), started = gate();
  const read = inventory.probe.readRecord.bind(restarted); let old: RestoredRecord | null = null;
  inventory.probe.readRecord = async id => { old = await read(id); started.release(); await reading.promise; return old; };
  const request = restarted.manifest(f.directory, [{ x: 0, z: 0 }]);
  try {
    await started.promise; assert.ok(old);
    const replacement = { ...(old as RestoredRecord), dirty: true };
    inventory.probe.records.set(replacement.id, replacement); reading.release();
    assert.equal((await request).zones[0].status, "queued");
    assert.equal(inventory.probe.records.get(replacement.id), replacement, "A disk read cannot replace newer state or clear its invalidation");
  } finally { reading.release(); inventory.release(); await request; }
});

test("a direct lazy page request retains body-hash verification before inventory finishes", async t => {
  const f = await fixture(t, [[0, 0]]), initial = f.create(), original = await ready(f, initial); await initial.close();
  const revision = original.pages![0].revision, file = path.join(f.cacheDir, "zones", "pages", `${revision}.bcz`);
  const bytes = await readFile(file); bytes[bytes.length - 1] ^= 1; await writeFile(file, bytes);
  const restarted = f.create(), inventory = deferInventory(restarted);
  try {
    assert.equal((await restarted.page(f.directory, 0, 0, revision, "identity")).status, "queued");
    assert.equal(inventory.probe.inventoryComplete, false);
    assert.equal([...inventory.probe.records.values()][0].dirty, true);
  } finally { inventory.release(); }
});

test("a change during manifest publication cannot leave a clean stale record for the next restart", async t => {
  const f = await fixture(t, [[0, 0]]), zones = f.create();
  const probe = zones as unknown as RestoreProbe & { save(record: RestoredRecord, current: () => boolean): Promise<boolean> };
  const save = probe.save.bind(zones); let changed = false;
  probe.save = async (record, current) => {
    if (!changed) { changed = true; await f.put(0, 0, 90); f.changed(); await Promise.resolve(); }
    return save(record, current);
  };
  await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  assert.deepEqual(await readdir(path.join(f.cacheDir, "zones", "manifests")), []);
  await zones.close(); const restarted = f.create(), inventory = deferInventory(restarted);
  try { assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued"); }
  finally { inventory.release(); }
});

test("page publication rechecks ownership and dirty state after the final asynchronous source proof", async t => {
  for (const removal of [false, true]) {
    const f = await fixture(t, [[0, 0]]), zones = f.create(), descriptor = await ready(f, zones);
    const probe = zones as unknown as RestoreProbe & { maxBytes: number; prune(): Promise<void>; proofCurrent(proof: unknown, fresh?: boolean): Promise<boolean> };
    const proof = probe.proofCurrent.bind(zones), started = gate(), checking = gate(); let checks = 0;
    probe.proofCurrent = async (value, fresh) => {
      const result = await proof(value, fresh);
      if (++checks === 2) { started.release(); await checking.promise; }
      return result;
    };
    const response = zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity");
    try {
      await started.promise;
      if (removal) { probe.maxBytes = 1; await probe.prune(); }
      else { f.changed(); await Promise.resolve(); }
      checking.release(); assert.equal((await response).status, "stale");
    } finally { checking.release(); await response; }
  }
});

test("a deleted source during lazy restore is never served and close suppresses late record publication", async t => {
  for (const close of [false, true]) {
    const f = await fixture(t, [[0, 0]]), initial = f.create(); await ready(f, initial); await initial.close();
    const restarted = f.create(), inventory = deferInventory(restarted), reading = gate(), started = gate();
    const read = inventory.probe.readRecord.bind(restarted);
    inventory.probe.readRecord = async id => { const record = await read(id); started.release(); await reading.promise; return record; };
    const request = restarted.manifest(f.directory, [{ x: 0, z: 0 }]); let closing: Promise<void> | undefined;
    try {
      await started.promise;
      if (close) closing = restarted.close(); else await unlink(f.regionFile);
      reading.release(); inventory.release();
      assert.notEqual((await request).zones[0].status, "ready");
      if (closing) { await closing; assert.equal(inventory.probe.records.size, 0); assert.equal(inventory.probe.restoring.size, 0); }
    } finally { reading.release(); inventory.release(); await request; await closing; }
  }
});

test("background inventory yields after 32 entries and close wakes its bounded maintenance delay", async t => {
  const f = await fixture(t, []), initial = f.create(); await initial.manifest(f.directory, []); await initial.close();
  const directory = path.join(f.cacheDir, "zones", "manifests");
  for (let i = 0; i < 65; i++) await writeFile(path.join(directory, `${hash(`invalid-${i}`)}.json`), "{}");
  const restarted = f.create(), probe = restarted as unknown as RestoreProbe, paused = gate();
  const pause = probe.pauseMaintenance.bind(restarted); const delays: number[] = [];
  probe.pauseMaintenance = ms => { delays.push(ms); const waiting = pause(ms); paused.release(); return waiting; };
  await paused.promise;
  assert.ok(delays[0] >= 100); assert.equal(probe.inventoryComplete, false);
  assert.ok(probe.maintenanceTimer); await restarted.close();
  assert.equal(probe.maintenanceTimer, null); assert.equal(probe.restoring.size, 0);
});

test("requests only queue; one background worker persists a four-chunk page with identical compressed representations and restart reuse", async t => {
  const f = await fixture(t), zones = f.create(), original = await readFile(f.regionFile);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  assert.equal(f.assemblies, 0); assert.equal(f.prepares, 0);
  const descriptor = await ready(f, zones); assert.equal(f.assemblies, 1); assert.equal(descriptor.pages!.length, 1); assert.deepEqual(descriptor.pages![0].slots, [0, 1, 2, 3]);
  const prepared = f.prepares; zones.enqueue(f.directory, 0, 0); await f.tick(zones);
  assert.equal(f.prepares, prepared, "Unchanged prebuild revisits must not revalidate every source chunk"); assert.equal(f.assemblies, 1);
  const revision = descriptor.pages![0].revision, representations = [];
  for (const encoding of ["identity", "gzip", "br"] as const) {
    const result = await zones.page(f.directory, 0, 0, revision, encoding); assert.equal(result.status, "ready"); if (result.status !== "ready") continue;
    representations.push(encoding === "gzip" ? gunzipSync(result.bytes) : encoding === "br" ? brotliDecompressSync(result.bytes) : result.bytes);
    assert.equal(result.rawBytes, descriptor.pages![0].bytes);
  }
  assert.deepEqual(representations[0], representations[1]); assert.deepEqual(representations[0], representations[2]);
  const decoded = decodeZonePage(Uint8Array.from(representations[0]).buffer); assert.equal(decoded.members.length, 4); assert.equal(decoded.indices.length, 24);
  assert.equal((await zones.page(f.directory, 0, 0, revision, "identity", `W/"${ASSETS}:${revision}"`)).status, "not-modified");
  assert.equal((await zones.page(f.directory, 0, 0, "f".repeat(64), "identity")).status, "stale");
  await zones.close(); const restarted = f.create();
  assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].revision, descriptor.revision); assert.equal(f.assemblies, 1);
  assert.deepEqual(await readFile(f.regionFile), original);
});

test("present but unprepared chunks never publish an empty or partial zone, and CPU admission postpones assembly", async t => {
  const f = await fixture(t), zones = f.create(); f.waiting.add("1:1");
  await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued"); assert.equal(f.assemblies, 0);
  f.waiting.clear(); f.admitted = false; await f.tick(zones); assert.equal(f.assemblies, 0);
  f.admitted = true; await f.tick(zones); assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].members!.length, 4);
});

test("a visible unseen zone progresses through a full raw cache without increasing quota or invalidating prepared neighboring pages", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), renders: number[] = [], cacheDir = path.join(f.cacheDir, "bounded-raw");
  const raw = new NativeMapStore({ cacheDir, sourceRoot: f.root, maxEntries: 1, maxBytes: 1024 * 1024, assetsRevision: ASSETS,
    backgroundGapMs: 0, backgroundDutyPercent: 50,
    render: async entry => {
      renders.push(entry.chunkX);
      return { version: 2, chunkX: entry.chunkX, chunkZ: entry.chunkZ, minY: 0, maxY: 1, groundY: 1, modifiedAt: 1000,
        positions: [0, 1, 0, 1, 1, 0, 0, 1, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], colors: [.2, .3, .4, .2, .3, .4, .2, .3, .4],
        uvs: [0, 0, 1, 0, 0, 1], atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [0, 0, 0], indices: [0, 1, 2] };
    } });
  const zones = f.create({ cacheDir, store: raw }), source = await readFile(f.regionFile);
  const visibleReady = async (x: number) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const descriptor = (await zones.manifest(f.directory, [{ x, z: 0 }])).zones[0];
      if (descriptor.status === "ready") return descriptor;
      await f.tick(zones); await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("A visible zone remained blocked behind the raw cache quota");
  };
  try {
    const first = await visibleReady(0);
    // Wait only for the existing background duty cooldown, not for more cache space.
    let capacity = await raw.prepare(f.regionFile, 2, 0);
    for (let i = 0; i < 100 && capacity.status === "busy"; i++) { await new Promise(resolve => setTimeout(resolve, 10)); capacity = await raw.prepare(f.regionFile, 2, 0); }
    assert.equal(capacity.status, "capacity"); assert.equal((await raw.preparationCapacity()).entries, 1);
    zones.enqueue(f.directory, 1, 0, false); await f.tick(zones);
    assert.deepEqual(renders, [0], "An unattended sweep cannot evict existing raw terrain");
    const second = await visibleReady(1);
    assert.deepEqual(renders, [0, 2], "Viewer work must make bounded LRU progress without rerendering the prior zone");
    const budget = await raw.preparationCapacity();
    assert.equal(budget.entries, 1); assert.equal(budget.maxEntries, 1); assert.ok(budget.bytes <= budget.maxBytes);
    assert.equal((await raw.preparedArtifact(f.regionFile, 0, 0)), null, "Only the raw LRU input was evicted");
    assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].revision, first.revision);
    assert.equal((await zones.page(f.directory, 0, 0, first.pages![0].revision, "identity")).status, "ready");
    assert.equal((await zones.page(f.directory, 1, 0, second.pages![0].revision, "identity")).status, "ready");
    assert.deepEqual(await readFile(f.regionFile), source, "Capacity recovery cannot generate or rewrite Minecraft chunks");
  } finally { await zones.close(); await raw.close(); }
});

test("visible zone admission replaces deferred sweep jobs at the existing 128 limit but never a running or recently requested same-world job", async t => {
  const f = await fixture(t, [[0, 0]]), zones = f.create(), started = gate(), assembling = gate();
  await zones.manifest(f.directory, []);
  for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0), true);
  f.beforeAssemble = async () => { started.release(); await assembling.promise; };
  const working = f.tick(zones);
  try {
    await started.promise;
    assert.equal((await zones.manifest(f.directory, [{ x: 128, z: 0 }])).zones[0].status, "queued");
    const queue = (zones as unknown as { queue: Map<string, { x: number; visible: boolean }> }).queue;
    assert.equal(queue.size, 128); assert.ok([...queue.values()].some(job => job.x === 0));
    assert.ok(![...queue.values()].some(job => job.x === 1)); assert.ok([...queue.values()].some(job => job.x === 128 && job.visible));
    assert.equal(f.visiblePrepares, 0, "Already running background work keeps its original CPU admission");
  } finally { assembling.release(); await working; }
  const viewers = f.create(); await viewers.manifest(f.directory, []);
  for (let x = 0; x < 128; x++) assert.equal(viewers.enqueue(f.directory, x, 0, true), true);
  assert.equal(viewers.enqueue(f.directory, 128, 0, true), false);
});

test("a newly viewed world progresses when another world already owns all 128 visible queue slots", async t => {
  const f = await fixture(t), zones = f.create(), oldWorld = path.join(f.root, "old-world", "region");
  await mkdir(oldWorld, { recursive: true }); await zones.manifest(f.directory, []);
  for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(oldWorld, x, 0, true), true);
  const requested = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(requested.status, "queued", "Unfinished requests from one world must not permanently exclude another world");
  const queue = (zones as unknown as { queue: Map<string, { directory: string }> }).queue;
  assert.equal(queue.size, 128);
  for (let attempt = 0; attempt < 2; attempt++) await f.tick(zones);
  const ready = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(ready.status, "ready"); assert.equal(ready.members!.length, 4);
  assert.equal((await zones.page(f.directory, 0, 0, ready.pages![0].revision, "identity")).status, "ready");
});

test("queue pressure replaces one old view request without dropping an active assembly or renewing background changes", async t => {
  const f = await fixture(t, [[0, 0]]), zones = f.create(), started = gate(), assembling = gate();
  await zones.manifest(f.directory, []);
  for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0, true), true);
  f.beforeAssemble = async () => { started.release(); await assembling.promise; };
  const working = f.tick(zones);
  try {
    await started.promise;
    const queue = (zones as unknown as { queue: Map<string, { x: number; requestedAt: number }> }).queue;
    for (const job of queue.values()) job.requestedAt = Date.now() - 30_001;
    zones.enqueue(f.directory, 1, 0, false, true);
    zones.enqueue(f.directory, 2, 0, true);
    assert.equal(zones.enqueue(f.directory, 128, 0, true), true);
    assert.equal(queue.size, 128);
    assert.ok([...queue.values()].some(job => job.x === 0));
    assert.ok([...queue.values()].some(job => job.x === 2));
    assert.ok([...queue.values()].some(job => job.x === 128));
    assert.ok(![...queue.values()].some(job => job.x === 1), "A background notification cannot extend an old viewer's claim on a full queue");
    assert.equal(f.assemblies, 1, "Admission cannot start a second assembly");
  } finally { assembling.release(); await working; }
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
});

test("visible queue capacity and execution are shared between worlds without replacing equally represented recent requests", async t => {
  const f = await fixture(t), zones = f.create(), other = path.join(f.root, "other", "region"), third = path.join(f.root, "third", "region");
  await zones.manifest(f.directory, []);
  for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0, true), true);
  for (let x = 0; x < 64; x++) assert.equal(zones.enqueue(other, x, 0, true), true);
  const probe = zones as unknown as { queue: Map<string, { directory: string; x: number; continuation?: boolean }>; build(job: { directory: string; x: number }): Promise<boolean> };
  const counts = () => [...probe.queue.values()].reduce((map, job) => map.set(job.directory, (map.get(job.directory) ?? 0) + 1), new Map<string, number>());
  assert.equal(counts().get(f.directory), 64); assert.equal(counts().get(other), 64);
  assert.equal(zones.enqueue(other, 64, 0, true), false, "Repeating new coordinates cannot churn another equally represented viewer");
  assert.equal(zones.enqueue(third, 0, 0, true), true); assert.equal(probe.queue.size, 128);
  for (const job of probe.queue.values()) if (job.directory === f.directory) job.continuation = true;
  const visited: string[] = [];
  probe.build = async job => { visited.push(job.directory); return false; };
  for (let attempt = 0; attempt < 6; attempt++) await f.tick(zones);
  assert.equal(new Set(visited.slice(0, 3)).size, 3);
  assert.equal(new Set(visited.slice(3, 6)).size, 3, "A large world's continuation/retry prefix must not delay a small world by its queue size");
});

test("a saturated visible queue admits and protects background work without enlarging its 128 slots", async t => {
  const f = await fixture(t), zones = f.create(); await zones.manifest(f.directory, []);
  const probe = zones as unknown as { queue: Map<string, { x: number; visible: boolean; attempted?: boolean }> };
  for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0, true), true);
  // Previously attempted work cannot prevent all future maintenance admission either.
  for (const job of probe.queue.values()) job.attempted = true;
  for (let x = 128; x < 160; x++) assert.equal(zones.enqueue(f.directory, x, 0), true);
  assert.equal(probe.queue.size, 128);
  assert.equal([...probe.queue.values()].filter(job => !job.visible).length, 32);
  assert.equal(zones.enqueue(f.directory, 160, 0), false, "One world cannot churn its reserved sweep backlog");
  for (let x = 161; x < 321; x++) zones.enqueue(f.directory, x, 0, true);
  assert.equal(probe.queue.size, 128);
  for (let x = 128; x < 160; x++) assert.ok([...probe.queue.values()].some(job => job.x === x && !job.visible), "Viewer pressure cannot remove the background share");
  const other = path.join(f.root, "background-other", "region");
  assert.equal(zones.enqueue(other, 0, 0), true, "Another background world can enter an overrepresented world's share");
  assert.equal(probe.queue.size, 128);
});

test("continuous visible retries allow one background turn after at most three visible turns and share worlds", async t => {
  const f = await fixture(t), zones = f.create(); await zones.manifest(f.directory, []);
  const other = path.join(f.root, "sweep-other", "region"), visited: { directory: string; visible: boolean }[] = [];
  const probe = zones as unknown as { build(job: { directory: string; visible: boolean; continuation?: boolean }): Promise<boolean> };
  for (let x = 0; x < 96; x++) zones.enqueue(f.directory, x, 0, true);
  for (let x = 96; x < 112; x++) zones.enqueue(f.directory, x, 0);
  for (let x = 0; x < 16; x++) zones.enqueue(other, x, 0);
  probe.build = async job => { visited.push({ directory: job.directory, visible: job.visible }); job.continuation = true; return false; };
  for (let turn = 0; turn < 24; turn++) await f.tick(zones);
  assert.deepEqual(visited.map(job => job.visible), Array.from({ length: 24 }, (_, i) => i % 4 !== 3));
  const background = visited.filter(job => !job.visible);
  assert.equal(background.filter(job => job.directory === f.directory).length, 3);
  assert.equal(background.filter(job => job.directory === other).length, 3);
  assert.equal(f.assemblies, 0, "Selecting a turn does not bypass the store's worker/duty admission");
});

test("a background zone is actually published by the fourth turn of a saturated viewer queue", async t => {
  const f = await fixture(t), zones = f.create(); await zones.manifest(f.directory, []);
  for (let x = 1; x <= 128; x++) assert.equal(zones.enqueue(f.directory, x, 0, true), true);
  assert.equal(zones.enqueue(f.directory, 0, 0), true);
  for (let turn = 0; turn < 4; turn++) await f.tick(zones);
  const result = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(result.status, "ready"); assert.equal(result.members!.length, 4);
  const response = await zones.page(f.directory, 0, 0, result.pages![0].revision, "identity");
  assert.equal(response.status, "ready");
  if (response.status === "ready") assert.equal(decodeZonePage(Uint8Array.from(response.bytes).buffer).members.length, 4);
});

test("background admission never evicts an in-flight viewer, and delayed maintenance does not stall ready viewers", async t => {
  const f = await fixture(t), zones = f.create(); await zones.manifest(f.directory, []);
  const started = gate(), working = gate(), seen: number[] = [];
  const probe = zones as unknown as { queue: Map<string, { x: number; visible: boolean; retryAt: number }>;
    build(job: { x: number; visible: boolean }): Promise<boolean> };
  for (let x = 0; x < 128; x++) zones.enqueue(f.directory, x, 0, true);
  probe.build = async job => { seen.push(job.x); if (job.x === 0) { started.release(); await working.promise; } return true; };
  const operation = zones.tick();
  try {
    await started.promise;
    for (let x = 128; x < 160; x++) assert.equal(zones.enqueue(f.directory, x, 0), true);
    assert.ok([...probe.queue.values()].some(job => job.x === 0), "The active viewer owns its slot until publication completes");
    assert.equal(probe.queue.size, 128);
    assert.equal(seen.length, 1, "Admission cannot start a parallel worker");
  } finally { working.release(); await operation; }
  for (const job of probe.queue.values()) if (!job.visible) job.retryAt = Date.now() + 60_000;
  for (let turn = 0; turn < 5; turn++) await zones.tick();
  assert.equal(seen.length, 6);
  assert.ok(seen.every(x => x < 128), "The maintenance share is work-conserving while every background retry is delayed");
});

test("background reserved admission is preserved while initialization transfers the early queue", async t => {
  const f = await fixture(t), initialized = gate();
  f.source.artifactAssetsRevision = async () => { await initialized.promise; return ASSETS; };
  const zones = f.create(), probe = zones as unknown as { earlyJobs: Map<string, { visible: boolean }>; queue: Map<string, { visible: boolean }> };
  for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0, true), true);
  for (let x = 128; x < 160; x++) assert.equal(zones.enqueue(f.directory, x, 0), true);
  assert.equal(probe.earlyJobs.size, 128);
  assert.equal([...probe.earlyJobs.values()].filter(job => !job.visible).length, 32);
  initialized.release(); await zones.manifest(f.directory, []);
  assert.equal(probe.earlyJobs.size, 0); assert.equal(probe.queue.size, 128);
  assert.equal([...probe.queue.values()].filter(job => !job.visible).length, 32);
});

test("long view query intervals do not expire useful queued work when there is no capacity pressure", async t => {
  const f = await fixture(t), zones = f.create(); await zones.manifest(f.directory, []);
  for (let x = 0; x < 4; x++) zones.enqueue(f.directory, x, 0, true);
  const probe = zones as unknown as { queue: Map<string, { x: number; requestedAt: number }>; build(job: { x: number }): Promise<boolean> };
  for (const job of probe.queue.values()) job.requestedAt = Date.now() - 600_000;
  assert.equal(zones.enqueue(f.directory, 4, 0, true), true); assert.equal(probe.queue.size, 5);
  const visited: number[] = []; probe.build = async job => { visited.push(job.x); return false; };
  for (let attempt = 0; attempt < 5; attempt++) await f.tick(zones);
  assert.deepEqual(visited, [0, 1, 2, 3, 4]); assert.equal(probe.queue.size, 5);
});

test("a four-chunk page finishes under a 1500-zone same-world stream despite a view revisit taking over 125 seconds", async t => {
  const f = await fixture(t), zones = f.create(); await zones.manifest(f.directory, []);
  let now = Date.now(); const began = now;
  t.mock.method(Date, "now", () => now);
  const pendingRaw = new Map<string, number>();
  for (const key of f.entries.keys()) f.waiting.add(key);
  const prepare = f.source.prepareVisible.bind(f.source);
  f.source.prepareVisible = async (file, x, z) => {
    const key = `${x}:${z}`;
    if (f.waiting.has(key) && !pendingRaw.has(key)) pendingRaw.set(key, now + 800);
    return prepare(file, x, z);
  };
  const probe = zones as unknown as {
    queue: Map<string, { x: number; retryAt: number }>;
    records: Map<string, { x: number; members: unknown[] }>;
    build(job: { x: number }): Promise<boolean>;
  };
  const build = probe.build.bind(zones);
  // Other entries represent pending terrain. The central page uses the complete
  // source/proof/worker/publication path and needs four distinct raw completions.
  probe.build = job => job.x === 0 ? build(job) : Promise.resolve(false);
  for (let x = 0; x < 128; x++) zones.enqueue(f.directory, x, 0, true);
  let nextTarget = 128;
  for (let turn = 0; turn < 640; turn++) {
    for (const [key, due] of pendingRaw) if (due <= now) f.waiting.delete(key);
    await zones.tick();
    if ([...probe.records.values()].some(record => record.x === 0 && record.members.length === 4)) break;
    // Ten newly encountered zones/second gives a 150-second catalog cycle;
    // neither the central page nor its requestedAt is refreshed during the test.
    for (let request = 0; request < 2; request++) {
      zones.enqueue(f.directory, nextTarget, 0, true);
      nextTarget = 128 + ((nextTarget - 128 + 1) % (1500 - 128));
    }
    assert.ok(probe.queue.size <= 128); now += 200;
  }
  assert.ok([...probe.records.values()].some(record => record.x === 0 && record.members.length === 4),
    "New coordinates must not repeatedly discard a page waiting for its next raw preparation pass");
  assert.ok(now - began > 30_000, "The page must outlive the pressure replacement age");
  assert.equal(pendingRaw.size, 4); assert.equal(f.waiting.size, 0);
  const descriptor = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0]; assert.equal(descriptor.status, "ready");
  const page = await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity"); assert.equal(page.status, "ready");
  if (page.status === "ready") assert.equal(decodeZonePage(Uint8Array.from(page.bytes).buffer).members.length, 4);
});

test("a raw completion finishes its four-member page before spreading work across 128 zones, including CPU cooldowns", async t => {
  const coordinates: [number, number][] = [];
  for (let z = 0; z < 16; z++) for (let x = 0; x < 32; x++) coordinates.push([x, z]);
  const f = await fixture(t, coordinates), zones = f.create(); await zones.manifest(f.directory, []);
  let now = Date.now(), cooldownUntil = 0, cpuSteps = 0, forcedAssemblyCooldown = false;
  let pending: { key: string; x: number; z: number; due: number } | undefined;
  const rawStarted: [number, number][] = [];
  t.mock.method(Date, "now", () => now);
  for (const key of f.entries.keys()) f.waiting.add(key);
  const prepare = f.source.prepareVisible.bind(f.source), assemble = f.source.runArtifactPreparation.bind(f.source);
  f.source.prepareVisible = async (file, x, z) => {
    if (pending || now < cooldownUntil) return { status: "busy" };
    const key = `${x}:${z}`;
    if (f.waiting.has(key)) { pending = { key, x, z, due: now + 200 }; rawStarted.push([x, z]); cpuSteps++; return { status: "queued" }; }
    return prepare(file, x, z);
  };
  f.source.runArtifactPreparation = async operation => {
    if (!forcedAssemblyCooldown) { forcedAssemblyCooldown = true; cooldownUntil = now + 800; return null; }
    if (pending || now < cooldownUntil) return null;
    cpuSteps++; return assemble(operation);
  };
  for (let z = 0; z < 8; z++) for (let x = 0; x < 16; x++) zones.enqueue(f.directory, x, z, true);
  const probe = zones as unknown as { records: Map<string, { x: number; z: number; members: unknown[] }> };
  for (let turn = 0; turn < 80 && cpuSteps <= 10; turn++) {
    if (pending && pending.due <= now) {
      const finished = pending; pending = undefined; f.waiting.delete(finished.key); cooldownUntil = now + 800;
      f.changed(finished.x, finished.z); await Promise.resolve();
    }
    await zones.tick();
    if ([...probe.records.values()].some(record => record.x === 0 && record.z === 0 && record.members.length === 4)) break;
    now += 200;
  }
  const descriptor = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(descriptor.status, "ready", "Completed raw members must resume their page instead of waiting behind 128 more raw jobs");
  assert.deepEqual(rawStarted, [[0, 0], [1, 0], [0, 1], [1, 1]]); assert.equal(cpuSteps, 5);
  assert.equal(forcedAssemblyCooldown, true); assert.equal(f.waiting.size, 508);
  const page = await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity"); assert.equal(page.status, "ready");
  if (page.status === "ready") assert.equal(decodeZonePage(Uint8Array.from(page.bytes).buffer).members.length, 4);
});

test("terminal raw preparation failures and changed source proofs release continuation to healthy zones", async t => {
  for (const failure of ["missing", "error", "capacity", "source"] as const) {
    const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create(); await zones.manifest(f.directory, []);
    let now = Date.now(); const clock = t.mock.method(Date, "now", () => now);
    const prepare = f.source.prepareVisible.bind(f.source);
    if (failure === "source") f.beforeAssemble = async () => { f.beforeAssemble = undefined; await f.writeRegion([[0, 0], [2, 0]], 44); };
    else f.source.prepareVisible = (file, x, z) => x === 0 ? Promise.resolve({ status: failure }) : prepare(file, x, z);
    zones.enqueue(f.directory, 0, 0, true); zones.enqueue(f.directory, 1, 0, true); f.changed(); await Promise.resolve();
    const probe = zones as unknown as { queue: Map<string, { x: number; continuation?: boolean; error?: boolean; retryAt: number }> };
    await zones.tick(); const failed = [...probe.queue.values()].find(job => job.x === 0)!;
    assert.equal(!!failed.continuation, false, failure);
    if (failure !== "source") { assert.equal(failed.error, true); assert.ok(failed.retryAt >= now + 5000); }
    now += 200; await zones.tick();
    assert.equal((await zones.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].status, "ready", failure);
    clock.mock.restore();
  }
});

test("view requests received during asset initialization share bounded capacity and retain their original request times", async t => {
  const f = await fixture(t), initializing = gate(), other = path.join(f.root, "other", "region");
  f.source.artifactAssetsRevision = async () => { await initializing.promise; return ASSETS; };
  const zones = f.create(), probe = zones as unknown as {
    ready: Promise<void>; earlyJobs: Map<string, { directory: string; requestedAt: number }>;
    queue: Map<string, { directory: string; requestedAt: number }>;
  };
  try {
    for (let x = 0; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0, true), true);
    assert.equal(zones.enqueue(other, 0, 0, true), true); assert.equal(probe.earlyJobs.size, 128);
    const originalTime = Date.now() - 40_000;
    for (const job of probe.earlyJobs.values()) job.requestedAt = originalTime;
    initializing.release(); await probe.ready;
    assert.equal(probe.queue.size, 128); assert.equal(probe.earlyJobs.size, 0);
    assert.equal([...probe.queue.values()].filter(job => job.directory === other).length, 1);
    assert.ok([...probe.queue.values()].every(job => job.requestedAt === originalTime));
  } finally { initializing.release(); }
});

test("blocked zone retries rotate behind later visible jobs instead of starving them", async t => {
  const f = await fixture(t, [[0, 0], [2, 0], [4, 0], [6, 0]]), zones = f.create();
  for (const x of [0, 2, 4]) f.waiting.add(`${x}:0`);
  await zones.manifest(f.directory, [0, 1, 2, 3].map(x => ({ x, z: 0 })));
  for (let attempt = 0; attempt < 4; attempt++) await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 3, z: 0 }])).zones[0].status, "ready");
  assert.equal(f.assemblies, 1); assert.equal(f.visiblePrepares, 4);
});

test("prebuild enqueue before asynchronous cache initialization uses the final asset identity and stays bounded", async t => {
  const f = await fixture(t, [[0, 0]]), zones = f.create();
  assert.equal(zones.enqueue(f.directory, 0, 0), true);
  for (let x = 1; x < 128; x++) assert.equal(zones.enqueue(f.directory, x, 0), true);
  assert.equal(zones.enqueue(f.directory, 128, 0), false);
  await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
  assert.equal(f.assemblies, 1);
});

for (const initiallyMissing of [false, true]) test(`index-to-proof race cannot publish old ${initiallyMissing ? "empty" : "sparse"} membership with a new region stamp`, async t => {
  const f = await fixture(t, initiallyMissing ? [] : [[0, 0]]), index = new SavedChunkIndex(); let raced = false;
  if (initiallyMissing) await unlink(f.regionFile);
  const zones = f.create({ index: { get: async (directory, bounds) => {
    const chunks = await index.get(directory, bounds);
    if (!raced) { raced = true; await f.writeRegion([[0, 0], [1, 0]], 31); await f.put(0, 0); await f.put(1, 0); }
    return chunks;
  } } as SavedChunkIndex });
  await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
  assert.equal(f.assemblies, 0); assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  await f.tick(zones); assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].members!.length, 2);
});

test("stable absent region is cached as missing but creation invalidates that proof and builds saved chunks only", async t => {
  const f = await fixture(t, []), zones = f.create(); await unlink(f.regionFile);
  await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "missing");
  await f.writeRegion([[0, 0]]); await f.put(0, 0); f.changed(); await Promise.resolve();
  const descriptor = await ready(f, zones); assert.deepEqual(descriptor.members!.map(member => member.slot), [0]);
});

test("source timestamp and unrelated region edits reuse immutable geometry; only the changed zone gets a new page", async t => {
  const coords: [number, number][] = [[0, 0], [1, 0], [2, 0], [3, 0]], f = await fixture(t, coords), zones = f.create();
  const left = await ready(f, zones), right = await ready(f, zones, 1); assert.equal(f.assemblies, 2);
  await f.writeRegion(coords, 8); await f.put(0, 0, 65, 9999); f.changed(); f.changed(2); await Promise.resolve();
  assert.equal((await ready(f, zones)).revision, left.revision); assert.equal((await ready(f, zones, 1)).revision, right.revision); assert.equal(f.assemblies, 2);
  await f.put(0, 0, 70); f.changed(); await Promise.resolve();
  const changed = await ready(f, zones); assert.notEqual(changed.revision, left.revision); assert.equal(f.assemblies, 3);
  assert.equal((await zones.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].revision, right.revision);
  assert.equal((await zones.page(f.directory, 0, 0, left.pages![0].revision, "identity")).status, "stale");
});

test("source rewrite or prepared-entry replacement during assembly cannot publish stale geometry", async t => {
  for (const sourceOnly of [true, false]) {
    const f = await fixture(t, [[0, 0]]), zones = f.create();
    f.beforeAssemble = async () => { f.beforeAssemble = undefined; if (sourceOnly) await f.writeRegion([[0, 0], [1, 0]], 44); else await f.put(0, 0, 80); };
    await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
    assert.ok(["queued", "error"].includes((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status));
    assert.deepEqual(await readdir(path.join(f.cacheDir, "zones", "manifests")), []);
  }
});

test("external MCC edits invalidate a zone even when MCA identity stays unchanged", async t => {
  const f = await fixture(t, [[0, 0]]); await f.put(0, 0, 65, 1000, true); const zones = f.create(), first = await ready(f, zones);
  const regionStamp = await currentSourceIdentity(f.regionFile); await f.put(0, 0, 90, 1000, true); f.changed(); await Promise.resolve();
  const second = await ready(f, zones); assert.notEqual(second.revision, first.revision); assert.equal(await currentSourceIdentity(f.regionFile), regionStamp);
});

test("changed membership removes only deleted saved chunks and corrupt page bytes are rebuilt instead of reusing metadata", async t => {
  const f = await fixture(t), zones = f.create(); const original = await ready(f, zones);
  await f.writeRegion([[0, 0], [1, 0]], 41); f.entries.delete("0:1"); f.entries.delete("1:1"); f.changed(0, 1); await Promise.resolve();
  const sparse = await ready(f, zones); assert.deepEqual(sparse.members!.map(member => member.slot), [0, 1]); assert.notEqual(sparse.revision, original.revision);
  const file = path.join(f.cacheDir, "zones", "pages", `${sparse.pages![0].revision}.bcz`), bytes = await readFile(file); bytes[bytes.length - 1] ^= 1; await writeFile(file, bytes);
  assert.equal((await zones.page(f.directory, 0, 0, sparse.pages![0].revision, "identity")).status, "queued");
  const count = f.assemblies; await f.tick(zones); assert.equal(f.assemblies, count + 1);
  assert.equal((await zones.page(f.directory, 0, 0, sparse.pages![0].revision, "identity")).status, "ready");
});

test("private cache restore rejects corrupted height metadata and source-proof substitutions", async t => {
  for (const corruption of ["height", "proof", "count", "slots"]) {
    const f = await fixture(t, [[0, 0]]), zones = f.create(); await ready(f, zones); await zones.close();
    const manifestDir = path.join(f.cacheDir, "zones", "manifests"), filename = path.join(manifestDir, (await readdir(manifestDir))[0]);
    const data = JSON.parse(await readFile(filename, "utf8"));
    if (corruption === "height") data.members[0].maxY += 1;
    if (corruption === "proof") data.proof[0].file = path.join(f.directory, "r.1.0.mca");
    if (corruption === "count") data.members[0].vertexCount = -1;
    if (corruption === "slots") data.pages[0].slots = [0, 0];
    await writeFile(filename, JSON.stringify(data)); const restarted = f.create();
    assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued", corruption);
  }
});

test("queue, page count and total identity/gzip/br bytes are bounded independently of original chunk cache", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create({ maxPages: 1 });
  const first = await ready(f, zones), second = await ready(f, zones, 1);
  assert.equal((await zones.page(f.directory, 0, 0, first.pages![0].revision, "identity")).status, "queued");
  assert.equal((await zones.page(f.directory, 1, 0, second.pages![0].revision, "identity")).status, "ready");
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "pages"))).length, 3);
  assert.equal((await readdir(f.cacheDir)).filter(name => name.endsWith(".bcm")).length, 2);
  const assemblies = f.assemblies, tiny = f.create({ maxBytes: 1 }); await tiny.manifest(f.directory, [{ x: 1, z: 0 }]); await f.tick(tiny);
  assert.equal((await tiny.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].status, "error");
  assert.equal(f.assemblies, assemblies + 1);
  assert.deepEqual(await readdir(path.join(f.cacheDir, "zones", "pages")), [], "The worker cannot publish an artifact that actually exceeds quota");
  const queue = f.create(); await queue.manifest(f.directory, []);
  for (let i = 0; i < 128; i++) assert.equal(queue.enqueue(f.directory, i, 0), true);
  assert.equal(queue.enqueue(f.directory, 128, 0), false); assert.equal(queue.enqueue(f.directory, 0, 0, true), true);
});

test("replacing a prepared zone deletes only retired revisions without enumerating retained pages", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create();
  const previous = await ready(f, zones), neighbor = await ready(f, zones, 1);
  const pageDirectory = path.join(f.cacheDir, "zones", "pages"), fs = require("node:fs/promises"), originalOpen = fs.opendir;
  let scans = 0;
  fs.opendir = async (...args: unknown[]) => { if (String(args[0]) === pageDirectory) scans++; return Reflect.apply(originalOpen, fs, args); };
  syncBuiltinESMExports();
  try {
    await f.put(0, 0, 80); f.changed(); await Promise.resolve();
    const current = await ready(f, zones);
    assert.notEqual(current.revision, previous.revision); assert.equal(scans, 0);
    for (const page of previous.pages!) for (const suffix of ["", ".br", ".gz"]) await assert.rejects(readFile(path.join(pageDirectory, `${page.revision}.bcz${suffix}`)), { code: "ENOENT" });
    assert.equal((await zones.page(f.directory, 1, 0, neighbor.pages![0].revision, "identity")).status, "ready");
    assert.equal((await readdir(pageDirectory)).length, 6);
  } finally { fs.opendir = originalOpen; syncBuiltinESMExports(); }
});

test("quota eviction stays outside the CPU lane and removes only unreferenced victim files", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create({ maxPages: 1 });
  let inCpuLane = false, quotaPasses = 0;
  f.source.runArtifactPreparation = async operation => { inCpuLane = true; try { return { value: await operation() }; } finally { inCpuLane = false; } };
  const probe = zones as unknown as { prune(scan?: boolean): Promise<void> }, originalPrune = probe.prune.bind(zones);
  probe.prune = async scan => { assert.equal(inCpuLane, false, "Maintenance sleep cannot count as renderer CPU work"); quotaPasses++; await originalPrune(scan); };
  const first = await ready(f, zones), second = await ready(f, zones, 1);
  assert.ok(quotaPasses >= 3); assert.equal((await zones.page(f.directory, 1, 0, second.pages![0].revision, "identity")).status, "ready");
  for (const page of first.pages!) for (const suffix of ["", ".br", ".gz"]) await assert.rejects(readFile(path.join(f.cacheDir, "zones", "pages", `${page.revision}.bcz${suffix}`)), { code: "ENOENT" });
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "pages"))).length, 3);
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "manifests"))).length, 1);
});

test("a transient retired-page deletion failure blocks new writes until bounded cleanup succeeds", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create(), previous = await ready(f, zones);
  const pageDirectory = path.join(f.cacheDir, "zones", "pages"), blockedFile = path.join(pageDirectory, `${previous.pages![0].revision}.bcz`);
  const fs = require("node:fs/promises"), originalUnlink = fs.unlink;
  let blocked = true, failures = 0;
  fs.unlink = async (...args: unknown[]) => { if (blocked && String(args[0]) === blockedFile) { failures++; throw Object.assign(new Error("Reader still holds the old page"), { code: "EPERM" }); } return Reflect.apply(originalUnlink, fs, args); };
  syncBuiltinESMExports();
  const probe = zones as unknown as { pendingCleanup: Map<string, string>; cleanupRetryAt: number };
  try {
    await f.put(0, 0, 80); f.changed(); await Promise.resolve(); const current = await ready(f, zones);
    assert.notEqual(current.revision, previous.revision); assert.equal(probe.pendingCleanup.size, 1);
    assert.equal((await zones.page(f.directory, 0, 0, current.pages![0].revision, "identity")).status, "ready", "Existing safe pages remain readable");
    const assemblies = f.assemblies; await zones.manifest(f.directory, [{ x: 1, z: 0 }]);
    for (let i = 0; i < 4; i++) { probe.cleanupRetryAt = 0; await f.tick(zones); }
    assert.equal(f.assemblies, assemblies); assert.equal(probe.pendingCleanup.size, 1); assert.ok(failures >= 2);
    assert.equal((await readdir(pageDirectory)).length, 4, "Failed cleanup cannot accumulate more new page representations");
    blocked = false; probe.cleanupRetryAt = 0; await f.tick(zones);
    assert.equal(probe.pendingCleanup.size, 0); await assert.rejects(readFile(blockedFile), { code: "ENOENT" });
    assert.equal((await zones.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].status, "ready");
    assert.equal((await readdir(pageDirectory)).length, 6);
  } finally { blocked = false; fs.unlink = originalUnlink; syncBuiltinESMExports(); }
});

test("a failed manifest publication retires obsolete pages and still enforces quota outside the CPU lane", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create({ maxPages: 1 }), previous = await ready(f, zones);
  const fs = require("node:fs/promises"), originalRename = fs.rename;
  let failed = false;
  fs.rename = async (...args: unknown[]) => { if (!failed && path.dirname(String(args[1])) === path.join(f.cacheDir, "zones", "manifests")) { failed = true; throw Object.assign(new Error("Interrupted publication"), { code: "EIO" }); } return Reflect.apply(originalRename, fs, args); };
  syncBuiltinESMExports();
  try {
    await f.put(0, 0, 80); f.changed(); await Promise.resolve(); await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
    assert.equal(failed, true); assert.equal((await readdir(path.join(f.cacheDir, "zones", "pages"))).length, 3);
    for (const page of previous.pages!) for (const suffix of ["", ".br", ".gz"]) await assert.rejects(readFile(path.join(f.cacheDir, "zones", "pages", `${page.revision}.bcz${suffix}`)), { code: "ENOENT" });
  } finally { fs.rename = originalRename; syncBuiltinESMExports(); }
});

test("an eviction whose manifest deletion fails cannot resurrect through lazy restore", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), zones = f.create({ maxPages: 1 }); await ready(f, zones);
  const manifests = path.join(f.cacheDir, "zones", "manifests"), victimName = (await readdir(manifests))[0], victimFile = path.join(manifests, victimName);
  const fs = require("node:fs/promises"), originalUnlink = fs.unlink;
  let blocked = true, removed = false;
  fs.unlink = async (...args: unknown[]) => {
    if (String(args[0]) === victimFile) {
      if (blocked) throw Object.assign(new Error("Manifest still open"), { code: "EPERM" });
      removed = true;
    }
    return Reflect.apply(originalUnlink, fs, args);
  };
  syncBuiltinESMExports();
  const probe = zones as unknown as { pendingCleanup: Map<string, string>; cleanupRetryAt: number; evicting: Set<string> };
  try {
    const current = await ready(f, zones, 1); assert.equal(probe.pendingCleanup.size, 1); assert.ok(probe.evicting.has(victimName.slice(0, -5)));
    assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued", "A failed delete must not revive the old disk manifest");
    assert.equal((await zones.page(f.directory, 1, 0, current.pages![0].revision, "identity")).status, "ready");
    const assemblies = f.assemblies; await f.tick(zones); assert.equal(f.assemblies, assemblies);
    blocked = false; probe.cleanupRetryAt = 0; await f.tick(zones);
    assert.equal(removed, true); assert.equal(probe.pendingCleanup.size, 0); assert.equal(probe.evicting.has(victimName.slice(0, -5)), false);
    assert.equal((await readdir(path.join(f.cacheDir, "zones", "pages"))).length, 3);
    assert.equal((await readdir(manifests)).length, 1);
  } finally { blocked = false; fs.unlink = originalUnlink; syncBuiltinESMExports(); }
});

test("source directory access is rejected before prepared-data lookup outside the configured source root", async t => {
  const f = await fixture(t), zones = f.create();
  await assert.rejects(() => zones.manifest(path.dirname(f.root), [{ x: 0, z: 0 }]));
  await assert.rejects(() => zones.page(path.dirname(f.root), 0, 0, "a".repeat(64), "identity"));
  assert.equal(f.assemblies, 0); assert.equal(f.prepares, 0);
});

test("zone assembly reserves identity and compressed temporary bytes before writing near the disk quota", async t => {
  const f = await fixture(t, Array.from({ length: 12 }, (_, index) => [index * 2, 0] as [number, number]));
  const worker = new ZoneAssemblyWorker(); t.after(() => worker.close());
  let limit = Infinity, peak = 0;
  const directoryBytes = async (directory: string) => (await Promise.all((await readdir(directory)).map(async name => (await lstat(path.join(directory, name))).size))).reduce((sum, bytes) => sum + bytes, 0);
  const zones = f.create({ assemble: async input => {
    const result = await worker.assemble(input);
    peak = Math.max(peak, await directoryBytes(path.join(f.cacheDir, "zones", "pages")) + await directoryBytes(input.outputDirectory));
    assert.ok(peak <= limit, `Page bodies plus temporary representations exceeded the disk budget: ${peak} > ${limit}`);
    return result;
  } });
  for (let x = 0; x < 10; x++) await ready(f, zones, x);
  const usage = await directoryBytes(path.join(f.cacheDir, "zones", "pages"));
  limit = usage + Math.floor(usage / 20); peak = 0;
  (zones as unknown as { maxBytes: number }).maxBytes = limit;
  await ready(f, zones, 10);
  assert.ok(peak > 0 && peak <= limit);
  assert.ok(await directoryBytes(path.join(f.cacheDir, "zones", "pages")) <= limit);
});

test("a small cache accepts a compressible zone whose actual output fits despite a larger worst-case reservation", async t => {
  const f = await fixture(t, [[0, 0]]), limit = 2400, zones = f.create({ maxBytes: limit });
  const descriptor = await ready(f, zones);
  let bytes = 0;
  for (const name of await readdir(path.join(f.cacheDir, "zones", "pages"))) bytes += (await lstat(path.join(f.cacheDir, "zones", "pages", name))).size;
  assert.ok(bytes > descriptor.pages![0].bytes && bytes <= limit);
  assert.equal((await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity")).status, "ready");
});

test("startup accounts for abandoned assembly files and removes them before allowing new writes", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), initial = f.create(), descriptor = await ready(f, initial);
  await initial.close();
  const temporary = path.join(f.cacheDir, "zones", "temporary", "11111111-1111-4111-8111-111111111111");
  await mkdir(temporary); await writeFile(path.join(temporary, "partial.bcz"), Buffer.alloc(65536));
  const zones = f.create(), inventory = deferInventory(zones);
  try {
    assert.equal((await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity")).status, "ready");
    assert.equal((await lstat(temporary)).isDirectory(), true);
    inventory.release(); await inventory.probe.inventory;
    await assert.rejects(lstat(temporary), { code: "ENOENT" });
    await ready(f, zones, 1);
  } finally { inventory.release(); }
});

test("startup removes oversized retained page bodies instead of trusting their smaller declared size", async t => {
  const f = await fixture(t), initial = f.create(), descriptor = await ready(f, initial);
  await initial.close();
  const file = path.join(f.cacheDir, "zones", "pages", `${descriptor.pages![0].revision}.bcz`);
  await writeFile(file, Buffer.alloc(65536));
  const zones = f.create(), probe = zones as unknown as RestoreProbe;
  await probe.ready; await probe.inventory;
  await assert.rejects(lstat(file), { code: "ENOENT" });
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  await f.tick(zones);
  assert.equal((await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity")).status, "ready");
});

test("the assembly worker enforces its output allowance before each representation and failed partial output is removed", async t => {
  const f = await fixture(t), worker = new ZoneAssemblyWorker(); t.after(() => worker.close());
  let limit: number | undefined, partialBytes = 0, failed = false;
  const zones = f.create({ assemble: async input => {
    try { return await worker.assemble({ ...input, maxOutputBytes: limit ?? input.maxOutputBytes }); }
    catch (error) {
      failed = true;
      assert.match(String(error), /exceeded its disk reservation/);
      for (const file of await readdir(input.outputDirectory)) partialBytes += (await lstat(path.join(input.outputDirectory, file))).size;
      throw error;
    }
  } });
  const original = await ready(f, zones); limit = original.pages![0].bytes;
  await f.put(0, 0, 80); f.changed(); await Promise.resolve();
  await zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.tick(zones);
  assert.equal(failed, true); assert.equal(partialBytes, limit);
  assert.deepEqual(await readdir(path.join(f.cacheDir, "zones", "temporary")), []);
  limit = undefined; await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
});

test("failed abandoned-temp cleanup preserves ready reads and prevents all new assembly until removal succeeds", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), initial = f.create(), descriptor = await ready(f, initial);
  await initial.close();
  const temporary = path.join(f.cacheDir, "zones", "temporary", "22222222-2222-4222-8222-222222222222");
  await mkdir(temporary); await writeFile(path.join(temporary, "partial.bcz"), Buffer.alloc(4096));
  const fs = require("node:fs/promises"), originalRm = fs.rm; let blocked = true;
  fs.rm = async (...args: unknown[]) => { if (blocked && String(args[0]) === temporary) throw Object.assign(new Error("Temporary file still open"), { code: "EPERM" }); return Reflect.apply(originalRm, fs, args); };
  syncBuiltinESMExports();
  const zones = f.create(), probe = zones as unknown as RestoreProbe & { cleanupRetryAt: number; pendingCleanup: Map<string, string> };
  try {
    await probe.ready; await probe.inventory;
    assert.equal(probe.pendingCleanup.size, 1);
    assert.equal((await zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity")).status, "ready");
    await zones.manifest(f.directory, [{ x: 1, z: 0 }]); await f.tick(zones);
    assert.equal(f.assemblies, 1);
    blocked = false; probe.cleanupRetryAt = 0; await f.tick(zones);
    assert.equal(probe.pendingCleanup.size, 0); await assert.rejects(lstat(temporary), { code: "ENOENT" });
    assert.equal((await zones.manifest(f.directory, [{ x: 1, z: 0 }])).zones[0].status, "ready");
  } finally { blocked = false; fs.rm = originalRm; syncBuiltinESMExports(); }
});

test("compressed zone storage keeps exact wire bytes with two physical files and restores identity only on demand", async t => {
  const f = await fixture(t), zones = f.create({ compressedStorage: true });
  const descriptor = await ready(f, zones), revision = descriptor.pages![0].revision;
  const directory = path.join(f.cacheDir, "zones", "pages");
  assert.deepEqual((await readdir(directory)).sort(), [`${revision}.bcz.br`, `${revision}.bcz.gz`].sort());
  const raw = await zones.page(f.directory, 0, 0, revision, "identity"); assert.equal(raw.status, "ready");
  if (raw.status !== "ready") return;
  assert.deepEqual(brotliDecompressSync(await readFile(path.join(directory, `${revision}.bcz.br`))), raw.bytes);
  assert.deepEqual(gunzipSync(await readFile(path.join(directory, `${revision}.bcz.gz`))), raw.bytes);
  assert.equal(decodeZonePage(Uint8Array.from(raw.bytes).buffer).members.length, 4);
  await zones.close();
  const restarted = f.create({ compressedStorage: true });
  assert.deepEqual(await restarted.page(f.directory, 0, 0, revision, "identity"), raw);
  await unlink(path.join(directory, `${revision}.bcz.br`));
  assert.equal((await restarted.page(f.directory, 0, 0, revision, "identity", `"${ASSETS}:${revision}"`)).status, "not-modified", "304 does not read or decode the body");
  assert.equal((await restarted.page(f.directory, 0, 0, revision, "identity")).status, "queued");
});

test("startup verifies and compacts legacy pages before quota eviction without changing any geometry revision", async t => {
  const f = await fixture(t, [[0, 0], [2, 0], [4, 0]]), old = f.create();
  const descriptors = [await ready(f, old), await ready(f, old, 1), await ready(f, old, 2)];
  await old.close();
  const pageDir = path.join(f.cacheDir, "zones", "pages"), manifests = path.join(f.cacheDir, "zones", "manifests");
  const originals = await Promise.all((await readdir(manifests)).map(async name => JSON.parse(await readFile(path.join(manifests, name), "utf8"))));
  let compressedBytes = 0, legacyBytes = 0;
  for (const file of await readdir(pageDir)) { const bytes = (await lstat(path.join(pageDir, file))).size; legacyBytes += bytes; if (!file.endsWith(".bcz")) compressedBytes += bytes; }
  assert.ok(compressedBytes < legacyBytes / 2);
  const restarted = f.create({ compressedStorage: true, maxBytes: compressedBytes + 1 }), inventory = deferInventory(restarted);
  assert.equal((await restarted.page(f.directory, 0, 0, descriptors[0].pages![0].revision, "identity")).status, "ready", "Existing raw page serves while migration waits");
  inventory.release(); await inventory.probe.inventory;
  assert.equal(f.assemblies, 3, "Compaction never renders or assembles geometry");
  assert.equal((await readdir(manifests)).length, 3, "Compress before evicting under the smaller physical budget");
  assert.equal((await readdir(pageDir)).filter(name => name.endsWith(".bcz")).length, 0);
  for (const original of originals) {
    const current = JSON.parse(await readFile(path.join(manifests, `${original.id}.json`), "utf8"));
    assert.equal(current.revision, original.revision); assert.deepEqual(current.members, original.members); assert.deepEqual(current.proof, original.proof);
    assert.ok(current.pages.every((page: { storage: string }) => page.storage === "compressed"));
    for (const page of current.pages) {
      const response = await restarted.page(f.directory, current.x, current.z, page.revision, "identity"); assert.equal(response.status, "ready");
      if (response.status === "ready") assert.equal(hash(response.bytes), page.identity.hash);
    }
  }
});

test("legacy compaction preserves identity and requires a rebuild when compressed copies are missing or corrupted", async t => {
  for (const corrupt of ["missing", "same-size"] as const) {
    const f = await fixture(t, [[0, 0]]), old = f.create(), descriptor = await ready(f, old); await old.close();
    const revision = descriptor.pages![0].revision, directory = path.join(f.cacheDir, "zones", "pages");
    const raw = await readFile(path.join(directory, `${revision}.bcz`)), file = path.join(directory, `${revision}.bcz.br`);
    if (corrupt === "missing") await unlink(file);
    else { const bytes = await readFile(file); bytes[bytes.length - 1] ^= 1; await writeFile(file, bytes); }
    const restarted = f.create({ compressedStorage: true }), probe = restarted as unknown as RestoreProbe;
    await probe.ready; await probe.inventory;
    assert.deepEqual(await readFile(path.join(directory, `${revision}.bcz`)), raw);
    assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
    assert.equal(f.assemblies, 1); await f.tick(restarted);
    const result = await restarted.page(f.directory, 0, 0, revision, "identity"); assert.equal(result.status, "ready");
    if (result.status === "ready") assert.deepEqual(result.bytes, raw);
    await assert.rejects(lstat(path.join(directory, `${revision}.bcz`)), { code: "ENOENT" });
  }
});

test("an identity read crossing legacy migration retries without invalidating the compacted replacement", async t => {
  const f = await fixture(t, [[0, 0]]), old = f.create(), descriptor = await ready(f, old); await old.close();
  const revision = descriptor.pages![0].revision, file = path.join(f.cacheDir, "zones", "pages", `${revision}.bcz`);
  const restarted = f.create({ compressedStorage: true }), inventory = deferInventory(restarted), readStarted = gate(), reading = gate();
  const fs = require("node:fs/promises"), originalRead = fs.readFile; let intercept = true;
  fs.readFile = async (...args: unknown[]) => { if (intercept && String(args[0]) === file) { readStarted.release(); await reading.promise; } return Reflect.apply(originalRead, fs, args); };
  syncBuiltinESMExports();
  const pending = restarted.page(f.directory, 0, 0, revision, "identity");
  try {
    await readStarted.promise; inventory.release(); await inventory.probe.inventory; intercept = false; reading.release();
    assert.equal((await pending).status, "stale");
    assert.equal((await restarted.page(f.directory, 0, 0, revision, "identity")).status, "ready");
    assert.equal(f.assemblies, 1); assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
  } finally { intercept = false; reading.release(); inventory.release(); await pending; fs.readFile = originalRead; syncBuiltinESMExports(); }
});

test("failed legacy identity cleanup preserves ready compact reads and blocks new publication", async t => {
  const f = await fixture(t, [[0, 0], [2, 0]]), old = f.create(), descriptor = await ready(f, old); await old.close();
  const revision = descriptor.pages![0].revision, file = path.join(f.cacheDir, "zones", "pages", `${revision}.bcz`);
  const fs = require("node:fs/promises"), originalUnlink = fs.unlink; let blocked = true;
  fs.unlink = async (...args: unknown[]) => { if (blocked && String(args[0]) === file) throw Object.assign(new Error("Reader still holds identity"), { code: "EPERM" }); return Reflect.apply(originalUnlink, fs, args); };
  syncBuiltinESMExports();
  const restarted = f.create({ compressedStorage: true }), probe = restarted as unknown as RestoreProbe & { pendingCleanup: Map<string, string>; cleanupRetryAt: number };
  try {
    await probe.ready; await probe.inventory; assert.equal(probe.pendingCleanup.size, 1);
    assert.equal((await restarted.page(f.directory, 0, 0, revision, "identity")).status, "ready");
    await restarted.manifest(f.directory, [{ x: 1, z: 0 }]); await f.tick(restarted); assert.equal(f.assemblies, 1);
    blocked = false; probe.cleanupRetryAt = 0; await f.tick(restarted); assert.equal(probe.pendingCleanup.size, 0);
    await assert.rejects(lstat(file), { code: "ENOENT" }); assert.equal(f.assemblies, 2);
  } finally { blocked = false; fs.unlink = originalUnlink; syncBuiltinESMExports(); }
});

test("legacy migration waits for the existing preparation lane while ready responses remain available", async t => {
  const f = await fixture(t, [[0, 0]]), old = f.create(), descriptor = await ready(f, old); await old.close();
  let admitted = false, active = false, attempts = 0, running = 0, peak = 0;
  f.source.runArtifactPreparation = async operation => {
    attempts++; if (!admitted || active) return null;
    active = true; peak = Math.max(peak, ++running);
    try { return { value: await operation() }; } finally { running--; active = false; }
  };
  const restarted = f.create({ compressedStorage: true }), probe = restarted as unknown as RestoreProbe;
  await probe.ready;
  for (let i = 0; i < 20 && attempts === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(attempts > 0); assert.equal(running, 0);
  assert.equal((await restarted.page(f.directory, 0, 0, descriptor.pages![0].revision, "br")).status, "ready");
  admitted = true; await probe.inventory; assert.equal(peak, 1); assert.equal(f.assemblies, 1);
  await assert.rejects(lstat(path.join(f.cacheDir, "zones", "pages", `${descriptor.pages![0].revision}.bcz`)), { code: "ENOENT" });
});

test("mixed compact and legacy world references retain shared identity files and count their union toward quota", async t => {
  const f = await fixture(t, [[0, 0]]), old = f.create(), descriptor = await ready(f, old); await old.close();
  const manifestDir = path.join(f.cacheDir, "zones", "manifests"), name = (await readdir(manifestDir))[0];
  const original = JSON.parse(await readFile(path.join(manifestDir, name), "utf8"));
  const directory = path.join(f.root, "second-world", "region"); await mkdir(directory, { recursive: true });
  const region = path.join(directory, "r.0.0.mca"); await writeFile(region, await readFile(f.regionFile));
  const second = { ...original, directory, id: hash(JSON.stringify(["BCZ1", ASSETS, directory, 0, 0])), proof: [{ file: region, identity: await currentSourceIdentity(region) }] };
  second.metadataProof = hash(JSON.stringify([second.id, second.directory, second.x, second.z, second.assetsRevision, second.revision, second.pages, second.members, second.proof]));
  await writeFile(path.join(manifestDir, `${second.id}.json`), JSON.stringify(second));
  const restarted = f.create({ compressedStorage: true }), inventory = deferInventory(restarted);
  await restarted.manifest(f.directory, [{ x: 0, z: 0 }]); await restarted.manifest(directory, [{ x: 0, z: 0 }]);
  const mixed = inventory.probe.records.get(second.id)!; mixed.dirty = true; // An invalidated world cannot be migrated yet.
  inventory.release(); await inventory.probe.inventory;
  const file = path.join(f.cacheDir, "zones", "pages", `${descriptor.pages![0].revision}.bcz`);
  assert.ok((await lstat(file)).size > 0, "Another legacy world still references the same physical identity body");
  assert.equal((await restarted.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity")).status, "ready");
  const page = original.pages[0], compressedBytes = page.br.bytes + page.gzip.bytes;
  const probe = restarted as unknown as { maxBytes: number; prune(scan?: boolean): Promise<void> };
  probe.maxBytes = compressedBytes + 1; await probe.prune();
  let physicalBytes = 0;
  for (const entry of await readdir(path.dirname(file))) physicalBytes += (await lstat(path.join(path.dirname(file), entry))).size;
  assert.ok(physicalBytes <= compressedBytes + 1, "Mixed-reference physical accounting must not omit the identity copy");
  await assert.rejects(lstat(file), { code: "ENOENT" });
});
