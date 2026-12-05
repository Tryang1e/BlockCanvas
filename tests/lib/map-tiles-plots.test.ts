import test from "node:test";
import assert from "node:assert/strict";
import { PLOT_COLORS, drawPlots, plotAt, plotCorners, plotKey, plotLabel, toCanvas } from "../../src/lib/map-tiles/client/plots.ts";
import { V, groundAt, rotateXZ, unrotateXZ, type Rotation } from "../../src/lib/map-tiles/client/projection.ts";
import type { MapView } from "../../src/lib/map-tiles/client/renderer.ts";
import type { MapPlotOverlay } from "../../src/lib/map-explorer.ts";

const ROTATIONS: Rotation[] = [0, 1, 2, 3];

/** The view TileMapRenderer.centerOn makes: world (x, y, z) at the canvas centre. */
function viewOn(x: number, y: number, z: number, rotation: Rotation, scale = 2, dpr = 1, width = 800, height = 600): MapView {
  const [rx, rz] = rotateXZ(x, z, rotation);
  return { sx: rx - rz, sy: (rx + rz) / 2 - y * V, scale, rotation, yaw: rotation * 90, pitch: 30, width, height, dpr };
}

/** TileMapRenderer.worldAt without the DOM: canvas device pixel -> world (x, z) on the plane at y. */
function worldAt(view: MapView, px: number, py: number, y: number) {
  const [rx, rz] = groundAt(view.sx + (px - Math.floor(view.width / 2)) / view.scale, view.sy + (py - Math.floor(view.height / 2)) / view.scale, y);
  return unrotateXZ(rx, rz, view.rotation);
}

const plot = (id: string, status: MapPlotOverlay["status"], minX: number, minZ: number, size = 100): MapPlotOverlay =>
  ({ id, world: "plotworld", status, owner: status === "owned" ? "builder" : "", price: status === "owned" ? 0 : 1000, minX, minZ, maxX: minX + size, maxZ: minZ + size });

test("plot outlines land where the renderer draws the world, in every rotation", () => {
  for (const rotation of ROTATIONS) {
    const view = viewOn(150, 65, -40, rotation);
    assert.deepEqual(toCanvas(view, 150, 65, -40).map(v => Math.round(v * 1e6) / 1e6), [400, 300], `rotation ${rotation}: the view centre`);
    // A canvas point and back: the click on a corner hits that corner.
    for (const [x, z] of [[100, -90], [201, 7], [-3000, 4000]]) {
      const [px, py] = toCanvas(view, x, 65, z);
      const [wx, wz] = worldAt(view, px, py, 65);
      assert.ok(Math.abs(wx - x) < 1e-6 && Math.abs(wz - z) < 1e-6, `rotation ${rotation}: (${x}, ${z}) -> (${wx}, ${wz})`);
    }
    // Raising the plane moves the outline up the screen by y * V screen units.
    assert.ok(Math.abs(toCanvas(view, 150, 66, -40)[1] - (300 - V * view.scale)) < 1e-9);
  }
});

test("odd canvas sizes: the centre is the whole pixel the renderer draws it at (floor of half the size)", () => {
  const view = viewOn(10, 65, 20, 1, 3, 1, 801, 455);
  assert.deepEqual(toCanvas(view, 10, 65, 20).map(v => Math.round(v * 1e6) / 1e6), [400, 227]);
  const [wx, wz] = worldAt(view, 400, 227, 65);
  assert.ok(Math.abs(wx - 10) < 1e-9 && Math.abs(wz - 20) < 1e-9);
});

test("a plot rectangle becomes a 2:1 diamond: (minX, minZ) at the top in the unrotated view", () => {
  const view = viewOn(50, 65, 50, 0, 1);
  const [tx, ty, rx, ry, bx, by, lx, ly] = plotCorners(view, plot("0;0", "empty", 0, 0), 65);
  assert.ok(ty < ry && ty < ly && by > ry && by > ly, "top and bottom corners");
  assert.ok(rx > tx && lx < tx && Math.abs(tx - bx) < 1e-9, "left and right corners");
  assert.ok(Math.abs((rx - lx) - 2 * (by - ty)) < 1e-9, "twice as wide as tall");
  // The corners are the projected block edges, in every rotation.
  for (const rotation of ROTATIONS) {
    const rotated = viewOn(50, 65, 50, rotation, 2);
    const corners = plotCorners(rotated, plot("0;0", "empty", 0, 0), 65);
    const expected = [[0, 0], [100, 0], [100, 100], [0, 100]].flatMap(([x, z]) => toCanvas(rotated, x, 65, z));
    assert.ok(corners.every((v, i) => Math.abs(v - expected[i]) < 1e-9), `rotation ${rotation}`);
  }
});

test("plotAt: an edge at min is inside the plot, one at max belongs to the next", () => {
  const plots = [plot("0;0", "empty", 0, 0), plot("1;0", "owned", 107, 0)];
  assert.equal(plotAt(plots, 0, 0)?.id, "0;0");
  assert.equal(plotAt(plots, 99.9, 99.9)?.id, "0;0");
  assert.equal(plotAt(plots, 100, 50), null, "the road between them");
  assert.equal(plotAt(plots, 107, 50)?.id, "1;0");
  assert.equal(plotAt(plots, -0.1, 50), null);
  assert.equal(plotKey(plots[1]), "plotworld:1;0");
  assert.deepEqual(plots.map(plotLabel), ["0;0 · 분양", "1;0"]);
  assert.equal(plotLabel(plot("2;0", "auction", 0, 0)), "2;0 · 판매 중");
});

/** Records what drawPlots does with a 2D context. */
function recorder() {
  const calls: { op: string; style?: string; width?: number; text?: string; subpaths?: number }[] = [];
  let subpaths = 0;
  const context = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textBaseline: "",
    clearRect: () => calls.push({ op: "clear" }),
    beginPath() { subpaths = 0; }, moveTo() { subpaths++; }, lineTo() {}, closePath() {},
    fill() { calls.push({ op: "fill", style: context.fillStyle, subpaths }); },
    stroke() { calls.push({ op: "stroke", style: context.strokeStyle, width: context.lineWidth, subpaths }); },
    fillRect() {},
    measureText: (text: string) => ({ width: text.length * 6 }),
    fillText: (text: string) => calls.push({ op: "text", text }),
  };
  return { context: context as unknown as CanvasRenderingContext2D, calls };
}

test("drawPlots draws the plots on screen in their status colours, the selected one last and thicker, labels when they fit", () => {
  const plots = [plot("0;0", "empty", 0, 0), plot("1;0", "owned", 107, 0), plot("2;0", "auction", 214, 0), plot("far", "empty", 90_000, 90_000)];
  const { context, calls } = recorder();
  drawPlots(context, viewOn(150, 65, 50, 0, 1, 2), plots, 65, plots[0]);
  assert.equal(calls[0].op, "clear");
  const strokes = calls.filter(call => call.op === "stroke");
  assert.deepEqual(strokes.map(call => call.style), [PLOT_COLORS.owned, PLOT_COLORS.auction, PLOT_COLORS.empty], "the far plot is skipped, the selected drawn last");
  assert.deepEqual(strokes.map(call => call.width), [3, 3, 6], "1.5 and 3 device pixels at dpr 2");
  assert.deepEqual(calls.filter(call => call.op === "text"), [], "too small on screen for a label at scale 1");

  const zoomed = recorder();
  drawPlots(zoomed.context, viewOn(50, 65, 50, 0, 8), plots, 65, null);
  assert.deepEqual(zoomed.calls.filter(call => call.op === "text").map(call => call.text), ["0;0 · 분양"], "only the plot in view, labelled");
  assert.equal(zoomed.calls.at(-1)?.op, "text", "labels go on top of every outline");
});

test("drawPlots draws each status as one path, however many plots are on screen", () => {
  const plots: MapPlotOverlay[] = [];
  for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) plots.push(plot(`${i};${j}`, (["empty", "owned", "auction"] as const)[(i + j) % 3], i * 107, j * 107));
  const { context, calls } = recorder();
  drawPlots(context, viewOn(1600, 65, 1600, 2, 0.05), plots, 65, null);
  const strokes = calls.filter(call => call.op === "stroke");
  assert.deepEqual(strokes.map(call => call.style), [PLOT_COLORS.empty, PLOT_COLORS.owned, PLOT_COLORS.auction]);
  assert.deepEqual(strokes.map(call => call.subpaths), [300, 300, 300], "all 900 plots on screen, in three paths");
  assert.equal(calls.filter(call => call.op === "fill").length, 3);
});
