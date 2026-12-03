/** Dynmap's HTTP surface is deliberately smaller than its internal web server. */
export type DynmapResource = { kind: "html" | "bootstrap" | "static" | "configuration" | "update" | "tile" | "markers"; world?: string; path: string };
const WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const IMAGE = /\.(?:png|jpg|jpeg|webp|gif)$/i;
export function dynmapResource(parts: string[]): DynmapResource | null {
  if (parts.some(part => !part || part === "." || part === ".." || !/^[A-Za-z0-9_.@-]+$/.test(part))) return null;
  const path = parts.join("/");
  if (!path || path === "index.html") return { kind: "html", path: "index.html" };
  if (path === "standalone/config.js") return { kind: "bootstrap", path };
  if (path === "up/configuration") return { kind: "configuration", path };
  if (parts.length === 4 && parts[0] === "up" && parts[1] === "world" && WORLD.test(parts[2]) && /^\d{1,20}$/.test(parts[3])) return { kind: "update", world: parts[2], path };
  if (parts[0] === "tiles") {
    if (parts.length === 3 && parts[1] === "_markers_") {
      const match = /^marker_([A-Za-z0-9_][A-Za-z0-9_-]{0,127})\.json$/.exec(parts[2]);
      if (match) return { kind: "markers", world: match[1], path };
      if (IMAGE.test(parts[2])) return { kind: "static", path };
      return null;
    }
    if (parts.length === 4 && parts[1] === "faces" && /^(?:8x8|16x16|32x32|body)$/.test(parts[2]) && /^[A-Za-z0-9_]{1,16}\.png$/.test(parts[3])) return { kind: "static", path };
    if (parts.length >= 3 && WORLD.test(parts[1]) && IMAGE.test(parts.at(-1)!)) return { kind: "tile", world: parts[1], path };
    return null;
  }
  if (path === "version.js" || (/^(?:js|css|images)\//.test(path) && /\.(?:js|css|png|jpg|jpeg|webp|gif|ico|woff2?|ttf)$/i.test(path))) return { kind: "static", path };
  return null;
}

export const DYNMAP_URLS = {
  configuration: "/dynmap-proxy/up/configuration",
  update: "/dynmap-proxy/up/world/{world}/{timestamp}",
  tiles: "/dynmap-proxy/tiles/", markers: "/dynmap-proxy/tiles/",
};
type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const htmlText = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
/** Dynmap inserts marker labels/descriptions as HTML even when markup=false. */
export function sanitizeDynmapMarkers(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.map(item => sanitizeDynmapMarkers(item, depth + 1));
  if (!object(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !["__proto__", "prototype", "constructor"].includes(key)).map(([key, item]) => [key,
    key === "markup" ? false : (key === "label" || key === "desc") && typeof item === "string" ? htmlText(item)
      : key === "icon" && typeof item === "string" ? (/^[A-Za-z0-9_-]+$/.test(item) ? item : "default") : sanitizeDynmapMarkers(item, depth + 1),
  ]));
}
export function filterDynmapConfiguration(input: Json, allowed: ReadonlySet<string>): Json {
  const worlds = (Array.isArray(input.worlds) ? input.worlds : []).filter((world): world is Json => object(world) && typeof world.name === "string" && allowed.has(world.name));
  const components = (Array.isArray(input.components) ? input.components : []).filter(component => object(component) && ["markers", "playermarkers", "timeofdayclock", "coord"].includes(String(component.type)));
  return { ...input, worlds, components, url: DYNMAP_URLS,
    ...(worlds.length ? {} : { error: "표시할 수 있는 월드가 없습니다. 로그인 또는 월드 지도 설정을 확인해 주세요." }),
    defaultworld: worlds.some(world => world.name === input.defaultworld) ? input.defaultworld : worlds[0]?.name,
    allowwebchat: false, allowchat: false, "login-enabled": false, "webchat-requires-login": true,
  };
}
export function filterDynmapUpdate(input: Json, allowed: ReadonlySet<string>, world: string): Json {
  const players = (Array.isArray(input.players) ? input.players : []).filter((player): player is Json => object(player) && typeof player.world === "string" && allowed.has(player.world) && typeof player.account === "string" && /^[A-Za-z0-9_]{1,16}$/.test(player.account) && !["__proto__", "constructor", "prototype"].includes(player.account)).map(player => ({ ...player, name: htmlText(typeof player.name === "string" ? player.name : String(player.account)) }));
  // Global join/quit/chat messages can reveal otherwise hidden world occupants.
  const updates = (Array.isArray(input.updates) ? input.updates : []).filter(update => object(update) && (
    update.type === "tile" || (update.type === "component" && update.ctype === "markers" && update.world === world)
  ));
  return { ...input, players, updates: updates.map(update => sanitizeDynmapMarkers(update)), currentcount: players.length };
}

export function dynmapFrameUrl({ world, x, y, z, zoom, map }: { world?: string; x?: number; y?: number; z?: number; zoom?: number; map?: string }): string {
  const params = new URLSearchParams();
  if (world && WORLD.test(world)) params.set("worldname", world);
  for (const [key, value] of Object.entries({ x, y, z })) if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 30_000_000) params.set(key, String(value));
  // Existing native-map bookmarks use surface for a top-down view. Installed Dynmap uses flat.
  params.set("mapname", map === "nether" || map === "the_end" ? map : "flat");
  params.set("zoom", String(typeof zoom === "number" && Number.isFinite(zoom) ? Math.max(0, Math.min(8, Math.round(zoom))) : 3));
  return `/dynmap-proxy/?${params}`;
}
