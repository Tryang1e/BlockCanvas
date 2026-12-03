import test from "node:test";
import assert from "node:assert/strict";
import { MeshProcessingCore, packSelectedChunks, type SavedChunkSelector } from "../../src/lib/native-map/mesh-processing-core.ts";
import { visibleSavedChunks, type View3D } from "../../src/lib/native-map/client-3d.ts";

const view: View3D = { x: 0, y: 64, z: 0, zoom: -3, yaw: 45, pitch: 55, map: "isometric" };
class Selector implements SavedChunkSelector {
  chunks: [number, number][] = [];
  heights = new Map<string, readonly [number, number]>();
  failed: "set" | "update" | "select" | null = null;
  calls = 0;
  setChunks(chunks: readonly [number, number][], heights: ReadonlyMap<string, readonly [number, number]> = new Map()) {
    if (this.failed === "set") throw new Error("Unavailable");
    this.chunks = chunks.map(([x, z]) => [x, z]); this.heights = new Map(heights);
  }
  updateHeights(heights: ReadonlyMap<string, readonly [number, number]>) {
    if (this.failed === "update") throw new Error("Unavailable");
    for (const [key, value] of heights) this.heights.set(key, value);
  }
  select(camera: View3D, width: number, height: number) {
    this.calls++;
    if (this.failed === "select") throw new Error("Unavailable");
    return packSelectedChunks(visibleSavedChunks(camera, width, height, this.chunks, this.heights));
  }
}
const select = (core: MeshProcessingCore) => core.handle({ kind: "select", id: 1, view, width: 1280, height: 720 });

test("late WASM readiness uses the current manifest and latest authorized heights", () => {
  const core = new MeshProcessingCore(), selector = new Selector();
  core.handle({ kind: "chunks", coordinates: new Int32Array([1, 2, 3, 4]) });
  core.handle({ kind: "heights", heights: new Float32Array([1, 2, 65, 75]) });
  const before = select(core);
  assert.equal(core.setSelector(selector), true);
  assert.deepEqual(selector.chunks, [[1, 2], [3, 4]]);
  assert.deepEqual(selector.heights.get("1:2"), [65, 75]);
  const after = select(core);
  assert.equal(after?.kind, "select");
  if (before?.kind === "select" && after?.kind === "select") {
    assert.deepEqual(after.coordinates, before.coordinates);
    assert.equal(after.backend, "wasm"); assert.equal(after.inputCount, 2);
    assert.ok(after.elapsedMs! >= 0);
  }
});

test("a WASM trap retries the same selection in JS and disables the broken instance", () => {
  const core = new MeshProcessingCore(), selector = new Selector();
  core.handle({ kind: "chunks", coordinates: new Int32Array([1, 2]) });
  core.setSelector(selector); selector.failed = "select";
  const result = select(core);
  if (result?.kind !== "select") return assert.fail("Selection must survive accelerator failure");
  assert.equal(result.backend, "javascript");
  assert.deepEqual(result.coordinates, packSelectedChunks(visibleSavedChunks(view, 1280, 720, [[1, 2]])));
  select(core); assert.equal(selector.calls, 1, "Do not repeatedly invoke a broken module");
});

test("replacement world clears WASM height hints and rejected manifests cannot select old chunks", () => {
  const core = new MeshProcessingCore(), selector = new Selector();
  core.setSelector(selector);
  core.handle({ kind: "chunks", coordinates: new Int32Array([1, 2]), heights: new Float32Array([1, 2, 65, 75]) });
  core.handle({ kind: "chunks", coordinates: new Int32Array([3, 4]) });
  assert.deepEqual(selector.chunks, [[3, 4]]); assert.equal(selector.heights.size, 0);
  assert.equal(core.handle({ kind: "chunks", coordinates: new Int32Array([1]) })?.kind, "error");
  const result = select(core);
  if (result?.kind !== "select") return assert.fail("Empty replacement must remain selectable");
  assert.equal(result.backend, "javascript"); assert.equal(result.coordinates.length, 0);
});

test("height update failures preserve validated JS hints without recreating the worker", () => {
  const core = new MeshProcessingCore(), selector = new Selector();
  core.handle({ kind: "chunks", coordinates: new Int32Array([1, 2]) }); core.setSelector(selector);
  selector.failed = "update";
  assert.equal(core.handle({ kind: "heights", heights: new Float32Array([1, 2, 65, 75]) }), null);
  const result = select(core);
  if (result?.kind !== "select") return assert.fail("JS selection must remain available");
  assert.equal(result.backend, "javascript");
  assert.deepEqual(result.coordinates, packSelectedChunks(visibleSavedChunks(view, 1280, 720, [[1, 2]], new Map([["1:2", [65, 75]]]))));
});

test("failed WASM initialization never blocks existing JS selection", () => {
  const core = new MeshProcessingCore(), selector = new Selector(); selector.failed = "set";
  core.handle({ kind: "chunks", coordinates: new Int32Array([1, 2]) });
  assert.equal(core.setSelector(selector), false);
  const result = select(core);
  assert.equal(result?.kind, "select");
  if (result?.kind === "select") assert.equal(result.backend, "javascript");
});
