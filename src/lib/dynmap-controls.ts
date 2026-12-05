export type DynmapLighting = "server" | "day" | "night";
export type DynmapControl =
  | { action: "request-state" }
  | { action: "zoom"; delta: -1 | 1 }
  | { action: "world"; world: string }
  | { action: "spawn"; world?: string }
  | { action: "map"; map: string }
  | { action: "goto"; world?: string; x: number; y: number; z: number }
  | { action: "players" | "plots"; visible: boolean }
  | { action: "lighting"; mode: DynmapLighting };

export interface DynmapViewState {
  world: string;
  title: string;
  map: string;
  maps: { name: string; title: string }[];
  worlds: { name: string; title: string }[];
  zoom: number;
  minZoom: number;
  maxZoom: number;
  center: { x: number; y: number; z: number };
  playersAvailable: boolean;
  playersVisible: boolean;
  plotsAvailable: boolean;
  plotsVisible: boolean;
  marketCount: number | null;
  lighting: DynmapLighting;
  lightingAvailable: boolean;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const names = (value: unknown): value is { name: string; title: string }[] => Array.isArray(value) && value.length <= 2048 && value.every(item => object(item) && typeof item.name === "string" && item.name.length <= 128 && typeof item.title === "string" && item.title.length <= 512);

/** The caller also checks the message origin and the exact iframe window. */
export function dynmapViewState(value: unknown): DynmapViewState | null {
  if (!object(value) || value.__bc !== "dynmap-state" || typeof value.world !== "string" || typeof value.title !== "string" || typeof value.map !== "string") return null;
  if (!names(value.worlds) || !names(value.maps) || !value.worlds.some(world => world.name === value.world) || !value.maps.some(map => map.name === value.map)) return null;
  if (![value.zoom, value.minZoom, value.maxZoom].every(finite) || (value.minZoom as number) > (value.maxZoom as number)) return null;
  if (!object(value.center) || ![value.center.x, value.center.y, value.center.z].every(item => finite(item) && Math.abs(item) <= 30_000_000)) return null;
  if (![value.playersAvailable, value.playersVisible, value.plotsAvailable, value.plotsVisible, value.lightingAvailable].every(item => typeof item === "boolean")) return null;
  if (value.marketCount !== null && (!finite(value.marketCount) || value.marketCount < 0 || !Number.isInteger(value.marketCount))) return null;
  if (!["server", "day", "night"].includes(String(value.lighting))) return null;
  return value as unknown as DynmapViewState;
}
