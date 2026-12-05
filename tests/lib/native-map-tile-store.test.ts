import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile, readFile, realpath, readdir, mkdir, utimes, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import sharp from "sharp";
import type * as Store from "../../src/lib/native-map/tile-store.ts";

const nodeRequire = createRequire(import.meta.url), modules = new Map<string, { exports: Record<string, unknown> }>();
function load(file: string): Record<string, unknown> {
  const cached = modules.get(file); if (cached) return cached.exports;
  const loadedModule = { exports: {} }; modules.set(file, loadedModule);
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((specifier: string) => specifier.startsWith(".") ? load(path.resolve(path.dirname(file), specifier + ".ts")) : nodeRequire(specifier), loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
const { NativeTileStore } = load(path.resolve("src/lib/native-map/tile-store.ts")) as typeof Store;
const png = await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 20, g: 80, b: 50, alpha: 1 } } }).png().toBuffer();
const tile = () => ({ png, modifiedAt: 1000, groundY: 73 });
async function fixture(name = "r.0.0.mca") {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-map-tile-store-")));
  const file = path.join(root, name), cacheDir = path.join(root, "cache");
  await writeFile(file, Buffer.alloc(8192));
  return { root, file, cacheDir, options: { cacheDir, sourceRoot: root }, clean: async () => {
    const relative = path.relative(await realpath(tmpdir()), root);
    assert.ok(relative.startsWith("bc-map-tile-store-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  } };
}
async function untilReady(store: InstanceType<typeof NativeTileStore>, file: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await store.get(file);
    if (result.status === "ready") return result;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Tile did not become ready");
}

test("overview requests deduplicate, persist PNG/height, and reuse the tile after restart", async () => {
  const f = await fixture(); let renders = 0;
  const options = { ...f.options, render: async () => { renders++; return tile(); } };
  const first = new NativeTileStore(options);
  try {
    const results = await Promise.all(Array.from({ length: 12 }, () => first.get(f.file)));
    assert.ok(results.every(result => result.status === "queued"));
    const result = await untilReady(first, f.file);
    assert.equal(renders, 1); assert.deepEqual(result.png, png); assert.equal(result.groundY, 73);
    assert.notEqual(result.modifiedAt, 1000, "published revision time comes from source metadata");
    await first.close();
    const second = new NativeTileStore(options);
    try { assert.equal((await second.get(f.file)).status, "ready"); assert.equal(renders, 1); }
    finally { await second.close(); }
  } finally { await first.close(); await f.clean(); }
});

test("MCA ctime and relevant negative-coordinate MCC creation/change/removal invalidate overview tiles", async () => {
  const f = await fixture("r.-1.-1.mca"); let renders = 0;
  const store = new NativeTileStore({ ...f.options, render: async () => { renders++; return tile(); } });
  try {
    const first = await untilReady(store, f.file);
    await writeFile(f.file, Buffer.alloc(8192, 1));
    await utimes(f.file, new Date(), new Date(first.modifiedAt));
    assert.equal((await store.get(f.file)).status, "queued"); await untilReady(store, f.file); assert.equal(renders, 2);
    const external = path.join(f.root, "c.-1.-32.mcc"); await writeFile(external, "one");
    assert.equal((await store.get(f.file)).status, "queued"); await untilReady(store, f.file); assert.equal(renders, 3);
    await writeFile(external, "two"); await utimes(external, new Date(), new Date(Date.now() + 2000));
    assert.equal((await store.get(f.file)).status, "queued"); await untilReady(store, f.file); assert.equal(renders, 4);
    await writeFile(path.join(f.root, "c.0.-1.mcc"), "outside this region");
    assert.equal((await store.get(f.file)).status, "ready"); assert.equal(renders, 4);
    await rm(external);
    assert.equal((await store.get(f.file)).status, "queued"); await untilReady(store, f.file); assert.equal(renders, 5);
  } finally { await store.close(); await f.clean(); }
});

test("source changes during worker rendering never publish a mixed PNG", async () => {
  const f = await fixture();
  const store = new NativeTileStore({ ...f.options, render: async () => {
    await writeFile(path.join(f.root, "c.0.0.mcc"), "changed while rendering"); return tile();
  } });
  try {
    assert.equal((await store.get(f.file)).status, "queued"); await store.close();
    assert.equal((await readdir(f.cacheDir)).filter(file => file.endsWith(".png")).length, 0);
    const metadata = (await readdir(f.cacheDir)).find(file => file.endsWith(".json"))!;
    assert.equal(JSON.parse(await readFile(path.join(f.cacheDir, metadata), "utf8")).state, "error");
  } finally { await store.close(); await f.clean(); }
});

test("queue bounds include active work and queued jobs survive a clean shutdown", async () => {
  const f = await fixture(), second = path.join(f.root, "r.1.0.mca"), third = path.join(f.root, "r.2.0.mca");
  await writeFile(second, Buffer.alloc(8192)); await writeFile(third, Buffer.alloc(8192));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = new NativeTileStore({ ...f.options, maxQueue: 2, render: async () => { await gate; return tile(); } });
  try {
    assert.equal((await first.get(f.file)).status, "queued"); assert.equal((await first.get(second)).status, "queued");
    assert.equal((await first.get(third)).status, "busy");
    const closing = first.close(); release(); await closing;
    let replayed = 0;
    const next = new NativeTileStore({ ...f.options, render: async () => { replayed++; return tile(); } });
    try { await untilReady(next, second); assert.equal(replayed, 1); }
    finally { await next.close(); }
  } finally { release(); await first.close(); await f.clean(); }
});

test("entry/byte limits remove complete pairs and corrupt cached PNG bytes are regenerated", async () => {
  const f = await fixture(), second = path.join(f.root, "r.1.0.mca"); await writeFile(second, Buffer.alloc(8192));
  let renders = 0;
  const store = new NativeTileStore({ ...f.options, maxEntries: 1, maxBytes: png.length, render: async () => { renders++; return tile(); } });
  try {
    await untilReady(store, f.file);
    const payload = (await readdir(f.cacheDir)).find(file => file.endsWith(".png"))!;
    const corrupted = Buffer.from(png); corrupted[40] ^= 1; await writeFile(path.join(f.cacheDir, payload), corrupted);
    assert.equal((await store.get(f.file)).status, "queued"); await untilReady(store, f.file); assert.equal(renders, 2);
    await untilReady(store, second); await store.close();
    const files = await readdir(f.cacheDir);
    assert.equal(files.filter(file => file.endsWith(".json")).length, 1); assert.equal(files.filter(file => file.endsWith(".png")).length, 1);
  } finally { await store.close(); await f.clean(); }
});

test("invalid/outside source paths and directory aliases never reach the worker", async () => {
  const f = await fixture(), outside = await fixture(); let renders = 0;
  const store = new NativeTileStore({ ...f.options, render: async () => { renders++; return tile(); } });
  try {
    assert.equal((await store.get(outside.file)).status, "error");
    assert.equal((await store.get(path.join(f.root, "r.2.2.mca"))).status, "missing");
    const badName = path.join(f.root, "r.00.0.mca"); await writeFile(badName, Buffer.alloc(8192));
    assert.equal((await store.get(badName)).status, "error");
    const actual = path.join(f.root, "actual"), alias = path.join(f.root, "alias"); await mkdir(actual);
    await writeFile(path.join(actual, "r.0.0.mca"), Buffer.alloc(8192)); await symlink(actual, alias, "junction");
    assert.equal((await store.get(path.join(alias, "r.0.0.mca"))).status, "error");
    assert.equal(renders, 0);
  } finally { await store.close(); await f.clean(); await outside.clean(); }
});

test("restart cleans interrupted publications and invalid manifests but preserves unrelated files", async () => {
  const f = await fixture(); await mkdir(f.cacheDir);
  const id = "a".repeat(64), orphan = "b".repeat(64);
  await writeFile(path.join(f.cacheDir, `${id}.json`), "broken"); await writeFile(path.join(f.cacheDir, `${id}.png`), png);
  await writeFile(path.join(f.cacheDir, `${orphan}.png`), png);
  await writeFile(path.join(f.cacheDir, `${orphan}.png.12345678-1234-1234-1234-123456789abc.tmp`), png);
  await writeFile(path.join(f.cacheDir, "keep-note.txt"), "unrelated");
  const store = new NativeTileStore({ ...f.options, render: async () => tile() });
  try {
    assert.equal((await store.get(path.join(f.root, "r.3.3.mca"))).status, "missing");
    assert.deepEqual(await readdir(f.cacheDir), ["keep-note.txt"]);
  } finally { await store.close(); await f.clean(); }
});

test("worker output over the byte budget is rejected and shutdown waits for accepted checks", async () => {
  const f = await fixture();
  const store = new NativeTileStore({ ...f.options, maxBytes: 45, render: async () => tile() });
  try {
    assert.equal((await store.get(f.file)).status, "queued"); await store.close();
    assert.equal((await readdir(f.cacheDir)).filter(file => file.endsWith(".png")).length, 0);
    assert.equal((await store.get(f.file)).status, "busy");
  } finally { await store.close(); await f.clean(); }
});
