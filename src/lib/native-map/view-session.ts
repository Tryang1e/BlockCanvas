import type { View3D } from "./client-3d";

type SavedView = View3D & { world: string; players: boolean; lighting: "server" | "day" | "night" };
const KEY = "blockcanvas-map-view-v1", MAX_ENTRIES = 8, MAX_TEXT = 16_384;
type Entry = { key: string; view: SavedView };

function validView(value: unknown): value is SavedView {
  if (!value || typeof value !== "object") return false;
  const v = value as SavedView;
  return typeof v.world === "string" && v.world.length <= 128 &&
    [v.x, v.y, v.z, v.zoom, v.yaw, v.pitch].every(Number.isFinite) &&
    Math.abs(v.x) <= 30_000_000 && Math.abs(v.z) <= 30_000_000 && Math.abs(v.y) <= 4096 &&
    v.zoom >= -32 && v.zoom <= 32 && v.pitch >= 0 && v.pitch <= 90 && Math.abs(v.yaw) <= 360 &&
    ["surface", "isometric"].includes(v.map) && typeof v.players === "boolean" && ["server", "day", "night"].includes(v.lighting);
}

/** Camera preferences only. Never stores membership, geometry, or permission proofs. */
export class MapViewSession {
  private storage: Storage | undefined;
  private key: string;
  private lastWrite = 0;
  constructor(scope: string | undefined, world: string, initial: unknown, storage?: Storage) {
    this.key = scope && /^[a-f0-9]{64}$/.test(scope) ? JSON.stringify([scope, world, initial]) : "";
    try { this.storage = storage ?? globalThis.sessionStorage; } catch { /* Storage may be disabled. */ }
  }
  private entries(): Entry[] {
    try {
      const text = this.storage?.getItem(KEY);
      if (!text || text.length > MAX_TEXT) return [];
      const value: unknown = JSON.parse(text);
      return Array.isArray(value) ? value.slice(-MAX_ENTRIES).filter((v): v is Entry => !!v && typeof v === "object" && typeof v.key === "string" && v.key.length <= 2048 && validView(v.view)) : [];
    } catch { return []; }
  }
  read(world: string, navigationType = "reload"): SavedView | undefined {
    if (!this.key || navigationType !== "reload" && navigationType !== "back_forward") return;
    const view = this.entries().find(entry => entry.key === this.key)?.view;
    return view?.world === world ? { ...view } : undefined;
  }
  write(view: SavedView, force = false, now = Date.now()) {
    if (!this.key || !validView(view) || (!force && now - this.lastWrite < 1000)) return;
    this.lastWrite = now;
    try {
      const entries = this.entries().filter(entry => entry.key !== this.key).slice(-(MAX_ENTRIES - 1));
      const text = JSON.stringify([...entries, { key: this.key, view }]);
      if (text.length <= MAX_TEXT) this.storage?.setItem(KEY, text);
    } catch { /* Quota or private mode: loading still works normally. */ }
  }
}
