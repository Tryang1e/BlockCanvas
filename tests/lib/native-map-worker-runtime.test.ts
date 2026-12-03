import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Worker } from "node:worker_threads";
import { createNativeMapWorker } from "../../src/lib/native-map/worker-runtime.ts";
import { encodeChunkMesh } from "../../src/lib/native-map/mesh-binary.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";

type Reply = { id: string; ok: boolean; code?: string; bytes?: Uint8Array; png?: Uint8Array; mesh?: NativeChunkMesh; assetsRevision?: string };
function request(worker: Worker, message: Record<string, unknown>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { clean(); reject(new Error("Snapshot worker response timed out")); }, 15_000);
    const clean = () => { clearTimeout(timeout); worker.off("message", receive); worker.off("error", fail); };
    const receive = (reply: Reply) => { if (reply.id === message.id) { clean(); resolve(reply); } };
    const fail = (error: Error) => { clean(); reject(error); };
    worker.on("message", receive); worker.once("error", fail); worker.postMessage(message);
  });
}

test("a pinned renderer snapshot loads its own entry and TS hooks while keeping data paths in the application cwd", async (t) => {
  await mkdir(path.resolve("scratch"), { recursive: true });
  const scratch = await realpath(path.resolve("scratch"));
  const temporary = await realpath(await mkdtemp(path.join(scratch, "native-map-runtime-test-")));
  let worker: Worker | undefined;
  t.after(async () => {
    await worker?.terminate();
    const relative = path.relative(scratch, temporary);
    assert.ok(relative.startsWith("native-map-runtime-test-") && !relative.includes(path.sep));
    await rm(temporary, { recursive: true, force: true });
  });
  const runtime = path.join(temporary, "renderer-runtime");
  await mkdir(path.join(runtime, "scripts"), { recursive: true });
  await mkdir(path.join(runtime, "src/lib/native-map"), { recursive: true });
  for (const file of await readdir("src/lib/native-map")) {
    if (file.endsWith(".ts")) await copyFile(path.join("src/lib/native-map", file), path.join(runtime, "src/lib/native-map", file));
  }
  await copyFile("src/lib/flatPreset.ts", path.join(runtime, "src/lib/flatPreset.ts"));
  for (const file of ["native-map-worker.mjs", "native-map-register.mjs"]) {
    await copyFile(path.join("scripts", file), path.join(runtime, "scripts", file));
  }
  // This fixture-only marker proves we did not silently load the mutable checkout's worker.
  await appendFile(path.join(runtime, "scripts/native-map-worker.mjs"), '\nparentPort.postMessage({ entry: import.meta.url, cwd: process.cwd() });\n');
  const previous = process.env.BLOCKCANVAS_MAP_RUNTIME_DIR;
  try { process.env.BLOCKCANVAS_MAP_RUNTIME_DIR = runtime; worker = createNativeMapWorker(); }
  finally {
    if (previous === undefined) delete process.env.BLOCKCANVAS_MAP_RUNTIME_DIR;
    else process.env.BLOCKCANVAS_MAP_RUNTIME_DIR = previous;
  }
  const ready = await once(worker, "message", { signal: AbortSignal.timeout(15_000) });
  assert.equal(fileURLToPath(ready[0].entry), path.join(runtime, "scripts/native-map-worker.mjs"));
  assert.equal(ready[0].cwd, process.cwd());
  const region = path.join(temporary, "r.0.0.mca"), emptyRegion = Buffer.alloc(8192);
  await writeFile(region, emptyRegion);
  const mesh = await request(worker, { id: "mesh", kind: "mesh", regionFile: region, chunkX: 0, chunkZ: 0 });
  assert.equal(mesh.ok, false); assert.equal(mesh.code, "CHUNK_MISSING");
  const terrain = await request(worker, { id: "terrain", kind: "terrain", regionFile: region });
  assert.equal(terrain.ok, true);
  assert.equal(Buffer.from(terrain.bytes!).subarray(0, 4).toString("ascii"), "BCT1");
  const tile = await request(worker, { id: "tile", kind: "tile", regionFile: region });
  assert.equal(tile.ok, true);
  assert.deepEqual(Buffer.from(tile.png!).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.deepEqual(await readFile(region), emptyRegion, "Rendering a saved empty region must not generate game chunks");
});

test("a missing explicitly pinned runtime fails instead of falling back to mutable source", async () => {
  const previous = process.env.BLOCKCANVAS_MAP_RUNTIME_DIR;
  let worker: Worker;
  try {
    process.env.BLOCKCANVAS_MAP_RUNTIME_DIR = path.resolve("scratch", "missing-renderer-runtime-for-test");
    worker = createNativeMapWorker();
  } finally {
    if (previous === undefined) delete process.env.BLOCKCANVAS_MAP_RUNTIME_DIR;
    else process.env.BLOCKCANVAS_MAP_RUNTIME_DIR = previous;
  }
  try {
    const [error] = await once(worker, "error", { signal: AbortSignal.timeout(15_000) });
    assert.match(error.message, /missing-renderer-runtime-for-test/);
  } finally { await worker.terminate(); }
});

test("binary mesh replies preserve every encoded attribute and validate before transferring an exact body", async t => {
  const scratch = await realpath(path.resolve("scratch"));
  const temporary = await realpath(await mkdtemp(path.join(scratch, "native-map-runtime-test-")));
  const runtime = path.join(temporary, "renderer-runtime");
  await mkdir(path.join(runtime, "scripts"), { recursive: true });
  await mkdir(path.join(runtime, "src/lib/native-map"), { recursive: true });
  for (const file of ["native-map-worker.mjs", "native-map-register.mjs"]) await copyFile(path.join("scripts", file), path.join(runtime, "scripts", file));
  await copyFile("src/lib/native-map/mesh-binary.ts", path.join(runtime, "src/lib/native-map/mesh-binary.ts"));
  const mesh: NativeChunkMesh = { version: 2, chunkX: 0, chunkZ: 0, minY: -16, maxY: 65, groundY: 65, modifiedAt: 1234.567,
    assetsRevision: "b".repeat(64), positions: [0, 65, 0, 16, 65, 0, 16, 65, 16, 0, 65, 16],
    normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], colors: [.2, .3, .4, .5, .6, .7, .8, .9, 1, 0, .1, .2],
    uvs: [0, 0, 16, 0, 16, 16, 0, 16], atlasRects: Array.from({ length: 4 }, () => [.125, .25, .0625, .0625]).flat(),
    emissive: [0, .25, .5, 1], indices: [0, 1, 2, 0, 2, 3] };
  // Substitute only the expensive source renderer; the production worker entry,
  // encoder, validation and transfer protocol run unchanged.
  await writeFile(path.join(runtime, "src/lib/native-map/mesh.ts"),
    `export async function renderChunkMesh(_file, x) { const mesh = ${JSON.stringify(mesh)}; if (x === 1) mesh.positions[0] = Infinity; return mesh; }\n`);
  const previous = process.env.BLOCKCANVAS_MAP_RUNTIME_DIR;
  let worker: Worker;
  try { process.env.BLOCKCANVAS_MAP_RUNTIME_DIR = runtime; worker = createNativeMapWorker(); }
  finally {
    if (previous === undefined) delete process.env.BLOCKCANVAS_MAP_RUNTIME_DIR;
    else process.env.BLOCKCANVAS_MAP_RUNTIME_DIR = previous;
  }
  t.after(async () => {
    await worker.terminate();
    const relative = path.relative(scratch, temporary);
    assert.ok(relative.startsWith("native-map-runtime-test-") && !relative.includes(path.sep));
    await rm(temporary, { recursive: true, force: true });
  });
  const regionFile = path.join(temporary, "r.0.0.mca");
  const binary = await request(worker, { id: "binary", kind: "mesh-binary", regionFile, chunkX: 0, chunkZ: 0 });
  assert.equal(binary.ok, true); assert.equal(binary.assetsRevision, mesh.assetsRevision);
  assert.equal(binary.mesh, undefined, "The large JS attribute arrays are not cloned into the web process");
  assert.equal(binary.bytes!.byteOffset, 0);
  assert.equal(binary.bytes!.buffer.byteLength, binary.bytes!.byteLength, "Only the validated body owns the transferred buffer");
  assert.deepEqual(Buffer.from(binary.bytes!), encodeChunkMesh(mesh));
  const legacy = await request(worker, { id: "legacy", kind: "mesh", regionFile, chunkX: 0, chunkZ: 0 });
  assert.equal(legacy.ok, true); assert.deepEqual(encodeChunkMesh(legacy.mesh!), Buffer.from(binary.bytes!));
  const invalid = await request(worker, { id: "invalid", kind: "mesh-binary", regionFile, chunkX: 1, chunkZ: 0 });
  assert.equal(invalid.ok, false); assert.equal(invalid.code, "RENDER_FAILED"); assert.equal(invalid.bytes, undefined);
  const recovered = await request(worker, { id: "recovered", kind: "mesh-binary", regionFile, chunkX: 0, chunkZ: 0 });
  assert.equal(recovered.ok, true); assert.deepEqual(Buffer.from(recovered.bytes!), encodeChunkMesh(mesh));
});
