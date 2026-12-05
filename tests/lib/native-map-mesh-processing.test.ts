import test from "node:test";
import assert from "node:assert/strict";
import { decodeChunkMesh, surfaceHeights, visibleSavedChunks, type View3D } from "../../src/lib/native-map/client-3d.ts";
import { MapMeshProcessor } from "../../src/lib/native-map/mesh-processing.ts";
import { MeshProcessingCore, packSelectedChunks, responseTransfers, type MeshWorkerRequest, type MeshWorkerResponse } from "../../src/lib/native-map/mesh-processing-core.ts";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";

const view: View3D = { x: 0, y: 64, z: 0, zoom: -3, yaw: 45, pitch: 55, map: "isometric" };
const isAbort = (error: unknown) => error instanceof Error && error.name === "AbortError";
function binary() {
  const buffer = new ArrayBuffer(64 + 3 * 64 + 12), header = new DataView(buffer);
  header.setUint32(0, 0x324d4342, true); header.setUint32(4, 2, true); header.setUint32(8, 3, true); header.setUint32(12, 3, true);
  header.setInt32(16, -2, true); header.setInt32(20, 7, true);
  header.setFloat32(24, 60, true); header.setFloat32(28, 72, true); header.setFloat32(32, 65, true); header.setFloat64(40, 123, true);
  const vertices = new Float32Array(buffer, 64, 48);
  for (const [i, x, z] of [[0, 0, 0], [1, 0, 16], [2, 16, 16]]) vertices.set([x,65,z,0,1,0,1,.7,.4,16,3,.25,.5,.125,.125,1], i * 16);
  new Uint32Array(buffer, 256, 3).set([0,1,2]);
  return buffer;
}

function zoneBinary() {
  const first = binary(), second = binary();
  new DataView(second).setInt32(16, -1, true);
  const encoded = encodeZonePages({ zoneX: -1, zoneZ: 3, assetsRevision: "a".repeat(64),
    members: [first, second].map(buffer => ({ buffer, revision: geometryRevision(buffer) })) });
  return encoded.pages[0].bytes.slice().buffer;
}

class FakeWorker {
  static latest: FakeWorker;
  onmessage: ((event: { data: MeshWorkerResponse }) => void) | null = null;
  onerror: ((event: { preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  requests: MeshWorkerRequest[] = [];
  core = new MeshProcessingCore();
  constructor() { FakeWorker.latest = this; }
  postMessage(request: MeshWorkerRequest, transfer: ArrayBuffer[]) {
    this.requests.push(structuredClone(request, { transfer }));
  }
  terminate() { this.terminated = true; }
  flushOne() {
    const request = this.requests.shift();
    if (!request) return;
    const result = this.core.handle(request);
    if (result) this.onmessage?.({ data: structuredClone(result, { transfer: responseTransfers(result) }) });
  }
  flushAll() { while (this.requests.length) this.flushOne(); }
}

async function withWorker<T>(worker: typeof FakeWorker | undefined, run: () => Promise<T>) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: worker });
  try { return await run(); }
  finally { if (descriptor) Object.defineProperty(globalThis, "Worker", descriptor); else Reflect.deleteProperty(globalThis, "Worker"); }
}

test("worker decoding preserves validated attributes and surface heights with unique transfer buffers", () => {
  const core = new MeshProcessingCore(), mesh = decodeChunkMesh(binary());
  const result = core.handle({ kind: "decode", id: 1, buffer: binary() });
  assert.equal(result?.kind, "decode");
  if (result?.kind !== "decode") return;
  assert.deepEqual(result.result.mesh, mesh);
  assert.deepEqual(result.result.heights, surfaceHeights(mesh));
  assert.equal(responseTransfers(result).length, 2, "Vertex and index views share one transferred buffer");
  assert.equal(result.result.heights[0], 65);
  const invalid = binary(); new DataView(invalid).setUint32(256, 999, true);
  assert.equal(core.handle({ kind: "decode", id: 2, buffer: invalid })?.kind, "error");
  assert.equal(core.handle(null as unknown as MeshWorkerRequest)?.kind, "error");
  assert.equal(core.handle({ kind: "select", id: 3, view: { ...view, x: NaN }, width: 100, height: 100 })?.kind, "error");
});

test("zone worker validates merged buffers and uses server heights without retaining the big buffer for height grids", () => {
  const buffer = zoneBinary(), data = new DataView(buffer), heightOffset = data.getUint32(44, true);
  data.setFloat32(heightOffset, 71, true); // Deliberately different from client rasterization (65).
  const core = new MeshProcessingCore(), response = core.handle({ kind: "decode-zone", id: 4, buffer });
  assert.equal(response?.kind, "decode-zone");
  if (response?.kind !== "decode-zone") return;
  const page = response.result;
  assert.equal(page.members.length, 2);
  assert.equal(page.members[0].heights[0], 71, "Prepared heights must not be recomputed by the browser");
  assert.equal(page.vertices.buffer, buffer); assert.equal(page.indices.buffer, buffer); assert.equal(page.slots.buffer, buffer);
  for (const member of page.members) {
    assert.notEqual(member.heights.buffer, buffer); assert.equal(member.heights.buffer.byteLength, 1024);
  }
  assert.equal(responseTransfers(response).length, 3, "One geometry transfer and two small owned grids");
  const transferred = structuredClone(response, { transfer: responseTransfers(response) });
  assert.equal(buffer.byteLength, 0);
  assert.equal(transferred.result.members[0].heights[0], 71);
  assert.deepEqual(Array.from(transferred.result.slots), [2, 2, 2, 3, 3, 3]);
  assert.equal(core.handle({ kind: "decode-zone", id: 5, buffer: new ArrayBuffer(2) })?.kind, "error");
});

test("zone and legacy decodes share the same two-job admission and preserve transfer ownership", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  try {
    const buffer = zoneBinary(), page = processor.decodeZone(buffer), legacy = processor.decode(binary());
    assert.equal(buffer.byteLength, 0);
    await assert.rejects(processor.decodeZone(zoneBinary()), /busy/);
    await assert.rejects(processor.decode(binary()), /busy/);
    worker.flushAll();
    assert.equal((await page).members.length, 2); assert.equal((await legacy).heights[0], 65);
    const invalid = processor.decodeZone(new ArrayBuffer(2)); worker.flushAll();
    await assert.rejects(invalid, /Invalid zone/);
    const retry = processor.decodeZone(zoneBinary()); worker.flushAll();
    assert.equal((await retry).members[0].x, -2);
  } finally { processor.dispose(); }
}));

test("zone fallback remains validated and disposal rejects pending zone pages without late results", async () => {
  await withWorker(undefined, async () => {
    const processor = new MapMeshProcessor();
    try {
      const result = await processor.decodeZone(zoneBinary());
      assert.equal(result.members[0].heights[0], 65);
      await assert.rejects(processor.decodeZone(new ArrayBuffer(4)), /Invalid zone/);
      const pending = assert.rejects(processor.decodeZone(zoneBinary()), isAbort);
      processor.dispose(); await pending;
      await assert.rejects(processor.decodeZone(zoneBinary()), isAbort);
    } finally { processor.dispose(); }
  });
  await withWorker(FakeWorker, async () => {
    const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
    const pending = assert.rejects(processor.decodeZone(zoneBinary()), isAbort);
    processor.dispose(); worker.flushAll(); await pending;
    assert.equal(worker.terminated, true);
  });
});

test("worker coverage matches full-detail camera visibility and replaces its manifest", () => {
  const core = new MeshProcessingCore(), chunks: [number, number][] = [];
  for (let z = -80; z < 80; z++) for (let x = -80; x < 80; x++) chunks.push([x, z]);
  core.handle({ kind: "chunks", coordinates: Int32Array.from(chunks.flat()) });
  for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 89, 180, 270]) {
    const camera = { ...view, map, yaw };
    const result = core.handle({ kind: "select", id: 1, view: camera, width: 1280, height: 720 });
    assert.equal(result?.kind, "select");
    if (result?.kind === "select") assert.deepEqual(result.coordinates, packSelectedChunks(visibleSavedChunks(camera, 1280, 720, chunks)));
  }
  core.handle({ kind: "chunks", coordinates: new Int32Array([4, 7]) });
  const changed = core.handle({ kind: "select", id: 2, view, width: 1280, height: 720 });
  assert.equal(changed?.kind, "select");
  if (changed?.kind === "select") assert.equal(changed.coordinates.length, 3);
  assert.equal(core.handle({ kind: "chunks", coordinates: new Int32Array([1]) })?.kind, "error");
  const cleared = core.handle({ kind: "select", id: 3, view, width: 1280, height: 720 });
  if (cleared?.kind === "select") assert.equal(cleared.coordinates.length, 0);
});

test("processor transfers mesh ownership and bounds concurrent decodes to two", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  try {
    const buffer = binary(), first = processor.decode(buffer), second = processor.decode(binary());
    assert.equal(buffer.byteLength, 0);
    await assert.rejects(processor.decode(binary()), /busy/);
    worker.flushAll();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a.mesh, b.mesh); assert.equal(a.heights[0], 65);
    const invalid = processor.decode(new ArrayBuffer(4)); worker.flushAll();
    await assert.rejects(invalid, /Incomplete mesh header/);
    const retry = processor.decode(binary()); worker.flushAll(); await retry;
  } finally { processor.dispose(); }
}));

test("processor keeps one selection and only its latest queued camera", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  try {
    processor.setChunks([[0, 0], [1, 1]]);
    const first = processor.select(view, 1280, 720);
    const middle = processor.select({ ...view, yaw: 90 }, 1280, 720);
    const middleRejected = assert.rejects(middle, isAbort);
    const latest = processor.select({ ...view, yaw: 180 }, 1280, 720);
    assert.equal(worker.requests.filter(item => item.kind === "select").length, 1);
    worker.flushAll();
    await first; await middleRejected;
    assert.deepEqual(await latest, packSelectedChunks(visibleSavedChunks({ ...view, yaw: 180 }, 1280, 720, [[0, 0], [1, 1]])));
    assert.equal(worker.requests.length, 0);
  } finally { processor.dispose(); }
}));

test("manifest changes reject stale work and new results cannot contain the old world", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  try {
    processor.setChunks([[0, 0]]);
    const previous = processor.select(view, 1280, 720), rejected = assert.rejects(previous, isAbort);
    processor.setChunks([[9, 9]]);
    const current = processor.select(view, 1280, 720);
    worker.flushAll(); await rejected;
    assert.deepEqual(Array.from(await current).slice(0, 2), [9, 9]);
  } finally { processor.dispose(); }
}));

test("dispose rejects all pending promises and ignores late worker replies", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  const decode = assert.rejects(processor.decode(binary()), isAbort);
  const selection = assert.rejects(processor.select(view, 100, 100), isAbort);
  const queued = assert.rejects(processor.select(view, 200, 100), isAbort);
  processor.dispose(); worker.flushAll();
  assert.equal(worker.terminated, true);
  await Promise.all([decode, selection, queued]);
  await assert.rejects(processor.decode(binary()), isAbort);
  await assert.rejects(processor.select(view, 100, 100), isAbort);
}));

test("worker failures settle current work and future jobs use validated fallback", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  try {
    const failed = assert.rejects(processor.decode(binary()), /worker failed/);
    worker.onerror?.({ preventDefault() {} }); await failed;
    assert.equal(worker.terminated, true);
    const result = await processor.decode(binary());
    assert.equal(result.mesh.chunkX, -2); assert.equal(result.heights[0], 65);
  } finally { processor.dispose(); }
}));

test("worker-free fallback yields between coverage batches and keeps the same ordering", async () => withWorker(undefined, async () => {
  const processor = new MapMeshProcessor(), chunks: [number, number][] = [];
  for (let z = -60; z < 60; z++) for (let x = -60; x < 60; x++) chunks.push([x, z]);
  let ticks = 0; const timer = setInterval(() => ticks++, 0);
  try {
    processor.setChunks(chunks);
    const selected = await processor.select(view, 1280, 720);
    assert.deepEqual(selected, packSelectedChunks(visibleSavedChunks(view, 1280, 720, chunks)));
    assert.ok(ticks > 5, "Large selection must allow the event loop to make progress");
    await assert.rejects(processor.decode(new ArrayBuffer(1)), /Incomplete mesh header/);
  } finally { clearInterval(timer); processor.dispose(); }
}));

test("incremental mesh bounds prune phantom requests without cloning the manifest or losing unknown towers", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  const camera: View3D = { ...view, y: 0, zoom: 2, yaw: 0, pitch: 45 };
  const chunks: [number, number][] = [[0, 0], [0, 50], [0, 51]];
  const revision = "a".repeat(64);
  try {
    processor.setChunks(chunks); worker.flushAll();
    const wide = processor.select(camera, 1280, 645); worker.flushAll();
    assert.equal((await wide).length, 9);
    assert.equal(processor.updateHeights([[0, 50, -20, 21, revision]]), true);
    assert.equal(worker.requests.length, 1);
    assert.equal(worker.requests[0].kind, "heights", "A completed mesh should send bounds only, not the full manifest");
    const narrow = processor.select(camera, 1280, 645); worker.flushAll();
    assert.deepEqual(Array.from(await narrow).filter((_, index) => index % 3 !== 2), [0, 0, 0, 51], "Unmeasured tall terrain must remain reachable");
    assert.equal(processor.updateHeights([[0, 50, -20, 810, revision]]), true);
    const tower = processor.select(camera, 1280, 645); worker.flushAll();
    assert.equal((await tower).length, 9, "A newer taller mesh restores its on-screen top");
  } finally { processor.dispose(); }
}));

test("height changes reject stale selections, but identical bounds leave useful work intact", async () => withWorker(FakeWorker, async () => {
  const processor = new MapMeshProcessor(), worker = FakeWorker.latest;
  const camera: View3D = { ...view, y: 0, zoom: 2, yaw: 0, pitch: 45 }, revision = "a".repeat(64);
  try {
    processor.setChunks([[0, 0], [0, 50]]); worker.flushAll();
    const previous = processor.select(camera, 1280, 645), rejected = assert.rejects(previous, isAbort);
    assert.equal(processor.updateHeights([[0, 50, -20, 21, revision]]), true);
    const current = processor.select(camera, 1280, 645);
    worker.flushAll(); await rejected;
    assert.equal((await current).length, 3);
    const unchanged = processor.select(camera, 1280, 645);
    assert.equal(processor.updateHeights([[0, 50, -20, 21, "b".repeat(64)]]), false);
    assert.equal(worker.requests.filter(request => request.kind === "heights").length, 0);
    worker.flushAll(); assert.equal((await unchanged).length, 3);
    processor.setChunks([[0, 0], [0, 50]]);
    const reset = processor.select(camera, 1280, 645); worker.flushAll();
    assert.equal((await reset).length, 6, "A new world or authorization boundary may never inherit old narrowing");
  } finally { processor.dispose(); }
}));

test("incremental bounds validate the whole update before changing worker or fallback state", async () => {
  const revision = "a".repeat(64), camera: View3D = { ...view, y: 0, zoom: 2, yaw: 0, pitch: 45 };
  for (const workerClass of [FakeWorker, undefined]) await withWorker(workerClass, async () => {
    const processor = new MapMeshProcessor();
    try {
      processor.setChunks([[0, 0], [0, 50]]);
      if (workerClass) FakeWorker.latest.flushAll();
      assert.throws(() => processor.updateHeights([[0, 50, -20, 21, revision], [20, 20, 0, 1, revision]]), /Invalid chunk heights/);
      assert.throws(() => processor.updateHeights([[0, 50, 21, -20, revision]]), /Invalid chunk heights/);
      assert.throws(() => processor.updateHeights([[0, 50, NaN, 21, revision]]), /Invalid chunk heights/);
      assert.throws(() => processor.updateHeights([[0, 50, -20, 21, revision], [0, 50, -20, 21, revision]]), /Invalid chunk heights/);
      const unchanged = processor.select(camera, 1280, 645);
      if (workerClass) FakeWorker.latest.flushAll();
      assert.equal((await unchanged).length, 6);
      assert.equal(processor.updateHeights([[0, 50, -20, 21, revision]]), true);
      const narrow = processor.select(camera, 1280, 645);
      if (workerClass) FakeWorker.latest.flushAll();
      assert.equal((await narrow).length, 3);
    } finally { processor.dispose(); }
    assert.equal(processor.updateHeights([[0, 50, -20, 21, revision]]), false);
  });
});

test("worker rejects malformed or foreign incremental heights without partial mutation", () => {
  const core = new MeshProcessingCore(), camera: View3D = { ...view, y: 0, zoom: 2, yaw: 0, pitch: 45 };
  core.handle({ kind: "chunks", coordinates: new Int32Array([0, 0, 0, 50]) });
  for (const heights of [new Float32Array([0, 50, -20]), new Float32Array([0, 50, -20, 21, 5, 5, 0, 1]), new Float32Array([0, 50, NaN, 21])]) {
    assert.equal(core.handle({ kind: "heights", heights })?.kind, "error");
  }
  const wide = core.handle({ kind: "select", id: 1, view: camera, width: 1280, height: 645 });
  if (wide?.kind !== "select") assert.fail("Expected selection");
  assert.equal(wide.coordinates.length, 6);
  assert.equal(core.handle({ kind: "heights", heights: new Float32Array([0, 50, -20, 21]) }), null);
  const narrow = core.handle({ kind: "select", id: 2, view: camera, width: 1280, height: 645 });
  if (narrow?.kind !== "select") assert.fail("Expected selection");
  assert.equal(narrow.coordinates.length, 3);
});
