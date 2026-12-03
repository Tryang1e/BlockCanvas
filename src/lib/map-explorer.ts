export interface MapExplorerMap {
  name: string;
  title: string;
}

export interface MapExplorerWorld {
  name: string;
  title: string;
  maps: MapExplorerMap[];
  center: { x: number; y: number; z: number };
  time?: number;
  storm?: boolean;
  thunder?: boolean;
}

export interface MapExplorerPlayer {
  name: string;
  account: string;
  world: string;
  x: number;
  y: number;
  z: number;
}

export interface MapExplorerState {
  world: string;
  map: string;
  worlds: MapExplorerWorld[];
  players: MapExplorerPlayer[];
  center: { x: number; y: number; z: number };
  zoom: number;
  minZoom: number;
  maxZoom: number;
  playersVisible?: boolean;
  playersAvailable?: boolean;
  lastUpdateAt?: number | null;
  updateFailed?: boolean;
  yaw?: number;
  pitch?: number;
  lighting?: "server" | "day" | "night";
}

export interface MapSnapshot {
  /** Opaque viewer namespace for revalidated browser geometry; not a credential. */
  cacheScope?: string;
  worlds: MapExplorerWorld[];
  players: MapExplorerPlayer[];
  playersAvailable: boolean;
  updatedAt: number;
}

/** Renderer updates may lag catalog polling; only the latest catalog grants UI visibility. */
export function mapExplorerVisibility<T extends { world: string }>(snapshot: MapSnapshot | null, currentName: string | undefined, places: readonly T[]) {
  const worlds = snapshot?.worlds ?? [];
  const allowed = new Set(worlds.map(world => world.name));
  return {
    worlds,
    currentWorld: worlds.find(world => world.name === currentName),
    players: (snapshot?.players ?? []).filter(player => allowed.has(player.world)),
    places: places.filter(place => allowed.has(place.world)),
  };
}

export interface MapPlotOverlay {
  id: string;
  world: string;
  status: "empty" | "owned" | "auction";
  owner: string;
  price: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export type MapPlotSelection = { plot: MapPlotOverlay; clientX: number; clientY: number };
export type MapPlayerSelection = { player: MapExplorerPlayer; clientX: number; clientY: number };

export interface MapExplorerCommand {
  action: "sync" | "world" | "map" | "view" | "rotate" | "lighting" | "zoom" | "goto" | "spawn" | "players";
  world?: string;
  map?: string;
  delta?: number;
  x?: number;
  y?: number;
  z?: number;
  zoom?: number;
  visible?: boolean;
  yaw?: number;
  pitch?: number;
  mode?: "server" | "day" | "night";
}
