import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import React, { act, type ComponentType } from "react";
import type { Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import * as plotsModule from "../../src/lib/map-tiles/client/plots.ts";
import * as plotMapModule from "../../src/lib/map-tiles/client/plot-map.ts";
import * as plotWorldsModule from "../../src/lib/plotWorlds.ts";
import * as savedViewsModule from "../../src/lib/map-tiles/client/saved-views.ts";
import * as shareModule from "../../src/lib/map-tiles/share.ts";
import { V, rotateXZ, type Rotation } from "../../src/lib/map-tiles/client/projection.ts";
import type { MapPlotOverlay } from "../../src/lib/map-explorer.ts";

const require = createRequire(import.meta.url);
type Status = MapPlotOverlay["status"];
type Purchase = (plotId: string, world: string) => Promise<{ success: boolean; error?: string }>;

/**
 * The WebGL renderer replaced by a recorder: client point (x, y) is world (x, z) = (x, y), so picks are easy to
 * aim, and view() is the view the real renderer would report for its camera centre.
 */
class FakeRenderer {
  static instances: FakeRenderer[] = [];
  readonly calls: unknown[][] = [];
  center: [number, number];
  scale = 2; rotation: Rotation = 0; destroyed = false; paused = false;
  constructor(readonly options: { world: { name: string; center: { x: number; z: number } }; headers?: Record<string, string>; onView: (view: unknown) => void; onStatus: (status: unknown) => void }) {
    FakeRenderer.instances.push(this);
    this.center = [options.world.center.x, options.world.center.z];
  }
  centerOn(x: number, z: number, scale?: number) { this.calls.push(["centerOn", x, z, scale]); this.center = [x, z]; if (scale !== undefined) this.scale = scale; }
  zoomBy(factor: number) { this.calls.push(["zoomBy", factor]); this.scale *= factor; }
  rotateBy(delta: number) { this.calls.push(["rotateBy", delta]); this.rotation = (((this.rotation + delta) % 4) + 4) % 4 as Rotation; }
  worldAt(clientX: number, clientY: number) { return [clientX, clientY]; }
  view() {
    const [rx, rz] = rotateXZ(this.center[0], this.center[1], this.rotation);
    return { sx: rx - rz, sy: (rx + rz) / 2 - 64 * V, scale: this.scale, rotation: this.rotation, yaw: this.rotation * 90, pitch: 30, width: 800, height: 600, dpr: 1 };
  }
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  destroy() { this.destroyed = true; }
}
/** How long a map whose tab was closed is kept, paused (tileMapShell's keep-alive). */
const KEEP_ALIVE_MS = 2 * 60_000;

/** The plot feed (/api/map/plots every 15 s) replaced by a store the test publishes snapshots to. */
const EMPTY: MapPlotOverlay[] = [];
let snapshots: Record<string, MapPlotOverlay[]> = {};
const listeners = new Set<() => void>();
const hookCalls: [string | undefined, boolean][] = [];
function publish(world: string, plots: MapPlotOverlay[]) { snapshots = { ...snapshots, [world]: plots }; for (const listener of listeners) listener(); }
function useNativeMapPlots(world: string | undefined, enabled: boolean) {
  const current = React.useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshots);
  hookCalls.push([world, enabled]);
  return { plots: enabled && world ? current[world] ?? EMPTY : EMPTY, error: "", loading: false, refresh: () => {} };
}

/** The menu replaced by a recorder of its props: what it was given and the callbacks it would call. */
let menuProps: Record<string, unknown> | null = null;
const menuSelections = new Set<unknown>();
function FakeMenu(props: Record<string, unknown>) {
  menuProps = props;
  menuSelections.add(props.selection);
  return React.createElement("div", { "data-testid": "plot-menu" });
}

/** The world list requests made (/api/map-tiles/worlds), with their init. */
const listFetches: [string, RequestInit | undefined][] = [];
const TILE_WORLDS = [
  { name: "plot_300", title: "plot_300", center: { x: 0, y: 64, z: 0 }, minY: -64, height: 384, bounds: null, tiles: 100 },
  { name: "plotworld", title: "plotworld", center: { x: 10, y: 64, z: 20 }, minY: -64, height: 384, bounds: null, tiles: 100 },
  { name: "w_private", title: "my world", center: { x: 0, y: 64, z: 0 }, minY: -64, height: 384, bounds: null, tiles: 5 },
];

// The modules a dashboard map imports, replaced: its renderer, plot feed and menu. Plot geometry and gesture rules are the real modules.
const MODULES: Record<string, unknown> = {
  "@/app/map/useNativeMapPlots": { useNativeMapPlots },
  "@/lib/map-tiles/client/plots": plotsModule,
  "@/lib/map-tiles/client/plot-map": plotMapModule,
  "@/lib/map-tiles/client/renderer": { TileMapRenderer: FakeRenderer },
  "@/lib/map-tiles/client/retry": { fetchWithRetry: async (url: string, init?: RequestInit) => { listFetches.push([url, init]); return { ok: true, json: async () => ({ worlds: TILE_WORLDS }) }; } },
  "@/lib/map-tiles/share": shareModule,
  "@/lib/map-tiles/client/saved-views": savedViewsModule,
  "@/lib/plotWorlds": plotWorldsModule,
  "./MapPlotContextMenu": { default: FakeMenu },
};

/** Loads a dashboard component (src/components/dashboard/<name>.tsx); its own modules there (./tileMapShell) load the same way. */
function loadComponent(name: string) {
  const loaded = new Map<string, Record<string, unknown>>();
  const load = (file: string): Record<string, unknown> => {
    const cached = loaded.get(file);
    if (cached) return cached;
    const source = readFileSync(new URL(`../../src/components/dashboard/${file}.tsx`, import.meta.url), "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const cjs = { exports: {} as Record<string, unknown> };
    loaded.set(file, cjs.exports);
    const localRequire = (specifier: string) => {
      if (specifier in MODULES) return MODULES[specifier];
      if (specifier.startsWith("./")) return load(specifier.slice(2));
      if (["react", "react/jsx-runtime", "lucide-react"].includes(specifier)) return require(specifier);
      throw new Error(`Unexpected dependency: ${specifier}`);
    };
    new Function("require", "module", "exports", output)(localRequire, cjs, cjs.exports);
    return cjs.exports;
  };
  return load(name).default as ComponentType<Record<string, unknown>>;
}

/**
 * Runs `body` against a JSDOM page with a React root. Canvases sit at (0, 0), 800 x 500 CSS px, and their 2D
 * context records strokes (width and colour) into the array `body` gets.
 */
async function withDom(body: (window: JSDOM["window"], root: Root, strokes: { width: number; color: string }[]) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost", pretendToBeVisual: true });
  const window = dom.window;
  const strokes: { width: number; color: string }[] = [];
  window.HTMLCanvasElement.prototype.getContext = function () {
    const context = { lineWidth: 1, strokeStyle: "", fillStyle: "", font: "", textBaseline: "",
      stroke() { strokes.push({ width: context.lineWidth, color: context.strokeStyle }); },
      clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, fillRect() {}, fillText() {}, measureText: () => ({ width: 10 }) };
    return context;
  } as never;
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 500, width: 800, height: 500, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const globals = {
    window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, navigator: window.navigator,
    requestAnimationFrame: window.requestAnimationFrame.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(window.document.getElementById("root")!);
  FakeRenderer.instances.length = 0;
  try {
    await body(window, root, strokes);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

const plot = (id: string, status: Status, minX: number, minZ: number, size = 300, world = "plot_300"): MapPlotOverlay =>
  ({ id, world, status, owner: status === "empty" ? "" : "someone", price: status === "owned" ? 0 : 500, minX, minZ, maxX: minX + size, maxZ: minZ + size });
// plot_300 in client coordinates (FakeRenderer.worldAt): 0;0 owned at 0..300, 1;0 for sale at 300..600, 2;0 auctioned at 600..900.
const PLOT_300 = [plot("0;0", "owned", 0, 0), plot("1;0", "empty", 300, 0), plot("2;0", "auction", 600, 0)];

test("tile plot map: deep link centring, picking by click / right click / long press / Enter, drags ignored, purchase flow", async () => {
  await withDom(async (window, root, strokes) => {
    const TilePlotMap = loadComponent("TilePlotMap");
    const purchases: string[][] = [];
    const markets: (number | null)[] = [];
    let claimResult = { success: true };
    const onClaim: Purchase = async (id, world) => { purchases.push(["claim", id, world]); return claimResult; };
    const onBuyAuction: Purchase = async (id, world) => { purchases.push(["auction", id, world]); return { success: true }; };
    const onMarketCount = (count: number | null) => { markets.push(count); };
    const base = { world: "plot_300", plotId: "1;0", x: 451, z: 149, focusKey: "plot_300:1;0:0:1", active: true, onClaim, onBuyAuction, onMarketCount, balance: 900, readOnly: false };
    const render = async (props: Record<string, unknown>) => { await act(async () => root.render(React.createElement(TilePlotMap, { ...base, ...props }))); await act(async () => {}); };
    const canvas = () => window.document.querySelector<HTMLCanvasElement>("canvas[tabindex]")!;
    const fire = async (event: Event) => { await act(async () => { canvas().dispatchEvent(event); }); return event; };
    const down = (x: number, y: number, pointerType = "mouse", pointerId = 1, isPrimary = true, button = 0) =>
      fire(new window.PointerEvent("pointerdown", { bubbles: true, clientX: x, clientY: y, pointerType, pointerId, isPrimary, button }));
    const move = (x: number, y: number, pointerType = "mouse", pointerId = 1) => fire(new window.PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y, pointerType, pointerId, isPrimary: true }));
    const up = (x: number, y: number, pointerType = "mouse", pointerId = 1) => fire(new window.PointerEvent("pointerup", { bubbles: true, clientX: x, clientY: y, pointerType, pointerId, isPrimary: true }));
    const click = (x: number, y: number) => fire(new window.MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    const contextMenu = (x: number, y: number) => fire(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
    const menuPlot = () => (menuProps && window.document.querySelector('[data-testid="plot-menu"]') ? (menuProps.selection as { plot: MapPlotOverlay }).plot : null);
    const dismiss = async () => { await act(async () => (menuProps!.onDismiss as () => void)()); };
    const renderer = () => FakeRenderer.instances.at(-1)!;

    // Deep link (?p=plot_300:1;0): the first renderer is for the plot's world and goes to the list's centre before any frame...
    await render({});
    assert.equal(FakeRenderer.instances.length, 1);
    assert.equal(renderer().options.world.name, "plot_300");
    assert.deepEqual(renderer().calls, [["centerOn", 451, 149, undefined]]);
    assert.ok(hookCalls.some(([world, enabled]) => world === "plot_300" && enabled), "the plot layer is on by default");
    assert.ok(!window.document.body.textContent!.includes("my world"), "private worlds are not offered on the plot map");
    // ...and, once the plot layer has the plot, to the plot's middle, fitted: 600 x 300 screen units in 800 x 500 px at 80%.
    await act(async () => publish("plot_300", PLOT_300));
    assert.deepEqual(renderer().calls.at(-1), ["centerOn", 450, 150, (800 * 0.8) / 600]);
    assert.equal(markets.at(-1), 1, "one empty plot for sale");
    const centred = renderer().calls.length;
    await act(async () => publish("plot_300", [...PLOT_300]));
    assert.equal(renderer().calls.length, centred, "a later snapshot does not pull the map back");

    // A frame draws the outlines; the selected plot is the thick one.
    await act(async () => renderer().options.onView(renderer().view()));
    const overlay = window.document.querySelector<HTMLCanvasElement>('canvas[aria-hidden="true"]')!;
    assert.equal(overlay.width, 800);
    assert.ok(strokes.some(stroke => stroke.width === 3 && stroke.color === plotsModule.PLOT_COLORS.empty), "the selected (empty) plot is outlined thick");

    // A still click opens the menu of the plot under it.
    await down(350, 100); await up(350, 100); await click(350, 100);
    assert.equal(menuPlot()?.id, "1;0");
    assert.equal(menuProps!.balance, 900);
    assert.deepEqual([(menuProps!.selection as { clientX: number }).clientX, (menuProps!.selection as { clientY: number }).clientY], [350, 100]);
    await dismiss();
    assert.equal(menuPlot(), null);
    // A drag picks nothing, even one that returns to where it began; empty ground closes the menu.
    await down(350, 100); await move(362, 100); await move(350, 100); await up(350, 100); await click(350, 100);
    assert.equal(menuPlot(), null, "drag");
    await down(650, 100); await up(650, 100); await click(650, 100);
    assert.equal(menuPlot()?.id, "2;0");
    await down(950, 100); await up(950, 100); await click(950, 100);
    assert.equal(menuPlot(), null, "no plot there");
    // A finger wobbles more than a mouse, and a second finger makes a pinch.
    await down(350, 100, "touch"); await move(358, 100, "touch"); await up(358, 100, "touch"); await click(358, 100);
    assert.equal(menuPlot()?.id, "1;0", "8px of finger wobble is a tap");
    await dismiss();
    await down(350, 100, "touch"); await down(500, 200, "touch", 2, false); await up(350, 100, "touch"); await click(350, 100);
    assert.equal(menuPlot(), null, "pinch");

    // A right click opens the menu instead of the browser's; a right-button drag does not.
    await down(100, 100, "mouse", 1, true, 2); await up(100, 100);
    assert.equal((await contextMenu(100, 100)).defaultPrevented, true);
    assert.equal(menuPlot()?.id, "0;0");
    await dismiss();
    await down(100, 100, "mouse", 1, true, 2); await move(130, 100); await up(130, 100);
    assert.equal((await contextMenu(130, 100)).defaultPrevented, true);
    assert.equal(menuPlot(), null, "right-button drag");

    // A finger held still opens the menu once: neither the browser's contextmenu nor the release click opens it again.
    menuSelections.clear();
    await down(400, 150, "touch");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, plotMapModule.LONG_PRESS_MS + 80)); });
    assert.equal(menuPlot()?.id, "1;0", "long press");
    assert.equal((await contextMenu(400, 150)).defaultPrevented, true);
    await up(400, 150, "touch"); await click(400, 150);
    assert.equal(menuSelections.size, 1, "opened once");
    await dismiss();
    // A finger that moves before the hold is up is a drag.
    await down(400, 150, "touch"); await move(430, 150, "touch");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, plotMapModule.LONG_PRESS_MS + 80)); });
    assert.equal(menuPlot(), null, "drag, not a long press");
    await up(430, 150, "touch");

    // Enter opens the menu of the plot in the middle of the view (client 400, 250 here).
    const enter = await fire(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
    assert.equal(enter.defaultPrevented, true);
    assert.equal(menuPlot()?.id, "1;0");
    assert.equal((await contextMenu(0, 0)).defaultPrevented, true);
    assert.equal(menuPlot()?.id, "1;0", "the contextmenu a menu key may also send does not re-pick");
    // Fullscreen shows only the map element, so the menu goes inside it there, and back to the page after.
    assert.equal(menuProps!.container, null);
    const holder = window.document.querySelector("[data-lenis-prevent]")!;
    const fullscreen = async (element: Element | null) => {
      Object.defineProperty(window.document, "fullscreenElement", { configurable: true, get: () => element });
      await act(async () => { window.document.dispatchEvent(new window.Event("fullscreenchange")); });
    };
    await fullscreen(holder);
    assert.equal(menuProps!.container, holder);
    await fullscreen(null);
    assert.equal(menuProps!.container, null);

    // Purchase: the menu's buy goes to the dashboard's handler with the plot's own id and world...
    claimResult = { success: false };
    await act(async () => { await (menuProps!.onClaim as Purchase)("1;0", "plot_300"); });
    assert.deepEqual(purchases.at(-1), ["claim", "1;0", "plot_300"]);
    assert.equal(markets.at(-1), 1, "a failed purchase changes nothing");
    claimResult = { success: true };
    await act(async () => { await (menuProps!.onClaim as Purchase)("1;0", "plot_300"); });
    // ...and a success shows the plot as owned at once, though the snapshot still shows it for sale.
    assert.equal(markets.at(-1), 0, "bought: no longer offered");
    await act(async () => publish("plot_300", [...PLOT_300]));
    assert.equal(markets.at(-1), 0, "held while the snapshot is stale");
    await act(async () => publish("plot_300", PLOT_300.map(entry => entry.id === "1;0" ? { ...entry, status: "owned" as const } : entry)));
    await act(async () => publish("plot_300", [...PLOT_300]));
    assert.equal(markets.at(-1), 1, "after the snapshot caught up, a plot for sale again shows as such");
    await act(async () => { await (menuProps!.onBuyAuction as Purchase)("2;0", "plot_300"); });
    assert.deepEqual(purchases.at(-1), ["auction", "2;0", "plot_300"]);

    // A new selection (another world) closes the menu, shows that world and centres its plot.
    await render({ world: "plotworld", plotId: "3;3", x: 70, z: 70, focusKey: "plotworld:3;3:0:2" });
    assert.equal(menuPlot(), null);
    const plotworld = renderer();
    assert.equal(plotworld.options.world.name, "plotworld");
    assert.equal(FakeRenderer.instances[0].destroyed, true, "the previous world's renderer is gone");
    assert.deepEqual(plotworld.calls, [["centerOn", 70, 70, undefined]]);
    await act(async () => publish("plotworld", [plot("3;3", "owned", 48, 48, 42, "plotworld")]));
    assert.deepEqual(plotworld.calls.at(-1), ["centerOn", 69, 69, 4], "a small plot is not zoomed closer than the cap");

    // A world picked by hand keeps its own view: rotated and moved, left, and come back to.
    await fire(new window.PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5, pointerType: "mouse", pointerId: 1, isPrimary: true }));
    const rotate = window.document.querySelector<HTMLButtonElement>('button[aria-label="오른쪽으로 회전 (E)"]')!;
    await act(async () => renderer().options.onStatus({ phase: "ready", visible: 1, baked: 1, rotation: 0, center: { x: 0, z: 0 } }));
    await act(async () => rotate.click());
    assert.deepEqual(plotworld.calls.at(-1), ["rotateBy", 1]);
    plotworld.center = [123, 456];
    const select = window.document.querySelector<HTMLSelectElement>('select[aria-label="플롯 지도 월드"]')!;
    assert.deepEqual([...select.options].map(option => option.value), ["plotworld", "plot_300"]);
    await act(async () => { select.value = "plot_300"; select.dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(plotworld.destroyed, true);
    assert.equal(renderer().options.world.name, "plot_300");
    await act(async () => { select.value = "plotworld"; select.dispatchEvent(new window.Event("change", { bubbles: true })); });
    const back = renderer().calls;
    assert.deepEqual(back[0], ["rotateBy", 1]);
    assert.equal(back[1][0], "centerOn");
    assert.ok(Math.abs((back[1][1] as number) - 123) < 1e-9 && Math.abs((back[1][2] as number) - 456) < 1e-9, "back where it was left");

    // Closing the tab pauses the map and drops the count; opening it again shows the map as it was left:
    // the selected plot does not pull it back.
    const kept = renderer();
    await render({ world: "plotworld", plotId: "3;3", x: 70, z: 70, focusKey: "plotworld:3;3:0:2", active: false });
    assert.deepEqual([kept.paused, kept.destroyed], [true, false]);
    assert.equal(markets.at(-1), null);
    const moves = kept.calls.length;
    await render({ world: "plotworld", plotId: "3;3", x: 70, z: 70, focusKey: "plotworld:3;3:0:2" });
    assert.equal(renderer(), kept, "the same map");
    assert.equal(kept.paused, false);
    assert.equal(kept.calls.length, moves, "not moved");
    // A world without tiles says so instead of drawing.
    const count = FakeRenderer.instances.length;
    await render({ world: "plot_1000", plotId: "0;0", x: 500, z: 500, focusKey: "plot_1000:0;0:0:3" });
    assert.equal(kept.destroyed, true);
    assert.equal(FakeRenderer.instances.length, count, "no renderer without tiles");
    assert.match(window.document.body.textContent!, /1000×1000 플롯 지도는 아직 준비되지 않았습니다/);
  });
});

test("tile world map: opens at the border centre, keeps its view across tab switches, stands aside without tiles", async () => {
  await withDom(async (window, root) => {
    const TileWorldMap = loadComponent("TileWorldMap");
    const fallback = React.createElement("div", { "data-testid": "dynmap" }, "Dynmap");
    const base = { world: "w_private", x: 120, z: -40, title: "월드 my", active: true, fallback };
    const render = async (props: Record<string, unknown> = {}) => { await act(async () => root.render(React.createElement(TileWorldMap, { ...base, ...props }))); await act(async () => {}); };
    const renderer = () => FakeRenderer.instances.at(-1)!;
    const button = (label: string) => window.document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

    // The world's own map, at the border centre the dashboard knows, from before the first frame.
    await render();
    assert.equal(FakeRenderer.instances.length, 1);
    assert.equal(renderer().options.world.name, "w_private");
    assert.deepEqual(renderer().calls, [["centerOn", 120, -40, undefined]]);
    assert.equal(window.document.querySelector('[data-testid="dynmap"]'), null);
    assert.equal(window.document.querySelector("select"), null, "one world: no world picker");
    assert.match(window.document.body.textContent!, /월드 my/);

    // No menus on this map: a right click keeps the browser's own.
    const canvas = window.document.querySelector<HTMLCanvasElement>("canvas[tabindex]")!;
    const menuEvent = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 100, button: 2 });
    await act(async () => { canvas.dispatchEvent(menuEvent); });
    assert.equal(menuEvent.defaultPrevented, false);

    // The move buttons wait for the map; the centre button goes back to the border centre.
    assert.equal(button("지도 확대").disabled, true);
    await act(async () => renderer().options.onStatus({ phase: "ready", visible: 1, baked: 1, rotation: 0, center: { x: 0, z: 0 } }));
    await act(async () => button("오른쪽으로 회전 (E)").click());
    await act(async () => button("지도 확대").click());
    renderer().center = [500, 600];
    await act(async () => button("월드 중심으로 이동").click());
    assert.deepEqual(renderer().calls.slice(1), [["rotateBy", 1], ["zoomBy", 1.5], ["centerOn", 120, -40, undefined]]);

    /** The view a new renderer was put at: its rotation, then its centre. */
    const restoredAt = (calls: unknown[][], x: number, z: number) => {
      assert.deepEqual(calls[0], ["rotateBy", 1]);
      assert.equal(calls[1][0], "centerOn");
      assert.ok(Math.abs((calls[1][1] as number) - x) < 1e-9 && Math.abs((calls[1][2] as number) - z) < 1e-9, `back at ${x}, ${z}: ${JSON.stringify(calls[1])}`);
      assert.equal(calls.length, 2, "not pulled to the border centre again");
    };

    // Closing the tab pauses the map (a hidden canvas has nothing to draw on); opening it again within two
    // minutes shows the same map at once. Closed for longer, it goes, and the next one opens where it was left.
    const first = renderer();
    first.center = [300, 310];
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await render({ active: false });
      assert.deepEqual([first.paused, first.destroyed], [true, false]);
      assert.match(window.document.body.textContent!, /지도 탭을 열면 지도를 표시합니다/);
      await act(async () => { mock.timers.tick(KEEP_ALIVE_MS - 1000); });
      await render({ active: true });
      assert.equal(FakeRenderer.instances.length, 1, "the same map");
      assert.equal(first.paused, false);
      assert.equal(button("지도 확대").disabled, false, "ready at once");
      await render({ active: false });
      await act(async () => { mock.timers.tick(KEEP_ALIVE_MS); });
      assert.equal(first.destroyed, true);
    } finally { mock.timers.reset(); }
    await render({ active: true });
    assert.equal(FakeRenderer.instances.length, 2);
    restoredAt(renderer().calls, 300, 310);

    // The reload button makes the map again.
    await act(async () => button("지도 새로고침").click());
    assert.equal(FakeRenderer.instances.length, 3);
    assert.equal(FakeRenderer.instances[1].destroyed, true);

    // Another world's detail shown in between (this map unmounted), or a later visit: back where it was left.
    renderer().center = [-70, 80];
    await act(async () => root.render(null));
    assert.equal(renderer().destroyed, true);
    await render();
    restoredAt(renderer().calls, -70, 80);
    renderer().center = [44, -55];
    await act(async () => { window.dispatchEvent(new window.Event("pagehide")); }); // the page is left (a reload, a closed tab)
    const stored = JSON.parse(window.localStorage.getItem(savedViewsModule.SAVED_VIEWS_KEY)!).views.w_private;
    assert.ok(Math.abs(stored.x - 44) < 1e-9 && Math.abs(stored.z + 55) < 1e-9, "saved as the page went");
    await act(async () => root.render(null));
    const NextVisit = loadComponent("TileWorldMap"); // a new page in the same browser
    await act(async () => root.render(React.createElement(NextVisit, base)));
    await act(async () => {});
    restoredAt(renderer().calls, 44, -55);

    // A world the tile list does not have (no tiles yet, or not readable) shows the fallback, or says so without one.
    await act(async () => root.render(null));
    const shown = FakeRenderer.instances.length;
    await render({ world: "w_none" });
    assert.ok(window.document.querySelector('[data-testid="dynmap"]'), "the Dynmap map stands in");
    assert.equal(FakeRenderer.instances.length, shown, "no renderer without tiles");
    await render({ world: "w_none", fallback: null });
    assert.match(window.document.body.textContent!, /이 월드의 지도는 아직 만들어지지 않았습니다/);
  });
});

test("tile plot map: a world picked by hand is shown again on the next visit, unless a plot is selected", async () => {
  await withDom(async (window, root) => {
    const base = { world: "plotworld", plotId: null, focusKey: "overview:0:0", active: true, onClaim: async () => ({ success: true }), onBuyAuction: async () => ({ success: true }) };
    const visit = async (props: Record<string, unknown> = {}) => {
      await act(async () => root.render(null));
      const TilePlotMap = loadComponent("TilePlotMap"); // a new page in the same browser
      await act(async () => root.render(React.createElement(TilePlotMap, { ...base, ...props })));
      await act(async () => {});
    };
    const shown = () => FakeRenderer.instances.at(-1)!.options.world.name;
    const select = () => window.document.querySelector<HTMLSelectElement>('select[aria-label="플롯 지도 월드"]')!;
    await visit();
    assert.equal(shown(), "plotworld");
    await act(async () => { select().value = "plot_300"; select().dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(shown(), "plot_300");
    await visit();
    assert.equal(shown(), "plot_300");
    assert.equal(select().value, "plot_300");
    await visit({ plotId: "0;0", x: 5, z: 5, focusKey: "plotworld:0;0:0:1" });
    assert.equal(shown(), "plotworld", "a selected plot shows its own world");
  });
});

test("tile world map on a share link: the world list and the map's requests carry the link's token", async () => {
  await withDom(async (window, root) => {
    const TileWorldMap = loadComponent("TileWorldMap");
    const token = "s".repeat(32);
    listFetches.length = 0;
    await act(async () => root.render(React.createElement(TileWorldMap, { world: "w_private", title: "my world", share: token })));
    await act(async () => {});
    assert.equal(listFetches.length, 1);
    assert.equal(new Headers(listFetches[0][1]?.headers).get(shareModule.MAP_SHARE_HEADER), token);
    const renderer = FakeRenderer.instances.at(-1)!;
    assert.deepEqual({ ...renderer.options.headers }, { [shareModule.MAP_SHARE_HEADER]: token });

    // The dashboard's own maps send none.
    await act(async () => root.render(null));
    listFetches.length = 0;
    const Dashboard = loadComponent("TileWorldMap");
    await act(async () => root.render(React.createElement(Dashboard, { world: "w_private", title: "my world" })));
    await act(async () => {});
    assert.equal(new Headers(listFetches[0][1]?.headers).get(shareModule.MAP_SHARE_HEADER), null);
    assert.equal(FakeRenderer.instances.at(-1)!.options.headers, undefined);
  });
});
