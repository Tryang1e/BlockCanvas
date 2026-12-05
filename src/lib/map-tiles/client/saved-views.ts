/**
 * Where each world's map was left (centre, zoom, quarter turn, free-camera angles), so that a map opens there
 * again: after a dashboard tab switch, another world shown in between, or the next visit. The dashboard keeps
 * one of these per page (src/components/dashboard/tileMapShell.tsx) and persists it to localStorage; the
 * plot map's hand-picked world is kept alongside. Only the MAX_SAVED_WORLDS most recently left worlds stay.
 */
export type SavedView = { x: number; z: number; scale: number; rotation: number; yaw: number; pitch: number };

export const SAVED_VIEWS_KEY = "blockcanvas:map-view:v1";
export const MAX_SAVED_WORLDS = 30;

/** The tile server's world names (src/lib/map-tiles/pack-store.ts). */
const WORLD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
type ViewStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

function savedView(value: unknown): SavedView | null {
  if (!value || typeof value !== "object") return null;
  const { x, z, scale, rotation, yaw, pitch } = value as Record<string, unknown>;
  const numbers = [x, z, scale, rotation, yaw, pitch];
  if (!numbers.every(entry => typeof entry === "number" && Number.isFinite(entry))) return null;
  if ((scale as number) <= 0 || ![0, 1, 2, 3].includes(rotation as number)) return null;
  return { x: x as number, z: z as number, scale: scale as number, rotation: rotation as number, yaw: yaw as number, pitch: pitch as number };
}

export class SavedViews {
  /** In the order they were left (the most recent last). */
  private readonly views = new Map<string, SavedView>();
  private picked: string | null = null;

  /** `storage`: localStorage, or null where there is none; one that throws (blocked, full) keeps views for the page only. */
  constructor(private readonly storage: ViewStorage | null) {
    let stored: unknown = null;
    try { stored = JSON.parse(storage?.getItem(SAVED_VIEWS_KEY) ?? "null"); } catch { /* unreadable or blocked: start empty */ }
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return;
    const { views, plotWorld } = stored as { views?: unknown; plotWorld?: unknown };
    if (views && typeof views === "object" && !Array.isArray(views)) {
      for (const [world, value] of Object.entries(views)) {
        const view = savedView(value);
        if (view && WORLD_NAME.test(world)) this.set(world, view);
      }
    }
    this.plotWorld = typeof plotWorld === "string" ? plotWorld : null;
  }

  get(world: string): SavedView | null { return this.views.get(world) ?? null; }

  set(world: string, view: SavedView) {
    this.views.delete(world);
    this.views.set(world, { ...view });
    for (const oldest of this.views.keys()) {
      if (this.views.size <= MAX_SAVED_WORLDS) break;
      this.views.delete(oldest);
    }
  }

  /** The world picked by hand on the plot map (null: the one the dashboard chooses). */
  get plotWorld(): string | null { return this.picked; }
  set plotWorld(world: string | null) { this.picked = world !== null && WORLD_NAME.test(world) ? world : null; }

  /** Writes everything to storage for the next visit; without storage nothing happens. */
  persist() {
    try { this.storage?.setItem(SAVED_VIEWS_KEY, JSON.stringify({ views: Object.fromEntries(this.views), plotWorld: this.picked })); }
    catch { /* full or blocked: kept for this page only */ }
  }
}
