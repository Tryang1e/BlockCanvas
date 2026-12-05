import test from "node:test";
import assert from "node:assert/strict";
import { evictionOrder, evictionWeight } from "../../src/lib/map-tiles/client/memory.ts";

const MiB = 1024 * 1024;
/** Drop order of the renderer's evict(): first to drop first. */
const dropOrder = (textures: { name: string; age: number; bytes: number }[]) => [...textures].sort(evictionOrder).map(t => t.name);

test("a far view's small textures outlast close-up ones megabytes each, even when older", () => {
  // The measured case: a 1080p far view of ~0.1 MiB units, then a look around at band 8 (~5.6 MiB a tile).
  const units = Array.from({ length: 5 }, (_, i) => ({ name: `unit${i}`, age: 400, bytes: 0.1 * MiB }));
  const closeUps = Array.from({ length: 5 }, (_, i) => ({ name: `band8-${i}`, age: 20 + i, bytes: 5.6 * MiB }));
  const order = dropOrder([...units, ...closeUps]);
  assert.deepEqual(order.slice(0, 5).sort(), closeUps.map(t => t.name).sort(), "the close-up textures go first");
});

test("among textures of one size it is least recently seen first, and equally old ones go largest first", () => {
  assert.deepEqual(dropOrder([{ name: "seen 3 ago", age: 3, bytes: MiB }, { name: "seen 90 ago", age: 90, bytes: MiB }, { name: "seen 10 ago", age: 10, bytes: MiB }]),
    ["seen 90 ago", "seen 10 ago", "seen 3 ago"]);
  assert.deepEqual(dropOrder([{ name: "small", age: 0, bytes: 1 }, { name: "large", age: 0, bytes: 2 }]), ["large", "small"], "seen this frame: still ordered by size");
});

test("what is on screen now goes after everything else, however large", () => {
  // A visible tile's previous band (drawn until its new bake lands) against small textures seen a frame or two ago.
  assert.deepEqual(dropOrder([
    { name: "on screen, previous band", age: 0, bytes: 1.4 * MiB },
    { name: "off screen 1 ago", age: 1, bytes: 0.35 * MiB },
    { name: "off screen 2 ago", age: 2, bytes: 0.35 * MiB },
  ]), ["off screen 2 ago", "off screen 1 ago", "on screen, previous band"]);
  assert.equal(evictionWeight(0, 1.4 * MiB) > evictionWeight(2, 0.35 * MiB), true, "by weight alone it would have gone first");
});

test("a small texture is dropped once it is old enough to outweigh a recent large one", () => {
  assert.ok(evictionWeight(1000, 0.1 * MiB) > evictionWeight(10, 5.6 * MiB), "1000 frames unseen beats 10 frames for a texture 56 times as large");
  assert.equal(evictionWeight(-5, 100), 100, "a future frame counts as seen now");
  assert.equal(evictionWeight(5, -1), 0);
  assert.equal(evictionOrder({ age: -5, bytes: 9 }, { age: 1, bytes: 1 }) > 0, true, "a future frame is on screen now: last");
});
