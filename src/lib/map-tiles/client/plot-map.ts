/**
 * Pure helpers for the build dashboard's plot map (src/components/dashboard/TilePlotMap.tsx), the tile
 * map that replaces the Dynmap frame there: where the camera goes for a selected plot, which presses are
 * taps, long presses or drags, and how a plot bought a moment ago is shown until the game server's plot
 * snapshot (/api/map/plots, cached for 10 s and polled every 15 s) has caught up with the purchase.
 */
import type { MapPlotOverlay } from "@/lib/map-explorer";
import { axesOf, groundUnder } from "./camera";
import { PLOT_SURFACE_Y, plotKey } from "./plots";
import type { MapView } from "./renderer";

type PlotArea = Pick<MapPlotOverlay, "minX" | "minZ" | "maxX" | "maxZ">;
type PlotStatus = MapPlotOverlay["status"];

/** Worlds with a plot layer (the public plot worlds); the dashboard's world list offers only these. */
export function isPlotMapWorld(world: string): boolean {
  return Object.prototype.hasOwnProperty.call(PLOT_SURFACE_Y, world);
}

/** World (x, z) of the plot's middle: the block edges run along minX..maxX and minZ..maxZ. */
export function plotCenter(plot: PlotArea): [number, number] {
  return [(plot.minX + plot.maxX) / 2, (plot.minZ + plot.maxZ) / 2];
}

/** A selected plot is never shown closer than this many CSS pixels per screen unit (a 48-block plot then spans about 380 px). */
export const FOCUS_MAX_CSS_SCALE = 4;

/**
 * Device pixels per screen unit at which the plot's outline fills `margin` of a `width` x `height` (device
 * pixel) canvas, at most `max`. In every standard rotation the outline is a diamond sizeX + sizeZ screen
 * units wide and half as tall (projection.ts), so the fit does not depend on the rotation; a free camera's
 * outline is never wider, and taller only when tilted toward straight down (camera.ts), so this stays close.
 */
export function plotFitScale(plot: PlotArea, width: number, height: number, max: number, margin = 0.8): number {
  const span = (plot.maxX - plot.minX) + (plot.maxZ - plot.minZ);
  if (!(span > 0) || !(width > 0) || !(height > 0)) return max;
  return Math.min(max, (width * margin) / span, (height * margin) / (span / 2));
}

/** World (x, z) at the centre of a drawn view, on the y = 64 plane the renderer keeps its camera centre on. */
export function viewCenter(view: Pick<MapView, "sx" | "sy" | "yaw" | "pitch">): [number, number] {
  return groundUnder(view.sx, view.sy, 64, axesOf(view.yaw, view.pitch));
}

/** Movement (CSS pixels) after which a press is a drag rather than a tap; fingers wobble more than a mouse. */
export const TAP_SLOP = { mouse: 5, touch: 12 } as const;
/** How long a finger or pen must stay down, without dragging, to open the plot menu (the touch right click). */
export const LONG_PRESS_MS = 500;

/**
 * One press on the map. `moved`: dragged past the slop, or a second pointer turned it into a pinch; such a
 * press picks nothing, even if it ends where it began. `long`: a long press or context menu has already
 * opened the menu, so the click that may follow is not a second pick.
 */
export type Press = { pointerId: number; x: number; y: number; slop: number; touch: boolean; moved: boolean; long: boolean };
type PointerLike = { pointerId: number; clientX: number; clientY: number; pointerType: string; isPrimary: boolean };

/** The press a pointerdown starts (primary pointer), or the current one turned into a pinch (another pointer). */
export function pressDown(current: Press | null, event: PointerLike): Press | null {
  if (event.isPrimary) {
    const touch = event.pointerType !== "mouse";
    return { pointerId: event.pointerId, x: event.clientX, y: event.clientY, slop: touch ? TAP_SLOP.touch : TAP_SLOP.mouse, touch, moved: false, long: false };
  }
  if (current) current.moved = true;
  return current;
}

/** Marks the press as a drag once its pointer is further than the slop from where it went down; returns whether it is one. */
export function pressMove(press: Press | null, event: Pick<PointerLike, "pointerId" | "clientX" | "clientY">): boolean {
  if (press && !press.moved && event.pointerId === press.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > press.slop) press.moved = true;
  return !!press?.moved;
}

/** Whether a click, context menu or long press at client (x, y) picks a plot: a press that neither dragged nor already picked. */
export function pressSelects(press: Press | null, x: number, y: number): press is Press {
  return !!press && !press.moved && !press.long && Math.hypot(x - press.x, y - press.y) <= press.slop;
}

/**
 * A plot bought on this page: shown as owned while the snapshot still shows the status it had when bought
 * (`from`), for at most `left` more snapshots. The status a snapshot shows is the game server's word; this
 * only bridges the seconds until it arrives, so a second purchase is not offered on a stale green plot.
 */
export type BoughtPlot = { from: PlotStatus; left: number };
/** Snapshots a bought plot is held for: the 10 s server cache plus a game-server lag fit in two, so this is ample (about 90 s). */
export const BOUGHT_SNAPSHOTS = 6;

export function markBought(bought: ReadonlyMap<string, BoughtPlot>, plot: Pick<MapPlotOverlay, "world" | "id">, from: PlotStatus): ReadonlyMap<string, BoughtPlot> {
  return new Map(bought).set(plotKey(plot), { from, left: BOUGHT_SNAPSHOTS });
}

/** `plots` with the bought ones still shown as before the purchase changed to owned; the same array when none is. */
export function withBoughtPlots(plots: readonly MapPlotOverlay[], bought: ReadonlyMap<string, BoughtPlot>): readonly MapPlotOverlay[] {
  if (!bought.size) return plots;
  let changed = false;
  const next = plots.map(plot => {
    const entry = bought.get(plotKey(plot));
    if (!entry || plot.status !== entry.from) return plot;
    changed = true;
    return { ...plot, status: "owned" as const };
  });
  return changed ? next : plots;
}

/**
 * The bought plots still held after a new snapshot: those it shows changed (it caught up) are dropped,
 * the others have one snapshot fewer left. Snapshots of another world count too, so nothing is held for long.
 */
export function afterSnapshot(bought: ReadonlyMap<string, BoughtPlot>, plots: readonly MapPlotOverlay[]): ReadonlyMap<string, BoughtPlot> {
  if (!bought.size) return bought;
  const shown = new Map(plots.map(plot => [plotKey(plot), plot.status]));
  const next = new Map<string, BoughtPlot>();
  for (const [key, entry] of bought) {
    const status = shown.get(key);
    if (entry.left > 1 && (status === undefined || status === entry.from)) next.set(key, { from: entry.from, left: entry.left - 1 });
  }
  return next;
}

/** Empty plots for sale in a snapshot: the dashboard's "구매할 플롯 찾기 N곳". */
export function marketCount(plots: readonly Pick<MapPlotOverlay, "status">[]): number {
  let count = 0;
  for (const plot of plots) if (plot.status === "empty") count++;
  return count;
}
