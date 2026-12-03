/**
 * Plot outlines over the tile map: the public plot worlds' sale and ownership markers, as the Dynmap
 * marker layer showed them (empty green, owned blue, for sale orange). The data is the native map's
 * plot snapshot (/api/map/plots, from the game server); this module only projects and draws it.
 *
 * A plot covers blocks minX..maxX-1 and minZ..maxZ-1, so its outline runs along the block edges
 * x = minX, x = maxX, z = minZ, z = maxZ. It is drawn on the plane of the plot floor's top faces; in the
 * 2:1 isometric view that rectangle is a diamond (projection.ts), at a free camera's angles a
 * parallelogram (camera.ts), drawn over buildings like a map marker.
 */
import type { MapPlotOverlay } from "@/lib/map-explorer";
import { axesOf } from "./camera";
import type { MapView } from "./renderer";

/**
 * Height of the plot floor's top faces, PlotSquared `plot.height` + 1 (MC_SER/Server/plugins/PlotSquared/
 * config/worlds.yml: plotworld 64, plot_300/plot_500/plot_1000 62). Worlds not listed have no plot layer.
 */
export const PLOT_SURFACE_Y: Readonly<Record<string, number>> = { plotworld: 65, plot_300: 63, plot_500: 63, plot_1000: 63 };

export const PLOT_COLORS: Readonly<Record<MapPlotOverlay["status"], string>> = { empty: "#22a552", owned: "#3b82f6", auction: "#f97316" };
const STATUSES = Object.keys(PLOT_COLORS) as MapPlotOverlay["status"][];
const FILL = Object.fromEntries(STATUSES.map(status => [status, `${PLOT_COLORS[status]}22`])) as Record<MapPlotOverlay["status"], string>;
const FILL_SELECTED = Object.fromEntries(STATUSES.map(status => [status, `${PLOT_COLORS[status]}44`])) as Record<MapPlotOverlay["status"], string>;

type PlotArea = Pick<MapPlotOverlay, "minX" | "minZ" | "maxX" | "maxZ">;
/** px = ax * x + bx * z + cx and py = ay * x + by * z + cy: world (x, z) on one horizontal plane -> canvas device pixel. */
type Projector = { ax: number; bx: number; cx: number; ay: number; by: number; cy: number };

/**
 * The renderer's draw transform (MapView) for the plane at height y, as one affine map: with x' = x c - z s
 * and z' = x s + z c (camera.ts), sx = x (c - s) - z (s + c) and x' + z' = x (c + s) + z (c - s).
 */
function projector(view: MapView, y: number): Projector {
  const { c, s, sp, k } = axesOf(view.yaw, view.pitch), scale = view.scale;
  return {
    ax: (c - s) * scale, bx: (-s - c) * scale, cx: -view.sx * scale + Math.floor(view.width / 2),
    ay: sp * (c + s) * scale, by: sp * (c - s) * scale, cy: (-y * k - view.sy) * scale + Math.floor(view.height / 2),
  };
}

/** Canvas device pixel showing world point (x, y, z) in `view`. */
export function toCanvas(view: MapView, x: number, y: number, z: number): [number, number] {
  const p = projector(view, y);
  return [p.ax * x + p.bx * z + p.cx, p.ay * x + p.by * z + p.cy];
}

/** The outline's four corners on the canvas as [x0, y0, ..., x3, y3]: (minX, minZ), (maxX, minZ), (maxX, maxZ), (minX, maxZ). */
export function plotCorners(view: MapView, plot: PlotArea, y: number): number[] {
  const { ax, bx, cx, ay, by, cy } = projector(view, y);
  return [
    ax * plot.minX + bx * plot.minZ + cx, ay * plot.minX + by * plot.minZ + cy, ax * plot.maxX + bx * plot.minZ + cx, ay * plot.maxX + by * plot.minZ + cy,
    ax * plot.maxX + bx * plot.maxZ + cx, ay * plot.maxX + by * plot.maxZ + cy, ax * plot.minX + bx * plot.maxZ + cx, ay * plot.minX + by * plot.maxZ + cy,
  ];
}

/** The plot holding world point (x, z): an edge at min is inside the plot, one at max is not. */
export function plotAt<T extends PlotArea>(plots: readonly T[], x: number, z: number): T | null {
  for (const plot of plots) if (x >= plot.minX && x < plot.maxX && z >= plot.minZ && z < plot.maxZ) return plot;
  return null;
}

export const plotKey = (plot: Pick<MapPlotOverlay, "world" | "id">) => `${plot.world}:${plot.id}`;

export function plotLabel(plot: Pick<MapPlotOverlay, "id" | "status">): string {
  return plot.status === "auction" ? `${plot.id} · 판매 중` : plot.status === "empty" ? `${plot.id} · 분양` : plot.id;
}

/**
 * Clears the overlay and draws the plots of `plots` that cross it, one path per status (a zoomed-out view
 * of thousands of plots stays a few context calls); `selected` goes last and thicker. Labels go on top, on
 * plots wide enough on screen to hold one. Lines and text scale with the view's dpr.
 */
export function drawPlots(context: CanvasRenderingContext2D, view: MapView, plots: readonly MapPlotOverlay[], y: number, selected: MapPlotOverlay | null) {
  const { width, height, dpr } = view, { ax, bx, cx, ay, by, cy } = projector(view, y);
  context.clearRect(0, 0, width, height);
  const labels: { plot: MapPlotOverlay; x: number; y: number; w: number }[] = [];
  /** Adds the plot's outline to the current path when it crosses the canvas, and notes a label where one fits. */
  const trace = (plot: MapPlotOverlay) => {
    const x0 = ax * plot.minX + bx * plot.minZ + cx, y0 = ay * plot.minX + by * plot.minZ + cy;
    const x1 = ax * plot.maxX + bx * plot.minZ + cx, y1 = ay * plot.maxX + by * plot.minZ + cy;
    const x2 = ax * plot.maxX + bx * plot.maxZ + cx, y2 = ay * plot.maxX + by * plot.maxZ + cy;
    const x3 = ax * plot.minX + bx * plot.maxZ + cx, y3 = ay * plot.minX + by * plot.maxZ + cy;
    const left = Math.min(x0, x1, x2, x3), right = Math.max(x0, x1, x2, x3), top = Math.min(y0, y1, y2, y3), bottom = Math.max(y0, y1, y2, y3);
    if (right < 0 || bottom < 0 || left > width || top > height) return false;
    context.moveTo(x0, y0); context.lineTo(x1, y1); context.lineTo(x2, y2); context.lineTo(x3, y3); context.closePath();
    const midX = (left + right) / 2, midY = (top + bottom) / 2;
    if (right - left >= 110 * dpr && bottom - top >= 40 * dpr && midX >= 0 && midY >= 0 && midX <= width && midY <= height) labels.push({ plot, x: midX, y: midY, w: right - left });
    return true;
  };
  for (const status of STATUSES) {
    context.beginPath();
    let traced = false;
    for (const plot of plots) if (plot.status === status && plot !== selected && trace(plot)) traced = true;
    if (!traced) continue;
    context.fillStyle = FILL[status]; context.fill();
    context.strokeStyle = PLOT_COLORS[status]; context.lineWidth = 1.5 * dpr; context.stroke();
  }
  if (selected) {
    context.beginPath();
    if (trace(selected)) {
      context.fillStyle = FILL_SELECTED[selected.status]; context.fill();
      context.strokeStyle = PLOT_COLORS[selected.status]; context.lineWidth = 3 * dpr; context.stroke();
    }
  }
  if (!labels.length) return;
  context.font = `600 ${11 * dpr}px sans-serif`;
  context.textBaseline = "middle";
  for (const label of labels) {
    const text = plotLabel(label.plot), textWidth = context.measureText(text).width;
    if (textWidth + 16 * dpr > label.w / 2) continue; // the diamond narrows away from its middle
    context.fillStyle = "rgba(250, 251, 247, 0.93)";
    context.fillRect(label.x - textWidth / 2 - 4 * dpr, label.y - 9 * dpr, textWidth + 8 * dpr, 17 * dpr);
    context.fillStyle = "#243320";
    context.fillText(text, label.x - textWidth / 2, label.y);
  }
}
