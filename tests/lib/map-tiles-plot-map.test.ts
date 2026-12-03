import test from "node:test";
import assert from "node:assert/strict";
import {
  BOUGHT_SNAPSHOTS, FOCUS_MAX_CSS_SCALE, LONG_PRESS_MS, TAP_SLOP, afterSnapshot, isPlotMapWorld, markBought, marketCount, plotCenter,
  plotFitScale, pressDown, pressMove, pressSelects, viewCenter, withBoughtPlots,
} from "../../src/lib/map-tiles/client/plot-map.ts";
import { plotCorners } from "../../src/lib/map-tiles/client/plots.ts";
import { V, rotateXZ, type Rotation } from "../../src/lib/map-tiles/client/projection.ts";
import type { MapView } from "../../src/lib/map-tiles/client/renderer.ts";
import type { MapPlotOverlay } from "../../src/lib/map-explorer.ts";

const ROTATIONS: Rotation[] = [0, 1, 2, 3];

/** The view TileMapRenderer.centerOn makes: world (x, 64, z) at the canvas centre. */
function viewOn(x: number, z: number, rotation: Rotation, scale: number, width = 800, height = 600): MapView {
  const [rx, rz] = rotateXZ(x, z, rotation);
  return { sx: rx - rz, sy: (rx + rz) / 2 - 64 * V, scale, rotation, yaw: rotation * 90, pitch: 30, width, height, dpr: 1 };
}

const plot = (id: string, status: MapPlotOverlay["status"], minX: number, minZ: number, size = 300, world = "plot_300"): MapPlotOverlay =>
  ({ id, world, status, owner: status === "owned" ? "builder" : "", price: status === "owned" ? 0 : 1000, minX, minZ, maxX: minX + size, maxZ: minZ + size });
const pointer = (pointerId: number, clientX: number, clientY: number, pointerType = "mouse", isPrimary = true) => ({ pointerId, clientX, clientY, pointerType, isPrimary });

test("the plot layer's worlds: only the public plot worlds, no inherited keys", () => {
  for (const world of ["plotworld", "plot_300", "plot_500", "plot_1000"]) assert.equal(isPlotMapWorld(world), true, world);
  for (const world of ["world", "plot_200", "w_abc", "__proto__", "constructor", "toString", ""]) assert.equal(isPlotMapWorld(world), false, world);
});

test("a selected plot is centred on its middle and fitted inside the canvas, in every rotation", () => {
  const target = plot("1;-2", "empty", 300, -600, 300);
  assert.deepEqual(plotCenter(target), [450, -450]);
  for (const [width, height] of [[800, 600], [1600, 500], [390, 700]]) {
    const scale = plotFitScale(target, width, height, 100);
    for (const rotation of ROTATIONS) {
      // The renderer centres y = 64; the outline lies on the plot floor (63 in plot_300), a pixel or two lower.
      const corners = plotCorners(viewOn(...plotCenter(target), rotation, scale, width, height), target, 64);
      const xs = corners.filter((_, i) => i % 2 === 0), ys = corners.filter((_, i) => i % 2 === 1);
      const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
      assert.ok(spanX <= width * 0.8 + 1e-6 && spanY <= height * 0.8 + 1e-6, `${width}x${height} rotation ${rotation}: ${spanX}x${spanY}`);
      // One side is filled to the margin: the fit is as close as it can be.
      assert.ok(Math.abs(spanX - width * 0.8) < 1e-6 || Math.abs(spanY - height * 0.8) < 1e-6, `${width}x${height} rotation ${rotation}: tight`);
      assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - Math.floor(width / 2)) < 1e-6, "centred across");
    }
  }
});

test("the fit never zooms closer than the cap, and copes with a canvas that has no size yet", () => {
  const small = plot("0;0", "owned", 0, 0, 42, "plotworld");
  assert.equal(plotFitScale(small, 1600, 1200, FOCUS_MAX_CSS_SCALE * 2), FOCUS_MAX_CSS_SCALE * 2);
  assert.ok(plotFitScale(plot("0;0", "empty", 0, 0, 1000, "plot_1000"), 1600, 1200, 8) < 1, "a 1000-block plot zooms out");
  assert.equal(plotFitScale(small, 0, 0, 7), 7);
  assert.equal(plotFitScale({ minX: 5, maxX: 5, minZ: 0, maxZ: 0 }, 800, 600, 7), 7);
});

test("viewCenter reads back the centre the renderer put the camera on, in every rotation", () => {
  for (const rotation of ROTATIONS) {
    const [x, z] = viewCenter(viewOn(1234.5, -987.25, rotation, 3));
    assert.ok(Math.abs(x - 1234.5) < 1e-9 && Math.abs(z + 987.25) < 1e-9, `rotation ${rotation}: (${x}, ${z})`);
  }
});

test("presses: a still click picks, a drag past the slop does not (even back where it began), touch gets more slop", () => {
  let press = pressDown(null, pointer(1, 100, 100));
  assert.equal(press?.slop, TAP_SLOP.mouse);
  assert.equal(pressMove(press, pointer(1, 104, 102)), false);
  assert.equal(pressSelects(press, 104, 102), true);
  assert.equal(pressMove(press, pointer(1, 106, 100)), true, "5px is the mouse slop");
  pressMove(press, pointer(1, 100, 100));
  assert.equal(pressSelects(press, 100, 100), false, "a drag that came back is still a drag");

  press = pressDown(press, pointer(7, 50, 50, "touch"));
  assert.equal(press?.slop, TAP_SLOP.touch);
  pressMove(press, pointer(7, 58, 50, "touch"));
  assert.equal(pressSelects(press, 58, 50), true, "an 8px finger wobble is still a tap");
  assert.equal(pressSelects(press, 70, 50), false, "but not a click 20px away");
  pressMove(press, pointer(8, 400, 400, "touch", false));
  assert.equal(press?.moved, false, "another pointer's moves are not this press's");
});

test("presses: a second finger makes a pinch, and a press a long press already used picks nothing more", () => {
  const pinch = pressDown(pressDown(null, pointer(1, 10, 10, "touch")), pointer(2, 200, 10, "touch", false));
  assert.equal(pressSelects(pinch, 10, 10), false);
  assert.equal(pressDown(null, pointer(2, 0, 0, "touch", false)), null, "no press starts from a secondary pointer");
  const long = pressDown(null, pointer(1, 10, 10, "pen"))!;
  assert.equal(long.touch, true, "a pen long-presses like a finger");
  long.long = true;
  assert.equal(pressSelects(long, 10, 10), false);
  assert.equal(pressSelects(null, 10, 10), false);
  assert.ok(LONG_PRESS_MS >= 400 && LONG_PRESS_MS <= 800, "a long press is a deliberate hold, shorter than the OS menus");
});

test("a bought plot shows as owned until the snapshot catches up, and never again after that", () => {
  const empty = plot("1;0", "empty", 300, 0), sale = plot("2;0", "auction", 600, 0), other = plot("0;0", "owned", 0, 0);
  let snapshot: MapPlotOverlay[] = [other, empty, sale];
  assert.equal(withBoughtPlots(snapshot, new Map()), snapshot, "nothing bought: the same array");
  let bought = markBought(new Map(), empty, "empty");
  const shown = withBoughtPlots(snapshot, bought);
  assert.deepEqual(shown.map(entry => entry.status), ["owned", "owned", "auction"]);
  assert.equal(marketCount(shown), 0);
  assert.equal(shown[2], sale, "other plots are the snapshot's own objects");

  // The next snapshot is still stale (the 10 s server cache): held, one snapshot fewer.
  snapshot = [other, { ...empty }, sale];
  bought = afterSnapshot(bought, snapshot);
  assert.deepEqual(bought.get("plot_300:1;0"), { from: "empty", left: BOUGHT_SNAPSHOTS - 1 });
  assert.equal(withBoughtPlots(snapshot, bought)[1].status, "owned");
  // Another world's snapshot does not have the plot: held, but counted.
  bought = afterSnapshot(bought, []);
  assert.equal(bought.get("plot_300:1;0")?.left, BOUGHT_SNAPSHOTS - 2);
  // The game server caught up: dropped.
  snapshot = [other, { ...empty, status: "owned", owner: "me" }, sale];
  bought = afterSnapshot(bought, snapshot);
  assert.equal(bought.size, 0);
  // Deleted later, the plot is for sale again and shows so.
  snapshot = [other, { ...empty }, sale];
  bought = afterSnapshot(bought, snapshot);
  assert.equal(withBoughtPlots(snapshot, bought)[1].status, "empty");
  assert.equal(marketCount(withBoughtPlots(snapshot, bought)), 1);
});

test("a bought plot the snapshot never shows changed is let go after a few snapshots", () => {
  const sale = plot("2;0", "auction", 600, 0);
  let bought = markBought(new Map(), sale, "auction");
  for (let i = 1; i < BOUGHT_SNAPSHOTS; i++) {
    bought = afterSnapshot(bought, [sale]);
    assert.equal(withBoughtPlots([sale], bought)[0].status, "owned", `snapshot ${i}`);
  }
  bought = afterSnapshot(bought, [sale]);
  assert.equal(bought.size, 0);
  assert.equal(withBoughtPlots([sale], bought)[0].status, "auction");
  // Bought from one status, the plot showing another (someone else's change) is not overridden.
  assert.equal(withBoughtPlots([plot("2;0", "owned", 600, 0)], markBought(new Map(), sale, "auction"))[0].owner, "builder");
});
