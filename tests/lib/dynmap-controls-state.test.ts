import test from "node:test";
import assert from "node:assert/strict";
import { dynmapViewState } from "../../src/lib/dynmap-controls.ts";

const state = {
  __bc: "dynmap-state", world: "plotworld", title: "플롯", map: "flat",
  worlds: [{ name: "plotworld", title: "플롯" }], maps: [{ name: "flat", title: "평면" }],
  zoom: 3, minZoom: 0, maxZoom: 5, center: { x: 12, y: 64, z: -20 },
  playersAvailable: true, playersVisible: true, plotsAvailable: false, plotsVisible: false,
  marketCount: null, lighting: "server", lightingAvailable: false,
};

test("Dynmap toolbar accepts the complete supported view state", () => {
  assert.deepEqual(dynmapViewState(state), state);
});

test("Dynmap toolbar rejects malformed state and unavailable map/world choices", () => {
  for (const invalid of [null, {}, { ...state, __bc: "another-message" }, { ...state, world: "secret" },
    { ...state, map: "not-present" }, { ...state, maps: null }, { ...state, zoom: Infinity },
    { ...state, minZoom: 10 }, { ...state, center: { x: NaN, y: 64, z: 0 } },
    { ...state, center: { x: 0, y: 64, z: 30_000_001 } }, { ...state, playersAvailable: "true" },
    { ...state, marketCount: -1 }, { ...state, marketCount: 1.5 }, { ...state, lighting: "unknown" },
  ]) assert.equal(dynmapViewState(invalid), null);
});
