import test from "node:test";
import assert from "node:assert/strict";
import { ProgressiveMapFrame, type CapturedMapChunk } from "../../src/lib/native-map/progressive-frame.ts";
import type { View3D } from "../../src/lib/native-map/client-3d.ts";

const view: View3D = { x: 0, y: 0, z: 0, yaw: 0, pitch: 45, map: "isometric", zoom: -6 };
const chunk = (key: string, x: number, z: number, y = 0, count = 60): CapturedMapChunk => ({ key, x, z, minY: y, maxY: y,
  count, revision: `member-${key}`, pageRevision: `page-${key}` });
const targets = (chunks: readonly CapturedMapChunk[]) => new Map(chunks.map(value => [value.key, true]));

test("a complete frame ledger survives bounded geometry eviction when total geometry is much larger than the GPU budget", () => {
  const frame = new ProgressiveMapFrame(), chunks = Array.from({ length: 4096 }, (_, i) => chunk(String(i), i % 64, Math.floor(i / 64), 0, 120_000));
  const bytesPerChunk = 8 * 1024 ** 2, gpuBudget = 384 * 1024 ** 2, batchSize = 8, resident = new Map<string, CapturedMapChunk>();
  let peakBytes = 0, batches = 0;
  frame.targets(targets(chunks));
  for (let offset = 0; offset < chunks.length; offset += batchSize) {
    resident.clear();
    for (const value of chunks.slice(offset, offset + batchSize)) { resident.set(value.key, value); assert.equal(frame.accept(value), true); }
    peakBytes = Math.max(peakBytes, resident.size * bytesPerChunk); batches++;
    assert.ok(resident.size * bytesPerChunk <= gpuBudget);
    assert.ok([...resident.values()].reduce((sum, value) => sum + value.count * 2, 0) <= 12_000_000, "Opaque + shadow passes stay within the existing per-frame draw limit");
  }
  resident.clear();
  assert.equal(frame.total, 4096); assert.equal(frame.capturedCount, 4096);
  assert.equal(frame.captured("0"), true, "Captured pixel bookkeeping survives the geometry's eviction");
  assert.equal(frame.pageCaptured("page-0", ["0"]), true);
  assert.equal(frame.seal(view, true), true);
  let alphaBatches = 0;
  while (frame.phase === "transparent") {
    resident.clear(); for (const value of frame.nextTransparent(batchSize)) resident.set(value.key, value);
    const batch = frame.transparentBatch(value => resident.has(value.key), 12_000_000);
    assert.ok(batch.length > 0 && batch.length <= batchSize); frame.committedTransparent(batch); alphaBatches++;
    assert.ok(resident.size * bytesPerChunk <= gpuBudget);
  }
  assert.equal(frame.phase, "complete"); assert.equal(frame.transparentDone, chunks.length);
  assert.equal(batches, 512); assert.equal(alphaBatches, 512); assert.equal(peakBytes, 64 * 1024 ** 2);
  assert.equal(chunks.length * bytesPerChunk, 32 * 1024 ** 3);
});

test("transparent members preserve one global far-to-near order across arbitrary upload batches and nearest-XZ ties", () => {
  const frame = new ProgressiveMapFrame(), input = [chunk("a", 1, 2), chunk("c", 10, 0), chunk("b", 1, -2), chunk("d", 0, 0), chunk("e", 0, -1, 32)];
  frame.targets(targets(input)); for (const value of input) frame.accept(value);
  assert.equal(frame.seal(view, true), true);
  const expected = ["b", "d", "c", "e", "a"];
  assert.deepEqual(frame.nextTransparent().map(value => value.key), expected);
  const actual: string[] = [];
  while (frame.phase !== "complete") {
    const batch = frame.transparentBatch(() => true, 120);
    actual.push(...batch.map(value => value.key)); frame.committedTransparent(batch);
  }
  assert.deepEqual(actual, expected); assert.equal(frame.transparentDone, expected.length);
});

test("missing transparent prefixes cannot be overtaken and commit requires the exact pending prefix", () => {
  const frame = new ProgressiveMapFrame(), input = [chunk("far", 0, -2), chunk("middle", 0, 0), chunk("near", 0, 2)];
  frame.targets(targets(input)); input.forEach(value => frame.accept(value)); frame.seal(view, true);
  assert.deepEqual(frame.transparentBatch(value => value.key !== "far", 600), []);
  assert.equal(frame.transparentDone, 0);
  const ordered = frame.nextTransparent();
  assert.throws(() => frame.committedTransparent([ordered[1]]), /Out-of-order/);
  assert.throws(() => frame.committedTransparent([{ ...ordered[0] }]), /Out-of-order/);
  assert.equal(frame.transparentDone, 0);
  const prefix = frame.transparentBatch(value => value.key !== "middle", 600);
  assert.deepEqual(prefix.map(value => value.key), ["far"]); frame.committedTransparent(prefix);
  assert.deepEqual(frame.transparentBatch(value => value.key !== "middle", 600), []);
  const rest = frame.transparentBatch(() => true, 600); frame.committedTransparent(rest);
  assert.equal(frame.phase, "complete");
});

test("sealing waits for both full discovery and all required opaque members; zero-geometry members never require an alpha upload", () => {
  const frame = new ProgressiveMapFrame(), input = [chunk("draw", 0, 0), chunk("empty", 1, 0, 0, 0)];
  frame.targets(targets(input)); frame.accept(input[0]);
  assert.equal(frame.seal(view, true), false); frame.accept(input[1]);
  assert.equal(frame.seal(view, false), false); assert.equal(frame.phase, "opaque");
  assert.equal(frame.seal(view, true), true); assert.equal(frame.transparentTotal, 1);
  assert.deepEqual(frame.nextTransparent().map(value => value.key), ["draw"]);
});

test("later discovery re-enters opaque resolution and replays transparency globally while retaining earlier opaque captures", () => {
  for (const completed of [false, true]) {
    const frame = new ProgressiveMapFrame(), first = chunk("first", 0, 0), later = chunk("later", 0, -10);
    frame.targets(targets([first])); frame.accept(first); frame.seal(view, true);
    if (completed) frame.committedTransparent(frame.transparentBatch(() => true, 600));
    frame.targets(targets([first, later]));
    assert.equal(frame.phase, "opaque"); assert.equal(frame.transparentDone, 0); assert.equal(frame.transparentTotal, 0);
    assert.equal(frame.captured("first"), true); assert.equal(frame.capturedCount, 1); assert.equal(frame.seal(view, true), false);
    frame.accept(later); assert.equal(frame.seal(view, true), true);
    assert.deepEqual(frame.nextTransparent().map(value => value.key), ["later", "first"]);
  }
});

test("a camera/source reset clears opaque pages, discovery, transparency cursor and completion", () => {
  const frame = new ProgressiveMapFrame(), first = chunk("first", 0, 0);
  frame.targets(targets([first])); frame.accept(first); frame.seal(view, true);
  frame.committedTransparent(frame.transparentBatch(() => true, 60)); assert.equal(frame.phase, "complete");
  frame.reset();
  assert.equal(frame.phase, "opaque"); assert.equal(frame.total, 0); assert.equal(frame.capturedCount, 0);
  assert.equal(frame.opaque.size, 0); assert.equal(frame.pageCaptured(first.pageRevision, [first.key]), false);
  assert.equal(frame.captured(first.key), false); assert.equal(frame.transparentDone, 0); assert.equal(frame.transparentTotal, 0);
  assert.deepEqual(frame.nextTransparent(), []);
});

test("changed immutable members are rejected without altering the captured frame or its completion count", () => {
  const frame = new ProgressiveMapFrame(), first = chunk("first", 0, 0);
  frame.targets(targets([first])); assert.equal(frame.accept(first), true);
  for (const changed of [{ ...first, revision: "changed" }, { ...first, count: 66 }, { ...first, minY: -1 }, { ...first, maxY: 1 }, { ...first, x: 1 }, { ...first, z: 1 }]) {
    assert.equal(frame.accept(changed), false); assert.equal(frame.capturedCount, 1);
    assert.equal(frame.captured(first.key, first.revision), true); assert.equal(frame.captured(first.key, "changed"), false);
  }
  assert.equal(frame.accept({ ...first }), true); assert.equal(frame.capturedCount, 1);
  first.count = 600; first.minY = -100;
  assert.equal(frame.opaque.get(first.key)!.count, 60); assert.equal(frame.opaque.get(first.key)!.minY, 0);
  assert.equal(Object.isFrozen(frame.opaque.get(first.key)), true, "The retained immutable descriptor cannot alias a mutable upload object");
});
