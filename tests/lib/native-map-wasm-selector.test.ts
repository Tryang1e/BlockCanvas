import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { visibleSavedChunks, type View3D, type ChunkHeightBounds } from "../../src/lib/native-map/client-3d.ts";
import { packSelectedChunks } from "../../src/lib/native-map/mesh-processing-core.ts";
import { WasmSavedChunkSelector, MEMORY_CAP_BYTES, MAX_COUNT } from "../../src/lib/native-map/wasm-selector.ts";
import { MAP_SELECTOR_WASM } from "../../src/lib/native-map/wasm-selector-manifest.ts";

const binary = readFileSync(path.join(process.cwd(), "public", MAP_SELECTOR_WASM.url));
const wasmModule = new WebAssembly.Module(binary);
const view: View3D = { x: 0, y: 64, z: 0, zoom: -4, yaw: 45, pitch: 45, map: "isometric" };
const create = () => { const instance = new WebAssembly.Instance(wasmModule); return { instance, selector: new WasmSavedChunkSelector(instance) }; };
function equivalent(selector: WasmSavedChunkSelector, chunks: readonly [number, number][], heights: ChunkHeightBounds | undefined, camera: View3D, width = 1400, height = 900) {
  const actual = selector.select(camera, width, height);
  const expected = packSelectedChunks(visibleSavedChunks(camera, width, height, chunks, heights));
  assert.equal(Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer)), true,
    `Selection bytes differ at ${JSON.stringify(camera)} (${actual.length / 3}/${expected.length / 3})`);
  return actual;
}

test("real content-addressed Rust module has no imports, exact ABI and a hard memory maximum", () => {
  assert.equal(binary.length, MAP_SELECTOR_WASM.bytes);
  assert.equal(createHash("sha256").update(binary).digest("hex"), MAP_SELECTOR_WASM.sha256);
  assert.deepEqual(WebAssembly.Module.imports(wasmModule), []);
  const { instance } = create(), memory = instance.exports.memory as WebAssembly.Memory;
  assert.ok(memory.buffer.byteLength <= MEMORY_CAP_BYTES);
  assert.throws(() => memory.grow((MEMORY_CAP_BYTES - memory.buffer.byteLength) / 65536 + 1), RangeError);
  assert.equal((instance.exports.map_selector_capacity as () => number)(), MAX_COUNT);
});

test("resident selection equals JS byte for byte across rotations, pitch, modes and negative coordinates", () => {
  const { selector } = create(), chunks: [number, number][] = [], heights = new Map<string, readonly [number, number]>();
  let seed = 72631;
  const random = () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
  for (let i = 0; i < 1800; i++) {
    const x = Math.floor(random() * 1200) - 600, z = Math.floor(random() * 1200) - 600;
    chunks.push([x, z]);
    if (i % 3) { const low = Math.floor(random() * 4000) - 2000; heights.set(`${x}:${z}`, [low, low + random() * 800]); }
  }
  selector.setChunks(chunks, heights);
  for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 90, 179.9, 270, 359.99]) for (const pitch of [30, 57.125, 90]) {
    equivalent(selector, chunks, heights, { ...view, x: -1535.5, z: 759.5, map, yaw, pitch, zoom: -5.75 });
    equivalent(selector, chunks, heights, { ...view, x: 32.125, y: -400, z: -17.75, map, yaw, pitch, zoom: 1.25 }, 390, 844);
  }
});

test("unknown heights, boundary inclusivity and stable distance ties preserve original manifest order", () => {
  const { selector } = create();
  const chunks: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0], [1, 0], [-625, 624], [624, -625]];
  selector.setChunks(chunks);
  equivalent(selector, chunks, undefined, { ...view, x: 8, z: 8, zoom: -10 });
  for (const x of [-10, 10, 0, 8, 8 + Number.EPSILON, 8 - Number.EPSILON]) {
    equivalent(selector, chunks, undefined, { ...view, x, z: 8, map: "surface", zoom: 0 }, 32, 32);
  }
  // Very large finite cameras are still accepted by the JS API; infinite distance ties remain stable.
  equivalent(selector, chunks, undefined, { ...view, x: 1e308, z: 1e308, zoom: -2000 });
});

test("height updates affect duplicate members atomically and a new manifest clears every old hint", () => {
  const { selector } = create(), chunks: [number, number][] = [[0, 0], [1, 1], [0, 0], [50, -20]];
  const heights = new Map<string, readonly [number, number]>([["0:0", [2000, 2050]], ["1:1", [-400, -390]]]);
  selector.setChunks(chunks, heights); equivalent(selector, chunks, heights, { ...view, zoom: 1 });
  const updates = new Map<string, readonly [number, number]>([["0:0", [-1, 0]]]);
  selector.updateHeights(updates); heights.set("0:0", [-1, 0]);
  equivalent(selector, chunks, heights, { ...view, zoom: 1 });
  assert.throws(() => selector.updateHeights(new Map([["0:0", [20, 21]], ["999:999", [0, 1]]])));
  equivalent(selector, chunks, heights, { ...view, zoom: 1 });
  selector.setChunks(chunks); equivalent(selector, chunks, undefined, { ...view, zoom: 1 });
  selector.setChunks([]); assert.equal(selector.select(view, 1400, 900).length, 0);
});

test("maximum admitted manifest and output copy are bounded and independent of future selections", () => {
  const { selector, instance } = create(), chunks: [number, number][] = [];
  for (let i = 0; i < MAX_COUNT; i++) chunks.push([i % 512 - 256, Math.floor(i / 512) - 128]);
  selector.setChunks(chunks);
  const first = equivalent(selector, chunks, undefined, { ...view, zoom: -8 });
  const snapshot = Buffer.from(first.buffer).toString("base64");
  const memory = (instance.exports.memory as WebAssembly.Memory).buffer;
  assert.notEqual(first.buffer, memory);
  assert.ok(first.byteLength <= MAX_COUNT * 24);
  equivalent(selector, chunks, undefined, { ...view, zoom: 2, x: -77, z: 23 });
  assert.equal(Buffer.from(first.buffer).toString("base64"), snapshot);
  const transferred = structuredClone(first, { transfer: [first.buffer] });
  assert.equal(first.byteLength, 0); assert.ok(transferred.byteLength > 0);
  equivalent(selector, chunks, undefined, { ...view, zoom: -8, yaw: 135 });
});

test("invalid inputs fail before changing authorized resident state; corrupted ABI inputs fail closed", () => {
  const { selector, instance } = create(), chunks: [number, number][] = [[0, 0], [1, 2]];
  selector.setChunks(chunks);
  for (const malformed of [[[1.1, 0]], [[1_875_001, 0]], [[NaN, 0]]] as [number, number][][]) assert.throws(() => selector.setChunks(malformed));
  assert.throws(() => selector.setChunks(Array.from({ length: MAX_COUNT + 1 }, () => [0, 0])));
  for (const pair of [[NaN, 1], [0, Infinity], [2, 1], [-4097, 0]] as const) assert.throws(() => selector.updateHeights(new Map([["0:0", pair]])));
  equivalent(selector, chunks, undefined, view);
  assert.throws(() => selector.select({ ...view, zoom: NaN }, 1400, 900));
  assert.throws(() => selector.select(view, 0, 900));
  const offset = (instance.exports.map_selector_ptr as (kind: number) => number)(0);
  new Int32Array((instance.exports.memory as WebAssembly.Memory).buffer, offset, 1)[0] = 1_875_001;
  assert.throws(() => selector.select(view, 1400, 900), /failed/);
});

test("externally changed WebAssembly memory is rejected instead of reading detached views", () => {
  const { selector, instance } = create(); selector.setChunks([[0, 0]]);
  (instance.exports.memory as WebAssembly.Memory).grow(0);
  assert.throws(() => selector.select(view, 100, 100), /memory changed/);
  assert.throws(() => selector.updateHeights(new Map()), /memory changed/);
});
