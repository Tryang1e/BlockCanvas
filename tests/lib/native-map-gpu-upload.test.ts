import test from "node:test";
import assert from "node:assert/strict";
import { GPU_UPLOAD_BYTES_PER_FRAME, MeshGPUUpload } from "../../src/lib/native-map/gpu-mesh-upload.ts";
import { meshGPUBytes, packQuadInstances, QUAD_INDEX_PATTERN } from "../../src/lib/native-map/quad-instances.ts";

function mesh(vertexCount = 20, indexCount = 60, stride: 9 | 16 = 16) {
  const buffer = new ArrayBuffer(64 + vertexCount * stride * 4 + indexCount * 4 + 32);
  const vertices = new Float32Array(buffer, 64, vertexCount * stride);
  for (let i = 0; i < vertices.length; i++) vertices[i] = (i % 251) / 17;
  const indices = new Uint32Array(buffer, 64 + vertices.byteLength, indexCount);
  for (let i = 0; i < indices.length; i++) indices[i] = i % vertexCount;
  return { vertices, indices, stride };
}

function harness(options: { failBufferAt?: number; errors?: number[]; throwOnUpload?: boolean; instanceAttributes?: number } = {}) {
  let nextId = 0, bufferCalls = 0, currentVao: object | null = null, arrayBuffer: object | null = null, errorChecks = 0;
  const elementBuffers = new Map<object | null, object | null>();
  const buffers = new Map<object, Uint8Array>();
  const deletes = new Map<object, number>();
  const uploads: { target: number; offset: number; length: number; source: ArrayBufferLike; byteOffset: number }[] = [];
  const allocations: { target: number; bytes: number }[] = [];
  const pointers: number[][] = [], integerPointers: number[][] = [], enabled: number[] = [], disabled: number[] = [], constants: number[][] = [], integerConstants: number[][] = [];
  const divisors: number[][] = [];
  const markDeleted = (resource: object) => { deletes.set(resource, (deletes.get(resource) ?? 0) + 1); };
  const gl = {
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88e4, FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401, UNSIGNED_INT: 0x1405, MAX_VERTEX_ATTRIBS: 0x8869,
    NO_ERROR: 0, OUT_OF_MEMORY: 0x505,
    createVertexArray() { return { vao: ++nextId }; },
    createBuffer() { bufferCalls++; return bufferCalls === options.failBufferAt ? null : { buffer: ++nextId }; },
    bindVertexArray(vao: object | null) { currentVao = vao; },
    bindBuffer(target: number, buffer: object | null) {
      if (target === gl.ARRAY_BUFFER) arrayBuffer = buffer;
      else elementBuffers.set(currentVao, buffer);
    },
    bufferData(target: number, size: number, usage: number) {
      assert.equal(typeof size, "number", "Allocation must not upload a full mesh synchronously");
      assert.equal(usage, gl.STATIC_DRAW);
      const buffer = target === gl.ARRAY_BUFFER ? arrayBuffer : elementBuffers.get(currentVao);
      assert.ok(buffer); buffers.set(buffer, new Uint8Array(size)); allocations.push({ target, bytes: size });
    },
    bufferSubData(target: number, offset: number, data: Uint8Array) {
      if (options.throwOnUpload) throw new Error("Upload failed");
      const buffer = target === gl.ARRAY_BUFFER ? arrayBuffer : elementBuffers.get(currentVao);
      assert.ok(buffer); assert.ok(buffers.has(buffer));
      uploads.push({ target, offset, length: data.byteLength, source: data.buffer, byteOffset: data.byteOffset });
      buffers.get(buffer)!.set(data, offset);
    },
    enableVertexAttribArray(attribute: number) { enabled.push(attribute); },
    disableVertexAttribArray(attribute: number) { disabled.push(attribute); },
    vertexAttribPointer(attribute: number, size: number, type: number, normalized: boolean, stride: number, offset: number) {
      assert.equal(type, gl.FLOAT); assert.equal(normalized, false); pointers.push([attribute, size, stride, offset]);
    },
    vertexAttrib4f(...values: number[]) { constants.push(values); },
    vertexAttribIPointer(...values: number[]) { integerPointers.push(values); },
    vertexAttribI4ui(...values: number[]) { integerConstants.push(values); },
    vertexAttribDivisor(...values: number[]) { divisors.push(values); },
    drawElementsInstanced() {},
    getParameter() { return options.instanceAttributes || 0; },
    getError() { const index = errorChecks++; return options.errors?.[index] ?? 0; },
    deleteVertexArray: markDeleted, deleteBuffer: markDeleted,
  };
  return { gl: gl as unknown as WebGL2RenderingContext, buffers, deletes, uploads, allocations, pointers, integerPointers, enabled, disabled, constants, integerConstants,
    divisors, checks: () => errorChecks, boundVao: () => currentVao };
}

test("large geometry uploads in bounded slices without changing any vertex or index bytes", () => {
  const h = harness(), input = mesh(35_000, 600_000), uploader = new MeshGPUUpload(h.gl, input);
  assert.equal(h.uploads.length, 0);
  assert.deepEqual(h.allocations.map(entry => entry.bytes), [input.vertices.byteLength, input.indices.byteLength]);
  let completed = false, steps = 0;
  while (!completed) {
    const before: number = h.uploads.length, remaining: number = uploader.remainingBytes;
    completed = uploader.step(GPU_UPLOAD_BYTES_PER_FRAME * 8); steps++;
    const transferred: number = h.uploads.slice(before).reduce((sum, entry) => sum + entry.length, 0);
    assert.ok(transferred <= GPU_UPLOAD_BYTES_PER_FRAME);
    assert.equal(uploader.remainingBytes, remaining - transferred);
    assert.equal(h.boundVao(), null);
  }
  assert.equal(steps, 3);
  const handles = uploader.commit();
  assert.equal(uploader.remainingBytes, 0, "Transferred buffers no longer own outstanding bytes");
  assert.deepEqual(h.buffers.get(handles.vertex), new Uint8Array(input.vertices.buffer, input.vertices.byteOffset, input.vertices.byteLength));
  assert.deepEqual(h.buffers.get(handles.index), new Uint8Array(input.indices.buffer, input.indices.byteOffset, input.indices.byteLength));
  assert.ok(h.uploads.every(upload => upload.source === input.vertices.buffer), "Uploads must be views over the original buffer");
  for (const target of [h.gl.ARRAY_BUFFER, h.gl.ELEMENT_ARRAY_BUFFER]) {
    let offset = 0;
    const sourceOffset = target === h.gl.ARRAY_BUFFER ? input.vertices.byteOffset : input.indices.byteOffset;
    for (const upload of h.uploads.filter(entry => entry.target === target)) {
      assert.equal(upload.offset, offset); assert.equal(upload.byteOffset, sourceOffset + offset); offset += upload.length;
    }
  }
  assert.equal(h.checks(), 2, "Only allocation and final upload should query GPU errors");
  uploader.dispose(); uploader.dispose(); assert.equal(h.deletes.size, 0, "Committed handles belong to the renderer");
  assert.throws(() => uploader.commit(), /already committed/);
});

test("a small caller budget covers vertices and indices together and preserves textured attributes", () => {
  const h = harness(), input = mesh(1, 3), uploader = new MeshGPUUpload(h.gl, input);
  assert.equal(uploader.step(70), false);
  assert.deepEqual(h.uploads.map(entry => entry.length), [64, 6]);
  assert.equal(uploader.step(70), true);
  assert.deepEqual(h.pointers, [[0, 3, 64, 0], [1, 3, 64, 12], [2, 3, 64, 24], [3, 2, 64, 36], [4, 4, 64, 44], [5, 1, 64, 60]]);
  assert.deepEqual(h.enabled, [0, 1, 2, 3, 4, 5]); assert.deepEqual(h.disabled, [6]);
  assert.deepEqual(h.integerConstants, [[6, 0, 0, 0, 0]]);
  const calls = h.uploads.length; assert.equal(uploader.step(), true); assert.equal(h.uploads.length, calls);
  uploader.dispose(); assert.deepEqual([...h.deletes.values()], [1, 1, 1]);
});

test("legacy stride retains its positions normals and colors while disabling textured attributes", () => {
  const h = harness(), input = mesh(4, 6, 9), uploader = new MeshGPUUpload(h.gl, input);
  assert.equal(uploader.step(), true);
  assert.deepEqual(h.pointers, [[0, 3, 36, 0], [1, 3, 36, 12], [2, 3, 36, 24]]);
  assert.deepEqual(h.disabled, [3, 4, 5, 6]); assert.deepEqual(h.constants, [[4, 0, 0, 1, 1]]);
  const handles = uploader.commit();
  assert.deepEqual(h.buffers.get(handles.vertex), new Uint8Array(input.vertices.buffer, input.vertices.byteOffset, input.vertices.byteLength));
  uploader.dispose(); assert.equal(h.deletes.size, 0);
});

test("cancelled or prematurely committed uploads delete all partial resources exactly once", () => {
  for (const commitEarly of [false, true]) {
    const h = harness(), uploader = new MeshGPUUpload(h.gl, mesh());
    assert.equal(uploader.step(1), false);
    if (commitEarly) assert.throws(() => uploader.commit(), /incomplete/); else uploader.dispose();
    uploader.dispose(); assert.deepEqual([...h.deletes.values()], [1, 1, 1]);
    assert.equal(uploader.remainingBytes, 0, "Cancellation releases sources without negative remaining bytes");
    assert.throws(() => uploader.step(), /disposed/); assert.throws(() => uploader.commit(), /disposed/);
  }
});

test("failed allocations and out-of-memory uploads clean up without publishing partial handles", () => {
  const allocation = harness({ failBufferAt: 2 });
  assert.throws(() => new MeshGPUUpload(allocation.gl, mesh()), { code: "ALLOCATION_FAILED" });
  assert.deepEqual([...allocation.deletes.values()], [1, 1]);
  const early = harness({ errors: [0x505] });
  assert.throws(() => new MeshGPUUpload(early.gl, mesh()), { code: "OUT_OF_MEMORY" });
  assert.deepEqual([...early.deletes.values()], [1, 1, 1]);
  const late = harness({ errors: [0, 0x505] }), uploader = new MeshGPUUpload(late.gl, mesh());
  assert.throws(() => uploader.step(), { code: "OUT_OF_MEMORY" });
  uploader.dispose(); assert.deepEqual([...late.deletes.values()], [1, 1, 1]);
});

test("driver exceptions and invalid budgets discard unfinished buffers", () => {
  const broken = harness({ throwOnUpload: true }), uploader = new MeshGPUUpload(broken.gl, mesh());
  assert.throws(() => uploader.step(), /Upload failed/);
  uploader.dispose(); assert.deepEqual([...broken.deletes.values()], [1, 1, 1]);
  for (const budget of [0, -1, NaN, Infinity]) {
    const h = harness(), invalid = new MeshGPUUpload(h.gl, mesh());
    assert.throws(() => invalid.step(budget), /Invalid GPU upload budget/);
    invalid.dispose(); assert.deepEqual([...h.deletes.values()], [1, 1, 1]);
  }
});

test("empty meshes complete without buffer copies and transfer ownership normally", () => {
  const h = harness(), uploader = new MeshGPUUpload(h.gl, mesh(0, 0));
  assert.equal(uploader.step(), true); assert.equal(h.uploads.length, 0);
  const handles = uploader.commit(); assert.equal(h.buffers.get(handles.vertex)?.byteLength, 0);
  uploader.dispose(); assert.equal(h.deletes.size, 0);
});

function sharedQuads(count: number) {
  const vertices = new Float32Array(count * 64), indices = new Uint32Array(count * 6), slots = new Uint8Array(count * 4);
  for (let q = 0; q < count; q++) {
    for (let v = 0; v < 4; v++) vertices.set([v % 2, q % 100, v > 1 ? 1 : 0, 0, 1, 0, .5, .75, 1, v % 2, v > 1 ? 1 : 0, 0, 0, 1, 1, .25], q * 64 + v * 16);
    slots.fill(q % 4, q * 4, q * 4 + 4);
    for (let i = 0; i < 6; i++) indices[q * 6 + i] = q * 4 + QUAD_INDEX_PATTERN[i];
  }
  const input = { vertices, indices, slots, stride: 16 as const };
  return { ...input, quads: packQuadInstances(input)! };
}

test("instances use exact packed attributes, one shared topology, a divisor-zero corner, and the same frame budget", () => {
  const h = harness({ instanceAttributes: 16 }), input = sharedQuads(20_000), uploader = new MeshGPUUpload(h.gl, input);
  const bytes = input.quads.data.byteLength + 28;
  assert.equal(meshGPUBytes(h.gl, input), bytes);
  assert.equal(uploader.remainingBytes, bytes);
  while (uploader.remainingBytes) {
    const start = h.uploads.length;
    uploader.step();
    assert.ok(h.uploads.slice(start).reduce((sum, upload) => sum + upload.length, 0) <= GPU_UPLOAD_BYTES_PER_FRAME);
  }
  const handles = uploader.commit();
  assert.equal(handles.instances?.count, 20_000);
  assert.equal(handles.instances?.buffer, handles.vertex);
  assert.deepEqual(h.buffers.get(handles.vertex), new Uint8Array(input.quads.data.buffer));
  assert.deepEqual(new Uint32Array(h.buffers.get(handles.index)!.buffer), new Uint32Array(QUAD_INDEX_PATTERN));
  assert.deepEqual(h.buffers.get(handles.slot!), new Uint8Array([0, 1, 2, 3]));
  assert.deepEqual(h.divisors.find(([attribute]) => attribute === 13), [13, 0]);
  assert.equal(h.divisors.filter(([, divisor]) => divisor === 1).length, 13);
  assert.equal(h.allocations.reduce((sum, allocation) => sum + allocation.bytes, 0), bytes);
});

test("low attribute limits use the untouched mesh, and cancelled instancing releases all four allocations once", () => {
  const input = sharedQuads(8), fallback = harness({ instanceAttributes: 13 });
  const legacy = new MeshGPUUpload(fallback.gl, input);
  assert.equal(meshGPUBytes(fallback.gl, input), input.vertices.byteLength + input.indices.byteLength + input.slots.byteLength);
  legacy.step(); assert.equal(legacy.commit().instances, undefined);
  const h = harness({ instanceAttributes: 16 }), upload = new MeshGPUUpload(h.gl, input);
  upload.step(1); upload.dispose(); upload.dispose();
  assert.deepEqual([...h.deletes.values()], [1, 1, 1, 1]);
  for (const failBufferAt of [1, 2, 3]) {
    const failed = harness({ instanceAttributes: 16, failBufferAt });
    assert.throws(() => new MeshGPUUpload(failed.gl, input), { code: "ALLOCATION_FAILED" });
    assert.ok([...failed.deletes.values()].every(count => count === 1));
  }
});

test("server-packed pages upload without expanded CPU arrays and legacy GPUs reconstruct exact bytes", () => {
  const original = sharedQuads(64), compact = { quads: original.quads, quadsOnly: true, vertices: new Float32Array(0), indices: new Uint32Array(0), slots: new Uint8Array(0), stride: 16 as const };
  for (const instanceAttributes of [16, 13]) {
    const h = harness({ instanceAttributes }), upload = new MeshGPUUpload(h.gl, compact);
    const expected = instanceAttributes === 16 ? original.quads.data.byteLength + 28 : original.vertices.byteLength + original.indices.byteLength + original.slots.byteLength;
    assert.equal(meshGPUBytes(h.gl, compact), expected); assert.equal(upload.remainingBytes, expected);
    while (upload.remainingBytes) upload.step(79);
    const handles = upload.commit();
    assert.equal(!!handles.instances, instanceAttributes === 16);
    assert.deepEqual(h.buffers.get(handles.vertex), instanceAttributes === 16 ? new Uint8Array(original.quads.data.buffer) : new Uint8Array(original.vertices.buffer));
    if (instanceAttributes === 13) { assert.deepEqual(h.buffers.get(handles.index), new Uint8Array(original.indices.buffer)); assert.deepEqual(h.buffers.get(handles.slot!), original.slots); }
  }
  assert.equal(compact.vertices.length + compact.indices.length + compact.slots.length, 0, "Fallback must not mutate retained compact data");
});

test("merged page vertices, indices and byte slots share one upload budget and retain every source byte", () => {
  const h = harness(), input = mesh(35_000, 600_000), slots = Uint8Array.from({ length: 35_000 }, (_, i) => i % 4);
  const uploader = new MeshGPUUpload(h.gl, { ...input, slots });
  const total = input.vertices.byteLength + input.indices.byteLength + slots.byteLength;
  assert.equal(uploader.remainingBytes, total);
  assert.deepEqual(h.integerPointers, [[6, 1, h.gl.UNSIGNED_BYTE, 0, 0]]);
  assert.deepEqual(h.enabled, [0, 1, 2, 3, 4, 5, 6]); assert.deepEqual(h.disabled, []);
  let transferred = 0;
  while (uploader.remainingBytes) {
    const start = h.uploads.length, remaining = uploader.remainingBytes;
    uploader.step();
    const bytes = h.uploads.slice(start).reduce((sum, copy) => sum + copy.length, 0);
    assert.ok(bytes <= GPU_UPLOAD_BYTES_PER_FRAME);
    assert.equal(uploader.remainingBytes, remaining - bytes); transferred += bytes;
  }
  assert.equal(transferred, total);
  const handles = uploader.commit();
  assert.ok(handles.slot);
  assert.deepEqual(h.buffers.get(handles.vertex), new Uint8Array(input.vertices.buffer, input.vertices.byteOffset, input.vertices.byteLength));
  assert.deepEqual(h.buffers.get(handles.index), new Uint8Array(input.indices.buffer, input.indices.byteOffset, input.indices.byteLength));
  assert.deepEqual(h.buffers.get(handles.slot), slots);
  uploader.dispose(); assert.equal(h.deletes.size, 0);
});

test("slots consume only the remainder after vertices and indices, including a partial slot tail", () => {
  const h = harness(), input = mesh(4, 6), slots = new Uint8Array([0, 1, 2, 3]);
  const uploader = new MeshGPUUpload(h.gl, { ...input, slots });
  assert.equal(uploader.step(input.vertices.byteLength + input.indices.byteLength + 2), false);
  assert.equal(uploader.remainingBytes, 2);
  assert.deepEqual(h.uploads.map(copy => copy.length), [256, 24, 2]);
  assert.equal(uploader.step(2), true);
  assert.equal(uploader.remainingBytes, 0);
  uploader.dispose(); assert.deepEqual([...h.deletes.values()], [1, 1, 1, 1]);
});

test("slot allocation failures, cancelled pages and completion errors release every handle exactly once", () => {
  const input = { ...mesh(4, 6), slots: new Uint8Array(4) };
  const failed = harness({ failBufferAt: 3 });
  assert.throws(() => new MeshGPUUpload(failed.gl, input), { code: "ALLOCATION_FAILED" });
  assert.deepEqual([...failed.deletes.values()], [1, 1, 1]);
  for (const errors of [undefined, [0, 0x505]]) {
    const h = harness({ errors }), uploader = new MeshGPUUpload(h.gl, input);
    if (errors) assert.throws(() => uploader.step(), { code: "OUT_OF_MEMORY" });
    else { uploader.step(1); uploader.dispose(); }
    uploader.dispose();
    assert.equal(uploader.remainingBytes, 0);
    assert.deepEqual([...h.deletes.values()], [1, 1, 1, 1]);
  }
  const h = harness();
  assert.throws(() => new MeshGPUUpload(h.gl, { ...mesh(4, 6), slots: new Uint8Array(3) }), /Invalid mesh slots/);
  assert.throws(() => new MeshGPUUpload(h.gl, { ...mesh(4, 6), slots: new Uint8Array([0, 1, 2, 4]) }), /Invalid mesh slots/);
  assert.equal(h.allocations.length, 0);
});
