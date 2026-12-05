import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import ts from "typescript";
import type * as Store from "../../src/lib/native-map/store.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";

const require = createRequire(import.meta.url), modules = new Map<string, { exports: Record<string, unknown> }>();
function load(file: string): Record<string, unknown> {
  const previous = modules.get(file); if (previous) return previous.exports;
  const loaded = { exports: {} }; modules.set(file, loaded);
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((name: string) => name === "./block-assets" ? { getBlockAssets: async () => { throw new Error("Injected renderer must use preconfigured assets"); } } : name.startsWith(".") ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name), loaded, loaded.exports);
  return loaded.exports;
}
const { NativeMapStore } = load(path.resolve("src/lib/native-map/store.ts")) as typeof Store;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const ASSETS = "a".repeat(64);
function mesh(x = 0): NativeChunkMesh {
  return { version: 2, chunkX: x, chunkZ: 0, minY: 0, maxY: 1, groundY: 1, modifiedAt: 1000,
    positions: [0, 1, 0, 1, 1, 0, 0, 1, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], colors: [.2, .3, .4, .2, .3, .4, .2, .3, .4], indices: [0, 1, 2],
    uvs: [0, 0, 1, 0, 0, 1], atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [0, 0, .5] };
}
async function ready(store: InstanceType<typeof NativeMapStore>, file: string, x = 0) {
  for (let i = 0; i < 100; i++) { const result = await store.get(file, x, 0); if (result.status === "ready") return result; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail("Mesh did not become ready");
}
async function restored(store: InstanceType<typeof NativeMapStore>) {
  await store.artifactAssetsRevision();
  for (let i = 0; i < 1000 && !store.restorationStatus().complete; i++) await store.restoreTick();
  assert.equal(store.restorationStatus().complete, true);
}
async function fixture(t: { after(fn: () => Promise<void>): void }, fillers = 128) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-map-startup-"))), directory = path.join(root, "region"), cacheDir = path.join(root, "cache");
  await mkdir(directory); const file = path.join(directory, "r.0.0.mca"), region = Buffer.alloc(16384);
  for (let x = 0; x < 2; x++) { region.writeUIntBE(x + 2, x * 4, 3); region[x * 4 + 3] = 1; region.writeUInt32BE(2, (x + 2) * 4096); region[(x + 2) * 4096 + 4] = 3; region[(x + 2) * 4096 + 5] = 10; }
  await writeFile(file, region); let renders = 0;
  const options = { sourceRoot: root, cacheDir, assetsRevision: ASSETS, render: async (entry: { chunkX: number }) => { renders++; return mesh(entry.chunkX); } };
  const original = new NativeMapStore(options), payload = await ready(original, file); await original.close();
  const metadataName = (await readdir(cacheDir)).find(name => name.endsWith(".json"))!, id = metadataName.slice(0, 64);
  for (let i = 0; i < fillers; i++) await writeFile(path.join(cacheDir, `${i.toString(16).padStart(64, "0")}.json`), "invalid startup metadata");
  const instances: InstanceType<typeof NativeMapStore>[] = [];
  t.after(async () => {
    for (const instance of instances) await instance.close();
    const relative = path.relative(await realpath(tmpdir()), root); assert.ok(relative.startsWith("bc-map-startup-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  });
  return { root, directory, cacheDir, file, id, payload, options, get renders() { return renders; },
    create: (extra: Partial<ConstructorParameters<typeof NativeMapStore>[0]> = {}) => { const store = new NativeMapStore({ ...options, restoreAutoStart: false, ...extra }); instances.push(store); return store; } };
}
async function snapshot(directory: string) {
  const files: Record<string, string> = {};
  for (const name of await readdir(directory)) if (!name.endsWith(".tmp")) files[name] = hash(await readFile(path.join(directory, name)));
  return files;
}

test("asset readiness and an on-demand cached body do not await a blocked unrelated restore entry", async t => {
  const f = await fixture(t), store = f.create(), fs = require("node:fs/promises"), originalRead = fs.readFile;
  let unblock!: () => void, entered!: () => void, reads = 0;
  const blocked = new Promise<void>(resolve => { unblock = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  fs.readFile = async (...args: unknown[]) => { if (String(args[0]) === path.join(f.cacheDir, `${"0".repeat(64)}.json`)) { entered(); await blocked; } if (String(args[0]) === path.join(f.cacheDir, `${f.id}.json`)) reads++; return Reflect.apply(originalRead, fs, args); };
  let audit: Promise<void> | undefined;
  try {
    assert.equal(await store.artifactAssetsRevision(), ASSETS); assert.equal(store.restorationStatus().complete, false);
    audit = store.restoreTick(); await started;
    const results = await Promise.race([Promise.all([store.get(f.file, 0, 0, { encoding: "br" }), store.get(f.file, 0, 0, { encoding: "br" })]), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Foreground waited for unrelated full restoration")), 500))]);
    assert.deepEqual(results.map(result => result.status), ["ready", "ready"]); assert.equal(reads, 1); assert.equal(f.renders, 1);
    assert.equal(store.restorationStatus().checked, 0); assert.equal(store.restorationStatus().complete, false);
  } finally { unblock(); await audit; fs.readFile = originalRead; }
});

test("unknown startup quota permits existing reads but no renderer, encoding publication, stamp save or pruning", async t => {
  const f = await fixture(t), store = f.create(), before = await snapshot(f.cacheDir);
  assert.equal(await store.artifactAssetsRevision(), ASSETS); assert.equal(store.restorationStatus().complete, false);
  const changed = await readFile(f.file); changed[12293] = 22; await writeFile(f.file, changed);
  const body = await store.get(f.file, 0, 0, { encoding: "gzip" }); assert.equal(body.status, "ready");
  if (body.status === "ready") assert.deepEqual(gunzipSync(body.bytes), f.payload.bytes);
  assert.equal((await store.get(f.file, 1, 0)).status, "busy"); assert.equal((await store.prepare(f.file, 1, 0)).status, "busy");
  assert.equal((await store.prepareVisible(f.file, 1, 0)).status, "busy");
  assert.equal(await store.runArtifactPreparation(async () => assert.fail("Foreground cooldown still prevents competing derived CPU work")), null);
  assert.equal((await store.preparationCapacity()).restoring, true); assert.equal(f.renders, 1);
  assert.deepEqual(await snapshot(f.cacheDir), before, "Neither unknown cache files nor existing representations can change before inventory completion");
  await restored(store); assert.equal((await store.preparationCapacity()).restoring, false);
  await ready(store, f.file, 1); assert.equal(f.renders, 2);
});

test("a derived zone may assemble validated existing artifacts before raw-cache quota restoration finishes", async t => {
  const f = await fixture(t), store = f.create(), before = await snapshot(f.cacheDir);
  assert.equal((await store.prepare(f.file, 0, 0)).status, "ready");
  const artifact = await store.preparedArtifact(f.file, 0, 0); assert.ok(artifact); assert.equal(store.preparedArtifactCurrent(artifact), true);
  const assembled = await store.runArtifactPreparation(async () => ({ id: artifact.id, bytes: (await readFile(artifact.file)).length }));
  assert.deepEqual(assembled, { value: { id: artifact.id, bytes: artifact.bytes } });
  assert.equal(store.restorationStatus().complete, false); assert.equal(f.renders, 1); assert.deepEqual(await snapshot(f.cacheDir), before);
});

test("partial metadata loads stay bounded and a negative prefix cannot starve the saved tail", async t => {
  const f = await fixture(t), store = f.create(), fs = require("node:fs/promises"), originalStat = fs.lstat;
  const counts = new Map<string, number>();
  fs.lstat = async (...args: unknown[]) => { const file = String(args[0]); if (path.dirname(file) === f.cacheDir && file.endsWith(".json")) counts.set(file, (counts.get(file) ?? 0) + 1); return Reflect.apply(originalStat, fs, args); };
  try {
    const chunks: [number, number][] = [...Array.from({ length: 64 }, (_, i): [number, number] => [100 + i, 0]), [0, 0]];
    let found = false;
    for (let i = 0; i < 20 && !found; i++) {
      const before = [...counts.values()].reduce((sum, count) => sum + count, 0), metadata = await store.getMetadata(f.directory, chunks);
      assert.ok([...counts.values()].reduce((sum, count) => sum + count, 0) - before <= 32);
      found = metadata.metadata.some(([x, z]) => x === 0 && z === 0);
    }
    assert.equal(found, true); assert.equal(store.restorationStatus().checked, 0); assert.equal(store.restorationStatus().complete, false);
    assert.ok([...counts.values()].every(count => count === 1));
    const large = await store.getMetadata(f.directory, Array.from({ length: 131072 }, (_, i): [number, number] => [1000 + i, 0]));
    assert.deepEqual(large.metadata, []);
  } finally { fs.lstat = originalStat; }
});

test("aborting one metadata caller releases its wait without canceling a shared bounded disk read", async t => {
  const f = await fixture(t), store = f.create(), fs = require("node:fs/promises"), originalRead = fs.readFile;
  let unblock!: () => void, entered!: () => void, reads = 0;
  const gate = new Promise<void>(resolve => { unblock = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  fs.readFile = async (...args: unknown[]) => { if (String(args[0]) === path.join(f.cacheDir, `${f.id}.json`)) { reads++; entered(); await gate; } return Reflect.apply(originalRead, fs, args); };
  try {
    const controller = new AbortController(), first = store.getMetadata(f.directory, [[0, 0]], controller.signal); const aborted = assert.rejects(first, { name: "AbortError" });
    await started; const survivor = store.getMetadata(f.directory, [[0, 0]]); controller.abort(); await aborted;
    unblock(); assert.equal((await survivor).metadata.length, 1); assert.equal(reads, 1);
    assert.equal((await store.get(f.file, 0, 0, { encoding: "br" })).status, "ready");
  } finally { unblock(); fs.readFile = originalRead; }
});

test("startup metadata readers have a shared concurrency cap and no unbounded pending work", async t => {
  const f = await fixture(t), store = f.create(), fs = require("node:fs/promises"), originalRead = fs.readFile;
  let unblock!: () => void, active = 0, peak = 0; const gate = new Promise<void>(resolve => { unblock = resolve; });
  fs.readFile = async (...args: unknown[]) => {
    if (path.dirname(String(args[0])) !== f.cacheDir || !String(args[0]).endsWith(".json")) return Reflect.apply(originalRead, fs, args);
    active++; peak = Math.max(peak, active); try { await gate; return await Reflect.apply(originalRead, fs, args); } finally { active--; }
  };
  let operations: Promise<unknown>[] = [];
  try {
    await store.artifactAssetsRevision();
    operations = [store.restoreTick(), store.getMetadata(f.directory, [[0, 0]]), ...Array.from({ length: 12 }, () => store.getMetadata(f.directory, [[1, 0], [0, 0]]))];
    for (let i = 0; i < 100 && active < 2; i++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal(peak, 2); unblock(); await Promise.all(operations); assert.equal(peak, 2);
  } finally { unblock(); await Promise.allSettled(operations); fs.readFile = originalRead; }
});

test("a restore turn overlaps two metadata reads and close waits for only that bounded pair", async t => {
  const f = await fixture(t), store = f.create(), fs = require("node:fs/promises"), originalRead = fs.readFile;
  const names = (await readdir(f.cacheDir)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort();
  const releases: (() => void)[] = [], starts: (() => void)[] = [];
  const gates = [0, 1].map(index => new Promise<void>(resolve => { releases[index] = resolve; }));
  const entered = [0, 1].map(index => new Promise<void>(resolve => { starts[index] = resolve; }));
  let reads = 0, active = 0, peak = 0, closed = false;
  fs.readFile = async (...args: unknown[]) => {
    const file = String(args[0]);
    if (path.dirname(file) !== f.cacheDir || !file.endsWith(".json")) return Reflect.apply(originalRead, fs, args);
    reads++; active++; peak = Math.max(peak, active);
    try { const index = names.indexOf(path.basename(file)); if (index < 2) { starts[index](); await gates[index]; } return await Reflect.apply(originalRead, fs, args); }
    finally { active--; }
  };
  let audit: Promise<void> | undefined, closing: Promise<void> | undefined;
  try {
    await store.artifactAssetsRevision(); audit = store.restoreTick();
    await Promise.race([Promise.all(entered), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The second metadata read did not overlap the first")), 500))]);
    assert.equal(peak, 2); assert.equal(reads, 2);
    closing = store.close().then(() => { closed = true; });
    releases[1](); await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(closed, false); assert.equal(store.restorationStatus().checked, 0, "An out-of-order result cannot skip the blocked prefix");
    releases[0](); await Promise.all([audit, closing]);
    assert.equal(store.restorationStatus().checked, 2); assert.equal(reads, 2); assert.equal(peak, 2);
    assert.deepEqual((await readdir(f.cacheDir)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort(), names);
  } finally { releases.forEach(release => release()); await Promise.allSettled([audit, closing].filter(Boolean)); fs.readFile = originalRead; }
});

test("saturated foreground slots defer the restore prefix, then one free slot makes continuous progress", async t => {
  const f = await fixture(t), store = f.create(), fs = require("node:fs/promises"), originalStat = fs.lstat;
  const names = (await readdir(f.cacheDir)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort();
  const missingId = (x: number) => createHash("sha256").update(`models-2\0${ASSETS}\0${path.join(f.directory, `r.${Math.floor(x / 32)}.0.mca`)}\0${x}\0${0}`).digest("hex");
  const held = [missingId(100), missingId(101)], releases: (() => void)[] = [], starts: (() => void)[] = [];
  const gates = held.map((_, index) => new Promise<void>(resolve => { releases[index] = resolve; }));
  const entered = held.map((_, index) => new Promise<void>(resolve => { starts[index] = resolve; }));
  const reads = new Map<string, number>(); let active = 0, peak = 0;
  fs.lstat = async (...args: unknown[]) => {
    const file = String(args[0]);
    if (path.dirname(file) !== f.cacheDir || !file.endsWith(".json")) return Reflect.apply(originalStat, fs, args);
    active++; peak = Math.max(peak, active); reads.set(path.basename(file), (reads.get(path.basename(file)) ?? 0) + 1);
    try {
      const index = held.indexOf(path.basename(file, ".json"));
      if (index >= 0) { starts[index](); await gates[index]; }
      else await new Promise(resolve => setTimeout(resolve, 2));
      return await Reflect.apply(originalStat, fs, args);
    } finally { active--; }
  };
  let foreground: Promise<unknown>[] = [];
  try {
    await store.artifactAssetsRevision();
    foreground = [store.getMetadata(f.directory, [[100, 0]]), store.getMetadata(f.directory, [[101, 0]])];
    await Promise.all(entered); await store.restoreTick();
    assert.equal(store.restorationStatus().checked, 0); assert.equal(reads.size, 2, "No extra filesystem read is queued behind occupied foreground slots");
    releases[0](); await foreground[0];
    await store.restoreTick(); const first = store.restorationStatus().checked;
    assert.ok(first > 0 && first <= 32, "One occupied foreground slot still leaves bounded restore progress");
    await store.restoreTick(); const second = store.restorationStatus().checked;
    assert.ok(second > first && second - first <= 32); assert.equal(peak, 2);
    for (const name of names.slice(0, second)) assert.equal(reads.get(name), 1, "A deferred restore entry must be retried, never skipped");
    releases[1](); await foreground[1]; await restored(store);
    assert.equal(store.restorationStatus().checked, names.length); assert.equal(f.renders, 1); assert.equal(peak, 2);
  } finally { releases.forEach(release => release()); await Promise.allSettled(foreground); fs.lstat = originalStat; }
});

test("background audit advances in bounded turns and close stops it without deleting unread files", async t => {
  const f = await fixture(t, 256), store = f.create(); await store.artifactAssetsRevision();
  await store.restoreTick(); const first = store.restorationStatus(); assert.ok(first.checked > 0 && first.checked <= 64); assert.equal(first.complete, false);
  const files = await readdir(f.cacheDir); await store.close();
  assert.deepEqual(await readdir(f.cacheDir), files, "Stopping a partial inventory must not trigger a destructive orphan sweep");
});

test("a reduced startup byte quota removes at most 32 old meshes per cleanup turn", async t => {
  const f = await fixture(t, 0), seed = f.create({ restoreAutoStart: true });
  for (let rx = 0; rx < 2; rx++) {
    const region = Buffer.alloc(34 * 4096);
    for (let slot = 0; slot < 32; slot++) { region.writeUIntBE(slot + 2, slot * 4, 3); region[slot * 4 + 3] = 1; region.writeUInt32BE(2, (slot + 2) * 4096); region[(slot + 2) * 4096 + 4] = 3; region[(slot + 2) * 4096 + 5] = 10; }
    const file = path.join(f.directory, `r.${rx}.0.mca`); await writeFile(file, region);
    for (let slot = 0; slot < 32; slot++) await ready(seed, file, rx * 32 + slot);
  }
  await seed.close();
  const store = f.create({ maxBytes: 1 }); await store.artifactAssetsRevision();
  let count = 64, observedPartial = false;
  for (let i = 0; i < 100 && !store.restorationStatus().complete; i++) {
    await store.restoreTick();
    const next = (await readdir(f.cacheDir)).filter(name => name.endsWith(".json")).length;
    assert.ok(count - next <= 32, "Quota eviction must yield instead of deleting the full old cache in one turn");
    if (next > 0 && next < 64) { observedPartial = true; assert.equal(store.restorationStatus().complete, false); }
    count = next;
  }
  assert.equal(observedPartial, true); assert.equal(store.restorationStatus().complete, true); assert.equal(count, 0);
});

test("on-demand startup reads still reject changed, deleted and outside-root source metadata", async t => {
  const f = await fixture(t), store = f.create();
  const changed = await readFile(f.file); changed[8197] = 55; await writeFile(f.file, changed);
  assert.equal((await store.get(f.file, 0, 0, { encoding: "br" })).status, "busy");
  assert.deepEqual((await store.getMetadata(f.directory, [[0, 0]])).metadata, []);
  changed.fill(0, 0, 4); await writeFile(f.file, changed); assert.equal((await store.get(f.file, 0, 0)).status, "missing");
  assert.deepEqual((await store.getMetadata(path.dirname(f.root), [[0, 0]])).metadata, []); assert.equal(f.renders, 1);
});
