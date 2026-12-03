import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const script = await readFile(new URL("../../public/dynmap-controls.js", import.meta.url), "utf8");
const origin = "https://tryangle.craftopia.work";

function emitter(target = {}) {
  const handlers = new Map();
  target.on = (events, listener) => events.split(" ").forEach(event => handlers.set(event, [...handlers.get(event) || [], listener]));
  target.off = (events, listener) => events.split(" ").forEach(event => handlers.set(event, (handlers.get(event) || []).filter(value => value !== listener)));
  target.emit = (event, value) => [...handlers.get(event) || []].forEach(listener => listener(value));
  target.addEventListener = target.on;
  target.removeEventListener = target.off;
  return target;
}

function makeDynmap() {
  const layers = new Set();
  let zoom = 3;
  const moves = [], selections = [], redraws = [];
  const dm = emitter({ worlds: {}, world: null, maptype: null, serverday: false });
  dm.map = emitter({
    getZoom: () => zoom, getMinZoom: () => 0, getMaxZoom: () => 5,
    setZoom(value) { zoom = value; this.emit("zoomend"); },
    getCenter: () => ({ lat: 7, lng: 11 }), hasLayer: layer => layers.has(layer),
    addLayer(layer) { layers.add(layer); this.emit("layeradd"); },
    removeLayer(layer) { layers.delete(layer); this.emit("layerremove"); },
  });
  for (const name of ["plotworld", "w_void"]) {
    const world = { name, title: name === "plotworld" ? "기본 플롯" : "VOID", maps: {}, center: { x: 0, y: 64, z: 0 } };
    for (const mapName of ["flat", "surface"]) world.maps[mapName] = {
      options: { name: mapName, title: mapName, world, minZoom: 0, maxZoom: 5, nightandday: mapName === "surface" },
      getTileInfo() { return { nightday: this.options.nightandday && dm.serverday ? "_day" : "", x: 1 }; },
      redraw() { redraws.push(this.options.name); },
    };
    world.defaultmap = world.maps.flat;
    dm.worlds[name] = world;
  }
  dm.world = dm.worlds.plotworld;
  dm.maptype = dm.world.defaultmap;
  dm.getProjection = () => ({ fromLatLngToLocation: (center, y) => ({ x: center.lng, y, z: center.lat }) });
  dm.selectWorld = world => { dm.world = world; dm.maptype = world.defaultmap; selections.push(world.name); dm.emit("worldchanged"); dm.emit("mapchanged"); };
  dm.selectMap = map => { dm.maptype = map; selections.push(map.options.name); dm.emit("mapchanged"); };
  dm.panToLocation = location => { moves.push(location); dm.selectWorld(location.world); };
  dm.playermarkergroup = {};
  layers.add(dm.playermarkergroup);
  return { dm, moves, selections, redraws, layers };
}

function harness({ initialized = true } = {}) {
  const model = makeDynmap();
  const messages = [];
  const parent = { postMessage: (state, target) => messages.push({ state: JSON.parse(JSON.stringify(state)), target }) };
  const window = emitter({ parent, location: { origin }, dynmap: initialized ? model.dm : null, dynmapmarkersets: {} });
  const document = emitter({ hidden: false });
  window.jQuery = value => value;
  let interval, cleared = false;
  runInNewContext(script, {
    window, document, setInterval(callback, delay) { assert.equal(delay, 1000); interval = callback; return 1; },
    clearInterval(value) { assert.equal(value, 1); cleared = true; },
  });
  return {
    ...model, window, document, messages,
    send(command, overrides = {}) { window.emit("message", { origin, source: parent, data: { __bc: "dynmap-control", ...command }, ...overrides }); },
    tick: () => interval(), state: () => messages.at(-1)?.state, cleared: () => cleared,
  };
}

test("controls require the exact parent and origin, then clamp zoom without reloading", () => {
  const h = harness();
  h.send({ action: "zoom", delta: 1 }, { origin: "https://evil.invalid" });
  h.send({ action: "zoom", delta: 1 }, { source: {} });
  h.send({ action: "zoom", delta: 8 });
  assert.equal(h.dm.map.getZoom(), 3);
  for (let i = 0; i < 10; i++) h.send({ action: "zoom", delta: 1 });
  assert.equal(h.dm.map.getZoom(), 5);
  for (let i = 0; i < 10; i++) h.send({ action: "zoom", delta: -1 });
  assert.equal(h.dm.map.getZoom(), 0);
  assert.ok(h.messages.every(message => message.target === origin));
  assert.equal(h.state().minZoom, 0);
  assert.equal(h.state().maxZoom, 5);
});

test("valid focus commands wait for initialization and reject absent worlds and invalid coordinates", () => {
  const h = harness({ initialized: false });
  h.send({ action: "goto", world: "w_void", x: 100, y: 70, z: -20 });
  h.send({ action: "zoom", delta: 1 });
  h.send({ action: "request-state" });
  assert.equal(h.messages.length, 0);
  h.window.dynmap = h.dm;
  h.tick();
  assert.equal(h.moves.length, 1);
  assert.equal(h.moves[0].world, h.dm.worlds.w_void);
  assert.equal(h.state().world, "w_void");
  assert.equal(h.dm.map.getZoom(), 4);
  for (const command of [
    { action: "world", world: "secret" }, { action: "world", world: "__proto__" },
    { action: "map", map: "constructor" }, { action: "map", map: "missing" },
    { action: "goto", world: "w_void", x: Infinity, z: 0 },
    { action: "goto", world: "w_void", x: 30000001, z: 0 },
    { action: "goto", world: "secret", x: 0, z: 0 },
  ]) h.send(command);
  assert.equal(h.moves.length, 1);
  assert.deepEqual(h.selections, ["w_void"]);
  h.send({ action: "map", map: "surface" });
  assert.equal(h.state().map, "surface");
  h.dm.world.center = { x: 120, y: 80, z: -40 };
  h.send({ action: "spawn" });
  assert.deepEqual({ x: h.moves[1].x, y: h.moves[1].y, z: h.moves[1].z }, { x: 120, y: 80, z: -40 });
});

test("player and existing plot layers toggle, late marker layers inherit the user's preference", () => {
  const h = harness();
  const plotLayer = {};
  h.window.dynmapmarkersets.market = { label: "구매·점유 플롯", layergroup: plotLayer, areas: { bcmkt_plotworld_0_0: { label: "플롯 0;0 · 구매 가능" }, bcown_plotworld_1_0: { label: "점유" } } };
  h.layers.add(plotLayer);
  h.tick();
  assert.equal(h.state().plotsAvailable, true);
  assert.equal(h.state().marketCount, 1);
  assert.equal(h.state().plotsVisible, true);
  h.send({ action: "players", visible: false });
  h.send({ action: "plots", visible: false });
  assert.equal(h.state().playersVisible, false);
  assert.equal(h.state().plotsVisible, false);
  assert.equal(h.layers.has(plotLayer), false);
  const lateLayer = {};
  h.window.dynmapmarkersets.blockcanvas = { label: "기타", layergroup: lateLayer, areas: {} };
  h.layers.add(lateLayer);
  h.tick();
  assert.equal(h.layers.has(lateLayer), false);
  h.send({ action: "plots", visible: true });
  assert.ok(h.layers.has(plotLayer) && h.layers.has(lateLayer));
  h.send({ action: "players", visible: true });
  assert.equal(h.layers.has(h.dm.playermarkergroup), true);
});

test("lighting overrides only supported tile suffixes and preserves live server time", () => {
  const h = harness();
  h.send({ action: "lighting", mode: "day" });
  assert.equal(h.state().lightingAvailable, false);
  assert.equal(h.state().lighting, "server");
  h.send({ action: "map", map: "surface" });
  h.send({ action: "lighting", mode: "day" });
  assert.equal(h.state().lightingAvailable, true);
  assert.equal(h.dm.maptype.getTileInfo({}).nightday, "_day");
  assert.equal(h.dm.serverday, false);
  h.dm.serverday = true;
  h.send({ action: "lighting", mode: "night" });
  assert.equal(h.dm.maptype.getTileInfo({}).nightday, "");
  assert.equal(h.dm.serverday, true);
  h.send({ action: "lighting", mode: "server" });
  assert.equal(h.dm.maptype.getTileInfo({}).nightday, "_day");
  assert.equal(h.redraws.length, 3);
});

test("state publication is change-only, paused while hidden, and detached on unload", () => {
  const h = harness();
  const original = h.dm.world.maps.surface.getTileInfo;
  const start = h.messages.length;
  h.tick(); h.tick();
  assert.equal(h.messages.length, start);
  h.send({ action: "request-state" });
  assert.equal(h.messages.length, start + 1);
  h.document.hidden = true;
  h.send({ action: "zoom", delta: 1 });
  h.tick();
  assert.equal(h.dm.map.getZoom(), 3);
  h.document.hidden = false;
  h.document.emit("visibilitychange");
  assert.equal(h.dm.map.getZoom(), 4);
  h.send({ action: "map", map: "surface" });
  assert.notEqual(h.dm.maptype.getTileInfo, original);
  h.window.emit("pagehide", { persisted: true });
  assert.equal(h.cleared(), false);
  h.window.emit("pagehide", { persisted: false });
  assert.equal(h.cleared(), true);
  assert.equal(h.dm.world.maps.surface.getTileInfo, original);
  h.send({ action: "zoom", delta: 1 });
  assert.equal(h.dm.map.getZoom(), 4);
});
