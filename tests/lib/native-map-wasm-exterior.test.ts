import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { exteriorCellsJS } from "../../src/lib/native-map/exterior-cells.ts";
import { EXTERIOR_CAPACITY, EXTERIOR_MEMORY_LIMIT, WasmExteriorCells } from "../../src/lib/native-map/wasm-exterior.ts";
import { MAP_EXTERIOR_WASM } from "../../src/lib/native-map/wasm-exterior-manifest.ts";
import { getServerExteriorCells } from "../../src/lib/native-map/wasm-exterior-server.ts";
import { meshBlockModels } from "../../src/lib/native-map/model-mesh.ts";
import { cubeModel } from "./native-map-model-fixture.ts";

const bytes = readFileSync(path.join(process.cwd(), "public", MAP_EXTERIOR_WASM.url));
const compiled = new WebAssembly.Module(Uint8Array.from(bytes));
const instance = () => new WebAssembly.Instance(compiled);
const index = (x: number, y: number, z: number) => y * 256 + z * 16 + x;

test("exterior artifact is hash-pinned, host-import-free and cannot grow beyond its fixed memory cap", () => {
  assert.equal(bytes.length, MAP_EXTERIOR_WASM.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), MAP_EXTERIOR_WASM.sha256);
  assert.deepEqual(WebAssembly.Module.imports(compiled), []);
  const kernel = instance(), memory = kernel.exports.memory as WebAssembly.Memory;
  assert.ok(memory.buffer.byteLength <= EXTERIOR_MEMORY_LIMIT);
  assert.throws(() => memory.grow((EXTERIOR_MEMORY_LIMIT - memory.buffer.byteLength) / 65536 + 1), RangeError);
  const run = kernel.exports.map_exterior_run as (height: number, floor: number) => number;
  assert.equal(run(4097, 0), 0); assert.equal(run(1, 2), 0); assert.equal(run(0, 0), 1);
});

test("Rust exterior reachability matches side/top/bottom boundaries, sealed caves and transparent passages", () => {
  const fast = new WasmExteriorCells(instance()), models = [{ occluding: true }, { occluding: false }];
  const solid = new Uint32Array(5 * 256).fill(1), cave = solid.slice(); cave[index(8, 2, 8)] = 0;
  const top = cave.slice(); top[index(8, 3, 8)] = top[index(8, 4, 8)] = 0;
  const side = cave.slice(); for (let x = 0; x < 8; x++) side[index(x, 2, 8)] = 0;
  const water = cave.slice(); for (let x = 0; x < 8; x++) water[index(x, 2, 8)] = 2;
  const below = cave.slice(); below[index(8, 0, 8)] = below[index(8, 1, 8)] = 0;
  const diagonal = cave.slice(); for (let x = 0; x < 8; x++) diagonal[index(x, 3, 8)] = 0;
  for (const voxels of [solid, cave, top, side, water, below, diagonal]) for (const floor of [false, true]) {
    assert.deepEqual(fast.compute(voxels, 5, models, floor), exteriorCellsJS(voxels, 5, models, floor));
  }
  assert.equal(fast.compute(cave, 5, models, false)![index(8, 2, 8)], 0);
  assert.equal(fast.compute(water, 5, models, true)![index(8, 2, 8)], 1);
  assert.equal(fast.compute(below, 5, models, true)![index(8, 2, 8)], 0);
  assert.equal(fast.compute(below, 5, models, false)![index(8, 2, 8)], 1);
});

test("random mixed volumes preserve every exterior bit, including unknown palette IDs", () => {
  const fast = new WasmExteriorCells(instance()), models = [{ occluding: true }, { occluding: false }, { occluding: true }];
  let seed = 0x5ca17;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  for (let sample = 0; sample < 128; sample++) {
    const height = 1 + sample % 17, voxels = new Uint32Array(height * 256);
    for (let i = 0; i < voxels.length; i++) voxels[i] = random() % 5;
    assert.deepEqual(fast.compute(voxels, height, models, !!(sample & 1)), exteriorCellsJS(voxels, height, models, !!(sample & 1)));
  }
});

test("per-call palette reflects edited model flags, sparse entries and extreme unknown IDs", () => {
  const fast = new WasmExteriorCells(instance()), models = new Array<{ occluding: boolean }>(6);
  models[0] = { occluding: true }; models[3] = { occluding: false };
  const voxels = new Uint32Array(3 * 256).fill(1);
  voxels[index(8, 1, 8)] = 0;
  for (const id of [0, 2, 4, 6, 7, 0xffffffff]) {
    voxels[index(0, 1, 8)] = id;
    for (const solid of [true, false, true]) {
      models[0].occluding = solid;
      assert.deepEqual(fast.compute(voxels, 3, models, true), exteriorCellsJS(voxels, 3, models, true));
    }
  }
  models[1] = { occluding: true }; voxels.fill(2);
  assert.deepEqual(fast.compute(voxels, 3, models, true), exteriorCellsJS(voxels, 3, models, true));
});

test("server loader shares one verified local artifact initialization and returns owned correct masks", async () => {
  const first = getServerExteriorCells(), second = getServerExteriorCells();
  assert.equal(first, second);
  const compute = await first; assert.ok(compute);
  const voxels = new Uint32Array(16 * 256), models = [{ occluding: true }];
  voxels.fill(1, 0, 8 * 256);
  const a = compute(voxels, 16, models, true), b = compute(voxels, 16, models, true);
  assert.deepEqual(a, exteriorCellsJS(voxels, 16, models, true));
  assert.deepEqual(b, a); assert.notEqual(a, b);
});

test("maximum legal volume and subsequent small volumes do not retain stale cells or mutate prior outputs", () => {
  const fast = new WasmExteriorCells(instance()), models = [{ occluding: true }];
  const voxels = new Uint32Array(EXTERIOR_CAPACITY); voxels[index(8, 4095, 8)] = 1;
  const result = fast.compute(voxels, 4096, models, true); assert.ok(result);
  assert.deepEqual(result, exteriorCellsJS(voxels, 4096, models, true));
  const copy = result.slice(), small = new Uint32Array(256).fill(1);
  assert.deepEqual(fast.compute(small, 1, models, false), new Uint8Array(256));
  assert.deepEqual(result, copy, "Later jobs cannot overwrite a previously returned owned mask");
  assert.deepEqual(fast.compute(new Uint32Array(256), 1, models, false), new Uint8Array(256).fill(1));
  assert.deepEqual(fast.compute(new Uint32Array(0), 0, [], false), new Uint8Array(0));
});

test("invalid shape requests fail without poisoning the working accelerator", () => {
  const fast = new WasmExteriorCells(instance()), models = [{ occluding: true }];
  for (const height of [-1, .5, NaN, Infinity, 4097]) assert.equal(fast.compute(new Uint32Array(0), height, models, false), null);
  assert.equal(fast.compute(new Uint32Array(1), 1, models, false), null);
  assert.equal(fast.compute(new Uint32Array(256), 1, models, 1 as unknown as boolean), null);
  assert.deepEqual(fast.compute(new Uint32Array(256), 1, models, false), new Uint8Array(256).fill(1));
});

function fakeInstance(overrides: Record<string, unknown> = {}) {
  return { exports: { memory: new WebAssembly.Memory({ initial: 96, maximum: 128 }),
    map_exterior_abi: () => 1, map_exterior_capacity: () => EXTERIOR_CAPACITY,
    map_exterior_input_ptr: () => 0, map_exterior_output_ptr: () => EXTERIOR_CAPACITY,
    map_exterior_run: () => 1, ...overrides } } as unknown as WebAssembly.Instance;
}

test("malformed ABI, overlapping buffers and oversized memory are rejected before computation", () => {
  for (const overrides of [
    { map_exterior_abi: () => 2 }, { map_exterior_capacity: () => 1 }, { map_exterior_run: undefined },
    { map_exterior_input_ptr: () => -1 }, { map_exterior_output_ptr: () => 64 },
    { map_exterior_output_ptr: () => EXTERIOR_MEMORY_LIMIT },
    { memory: new WebAssembly.Memory({ initial: 129 }) },
  ]) assert.throws(() => new WasmExteriorCells(fakeInstance(overrides)), /Invalid exterior kernel/);
});

test("a trapped kernel disables itself and leaves the exact JavaScript fallback available", () => {
  let calls = 0;
  const fast = new WasmExteriorCells(fakeInstance({ map_exterior_run: () => { calls++; throw new WebAssembly.RuntimeError("fixture trap"); } }));
  const voxels = new Uint32Array(256), models = [cubeModel()]; voxels[index(8, 0, 8)] = 1;
  const expected = meshBlockModels(voxels, 1, 64, models, undefined, { surfaceOnly: true });
  assert.deepEqual(meshBlockModels(voxels, 1, 64, models, undefined, { surfaceOnly: true, exteriorCells: fast.compute }), expected);
  assert.deepEqual(meshBlockModels(voxels, 1, 64, models, undefined, { surfaceOnly: true, exteriorCells: fast.compute }), expected);
  assert.equal(calls, 1);
});

test("whole meshes preserve caves, floor undersides, water, glass and partial block vertices with WASM", () => {
  const fast = new WasmExteriorCells(instance()), stone = cubeModel(), water = cubeModel([.1, .4, .9]), fence = cubeModel([.7, .4, .2]);
  water.occluding = false;
  for (const face of water.faces) for (let i = 1; i < face.positions.length; i += 3) face.positions[i] *= .875;
  fence.occluding = false;
  for (const face of fence.faces) {
    delete face.cullface;
    for (let i = 0; i < face.positions.length; i += 3) { face.positions[i] = .375 + face.positions[i] * .25; face.positions[i + 1] *= 1.5; face.positions[i + 2] = .375 + face.positions[i + 2] * .25; }
  }
  const models = [stone, water, fence], voxels = new Uint32Array(5 * 256).fill(1);
  voxels[index(8, 2, 8)] = 0;
  for (let x = 0; x < 8; x++) voxels[index(x, 2, 8)] = 2;
  voxels[index(5, 4, 5)] = 3;
  for (const floorY of [undefined, -64, 64]) {
    const options = { surfaceOnly: true, floorY };
    const expected = meshBlockModels(voxels, 5, -64, models, undefined, options);
    assert.deepEqual(meshBlockModels(voxels, 5, -64, models, undefined, { ...options, exteriorCells: fast.compute }), expected);
  }
});

test("optional accelerator errors and invalid result lengths fall back without changing mesh detail", () => {
  const voxels = new Uint32Array(256), models = [cubeModel()]; voxels[index(8, 0, 8)] = 1;
  const expected = meshBlockModels(voxels, 1, 0, models, undefined, { surfaceOnly: true });
  for (const exteriorCells of [() => null, () => new Uint8Array(1), () => { throw new Error("Unavailable fixture"); }]) {
    assert.deepEqual(meshBlockModels(voxels, 1, 0, models, undefined, { surfaceOnly: true, exteriorCells }), expected);
  }
  assert.deepEqual(meshBlockModels(voxels, 1, 0, models, undefined, { surfaceOnly: false, exteriorCells: () => { throw new Error("Must not execute"); } }),
    meshBlockModels(voxels, 1, 0, models));
});
