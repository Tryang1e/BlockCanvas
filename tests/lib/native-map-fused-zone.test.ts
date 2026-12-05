import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { brotliCompressSync, gzipSync, constants } from "node:zlib";
import { NativeMapStore, getNativeMapStore } from "../../src/lib/native-map/store.ts";
import { NativeMapZoneStore } from "../../src/lib/native-map/zone-store.ts";
import { ZoneAssemblyWorker, type ZoneAssembly } from "../../src/lib/native-map/zone-worker-runtime.ts";
import { chunkRevision } from "../../src/lib/native-map/revision.ts";
import { encodeChunkMesh } from "../../src/lib/native-map/mesh-binary.ts";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import { decodeZonePage } from "../../src/lib/native-map/zone-mesh.ts";
import { extractZoneMember, prepareFusedZone, fusedZoneSummary, type FusedZoneInput, type FusedZonePrepared } from "../../src/lib/native-map/fused-zone.ts";

const ASSETS = "a".repeat(64), hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const coordinates: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1]];
function body(x: number, z: number, y = 10, modifiedAt = 1000) {
  return encodeChunkMesh({ version: 2, chunkX: x, chunkZ: z, minY: 0, maxY: y, groundY: y, modifiedAt,
    positions: [0, y, 0, 0, y, 16, 16, y, 16, 16, y, 0], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    colors: [.25, .5, .75, .25, .5, .75, .25, .5, .75, .25, .5, .75], uvs: [0, 0, 0, 16, 16, 16, 16, 0],
    atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [.125, .125, .125, .125], indices: [0, 1, 2, 0, 2, 3] });
}
async function writePages(directory: string, prepared: FusedZonePrepared, compact = false): Promise<ZoneAssembly> {
  const built = encodeZonePages({ zoneX: 0, zoneZ: 0, assetsRevision: ASSETS, members: prepared.members, compact }), pages = [];
  await mkdir(directory, { recursive: true });
  for (const page of built.pages) {
    const gzip = gzipSync(page.bytes, { level: 6 }), br = brotliCompressSync(page.bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
    await writeFile(path.join(directory, `${page.revision}.bcz.gz`), gzip);
    await writeFile(path.join(directory, `${page.revision}.bcz.br`), br);
    pages.push({ revision: page.revision, slots: page.slots, storage: "compressed" as const, ...(page.format ? { format: page.format } : {}),
      identity: { bytes: page.bytes.length, hash: hash(page.bytes) }, gzip: { bytes: gzip.length, hash: hash(gzip) }, br: { bytes: br.length, hash: hash(br) } });
  }
  return { revision: built.revision, pages, members: built.members, geometry: prepared.geometry, ...(built.format ? { format: built.format } : {}) };
}
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-fused-zone-"))), cacheDir = path.join(root, "cache"), directory = path.join(root, "world", "region"), regionFile = path.join(directory, "r.0.0.mca");
  await mkdir(cacheDir); await mkdir(directory, { recursive: true });
  const region = Buffer.alloc(6 * 4096);
  for (const [i, [x, z]] of coordinates.entries()) {
    region.writeUIntBE(i + 2, (x + z * 32) * 4, 3); region[(x + z * 32) * 4 + 3] = 1;
    region.writeUInt32BE(2, (i + 2) * 4096); region[(i + 2) * 4096 + 4] = 3; region[(i + 2) * 4096 + 5] = 10;
  }
  await writeFile(regionFile, region);
  const raw = new NativeMapStore({ cacheDir, sourceRoot: root, assetsRevision: ASSETS, render: async () => { throw new Error("Fused preparation must not enqueue raw chunk rendering"); } });
  let renders = 0, pending: FusedZonePrepared | null = null, token = 0, releases = 0, beforeAssemble: (() => Promise<void>) | undefined;
  const render = async (_file: string, x: number, z: number) => {
    renders++; const current = await readFile(regionFile), position = coordinates.findIndex(([cx, cz]) => x === cx && z === cz);
    return { bytes: body(x, z, current[(position + 2) * 4096 + 5]), assetsRevision: ASSETS };
  };
  const worker = {
    async prepareFused(input: FusedZoneInput) { assert.equal(pending, null); pending = await prepareFusedZone(input, render); return { ...fusedZoneSummary(pending), token: String(++token) }; },
    async assembleFused(current: string, output: { outputDirectory: string; compact?: boolean }) { assert.equal(current, String(token)); assert.ok(pending); await beforeAssemble?.(); const result = await writePages(output.outputDirectory, pending, output.compact); pending = null; return result; },
    async discardFused() { releases++; pending = null; },
  };
  const stores: NativeMapZoneStore[] = [];
  const create = (quadStorage = false, maxPages?: number) => { const zones = new NativeMapZoneStore({ cacheDir, sourceRoot: root, store: raw, autoStart: false, fusedPreparation: true, fusedWorker: worker, quadStorage, maxPages }); stores.push(zones); return zones; };
  const input = (): FusedZoneInput => ({ zoneX: 0, zoneZ: 0, assetsRevision: ASSETS, sourceRoot: root, inputRoot: cacheDir, regionFile, chunks: coordinates, preparedInputs: [] });
  const mutate = async (index: number, marker: number) => { region[(index + 2) * 4096 + 5] = marker; await writeFile(regionFile, region); };
  const tick = async (zones: NativeMapZoneStore) => {
    const probe = raw as unknown as { active: Promise<void> | null; backgroundNextAt: number; foregroundUntil: number };
    await probe.active; probe.backgroundNextAt = 0; probe.foregroundUntil = 0;
    for (const job of (zones as unknown as { queue: Map<string, { retryAt: number }> }).queue.values()) job.retryAt = 0;
    await zones.tick();
  };
  t.after(async () => {
    for (const zones of stores) await zones.close(); await raw.close();
    const relative = path.relative(await realpath(tmpdir()), root); assert.ok(relative.startsWith("bc-fused-zone-") && !relative.includes(path.sep)); await rm(root, { recursive: true, force: true });
  });
  return { root, cacheDir, directory, regionFile, region, raw, input, render, mutate, create, tick, get renders() { return renders; }, get releases() { return releases; }, set beforeAssemble(value: typeof beforeAssemble) { beforeAssemble = value; } };
}

test("web compiler mode cannot create a second preparation store", () => {
  const previous = process.env.BLOCKCANVAS_MAP_COMPILER;
  try { process.env.BLOCKCANVAS_MAP_COMPILER = "1"; assert.throws(() => getNativeMapStore(process.cwd()), /belongs to compiler/); }
  finally { if (previous === undefined) delete process.env.BLOCKCANVAS_MAP_COMPILER; else process.env.BLOCKCANVAS_MAP_COMPILER = previous; }
});

test("canonical zone extraction reconstructs every original BCM2 geometry byte", () => {
  for (const [zoneX, zoneZ] of [[0, 0], [-2, -3]]) {
    const members = coordinates.map(([x, z]) => ({ buffer: body(zoneX * 2 + x, zoneZ * 2 + z), revision: geometryRevision(body(zoneX * 2 + x, zoneZ * 2 + z)) }));
    const built = encodeZonePages({ zoneX, zoneZ, assetsRevision: ASSETS, members });
    for (const page of built.pages) {
      const decoded = decodeZonePage(page.bytes.buffer as ArrayBuffer);
      for (const member of decoded.members) assert.deepEqual(extractZoneMember(decoded, member.x, member.z, 1000), body(member.x, member.z));
    }
  }
});

test("negotiated compact and legacy pages reuse canonical geometry across restart and one changed chunk", async t => {
  const f = await fixture(t), legacy = f.create();
  await legacy.prepareChunk(f.directory, 0, 0); await f.tick(legacy);
  const old = (await legacy.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(old.status, "ready"); assert.equal(f.renders, 4); await legacy.close();
  const compact = f.create(true);
  const whileMigrating = (await compact.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2)).zones[0];
  assert.equal(whileMigrating.status, "ready"); assert.equal(whileMigrating.revision, old.revision, "Old authorized geometry remains immediately usable during migration");
  await f.tick(compact);
  const fresh = (await compact.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2)).zones[0];
  assert.equal(fresh.status, "ready"); assert.notEqual(fresh.revision, old.revision); assert.equal(f.renders, 4, "Wire conversion must not repeat MCA meshing");
  const packed = await compact.page(f.directory, 0, 0, fresh.pages![0].revision, "identity");
  const expanded = await compact.page(f.directory, 0, 0, old.pages![0].revision, "identity");
  assert.equal(packed.status, "ready"); assert.equal(expanded.status, "ready");
  if (packed.status !== "ready" || expanded.status !== "ready") return;
  assert.equal(packed.bytes.readUInt32LE(0), 0x325a4342); assert.equal(expanded.bytes.readUInt32LE(0), 0x315a4342);
  const decoded = decodeZonePage(Uint8Array.from(packed.bytes).buffer);
  for (const member of decoded.members) assert.deepEqual(extractZoneMember(decoded, member.x, member.z, 1000), body(member.x, member.z));
  await f.mutate(0, 20);
  (compact as unknown as { identities: Map<string, unknown> }).identities.clear();
  assert.equal((await compact.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2)).zones[0].status, "queued");
  await f.tick(compact); assert.equal(f.renders, 5);
  assert.equal((await compact.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  await f.tick(compact); assert.equal(f.renders, 5, "Old clients reconstruct the newly prepared canonical zone instead of remeshing it");
  assert.equal((await compact.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
  await compact.close(); const restarted = f.create(true);
  assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2)).zones[0].status, "ready");
  assert.equal((await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
  assert.equal(f.renders, 5);
});

test("negotiated formats share the original page quota and rollback retains the readable legacy variant", async t => {
  const f = await fixture(t), zones = f.create(true, 1);
  await zones.prepareChunk(f.directory, 0, 0); await f.tick(zones);
  const packed = (await zones.manifest(f.directory, [{ x: 0, z: 0 }], undefined, 2)).zones[0];
  assert.equal(packed.status, "ready"); assert.equal(f.renders, 4);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  await f.tick(zones);
  const legacy = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(legacy.status, "ready"); assert.equal(f.renders, 4);
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "manifests"))).length, 1, "Formats must not each acquire an independent quota");
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "pages"))).length, 2, "Only gzip and br of the retained page remain");
  await zones.close(); const rolledBack = f.create();
  assert.equal((await rolledBack.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].revision, legacy.revision);
  assert.equal(f.renders, 4);
});

test("fused preparation renders only the changed chunk and reuses three exact canonical members", async t => {
  const f = await fixture(t), first = await prepareFusedZone(f.input(), f.render);
  assert.equal(first.rendered, 4);
  const built = await writePages(path.join(f.cacheDir, "zones", "pages"), first);
  const previous = { sources: first.sources, pages: built.pages.map(page => ({ revision: page.revision, ...page.br, identityBytes: page.identity.bytes, identityHash: page.identity.hash })) };
  await f.mutate(0, 20);
  const next = await prepareFusedZone({ ...f.input(), previous }, f.render);
  assert.equal(next.rendered, 1); assert.equal(next.reusedZone, 3); assert.equal(f.renders, 5);
  assert.notEqual(next.members[0].revision, first.members[0].revision);
  for (let i = 1; i < 4; i++) assert.equal(next.members[i].revision, first.members[i].revision);
  assert.deepEqual((await readdir(f.cacheDir)).filter(file => /\.bcm/.test(file)), [], "No intermediate raw compression/publication is needed");
});

test("source changes during fused rendering fail closed before publication", async t => {
  const f = await fixture(t);
  await assert.rejects(prepareFusedZone(f.input(), async (...args) => { const result = await f.render(...args); await f.mutate(0, 22); return result; }), /Source changed/);
  assert.equal(f.renders, 1);
  assert.deepEqual((await readdir(f.cacheDir)).filter(file => /\.bcm/.test(file)), []);
});

test("same-size corruption in canonical compressed pages recovers from saved chunks", async t => {
  const f = await fixture(t), first = await prepareFusedZone(f.input(), f.render), built = await writePages(path.join(f.cacheDir, "zones", "pages"), first);
  const previous = { sources: first.sources, pages: built.pages.map(page => ({ revision: page.revision, ...page.br, identityBytes: page.identity.bytes, identityHash: page.identity.hash })) };
  const file = path.join(f.cacheDir, "zones", "pages", `${built.pages[0].revision}.bcz.br`), broken = await readFile(file); broken[broken.length - 1] ^= 1; await writeFile(file, broken);
  const recovered = await prepareFusedZone({ ...f.input(), previous }, f.render);
  assert.equal(recovered.rendered, 4); assert.equal(recovered.reusedZone, 0);
  assert.deepEqual(recovered.members.map(member => member.revision), first.members.map(member => member.revision));
});

test("legacy identity reuse requires a valid content proof even when same-size corrupted geometry parses", async t => {
  const f = await fixture(t), source = await chunkRevision(f.regionFile, 0, 0), id = hash(Buffer.from("legacy")), file = path.join(f.cacheDir, `${id}.bcm`);
  const corrupted = body(0, 0); corrupted.writeFloatLE(.9, 64 + 6 * 4); await writeFile(file, corrupted);
  for (const geometry of [undefined, "invalid-proof"]) {
    const input = f.input(); input.chunks = [[0, 0]];
    input.preparedInputs = [{ id, file, regionFile: f.regionFile, chunkX: 0, chunkZ: 0, assetsRevision: ASSETS, ...source,
      geometryRevision: geometry, encoding: "identity", bytes: corrupted.length, rawBytes: corrupted.length }];
    const prepared = await prepareFusedZone(input, f.render);
    assert.equal(prepared.rendered, 1); assert.equal(prepared.reusedPrepared, 0);
    assert.deepEqual(prepared.corruptInputs, [id]);
    assert.equal(prepared.members[0].revision, geometryRevision(body(0, 0)), "An unproven valid-looking body must not become canonical geometry");
  }
});

test("a changed source after fused assembly leaves no visible manifest or orphan page and recovers", async t => {
  const f = await fixture(t), zones = f.create();
  f.beforeAssemble = () => f.mutate(0, 20);
  await zones.prepareChunk(f.directory, 0, 0); await f.tick(zones);
  assert.notEqual((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "pages"))).length, 0);
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "manifests"))).length, 0);
  assert.equal((await readdir(path.join(f.cacheDir, "zones", "temporary"))).length, 0);
  f.beforeAssemble = undefined; await f.tick(zones);
  assert.equal((await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
});

test("fused canonical publication survives restart, provides height hints, detects edits and shares CPU cooldown", async t => {
  const f = await fixture(t), zones = f.create();
  assert.equal((await zones.prepareChunk(f.directory, 0, 0)).status, "queued");
  const probe = f.raw as unknown as { backgroundNextAt: number; active: Promise<void> | null };
  probe.backgroundNextAt = Date.now() + 60_000;
  await zones.tick(); assert.equal(f.renders, 0, "The fused worker cannot bypass the existing duty cooldown");
  await f.tick(zones);
  assert.equal((await zones.prepareChunk(f.directory, 0, 0)).status, "ready"); assert.equal(f.renders, 4);
  assert.ok(probe.backgroundNextAt >= Date.now() + 450, "One fused job retains the existing minimum500ms rest");
  const before = (await zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal((await zones.getMetadata(f.directory, coordinates)).metadata.length, 4);
  assert.equal((await f.raw.preparationCapacity()).entries, 0);
  await zones.close(); const restarted = f.create();
  assert.equal((await restarted.prepareChunk(f.directory, 0, 0)).status, "ready"); assert.equal(f.renders, 4);
  await f.mutate(0, 20);
  // Stamp caches are bounded to1s; avoid depending on an operating-system timestamp tick.
  (restarted as unknown as { identities: Map<string, unknown> }).identities.clear();
  const changed = await restarted.nextChangedPreparation(new Set([f.directory])); assert.equal(changed?.chunkX, 0);
  assert.equal((await restarted.prepareChunk(f.directory, 0, 0)).status, "queued");
  await f.tick(restarted);
  const after = (await restarted.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(after.status, "ready"); assert.notEqual(after.revision, before.revision); assert.equal(f.renders, 5);
  assert.equal(restarted.preparationStats().reusedZone, 3);
  assert.equal((await restarted.getMetadata(f.directory, coordinates)).metadata.find(entry => entry[0] === 0 && entry[1] === 0)?.[3], 20);
  assert.ok(f.releases >= 2);
});

test("real fused worker reuses prepared inputs and writes byte-identical final artifacts without intermediate files", async t => {
  const f = await fixture(t), input = f.input(), worker = new ZoneAssemblyWorker(); t.after(() => worker.close());
  for (const [x, z] of coordinates) {
    const bytes = body(x, z), id = hash(Buffer.from(`${x}:${z}`)), file = path.join(f.cacheDir, `${id}.bcm`), source = await chunkRevision(f.regionFile, x, z);
    await writeFile(file, bytes);
    input.preparedInputs.push({ id, file, regionFile: f.regionFile, chunkX: x, chunkZ: z, assetsRevision: ASSETS, ...source,
      geometryRevision: geometryRevision(bytes), encoding: "identity", bytes: bytes.length, rawBytes: bytes.length, hash: hash(bytes) });
  }
  for (const compact of [false, true]) {
    const prepared = await worker.prepareFused(input);
    assert.equal(prepared.rendered, 0); assert.equal(prepared.reusedPrepared, 4);
    const outputDirectory = path.join(f.cacheDir, "zones", "temporary", compact ? "compact" : "legacy"); await mkdir(outputDirectory, { recursive: true });
    const built = await worker.assembleFused(prepared.token, { outputDirectory, maxOutputBytes: 64 * 1024, compressedStorage: true, compact });
    const exact = encodeZonePages({ zoneX: 0, zoneZ: 0, assetsRevision: ASSETS, compact, members: coordinates.map(([x, z]) => ({ buffer: body(x, z), revision: geometryRevision(body(x, z)) })) });
    assert.equal(built.format, compact ? 2 : undefined); assert.equal(built.pages[0].format, compact ? 2 : undefined);
    assert.equal(built.revision, exact.revision);
    assert.equal(built.pages[0].identity.hash, hash(exact.pages[0].bytes));
    assert.deepEqual(await readFile(path.join(outputDirectory, `${built.pages[0].revision}.bcz.gz`)), gzipSync(exact.pages[0].bytes, { level: 6 }));
    assert.deepEqual(await readFile(path.join(outputDirectory, `${built.pages[0].revision}.bcz.br`)), brotliCompressSync(exact.pages[0].bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }));
    await worker.discardFused(prepared.token);
  }
});
