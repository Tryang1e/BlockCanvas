import test from "node:test";
import assert from "node:assert/strict";
import { LoadedChunkRegistry, parseLoadedChunkSnapshot, MAX_LOADED_CHUNKS } from "../../src/lib/native-map/loaded-chunks.ts";

test("loaded snapshot validates limits and signed coordinates, deduplicating only identical chunks", () => {
  const input = { startedAt: 1000, sequence: 1, worlds: [{ name: "plotworld", chunks: [[-1, 2], [-1, 2], [3, -4]] }] };
  assert.deepEqual(parseLoadedChunkSnapshot(input)?.worlds[0].chunks, [[-1, 2], [3, -4]]);
  for (const chunks of [[[1.5, 2]], [[NaN, 0]], [[1_875_001, 0]], [[0, 1, 2]], Array(MAX_LOADED_CHUNKS + 1).fill([0, 0])]) {
    assert.equal(parseLoadedChunkSnapshot({ ...input, worlds: [{ name: "plotworld", chunks }] }), null);
  }
  for (const name of ["../secret", "", "__proto__/x"]) assert.equal(parseLoadedChunkSnapshot({ ...input, worlds: [{ name, chunks: [] }] }), null);
  assert.equal(parseLoadedChunkSnapshot({ ...input, worlds: [input.worlds[0], input.worlds[0]] }), null);
});

test("loaded chunks fail closed before feed, after expiry and after unload; no stale snapshot revives them", () => {
  let now = 1000;
  const registry = new LoadedChunkRegistry(() => now);
  const initial = { startedAt: 1000, sequence: 1, worlds: [{ name: "plotworld", chunks: [[-1, 2] as [number, number]] }] };
  assert.equal(registry.has("plotworld", -1, 2), false);
  assert.equal(registry.get("plotworld").available, false);
  assert.equal(registry.update(initial), true);
  assert.equal(registry.has("plotworld", -1, 2), true);
  assert.equal(registry.has("private", -1, 2), false);
  assert.equal(registry.update({ ...initial, sequence: 2, worlds: [] }), true);
  assert.equal(registry.has("plotworld", -1, 2), false);
  assert.equal(registry.update(initial), false);
  assert.equal(registry.update({ ...initial, startedAt: 999, sequence: 1000 }), false);
  assert.equal(registry.update({ ...initial, sequence: 3 }), true);
  now += 10_001;
  assert.equal(registry.has("plotworld", -1, 2), false);
  assert.deepEqual(registry.get("plotworld").chunks, []);
  assert.equal(registry.update({ ...initial, startedAt: 100_000 }), false);
  assert.equal(registry.update({ ...initial, startedAt: now, sequence: 0 }), true);
});
