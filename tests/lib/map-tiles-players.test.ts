import test from "node:test";
import assert from "node:assert/strict";
import { axesOf, screenOf } from "../../src/lib/map-tiles/client/camera.ts";
import { drawPlayers, linkScale, parsePlayers, playerCentre, type MapPlayer } from "../../src/lib/map-tiles/client/players.ts";
import { toCanvas } from "../../src/lib/map-tiles/client/plots.ts";
import type { MapView } from "../../src/lib/map-tiles/client/renderer.ts";

/** The view the renderer draws centred on world (x, 64, z): its camera centre stays on the y = 64 plane. */
function viewOn(x: number, z: number, yaw: number, pitch: number, scale = 2, dpr = 1, width = 800, height = 600): MapView {
  const [sx, sy] = screenOf(x, 64, z, axesOf(yaw, pitch));
  return { sx, sy, scale, rotation: (Math.round(yaw / 90) % 4) as MapView["rotation"], yaw, pitch, width, height, dpr };
}
const player = (name: string, world: string, x: number, y: number, z: number, label = name): MapPlayer => ({ name, label, world, x, y, z });

test("parsePlayers keeps well-formed players and drops the rest; nobody while the server is quiet", () => {
  const body = {
    available: true,
    players: [
      { name: "Amy", label: "에이미", world: "plotworld", x: 1.5, y: 64, z: -2 },
      { name: "Bob", label: "  ", world: "plotworld", x: 0, y: 70, z: 0 },
      { name: "", label: "x", world: "plotworld", x: 0, y: 0, z: 0 },
      { name: "Far", world: "plotworld", x: 4e7, y: 0, z: 0 },
      { name: "NaN", world: "plotworld", x: Number.NaN, y: 0, z: 0 },
      "junk", null,
    ],
  };
  assert.deepEqual(parsePlayers(body), { available: true, players: [player("Amy", "plotworld", 1.5, 64, -2, "에이미"), player("Bob", "plotworld", 0, 70, 0)] });
  assert.deepEqual(parsePlayers({ available: false, players: body.players }), { available: false, players: [] });
  for (const bad of [null, "x", {}, { available: "yes", players: [] }, { available: true, players: {} }]) assert.equal(parsePlayers(bad), null);
});

test("playerCentre puts the player itself (not the ground under the camera) at the middle of the view, at any angle", () => {
  for (const [yaw, pitch] of [[0, 30], [90, 30], [180, 30], [270, 30], [37, 55], [200, 90]]) {
    const someone = { x: 123.4, y: 97, z: -456.7 };
    const [cx, cz] = playerCentre({ yaw, pitch }, someone);
    const view = viewOn(cx, cz, yaw, pitch);
    const [px, py] = toCanvas(view, someone.x, someone.y, someone.z);
    assert.ok(Math.abs(px - 400) < 1e-6 && Math.abs(py - 300) < 1e-6, `yaw ${yaw} pitch ${pitch}: (${px}, ${py})`);
  }
});

/** Records what drawPlayers does with a 2D context. */
function recorder() {
  const calls: { op: string; text?: string; style?: string; x?: number; y?: number }[] = [];
  let at: [number, number] = [0, 0];
  const context = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textBaseline: "",
    beginPath() {}, arc(x: number, y: number) { at = [x, y]; },
    fill() { calls.push({ op: "dot", style: context.fillStyle, x: at[0], y: at[1] }); }, stroke() {},
    fillRect() {}, measureText: (text: string) => ({ width: text.length * 6 }),
    fillText: (text: string) => calls.push({ op: "text", text }),
    clearRect: () => calls.push({ op: "clear" }),
  };
  return { context: context as unknown as CanvasRenderingContext2D, calls };
}

test("drawPlayers marks the players of the shown world on screen, the selected one last, and never clears the plots under them", () => {
  const view = viewOn(0, 0, 0, 30, 2);
  const players = [player("Amy", "plotworld", 0, 64, 0), player("Bob", "plotworld", 10, 64, 10, "밥"), player("Elsewhere", "plot_300", 0, 64, 0), player("Far", "plotworld", 90_000, 64, 0)];
  const { context, calls } = recorder();
  drawPlayers(context, view, players, "plotworld", "Amy");
  assert.ok(!calls.some(call => call.op === "clear"));
  assert.deepEqual(calls.filter(call => call.op === "text").map(call => call.text), ["밥", "Amy"], "only this world's players on screen; the selected one drawn last");
  const amy = calls.filter(call => call.op === "dot").at(-1)!;
  assert.deepEqual([amy.x, amy.y].map(v => Math.round(v * 1e6) / 1e6), [400, 300], "at the player's feet");
  const none = recorder();
  drawPlayers(none.context, view, players, "plot_1000", null);
  assert.deepEqual(none.calls, []);
});

test("a /map link's Dynmap zoom becomes a scale: zoom 3 frames a plot, within the map's zoom range", () => {
  assert.equal(linkScale(3, 1), 2);
  assert.equal(linkScale(3, 2), 4, "device pixels");
  assert.equal(linkScale(0, 1), 0.25);
  assert.equal(linkScale(99, 1), 16);
  assert.equal(linkScale(-99, 1), 1 / 32);
  assert.equal(linkScale(undefined, 1), undefined);
  assert.equal(linkScale(Number.NaN, 1), undefined);
});
