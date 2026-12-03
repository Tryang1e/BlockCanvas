import { sendToServer } from "@/lib/minecraft";
import type { MapPlotOverlay } from "@/lib/map-explorer";

const PLOT_WORLDS = new Set(["plotworld", "plot_300", "plot_500", "plot_1000"]);
const MAX_PAYLOAD_BYTES = 1024 * 1024;
const CACHE_MS = 10_000;
const MAX_SNAPSHOT_AGE_MS = 90_000;
const FUTURE_TOLERANCE_MS = 5_000;
const COORDINATE_LIMIT = 30_000_000;
const PLOT_ID = /^-?(?:0|[1-9]\d{0,9});-?(?:0|[1-9]\d{0,9})$/;
export type MapPlotSnapshot = { plots: MapPlotOverlay[]; updatedAt: number };
const cache = new Map<string, { snapshot: MapPlotSnapshot; expiresAt: number }>();
const inflight = new Map<string, Promise<MapPlotSnapshot>>();

export function isPublicPlotWorld(world: string): boolean { return PLOT_WORLDS.has(world); }

function invalid(): never { throw new Error("Plot map data is unavailable"); }
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function coordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= COORDINATE_LIMIT;
}
function isFresh(updatedAt: number, now = Date.now()): boolean {
  return now - updatedAt <= MAX_SNAPSHOT_AGE_MS && updatedAt - now <= FUTURE_TOLERANCE_MS;
}

/** Treat malformed or failed upstream snapshots as unavailable, never as vacant land. */
export function parseMapPlotSnapshot(raw: string, world: string): MapPlotSnapshot {
  if (!isPublicPlotWorld(world) || raw.length > MAX_PAYLOAD_BYTES || Buffer.byteLength(raw, "utf8") > MAX_PAYLOAD_BYTES) invalid();
  const data: unknown = JSON.parse(raw);
  if (!record(data) || !Array.isArray(data.plots) || data.plots.length > 2000 ||
      typeof data.updatedAt !== "number" || !Number.isSafeInteger(data.updatedAt) || data.updatedAt < 0 || !isFresh(data.updatedAt)) invalid();
  const ids = new Set<string>();
  const plots: MapPlotOverlay[] = data.plots.map((plot: unknown) => {
    if (!record(plot) || typeof plot.id !== "string" || !PLOT_ID.test(plot.id) ||
        plot.id.split(";").some((part) => Math.abs(Number(part)) > 2_147_483_647) || ids.has(plot.id) ||
        plot.world !== world || (plot.status !== "empty" && plot.status !== "owned" && plot.status !== "auction") ||
        typeof plot.owner !== "string" || plot.owner.length > 80 || /[\u0000-\u001f\u007f]/.test(plot.owner) ||
        typeof plot.price !== "number" || !Number.isFinite(plot.price) || plot.price < 0 ||
        !coordinate(plot.minX) || !coordinate(plot.minZ) || !coordinate(plot.maxX) || !coordinate(plot.maxZ) ||
        plot.maxX <= plot.minX || plot.maxZ <= plot.minZ) invalid();
    ids.add(plot.id);
    return { id: plot.id, world, status: plot.status, owner: plot.owner, price: plot.price,
      minX: plot.minX, minZ: plot.minZ, maxX: plot.maxX, maxZ: plot.maxZ };
  });
  return { plots, updatedAt: data.updatedAt };
}

/** The HTTP caller must authorize the world before consulting this shared public-world cache. */
export async function getNativeMapPlots(world: string): Promise<MapPlotSnapshot> {
  if (!isPublicPlotWorld(world)) invalid();
  const cached = cache.get(world);
  if (cached && cached.expiresAt > Date.now() && isFresh(cached.snapshot.updatedAt)) return cached.snapshot;
  cache.delete(world);
  const pending = inflight.get(world);
  if (pending) return pending;
  const request = (async () => {
    const response = await sendToServer("main", "/api/map/plots", { world }, 8000);
    if (!response.success) invalid();
    const snapshot = parseMapPlotSnapshot(response.message, world);
    cache.set(world, { snapshot, expiresAt: Date.now() + CACHE_MS });
    return snapshot;
  })().finally(() => { inflight.delete(world); });
  inflight.set(world, request);
  return request;
}
