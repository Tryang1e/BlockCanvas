import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile, readFile, realpath, readdir, mkdir, unlink, stat, utimes } from "node:fs/promises";
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync, constants } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import type * as Store from "../../src/lib/native-map/store.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";
import { NativeMapZoneStore } from "../../src/lib/native-map/zone-store.ts";
import { decodeZonePage } from "../../src/lib/native-map/zone-mesh.ts";

const nodeRequire = createRequire(import.meta.url);
const modules = new Map<string, { exports: Record<string, unknown> }>();
function load(file: string): Record<string, unknown> {
  const cached = modules.get(file); if (cached) return cached.exports;
  const loadedModule = { exports: {} }; modules.set(file, loadedModule);
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((specifier: string) => specifier === "./block-assets" ? { getBlockAssets: async () => { throw new Error("Injected renderers must not load game assets"); } } : specifier.startsWith(".") ? load(path.resolve(path.dirname(file), specifier + ".ts")) : nodeRequire(specifier), loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
const { NativeMapStore } = load(path.resolve("src/lib/native-map/store.ts")) as typeof Store;
const { nativeMapCacheLimits } = load(path.resolve("src/lib/native-map/store.ts")) as typeof Store;
const { nativeMapPrebuildBudget } = load(path.resolve("src/lib/native-map/store.ts")) as typeof Store;
const revisions = load(path.resolve("src/lib/native-map/revision.ts")) as typeof import("../../src/lib/native-map/revision.ts");
const { encodeChunkMesh } = load(path.resolve("src/lib/native-map/mesh-binary.ts")) as typeof import("../../src/lib/native-map/mesh-binary.ts");
function mesh(chunkX = 0): NativeChunkMesh {
  return { version: 1, chunkX, chunkZ: 0, minY: 0, maxY: 1, groundY: 1, modifiedAt: 1000,
    positions: [0, 1, 0, 1, 1, 0, 0, 1, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], colors: [.2, .3, .4, .2, .3, .4, .2, .3, .4], indices: [0, 1, 2] };
}
function texturedMesh(chunkX = 0): NativeChunkMesh {
  return { ...mesh(chunkX), version: 2, uvs: [0, 0, 1, 0, 0, 1], atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [0, 0, .5] };
}
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-map-store-")));
  const file = path.join(root, "r.0.0.mca"), cacheDir = path.join(root, "cache");
  const region = Buffer.alloc(16384);
  for (let x = 0; x < 2; x++) {
    region.writeUIntBE(x + 2, x * 4, 3); region[x * 4 + 3] = 1;
    region.writeUInt32BE(2, (x + 2) * 4096); region[(x + 2) * 4096 + 4] = 3; region[(x + 2) * 4096 + 5] = 10;
  }
  await writeFile(file, region);
  return { root, file, cacheDir, options: { cacheDir, sourceRoot: root }, clean: async () => {
    const relative = path.relative(await realpath(tmpdir()), root);
    assert.ok(relative.startsWith("bc-map-store-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  } };
}
async function untilReady(store: InstanceType<typeof NativeMapStore>, file: string, x = 0) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await store.get(file, x, 0);
    if (result.status === "ready") return result;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Mesh did not become ready");
}

async function untilPrepared(store: InstanceType<typeof NativeMapStore>, file: string, x = 0) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await store.prepare(file, x, 0);
    if (result.status === "ready") return;
    assert.ok(result.status === "queued" || result.status === "busy", result.status);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Background mesh did not become ready");
}

async function untilRestored(store: InstanceType<typeof NativeMapStore>) {
  await store.artifactAssetsRevision();
  for (let attempt = 0; attempt < 100 && !store.restorationStatus().complete; attempt++) await store.restoreTick();
  assert.equal(store.restorationStatus().complete, true);
}

async function untilVisible(store: InstanceType<typeof NativeMapStore>, file: string, x: number) {
  for (let i = 0; i < 200; i++) {
    const result = await store.prepareVisible(file, x, 0);
    if (result.status === "ready") return;
    assert.ok(result.status === "queued" || result.status === "busy", result.status);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Visible saved chunk did not become prepared");
}

test("background preparation builds saved geometry and both transport formats without a viewer, then only rebuilds changed contents", async () => {
  const f = await fixture(), original = await readFile(f.file); let renders = 0;
  const store = new NativeMapStore({ ...f.options, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async entry => { renders++; return texturedMesh(entry.chunkX); } });
  try {
    assert.equal((await store.prepare(f.file, 31, 0)).status, "missing");
    await untilPrepared(store, f.file);
    assert.equal(renders, 1);
    const files = await readdir(f.cacheDir);
    assert.equal(files.filter(file => file.endsWith(".bcm.br")).length, 1);
    assert.equal(files.filter(file => file.endsWith(".bcm.gz")).length, 1);
    assert.deepEqual(await readFile(f.file), original);
    const fsPromises = nodeRequire("node:fs/promises"), originalRead = fsPromises.readFile; let payloadReads = 0;
    fsPromises.readFile = (...args: unknown[]) => { if (/\.bcm(?:\.br|\.gz)?$/.test(String(args[0]))) payloadReads++; return Reflect.apply(originalRead, fsPromises, args); };
    try { for (let n = 0; n < 3; n++) assert.equal((await store.prepare(f.file, 0, 0)).status, "ready"); }
    finally { fsPromises.readFile = originalRead; }
    assert.equal(payloadReads, 0, "Prepared unchanged data must not be read back on every background sweep");
    assert.equal(renders, 1);
    const other = Buffer.from(original); other[12293] = 22; await writeFile(f.file, other);
    assert.equal((await store.prepare(f.file, 0, 0)).status, "ready"); assert.equal(renders, 1);
    other[8197] = 23; await writeFile(f.file, other);
    await untilPrepared(store, f.file); assert.equal(renders, 2);
    await store.close();
    const restarted = new NativeMapStore({ ...f.options, render: async () => { throw new Error("Unchanged restart must not render"); } });
    try { assert.equal((await restarted.prepare(f.file, 0, 0)).status, "ready"); }
    finally { await restarted.close(); }
  } finally { await store.close(); await f.clean(); }
});

test("background capacity skips new terrain without evicting old meshes but permits changed cached chunks", async () => {
  const f = await fixture(); let renders = 0;
  const store = new NativeMapStore({ ...f.options, maxEntries: 1, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async entry => { renders++; return texturedMesh(entry.chunkX); } });
  try {
    await untilPrepared(store, f.file);
    assert.equal((await store.prepare(f.file, 1, 0)).status, "capacity");
    assert.equal((await store.preparationCapacity()).entries, 1); assert.equal(renders, 1);
    const changed = await readFile(f.file); changed[8197] = 99; await writeFile(f.file, changed);
    await untilPrepared(store, f.file); assert.equal(renders, 2);
    assert.equal((await store.preparationCapacity()).entries, 1);
    assert.equal((await readdir(f.cacheDir)).filter(file => file.endsWith(".json")).length, 1);
  } finally { await store.close(); await f.clean(); }
});

test("visible preparation evicts a cold entry while preserving three recently validated zone members", async () => {
  const f = await fixture(), region = Buffer.alloc(7 * 4096);
  for (let x = 0; x < 5; x++) { region.writeUIntBE(x + 2, x * 4, 3); region[x * 4 + 3] = 1; region.writeUInt32BE(2, (x + 2) * 4096); region[(x + 2) * 4096 + 4] = 3; region[(x + 2) * 4096 + 5] = 10; }
  await writeFile(f.file, region);
  const options = { ...f.options, maxEntries: 4, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async (entry: { chunkX: number }) => texturedMesh(entry.chunkX) };
  const seed = new NativeMapStore(options); let store: InstanceType<typeof NativeMapStore> | undefined;
  try {
    for (const x of [0, 1, 2, 4]) await untilReady(seed, f.file, x); await seed.close();
    for (const name of (await readdir(f.cacheDir)).filter(name => name.endsWith(".json"))) {
      const file = path.join(f.cacheDir, name), entry = JSON.parse(await readFile(file, "utf8")); entry.lastAccess = 100 + entry.chunkX; await writeFile(file, JSON.stringify(entry));
    }
    store = new NativeMapStore(options); await untilRestored(store);
    assert.equal((await store.prepare(f.file, 3, 0)).status, "capacity");
    const retained = [];
    for (const x of [0, 1, 2]) { assert.equal((await store.prepareVisible(f.file, x, 0)).status, "ready"); retained.push((await store.preparedArtifact(f.file, x, 0))!); }
    // A nonvisible sweep must not make this unrelated entry more recent than visible members.
    assert.equal((await store.prepare(f.file, 4, 0)).status, "ready");
    await untilVisible(store, f.file, 3);
    assert.ok(retained.every(entry => store!.preparedArtifactCurrent(entry))); assert.equal(await store.preparedArtifact(f.file, 4, 0), null);
    assert.equal((await store.preparationCapacity()).entries, 4);
    const artifact = (await store.preparedArtifact(f.file, 3, 0))!, metadata = JSON.parse(await readFile(path.join(f.cacheDir, `${artifact.id}.json`), "utf8"));
    assert.equal(metadata.background, true); assert.equal(metadata.viewerPrepared, true);
    assert.equal((await store.prepareVisible(f.file, 31, 0)).status, "missing"); assert.deepEqual(await readFile(f.file), region);
  } finally { await store?.close(); await seed.close(); await f.clean(); }
});

test("visible preparation reserves actual compressed bytes instead of clearing a worst-case chunk budget", async () => {
  const f = await fixture(), target = encodeChunkMesh(texturedMesh(1));
  const budget = brotliCompressSync(target, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: target.length } }).length + gzipSync(target, { level: 6 }).length;
  const options = { ...f.options, maxEntries: 8, maxBytes: budget, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async (entry: { chunkX: number }) => texturedMesh(entry.chunkX) };
  const seed = new NativeMapStore(options); let store: InstanceType<typeof NativeMapStore> | undefined;
  try {
    await untilReady(seed, f.file); await seed.close(); store = new NativeMapStore(options); await untilRestored(store);
    assert.equal((await store.prepare(f.file, 1, 0)).status, "capacity"); await untilVisible(store, f.file, 1);
    assert.equal(await store.preparedArtifact(f.file, 0, 0), null);
    const artifact = (await store.preparedArtifact(f.file, 1, 0))!, metadata = JSON.parse(await readFile(path.join(f.cacheDir, `${artifact.id}.json`), "utf8"));
    assert.equal(metadata.br.bytes + metadata.gzip.bytes, budget); assert.equal((await store.preparationCapacity()).bytes, budget);
    const raw = await store.get(f.file, 1, 0, { encoding: "identity" }); assert.equal(raw.status, "ready"); if (raw.status === "ready") assert.deepEqual(raw.bytes, target);
    const bodies = (await readdir(f.cacheDir)).filter(name => name.includes(".bcm"));
    assert.equal((await Promise.all(bodies.map(name => stat(path.join(f.cacheDir, name))))).reduce((sum, info) => sum + info.size, 0), budget);
  } finally { await store?.close(); await seed.close(); await f.clean(); }
});

test("partial visible compression publication releases its reservation and later visible chunks can progress", async () => {
  const f = await fixture(), options = { ...f.options, maxEntries: 1, maxBytes: 1024 * 1024, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async (entry: { chunkX: number }) => texturedMesh(entry.chunkX) };
  const seed = new NativeMapStore(options), fs = nodeRequire("node:fs/promises"), originalRename = fs.rename; let store: InstanceType<typeof NativeMapStore> | undefined, failed = false;
  try {
    await untilReady(seed, f.file); await seed.close(); store = new NativeMapStore(options); await untilRestored(store);
    fs.rename = async (...args: unknown[]) => { if (!failed && String(args[1]).endsWith(".bcm.gz")) { failed = true; throw Object.assign(new Error("Injected partial publication"), { code: "EIO" }); } return Reflect.apply(originalRename, fs, args); };
    assert.equal((await store.prepareVisible(f.file, 1, 0)).status, "queued");
    let state = "";
    for (let i = 0; i < 100 && state !== "error"; i++) {
      state = (await store.prepareVisible(f.file, 1, 0)).status;
      if (state !== "error") await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(failed, true); assert.equal(state, "error"); assert.equal(await store.preparedArtifact(f.file, 1, 0), null);
    fs.rename = originalRename; await untilVisible(store, f.file, 0);
    assert.equal((await store.preparationCapacity()).entries, 1); assert.ok((await store.preparationCapacity()).bytes <= options.maxBytes);
    assert.equal((await readdir(f.cacheDir)).some(name => name.endsWith(".tmp")), false);
  } finally { fs.rename = originalRename; await store?.close(); await seed.close(); await f.clean(); }
});

test("foreground jobs bypass background cooldown while background work yields to viewer requests", async () => {
  const f = await fixture(), order: number[] = []; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const store = new NativeMapStore({ ...f.options, backgroundGapMs: 30_000, render: async entry => { order.push(entry.chunkX); if (entry.chunkX === 0) await gate; return texturedMesh(entry.chunkX); } });
  try {
    assert.equal((await store.prepare(f.file, 0, 0)).status, "queued");
    assert.equal((await store.get(f.file, 1, 0)).status, "queued");
    release();
    await untilReady(store, f.file, 1);
    assert.deepEqual(order, [0, 1]);
    assert.equal((await store.prepare(f.file, 0, 0)).status, "busy");
  } finally { release(); await store.close(); await f.clean(); }
});

test("maintenance resumes at a source deferred by its stat budget instead of permanently skipping later regions", async () => {
  const f = await fixture();
  const store = new NativeMapStore({ ...f.options, render: async entry => texturedMesh(entry.chunkX) });
  const files: string[] = [];
  try {
    for (let region = 0; region < 5; region++) {
      const file = path.join(f.root, `r.${region}.0.mca`); files.push(file);
      if (region) await writeFile(file, await readFile(f.file));
      await untilReady(store, file, region * 32);
    }
    const changed = await readFile(files[4]); changed[8197] = 71; await writeFile(files[4], changed);
    assert.equal(await store.nextChangedPreparation(new Set([f.root])), null);
    const target = await store.nextChangedPreparation(new Set([f.root]));
    assert.deepEqual(target, { regionFile: files[4], chunkX: 128, chunkZ: 0 });
    assert.equal(await store.nextChangedPreparation(new Set()), null);
  } finally { await store.close(); await f.clean(); }
});

test("background resource configuration is bounded and defaults to 20 percent duty with 500ms minimum rest", () => {
  assert.deepEqual(nativeMapPrebuildBudget({}), { backgroundDutyPercent: 20, backgroundGapMs: 500 });
  assert.deepEqual(nativeMapPrebuildBudget({ BLOCKCANVAS_MAP_PREBUILD_DUTY_PERCENT: "5", BLOCKCANVAS_MAP_PREBUILD_GAP_MS: "1000" }), { backgroundDutyPercent: 5, backgroundGapMs: 1000 });
  assert.deepEqual(nativeMapPrebuildBudget({ BLOCKCANVAS_MAP_PREBUILD_DUTY_PERCENT: "100", BLOCKCANVAS_MAP_PREBUILD_GAP_MS: "0" }), { backgroundDutyPercent: 20, backgroundGapMs: 500 });
});

test("derived zone assembly shares the existing single renderer lane and yields to queued foreground work", async () => {
  const f = await fixture(); let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const store = new NativeMapStore({ ...f.options, render: async entry => { order.push("render"); return texturedMesh(entry.chunkX); } });
  try {
    const assembly = store.runArtifactPreparation(async () => { order.push("zone"); await gate; return 42; });
    for (let n = 0; n < 100 && order.length === 0; n++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(order, ["zone"]);
    assert.equal(await store.runArtifactPreparation(async () => { assert.fail("A second CPU job must not start"); }), null);
    assert.equal((await store.get(f.file, 0, 0)).status, "queued"); assert.deepEqual(order, ["zone"]);
    release(); assert.deepEqual(await assembly, { value: 42 }); await untilReady(store, f.file);
    assert.deepEqual(order, ["zone", "render"]);
    assert.equal(await store.runArtifactPreparation(async () => { assert.fail("Foreground cooldown must defer derived jobs"); }), null);
  } finally { release(); await store.close(); await f.clean(); }
});

test("published prepared artifact snapshots expose geometry identity and reject replaced source revisions", async () => {
  const f = await fixture(), events: { missing: boolean }[] = [];
  const store = new NativeMapStore({ ...f.options, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async entry => texturedMesh(entry.chunkX) });
  const unsubscribe = store.onPreparedChange(change => events.push(change));
  try {
    await untilPrepared(store, f.file); const snapshot = await store.preparedArtifact(f.file, 0, 0);
    assert.ok(snapshot); assert.match(snapshot.geometryRevision!, /^[a-f0-9]{64}$/); assert.equal(store.preparedArtifactCurrent(snapshot), true);
    assert.equal(events.some(event => !event.missing), true);
    const changed = await readFile(f.file); changed[8197] = 88; await writeFile(f.file, changed); await untilPrepared(store, f.file);
    assert.equal(store.preparedArtifactCurrent(snapshot), false);
    assert.notEqual((await store.preparedArtifact(f.file, 0, 0))!.revision, snapshot.revision);
    unsubscribe(); const count = events.length; await store.prepare(f.file, 10, 0); assert.equal(events.length, count);
  } finally { unsubscribe(); await store.close(); await f.clean(); }
});

test("real prepared chunk cache builds a zone through the shared CPU lane without rendering again", async () => {
  const f = await fixture(), directory = path.join(f.root, "region"), regionFile = path.join(directory, "r.0.0.mca");
  await mkdir(directory); await writeFile(regionFile, await readFile(f.file)); let renders = 0;
  const store = new NativeMapStore({ ...f.options, backgroundGapMs: 0, backgroundDutyPercent: 50, render: async entry => { renders++; return texturedMesh(entry.chunkX); } });
  const zones = new NativeMapZoneStore({ ...f.options, store, autoStart: false });
  try {
    await untilPrepared(store, regionFile, 0); await untilPrepared(store, regionFile, 1);
    let descriptor = (await zones.manifest(directory, [{ x: 0, z: 0 }])).zones[0];
    for (let n = 0; n < 30 && descriptor.status !== "ready"; n++) {
      await zones.tick(); descriptor = (await zones.manifest(directory, [{ x: 0, z: 0 }])).zones[0];
      if (descriptor.status !== "ready") await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(descriptor.status, "ready"); assert.equal(renders, 2); assert.equal(descriptor.members!.length, 2);
    const page = await zones.page(directory, 0, 0, descriptor.pages![0].revision, "identity"); assert.equal(page.status, "ready");
    if (page.status === "ready") assert.equal(decodeZonePage(Uint8Array.from(page.bytes).buffer).members.length, 2);
  } finally { await zones.close(); await store.close(); await f.clean(); }
});

test("deduplicates requests, persists BCM1 and reuses it after restart", async () => {
  const f = await fixture(); let renders = 0;
  const options = { ...f.options, render: async () => { renders++; return mesh(); } };
  const first = new NativeMapStore(options);
  try {
    const responses = await Promise.all(Array.from({ length: 12 }, () => first.get(f.file, 0, 0)));
    assert.ok(responses.every(r => r.status === "queued"));
    const result = await untilReady(first, f.file);
    assert.equal(renders, 1); assert.equal(result.bytes.toString("ascii", 0, 4), "BCM1");
    await first.close();
    const second = new NativeMapStore(options);
    try { assert.equal((await second.get(f.file, 0, 0)).status, "ready"); assert.equal(renders, 1); }
    finally { await second.close(); }
  } finally { await first.close(); await f.clean(); }
});

test("saved-only rendering never creates missing chunks or rewrites the world, and deleted slots invalidate cached geometry", async () => {
  const f = await fixture(); let renders = 0;
  const original = await readFile(f.file);
  const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return mesh(); } });
  try {
    assert.equal((await store.get(f.file, 31, 0)).status, "missing");
    assert.equal(renders, 0);
    await untilReady(store, f.file);
    assert.equal(renders, 1);
    assert.deepEqual(await readFile(f.file), original);
    assert.deepEqual((await readdir(f.root)).filter(name => /\.(mca|mcc)$/.test(name)), ["r.0.0.mca"]);
    const removed = Buffer.from(original); removed.fill(0, 0, 4);
    await writeFile(f.file, removed);
    assert.equal((await store.get(f.file, 0, 0)).status, "missing");
    assert.equal(renders, 1);
    assert.deepEqual(await readFile(f.file), removed);
  } finally { await store.close(); await f.clean(); }
});

test("changed chunk invalidates persistent geometry without re-rendering other chunk saves", async () => {
  const f = await fixture(); let renders = 0;
  const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return mesh(); } });
  try {
    await untilReady(store, f.file);
    const region = await readFile(f.file); region[12293] = 11; await writeFile(f.file, region);
    assert.equal((await store.get(f.file, 0, 0)).status, "ready"); assert.equal(renders, 1);
    region[8197] = 12; await writeFile(f.file, region);
    assert.equal((await store.get(f.file, 0, 0)).status, "queued");
    await untilReady(store, f.file); assert.equal(renders, 2);
  } finally { await store.close(); await f.clean(); }
});

test("BCM2 texture coordinates persist and a different atlas revision invalidates their cache", async () => {
  const f = await fixture(); let renders = 0;
  const render = async (): Promise<NativeChunkMesh> => {
    renders++;
    return { ...mesh(), version: 2, uvs: [0, 0, 1, 0, 0, 1], atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [0, 0, .5] };
  };
  const first = new NativeMapStore({ ...f.options, render, assetsRevision: "a".repeat(64) });
  try {
    const result = await untilReady(first, f.file);
    assert.equal(result.bytes.toString("ascii", 0, 4), "BCM2");
    assert.equal(result.assetsRevision, "a".repeat(64));
    const metadata = (await readdir(f.cacheDir)).find(file => file.endsWith(".json"))!;
    assert.equal(JSON.parse(await readFile(path.join(f.cacheDir, metadata), "utf8")).assetsRevision, result.assetsRevision);
    await first.close();
    const second = new NativeMapStore({ ...f.options, render, assetsRevision: "a".repeat(64) });
    try { assert.equal((await second.get(f.file, 0, 0)).status, "ready"); assert.equal(renders, 1); }
    finally { await second.close(); }
    const changed = new NativeMapStore({ ...f.options, render, assetsRevision: "b".repeat(64) });
    try {
      await untilRestored(changed);
      assert.equal((await changed.get(f.file, 0, 0, { ifNoneMatch: `W/"${result.assetsRevision}:${result.revision}"` })).status, "queued");
      const updated = await untilReady(changed, f.file); assert.equal(updated.assetsRevision, "b".repeat(64)); assert.equal(renders, 2);
    }
    finally { await changed.close(); }
  } finally { await first.close(); await f.clean(); }
});

test("bounds accepted jobs and replays queued work after a clean process stop", async () => {
  const f = await fixture(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = new NativeMapStore({ ...f.options, maxQueue: 2, render: async entry => { await gate; return mesh(entry.chunkX); } });
  try {
    assert.equal((await first.get(f.file, 0, 0)).status, "queued");
    assert.equal((await first.get(f.file, 1, 0)).status, "queued");
    const closing = first.close(); release(); await closing;
    let replayed = 0;
    const next = new NativeMapStore({ ...f.options, render: async entry => { replayed++; return mesh(entry.chunkX); } });
    try { await untilReady(next, f.file, 1); assert.equal(replayed, 1); }
    finally { await next.close(); }
    let unblock!: () => void;
    const blocked = new Promise<void>(resolve => { unblock = resolve; });
    const limited = new NativeMapStore({ ...f.options, cacheDir: path.join(f.root, "limited"), maxQueue: 1, render: async () => { await blocked; return mesh(); } });
    try {
      assert.equal((await limited.get(f.file, 0, 0)).status, "queued");
      assert.equal((await limited.get(f.file, 1, 0)).status, "busy");
    } finally { unblock(); await limited.close(); }
  } finally { release(); await first.close(); await f.clean(); }
});

test("does not publish geometry if source changes during rendering or exceeds cache budget", async () => {
  const f = await fixture();
  const store = new NativeMapStore({ ...f.options, render: async () => {
    const region = await readFile(f.file); region[8197]++; await writeFile(f.file, region); return mesh();
  } });
  try {
    assert.equal((await store.get(f.file, 0, 0)).status, "queued");
    await store.close();
    const again = new NativeMapStore({ ...f.options, maxBytes: 64, render: async () => mesh() });
    try {
      assert.notEqual((await again.get(f.file, 0, 0)).status, "ready");
      await again.close();
    } finally { await again.close(); }
  } finally { await store.close(); await f.clean(); }
});

test("entry and byte budgets evict complete cache pairs without orphaning published geometry", async () => {
  const f = await fixture();
  const store = new NativeMapStore({ ...f.options, maxEntries: 1, maxBytes: 184, render: async entry => mesh(entry.chunkX) });
  try {
    await untilReady(store, f.file, 0); await untilReady(store, f.file, 1);
    const files = await readdir(f.cacheDir);
    const metadata = files.filter(file => file.endsWith(".json")), payloads = files.filter(file => file.endsWith(".bcm"));
    assert.equal(metadata.length, 1); assert.equal(payloads.length, 1);
    assert.equal(metadata[0].slice(0, 64), payloads[0].slice(0, 64));
    assert.ok((await readFile(path.join(f.cacheDir, payloads[0]))).length <= 184);
    assert.equal((await store.get(f.file, 1, 0)).status, "ready");
  } finally { await store.close(); await f.clean(); }
});

test("parallel clients cannot reserve more entries than the configured capacity", async () => {
  const f = await fixture(); let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const store = new NativeMapStore({ ...f.options, maxEntries: 1, maxQueue: 2, render: async entry => { await gate; return mesh(entry.chunkX); } });
  try {
    const results = await Promise.all([store.get(f.file, 0, 0), store.get(f.file, 1, 0)]);
    assert.equal(results.filter(result => result.status === "queued").length, 1);
    assert.equal(results.filter(result => result.status === "busy").length, 1);
    release(); await store.close();
    assert.equal((await readdir(f.cacheDir)).filter(file => file.endsWith(".json")).length, 1);
  } finally { release(); await store.close(); await f.clean(); }
});

test("corrupt BCM1 indices are regenerated instead of being sent to the GPU", async () => {
  const f = await fixture(); let renders = 0;
  const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return mesh(); } });
  try {
    await untilReady(store, f.file);
    const payload = (await readdir(f.cacheDir)).find(file => file.endsWith(".bcm"))!;
    const bytes = await readFile(path.join(f.cacheDir, payload));
    bytes.writeUInt32LE(999999, bytes.length - 4); await writeFile(path.join(f.cacheDir, payload), bytes);
    assert.equal((await store.get(f.file, 0, 0)).status, "queued");
    const repaired = await untilReady(store, f.file);
    assert.equal(renders, 2); assert.equal(repaired.bytes.readUInt32LE(repaired.bytes.length - 4), 2);
  } finally { await store.close(); await f.clean(); }
});

test("restart removes interrupted publications and invalid manifests without deleting unrelated files", async () => {
  const f = await fixture(); await mkdir(f.cacheDir);
  const id = "a".repeat(64), orphan = "b".repeat(64);
  await writeFile(path.join(f.cacheDir, `${id}.json`), "not json");
  await writeFile(path.join(f.cacheDir, `${id}.bcm`), "broken");
  await writeFile(path.join(f.cacheDir, `${orphan}.bcm`), "uncommitted");
  await writeFile(path.join(f.cacheDir, `${orphan}.bcm.12345678-1234-1234-1234-123456789abc.tmp`), "unfinished");
  await writeFile(path.join(f.cacheDir, "keep-note.txt"), "unrelated");
  const store = new NativeMapStore({ ...f.options, render: async () => mesh() });
  try {
    assert.equal((await store.get(f.file, 31, 0)).status, "missing");
    await untilRestored(store);
    assert.deepEqual(await readdir(f.cacheDir), ["keep-note.txt"]);
  } finally { await store.close(); await f.clean(); }
});

test("conditional validation reuses a browser mesh without reading or recreating an evicted server payload", async () => {
  const f = await fixture(); let renders = 0;
  const store = new NativeMapStore({ ...f.options, assetsRevision: "a".repeat(64), render: async () => { renders++; return texturedMesh(); } });
  try {
    const ready = await untilReady(store, f.file);
    const tag = `W/"${ready.assetsRevision}:${ready.revision}"`;
    for (const file of await readdir(f.cacheDir)) if (file.includes(".bcm")) await unlink(path.join(f.cacheDir, file));
    assert.equal((await store.get(f.file, 0, 0, { ifNoneMatch: tag, encoding: "br" })).status, "not-modified");
    assert.equal(renders, 1);
    const cold = new NativeMapStore({ ...f.options, cacheDir: path.join(f.root, "cold"), assetsRevision: ready.assetsRevision, render: async () => { renders++; return texturedMesh(); } });
    try {
      assert.equal((await cold.get(f.file, 0, 0, { ifNoneMatch: tag.slice(2) })).status, "not-modified");
      assert.deepEqual(await readdir(path.join(f.root, "cold")), []);
      const changed = await readFile(f.file); changed[8197]++; await writeFile(f.file, changed);
      assert.equal((await cold.get(f.file, 0, 0, { ifNoneMatch: tag })).status, "queued");
      await untilReady(cold, f.file);
      changed.fill(0, 0, 4); await writeFile(f.file, changed);
      assert.equal((await cold.get(f.file, 0, 0, { ifNoneMatch: tag })).status, "missing");
    } finally { await cold.close(); }
  } finally { await store.close(); await f.clean(); }
});

test("current meshes persist as Brotli and serve equivalent gzip and identity representations", async () => {
  const f = await fixture(); let renders = 0;
  const options = { ...f.options, render: async () => { renders++; return texturedMesh(); } };
  const store = new NativeMapStore(options);
  try {
    const raw = await untilReady(store, f.file);
    assert.equal(raw.encoding, "identity"); assert.equal(raw.rawBytes, raw.bytes.length);
    const br = await store.get(f.file, 0, 0, { encoding: "br" });
    const gzip = await store.get(f.file, 0, 0, { encoding: "gzip" });
    assert.equal(br.status, "ready"); assert.equal(gzip.status, "ready");
    if (br.status !== "ready" || gzip.status !== "ready") assert.fail("Representations unavailable");
    assert.equal(br.encoding, "br"); assert.equal(gzip.encoding, "gzip");
    assert.deepEqual(brotliDecompressSync(br.bytes), raw.bytes); assert.deepEqual(gunzipSync(gzip.bytes), raw.bytes);
    const files = await readdir(f.cacheDir);
    assert.equal(files.filter(file => file.endsWith(".bcm")).length, 0);
    assert.equal(files.filter(file => file.endsWith(".bcm.br")).length, 1);
    assert.equal(files.filter(file => file.endsWith(".bcm.gz")).length, 1);
    await store.close();
    const restored = new NativeMapStore(options);
    try {
      await untilRestored(restored);
      const result = await restored.get(f.file, 0, 0, { encoding: "br" });
      assert.equal(result.status, "ready"); assert.equal(renders, 1);
      if (result.status === "ready") assert.deepEqual(result.bytes, br.bytes);
    } finally { await restored.close(); }
  } finally { await store.close(); await f.clean(); }
});

test("legacy raw BCM2 migrates without rerendering under concurrent representation requests", async () => {
  const f = await fixture(); let renders = 0;
  const options = { ...f.options, render: async () => { renders++; return texturedMesh(); } };
  const first = new NativeMapStore(options);
  try {
    const raw = await untilReady(first, f.file); await first.close();
    const metadataFile = (await readdir(f.cacheDir)).find(file => file.endsWith(".json"))!;
    const id = metadataFile.slice(0, 64), metadata = JSON.parse(await readFile(path.join(f.cacheDir, metadataFile), "utf8"));
    for (const field of ["primary", "br", "gzip", "minY", "maxY", "sourceStamp", "heightProof"]) delete metadata[field];
    await writeFile(path.join(f.cacheDir, `${id}.bcm`), raw.bytes);
    await unlink(path.join(f.cacheDir, `${id}.bcm.br`));
    await writeFile(path.join(f.cacheDir, metadataFile), JSON.stringify(metadata));
    const restored = new NativeMapStore(options);
    try {
      await untilRestored(restored);
      const results = await Promise.all((["br", "gzip", "identity"] as const).map(encoding => restored.get(f.file, 0, 0, { encoding })));
      for (const result of results) {
        assert.equal(result.status, "ready");
        if (result.status !== "ready") assert.fail("Legacy mesh unavailable");
        const decoded = result.encoding === "br" ? brotliDecompressSync(result.bytes) : result.encoding === "gzip" ? gunzipSync(result.bytes) : result.bytes;
        assert.deepEqual(decoded, raw.bytes);
      }
      assert.equal(renders, 1);
      assert.ok(!(await readdir(f.cacheDir)).includes(`${id}.bcm`));
      await restored.close();
      const restarted = new NativeMapStore(options);
      try {
        for (const encoding of ["br", "gzip", "identity"] as const) assert.equal((await restarted.get(f.file, 0, 0, { encoding })).status, "ready");
        assert.equal(renders, 1);
      } finally { await restarted.close(); }
    } finally { await restored.close(); }
  } finally { await first.close(); await f.clean(); }
});

test("compressed corruption regenerates while a known current browser ETag still needs no body", async () => {
  const f = await fixture(); let renders = 0;
  const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return texturedMesh(); } });
  try {
    const original = await untilReady(store, f.file);
    const file = (await readdir(f.cacheDir)).find(name => name.endsWith(".bcm.br"))!;
    const corrupt = await readFile(path.join(f.cacheDir, file)); corrupt[0] ^= 255;
    await writeFile(path.join(f.cacheDir, file), corrupt);
    assert.equal((await store.get(f.file, 0, 0, { ifNoneMatch: `W/"${original.assetsRevision}:${original.revision}"`, encoding: "br" })).status, "not-modified");
    assert.equal((await store.get(f.file, 0, 0, { encoding: "br" })).status, "queued");
    await untilReady(store, f.file); assert.equal(renders, 2);
  } finally { await store.close(); await f.clean(); }
});

test("server metadata requires current region and external-chunk fingerprints", async () => {
  const f = await fixture();
  const directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca");
  const region = await readFile(f.file); region.writeUInt32BE(1, 8192); region[8196] = 131;
  await writeFile(file, region); await writeFile(path.join(directory, "c.0.0.mcc"), Buffer.from([10]));
  const store = new NativeMapStore({ ...f.options, render: async () => texturedMesh() });
  try {
    const ready = await untilReady(store, file);
    assert.deepEqual((await store.getMetadata(directory, [[0, 0], [1, 0]])).metadata, [[0, 0, 0, 1, ready.revision]]);
    await writeFile(path.join(directory, "c.0.0.mcc"), Buffer.from([11, 12]));
    assert.deepEqual((await store.getMetadata(directory, [[0, 0]])).metadata, []);
    await untilReady(store, file);
    assert.equal((await store.getMetadata(directory, [[0, 0]])).metadata.length, 1);
    const changed = await readFile(file); changed[12293]++; await writeFile(file, changed);
    assert.equal((await store.getMetadata(directory, [[0, 0]])).metadata.length, 1, "An unrelated region write cannot discard unchanged external chunk bounds");
    const current = await store.get(file, 0, 0, { ifNoneMatch: `W/"${ready.assetsRevision}:${(await untilReady(store, file)).revision}"` });
    assert.equal(current.status, "not-modified");
    assert.equal((await store.getMetadata(directory, [[0, 0]])).metadata.length, 1);
  } finally { await store.close(); await f.clean(); }
});

test("coverage-bound raw metadata does not join a revalidation from an older source epoch", async () => {
  const f = await fixture(), directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca"); await writeFile(file, await readFile(f.file));
  const store = new NativeMapStore({ ...f.options, render: async () => texturedMesh() });
  try {
    await untilReady(store, file);
    const artifact = (await store.preparedArtifact(file, 0, 0))!;
    const checks = (store as unknown as { metadataChecks: Map<string, Promise<boolean>> }).metadataChecks;
    const changed = await readFile(file); changed[8197]++; await writeFile(file, changed);
    checks.set(artifact.id, Promise.resolve(true));
    assert.deepEqual((await store.getMetadata(directory, [[0, 0]], undefined, true)).metadata, []);
    checks.clear();
  } finally { await store.close(); await f.clean(); }
});

test("metadata recovers an unchanged chunk after another chunk changes without rendering or writing cache files", async t => {
  const f = await fixture(); let renders = 0;
  const directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca"), fixedTime = new Date("2025-01-01T00:00:00.000Z");
  await writeFile(file, await readFile(f.file)); await utimes(file, fixedTime, fixedTime);
  const store = new NativeMapStore({ ...f.options, render: async entry => { renders++; return texturedMesh(entry.chunkX); } });
  try {
    const first = await untilReady(store, file, 0); await untilReady(store, file, 1);
    const changed = await readFile(file); changed[12293]++;
    await writeFile(file, changed); await utimes(file, fixedTime, fixedTime);
    const originalRevision = revisions.chunkRevision; let reads = 0;
    t.mock.method(revisions, "chunkRevision", async (...args: Parameters<typeof originalRevision>) => { reads++; return originalRevision(...args); });
    const writes = t.mock.method(nodeRequire("node:fs/promises"), "writeFile");
    assert.deepEqual((await store.getMetadata(directory, [[0, 0], [1, 0]])).metadata, [[0, 0, 0, 1, first.revision]]);
    assert.equal(reads, 2); assert.equal(renders, 2); assert.equal(writes.mock.callCount(), 0);
    assert.deepEqual((await store.getMetadata(directory, [[0, 0], [1, 0]])).metadata, [[0, 0, 0, 1, first.revision]]);
    assert.equal(reads, 2, "Success is adopted in memory and unchanged negative proofs do not monopolize the next request");
    t.mock.restoreAll();
    changed[8197]++; await writeFile(file, changed); await utimes(file, fixedTime, fixedTime);
    assert.deepEqual((await store.getMetadata(directory, [[0, 0]])).metadata, [], "Equal MCA timestamps and equal file mtime do not prove an unchanged compressed payload");
    assert.deepEqual(await readFile(file), changed, "Metadata inspection never generates or alters terrain");
  } finally { t.mock.restoreAll(); await store.close(); await f.clean(); }
});

test("metadata supports unchanged MCC replacements but bounds large external source reads", async t => {
  const f = await fixture(); let renders = 0;
  const directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca"), external = path.join(directory, "c.0.0.mcc");
  const region = await readFile(f.file); region.writeUInt32BE(1, 8192); region[8196] = 131;
  await writeFile(file, region); await writeFile(external, Buffer.from([10]));
  const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return texturedMesh(); } });
  try {
    const ready = await untilReady(store, file);
    await new Promise(resolve => setTimeout(resolve, 2)); await writeFile(external, Buffer.from([10]));
    assert.deepEqual((await store.getMetadata(directory, [[0, 0]])).metadata, [[0, 0, 0, 1, ready.revision]]);
    assert.equal(renders, 1);
    const large = Buffer.alloc(256 * 1024 + 1, 10); await writeFile(external, large);
    const updated = await untilReady(store, file); assert.equal(renders, 2);
    region[12293]++; await writeFile(file, region);
    const fs = nodeRequire("node:fs/promises"), originalOpen = fs.open; let externalOpens = 0;
    t.mock.method(fs, "open", (...args: unknown[]) => { if (String(args[0]) === external) externalOpens++; return Reflect.apply(originalOpen, fs, args); });
    assert.deepEqual((await store.getMetadata(directory, [[0, 0]])).metadata, []);
    assert.equal(externalOpens, 0, "The metadata byte cap is checked before opening or allocating a large MCC body");
    assert.equal(renders, 2);
    const validated = await store.get(file, 0, 0, { ifNoneMatch: `W/"${updated.assetsRevision}:${updated.revision}"` });
    assert.equal(validated.status, "not-modified"); assert.equal(externalOpens, 1, "Foreground source validation keeps its existing full payload limit");
    assert.equal((await store.getMetadata(directory, [[0, 0]])).metadata.length, 1);
  } finally { t.mock.restoreAll(); await store.close(); await f.clean(); }
});

for (const fault of ["missing", "malformed"] as const) {
  test(`metadata revalidation omits a ${fault} saved chunk instead of renewing its old bounds`, async () => {
    const f = await fixture(); let renders = 0;
    const directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
    const file = path.join(directory, "r.0.0.mca"); await writeFile(file, await readFile(f.file));
    const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return texturedMesh(); } });
    try {
      await untilReady(store, file);
      const changed = await readFile(file);
      if (fault === "missing") changed.writeUInt32BE(0, 0); else changed.writeUInt32BE(8192, 8192);
      await writeFile(file, changed);
      assert.deepEqual((await store.getMetadata(directory, [[0, 0]])).metadata, []);
      assert.equal(renders, 1); assert.deepEqual(await readFile(file), changed);
    } finally { await store.close(); await f.clean(); }
  });
}

test("metadata verification cannot publish an old entry after a concurrent foreground replacement", async t => {
  const f = await fixture(); let release!: () => void, entered!: () => void, renders = 0;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca"); await writeFile(file, await readFile(f.file));
  const store = new NativeMapStore({ ...f.options, render: async () => { renders++; return texturedMesh(); } });
  try {
    const original = await untilReady(store, file);
    const changed = await readFile(file); changed[12293]++; await writeFile(file, changed);
    const sourceRead = revisions.chunkRevision;
    t.mock.method(revisions, "chunkRevision", async (...args: Parameters<typeof sourceRead>) => {
      const source = await sourceRead(...args);
      if (args[3]) { entered(); await gate; }
      return source;
    });
    const pending = store.getMetadata(directory, [[0, 0]]); await started;
    changed[8197]++; await writeFile(file, changed);
    const current = await untilReady(store, file); assert.notEqual(current.revision, original.revision);
    release();
    assert.deepEqual((await pending).metadata, [], "The held older proof cannot overwrite or publish the replacement entry");
    assert.deepEqual((await store.getMetadata(directory, [[0, 0]])).metadata, [[0, 0, 0, 1, current.revision]]);
    assert.equal(renders, 2);
  } finally { release(); t.mock.restoreAll(); await store.close(); await f.clean(); }
});

test("metadata source checks share rolling request, concurrency and byte budgets across viewers", async t => {
  const f = await fixture(), directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const chunks: [number, number][] = [], files: string[] = [];
  const store = new NativeMapStore({ ...f.options, render: async entry => texturedMesh(entry.chunkX) });
  try {
    for (let regionX = 0; regionX < 3; regionX++) {
      const count = regionX === 2 ? 16 : 32, region = Buffer.alloc((count + 2) * 4096), file = path.join(directory, `r.${regionX}.0.mca`);
      files.push(file);
      for (let x = 0; x < count; x++) {
        region.writeUIntBE(x + 2, x * 4, 3); region[x * 4 + 3] = 1;
        region.writeUInt32BE(2, (x + 2) * 4096); region[(x + 2) * 4096 + 4] = 3; region[(x + 2) * 4096 + 5] = 10;
      }
      await writeFile(file, region);
      for (let x = 0; x < count; x++) { chunks.push([regionX * 32 + x, 0]); await untilReady(store, file, regionX * 32 + x); }
      region[4096]++; await writeFile(file, region);
    }
    let now = 1000, reads = 0, active = 0, maxActive = 0;
    t.mock.method(performance, "now", () => now);
    const originalRead = revisions.chunkRevision;
    t.mock.method(revisions, "chunkRevision", async (...args: Parameters<typeof originalRead>) => {
      reads++; maxActive = Math.max(maxActive, ++active);
      assert.equal(args[3], 256 * 1024);
      try { return await originalRead(...args); } finally { active--; }
    });
    assert.equal((await store.getMetadata(directory, chunks)).metadata.length, 32);
    assert.equal(reads, 32, "One request starts at most 32 inspections");
    await Promise.all(Array.from({ length: 8 }, () => store.getMetadata(directory, chunks)));
    assert.equal(reads, 64, "All viewers share a rolling 64-inspection budget rather than multiplying it");
    assert.equal(maxActive, 2);
    assert.equal((await store.getMetadata(directory, chunks)).metadata.length, 64); assert.equal(reads, 64);
    now += 1001;
    assert.equal((await store.getMetadata(directory, chunks)).metadata.length, 80);
    assert.equal(reads, 80, "Successful proofs are retained so later windows progress through remaining chunks");
    // The first region now contains genuine edits; later regions still have identical payloads.
    // Repeated negative hits must not spend the next viewer's 32 actual-inspection allowance.
    for (let index = 0; index < files.length; index++) {
      const region = await readFile(files[index]); region[4096]++;
      if (index === 0) for (let x = 0; x < 32; x++) region[(x + 2) * 4096 + 5]++;
      await writeFile(files[index], region);
    }
    now += 1001;
    assert.equal((await store.getMetadata(directory, chunks)).metadata.length, 0);
    assert.equal(reads, 112);
    assert.equal((await store.getMetadata(directory, chunks)).metadata.length, 32, "32 known-negative entries cannot starve the unchanged tail");
    assert.equal(reads, 144);
    now += 1001;
    assert.equal((await store.getMetadata(directory, chunks)).metadata.length, 48);
    assert.equal(reads, 160, "Only the 80 sources from the new region versions are inspected");
  } finally { t.mock.restoreAll(); await store.close(); await f.clean(); }
});

test("corrupt persisted height hints are omitted until validated against the mesh", async () => {
  const f = await fixture(); let renders = 0;
  const directory = path.join(f.root, "world", "region"); await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca"); await writeFile(file, await readFile(f.file));
  const options = { ...f.options, render: async () => { renders++; return texturedMesh(); } };
  const first = new NativeMapStore(options);
  try {
    await untilReady(first, file); await first.close();
    const metadataFile = (await readdir(f.cacheDir)).find(name => name.endsWith(".json"))!;
    const metadata = JSON.parse(await readFile(path.join(f.cacheDir, metadataFile), "utf8"));
    metadata.maxY = .5; // Plausible but incorrect bounds must not silently hide geometry.
    await writeFile(path.join(f.cacheDir, metadataFile), JSON.stringify(metadata));
    const restored = new NativeMapStore(options);
    try {
      assert.deepEqual((await restored.getMetadata(directory, [[0, 0]])).metadata, []);
      const result = await restored.get(file, 0, 0, { encoding: "br" });
      assert.equal(result.status, "ready"); assert.equal(renders, 1);
      if (result.status === "ready") assert.deepEqual((await restored.getMetadata(directory, [[0, 0]])).metadata, [[0, 0, 0, 1, result.revision]]);
      assert.deepEqual((await restored.getMetadata(path.join(directory, "deleted"), [[0, 0]])).metadata, []);
    } finally { await restored.close(); }
  } finally { await first.close(); await f.clean(); }
});

test("compressed disk quota counts every stored representation and configured limits stay bounded", async () => {
  const f = await fixture();
  const store = new NativeMapStore({ ...f.options, maxBytes: 260, render: async entry => texturedMesh(entry.chunkX) });
  try {
    await untilReady(store, f.file);
    await store.get(f.file, 0, 0, { encoding: "gzip" });
    await untilReady(store, f.file, 1);
    const payloads = (await readdir(f.cacheDir)).filter(file => /\.bcm(?:\.br|\.gz)?$/.test(file));
    const bytes = await Promise.all(payloads.map(file => stat(path.join(f.cacheDir, file))));
    assert.ok(bytes.reduce((total, info) => total + info.size, 0) <= 260);
    assert.deepEqual(nativeMapCacheLimits({}), { maxBytes: 2 * 1024 ** 3, maxEntries: 32768 });
    assert.deepEqual(nativeMapCacheLimits({ BLOCKCANVAS_MAP_CACHE_MIB: "-1", BLOCKCANVAS_MAP_CACHE_ENTRIES: "Infinity" }), nativeMapCacheLimits({}));
    assert.deepEqual(nativeMapCacheLimits({ BLOCKCANVAS_MAP_CACHE_MIB: "512", BLOCKCANVAS_MAP_CACHE_ENTRIES: "4096" }), { maxBytes: 512 * 1024 ** 2, maxEntries: 4096 });
  } finally { await store.close(); await f.clean(); }
});

test("close waits for lookups already accepted before returning", async () => {
  const f = await fixture();
  const store = new NativeMapStore({ ...f.options, render: async () => mesh() });
  try {
    await store.get(f.file, 31, 0); // Finish startup before exercising the lookup/close race.
    let settled = false;
    const pending = store.get(f.file, 0, 0).finally(() => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    await store.close();
    assert.equal(settled, true);
    await pending;
    assert.equal((await store.get(f.file, 1, 0)).status, "busy");
  } finally { await store.close(); await f.clean(); }
});

test("source hashing concurrency stays bounded independently of the larger render queue", async () => {
  const f = await fixture();
  const store = new NativeMapStore({ ...f.options, maxQueue: 128, render: async entry => mesh(entry.chunkX) });
  try {
    const results = await Promise.all(Array.from({ length: 12 }, (_, x) => store.get(f.file, x, 0)));
    assert.ok(results.filter(result => result.status === "busy").length >= 8);
  } finally { await store.close(); await f.clean(); }
});
