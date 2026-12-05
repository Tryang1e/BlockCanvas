import test from "node:test";
import assert from "node:assert/strict";
import { faceLightAt, readFaceLights } from "../../src/lib/map-tiles/client/face-light.ts";

const UP = 1, NORTH = 4, EAST = 32, ALL = 63;

test("the face-light list gives each listed record one light per open face, in face-mask bit order", () => {
  const masks = [UP, UP | EAST, ALL, UP | NORTH];
  // At offset 1: 2 entries, record 1 (gap 1 counted from -1) and record 3 (gap 1 after record 1); the last byte is not the list's.
  const bytes = Uint8Array.from([9, 2, 1, 0xf0, 0x70, 1, 0xf0, 0x30, 0xee]);
  const { lights, end } = readFaceLights(bytes, 1, masks.length, r => masks[r]);
  assert.equal(end, 8);
  assert.ok(lights);
  assert.deepEqual(Array.from(lights.records), [1, 3]);
  assert.equal(faceLightAt(lights, 0, masks[1], 0), 0xf0, "record 1, up");
  assert.equal(faceLightAt(lights, 0, masks[1], 5), 0x70, "record 1, east");
  assert.equal(faceLightAt(lights, 1, masks[3], 2), 0x30, "record 3, north");
  assert.equal(faceLightAt(lights, 1, masks[3], 5), -1, "a closed face has no light of its own");
  assert.deepEqual(readFaceLights(Uint8Array.from([0]), 0, 4, r => masks[r]), { lights: null, end: 1 }, "an empty list");
});

test("a damaged face-light list is refused", () => {
  const masks = [UP, UP | EAST];
  assert.throws(() => readFaceLights(Uint8Array.from([1, 5, 0xf0]), 0, masks.length, r => masks[r]), /record/, "a record the tile does not have");
  assert.throws(() => readFaceLights(Uint8Array.from([1, 1, 0xf0]), 0, masks.length, r => masks[r]), /Truncated/, "fewer lights than open faces");
  assert.throws(() => readFaceLights(Uint8Array.from([2, 1]), 0, masks.length, r => masks[r]), /Truncated/);
  assert.throws(() => readFaceLights(Uint8Array.from([1, 0, 0xf0]), 0, masks.length, () => 0), /no open face/, "a record without open faces");
});
