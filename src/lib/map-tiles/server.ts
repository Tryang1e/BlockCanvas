/**
 * Server-side glue for the tile API routes (src/app/api/map-tiles/**): feature flag, singletons,
 * short-lived authorization/identity caches, response headers and paced bodies.
 *
 * Authorization reuses the existing map rules (public plot worlds; DB worlds for owner, invited
 * UUIDs, or active explore sharing). Only the fixed public plot worlds may be cached by shared
 * caches/CDN; explore-shared worlds can be un-shared at any time, so they stay browser-private.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { getAuthorizedMapWorld, getSharedMapWorld, isPublicMapWorld, listAuthorizedMapWorlds } from "@/lib/native-map/catalog";
import { mapViewer } from "@/lib/native-map/qos-viewer";
import { openDownloadSession } from "@/lib/uploadThrottle";
import { TilePackStore, type TileEncoding, type WorldTiles } from "./pack-store";
import { mapTilesRoot } from "./root";
import { MAP_SHARE_HEADER, isMapShareToken } from "./share";
import { TileRequestLimiter } from "./limiter";

/**
 * Tile bodies are the stored compressed bytes, sent as an opaque payload. Next.js route handlers
 * drop Content-Encoding/Content-Length (send-response.js FORBIDDEN_HEADERS), so standard HTTP
 * content coding is impossible here; the codec travels in X-Tile-Encoding and the browser worker
 * decodes it (DecompressionStream("gzip") for the default gzip packs). Bytes never vary by request
 * headers, which also keeps CDN cache keys simple.
 */
export const TILE_CONTENT_TYPE = "application/vnd.blockcanvas.tile";
/** Region responses: the stored BCTP pack of one region (native/map-extract/README.md). */
export const TILE_PACK_CONTENT_TYPE = "application/vnd.blockcanvas.tile-pack";
/** LOD responses: one baked BCLP pack of far-view images (src/lib/map-tiles/client/lod.ts); its PNGs are compressed already. */
export const LOD_PACK_CONTENT_TYPE = "application/vnd.blockcanvas.lod-pack";
const SLICE_BYTES = 64 * 1024;
/** A paced body not read for this long gives its limiter slot back (a HEAD answered by GET, a client gone before the body was piped). */
const IDLE_BODY_MS = 60_000;
const gzipAsync = promisify(gzip);
const ALLOW_TTL_MS = 10_000;
const DENY_TTL_MS = 3_000;
const MAX_CACHE_ENTRIES = 4096;

export type TileAccess = "public" | "private";
export type TileViewer = { key: string; weight: number };

export function mapTilesEnabled(): boolean {
  return process.env.BLOCKCANVAS_MAP_TILES === "1";
}

export { mapTilesRoot };

type Cached<T> = { value: T; expires: number };
type Globals = {
  __bcTileStoreV1?: TilePackStore;
  __bcTileLimiterV1?: TileRequestLimiter;
  __bcTileCachesV1?: { access: Map<string, Cached<TileAccess | null>>; viewers: Map<string, Cached<TileViewer>>; readable?: Map<string, Cached<ReadonlySet<string>>> };
};
const globals = globalThis as typeof globalThis & Globals;

/**
 * One store per process and root; survives dev HMR, except that a reloaded pack-store module (a new
 * class) replaces it, so an edited store never runs with the old instance's methods.
 */
export function tileStore(): TilePackStore {
  const root = mapTilesRoot(), store = globals.__bcTileStoreV1;
  if (!(store instanceof TilePackStore) || store.root !== root) globals.__bcTileStoreV1 = new TilePackStore(root);
  return globals.__bcTileStoreV1!;
}

export function tileLimiter(): TileRequestLimiter {
  return globals.__bcTileLimiterV1 ??= new TileRequestLimiter();
}

// `readable` is optional: a process that loaded an older version of this module made the object without it.
const caches: NonNullable<Globals["__bcTileCachesV1"]> = globals.__bcTileCachesV1 ??= { access: new Map(), viewers: new Map(), readable: new Map() };

function remember<T>(map: Map<string, Cached<T>>, key: string, value: T, ttl: number, now: number) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    for (const [k, entry] of map) if (entry.expires <= now) map.delete(k);
    while (map.size >= MAX_CACHE_ENTRIES) map.delete(map.keys().next().value as string);
  }
  map.set(key, { value, expires: now + ttl });
}

/**
 * The session cookie exactly as Next's cookies() reads it for sessionProfile(): pairs split on "; *",
 * the name taken as is, the value URI-decoded (a pair that does not decode is skipped), and the last
 * pair of a name winning. The caches below must be keyed by the same value the decision was made with:
 * a key read differently (the first of two "session" pairs, say) once let "session=; session=<token>"
 * file an account's grant under the guest key, opening a private world to every anonymous visitor.
 * `pairs` counts every "session" pair; requests with several are decided afresh, never cached.
 */
export function sessionCookie(header: string | null): { value: string | null; pairs: number } {
  let value: string | null = null, pairs = 0;
  if (header) for (const pair of header.split(/; */)) {
    if (!pair) continue;
    const at = pair.indexOf("=");
    if ((at === -1 ? pair : pair.slice(0, at)) !== "session") continue;
    pairs++;
    if (at === -1) { value = "true"; continue; }
    try { value = decodeURIComponent(pair.slice(at + 1)); } catch { /* skipped, as Next does */ }
  }
  return { value, pairs };
}

/** Cache key of the request's session (a hash; null without one), and whether it may be cached at all. */
function sessionKey(request: Request): { key: string | null; cacheable: boolean } {
  const { value, pairs } = sessionCookie(request.headers.get("cookie"));
  return { key: value ? createHash("sha256").update(value).digest("base64url") : null, cacheable: pairs <= 1 };
}

/** Viewer identity for fairness/limits. Signed-in identities are cached briefly per session cookie. */
export async function tileViewer(request: Request): Promise<TileViewer> {
  const { key, cacheable } = sessionKey(request);
  if (!key || !cacheable) return mapViewer(request);
  const now = Date.now(), hit = caches.viewers.get(key);
  if (hit && hit.expires > now) return hit.value;
  const value = await mapViewer(request);
  remember(caches.viewers, key, value, ALLOW_TTL_MS, now);
  return value;
}

/** The share link token the request carries (a shared map's requests send it in MAP_SHARE_HEADER), or null. */
export function mapShareToken(request: Request): string | null {
  const value = request.headers.get(MAP_SHARE_HEADER);
  return isMapShareToken(value) ? value : null;
}

/**
 * Access level for one world, or null (callers answer 404 so private names do not leak). A map share link
 * (its token in MAP_SHARE_HEADER) opens its own world to anyone, besides what the session may read.
 * Decisions are cached for a few seconds per session and link so a burst of tile requests does not hit
 * the database each time; revocation (and a link turned off) therefore applies within ALLOW_TTL_MS.
 */
export async function tileWorldAccess(request: Request, world: string): Promise<TileAccess | null> {
  if (isPublicMapWorld(world)) return "public";
  const share = mapShareToken(request);
  const decide = async (): Promise<TileAccess | null> => {
    if (share && (await getSharedMapWorld(share))?.name === world) return "private";
    return (await getAuthorizedMapWorld(world)) ? "private" : null;
  };
  const { key: session, cacheable } = sessionKey(request);
  if (!cacheable) return decide();
  const link = share ? createHash("sha256").update(share).digest("base64url") : "-";
  const key = `${session ?? "guest"}|${link}|${world}`;
  const now = Date.now(), hit = caches.access.get(key);
  if (hit && hit.expires > now) return hit.value;
  const value = await decide();
  remember(caches.access, key, value, value ? ALLOW_TTL_MS : DENY_TTL_MS, now);
  return value;
}

/**
 * Names of every world the request's session may read on the map (listAuthorizedMapWorlds: the public plot
 * worlds, explore-shared worlds, one's own and invited worlds); share links play no part. One lookup for all
 * of them, cached per session for ALLOW_TTL_MS as tileWorldAccess caches its answers, for a caller asking
 * about many worlds at once (the online players): asking world by world cost a lookup per world each time.
 */
export async function readableMapWorlds(request: Request): Promise<ReadonlySet<string>> {
  const decide = async (): Promise<ReadonlySet<string>> => new Set((await listAuthorizedMapWorlds()).map(world => world.name));
  const { key: session, cacheable } = sessionKey(request);
  if (!cacheable) return decide();
  const readable = caches.readable ??= new Map(), key = session ?? "guest";
  const now = Date.now(), hit = readable.get(key);
  if (hit && hit.expires > now) return hit.value;
  const value = await decide();
  remember(readable, key, value, ALLOW_TTL_MS, now);
  return value;
}

export type TileWorldListing = WorldTiles & { title: string; public: boolean; center: { x: number; y: number; z: number } };

/** Worlds the viewer may read that also have extracted tiles; with a share link's token, its world too. */
export async function listTileWorlds(share: string | null = null): Promise<TileWorldListing[]> {
  const store = tileStore(), result: TileWorldListing[] = [];
  const worlds = await listAuthorizedMapWorlds();
  const shared = share ? await getSharedMapWorld(share) : null;
  if (shared && !worlds.some(world => world.name === shared.name)) worlds.push(shared);
  for (const world of worlds) {
    try {
      const tiles = await store.world(world.name);
      if (tiles) result.push({ ...tiles, title: world.title, public: isPublicMapWorld(world.name), center: world.center });
    } catch { /* A broken manifest hides that world instead of failing the listing. */ }
  }
  return result;
}

// ---------------------------------------------------------------- client assets
/**
 * Browser renderer assets generated by scripts/map-client-assets.mjs into <root>/client/: the
 * content-addressed block registry and 16px atlas, plus client.json naming the current pair.
 * They describe game blocks only (no world data), so they are public and need no authorization.
 */
const CLIENT_ASSET = /^(?:registry-[0-9a-f]{16}\.json|atlas-[0-9a-f]{16}\.png)$/;
/** The block registry is sent gzip-compressed as an opaque body (like tiles) so Next never re-compresses ~6 MB per request. */
export const REGISTRY_CONTENT_TYPE = "application/vnd.blockcanvas.registry+json";
export type ClientAsset = { bytes: Buffer; contentType: string; encoding: TileEncoding | null };
/** Content-addressed, so a name always has the same bytes; the last few stay in memory (the current pair and the one before). */
const assetCache = new Map<string, Promise<ClientAsset | null>>();
export async function readClientManifest(): Promise<Record<string, unknown> | null> {
  try { return JSON.parse(await readFile(path.join(mapTilesRoot(), "client", "client.json"), "utf8")); }
  catch { return null; }
}
export function readClientAsset(name: string): Promise<ClientAsset | null> {
  if (!CLIENT_ASSET.test(name)) return Promise.resolve(null);
  const key = `${mapTilesRoot()}|${name}`, cached = assetCache.get(key);
  if (cached) { assetCache.delete(key); assetCache.set(key, cached); return cached; }
  const loading = (async (): Promise<ClientAsset | null> => {
    let bytes: Buffer;
    try { bytes = await readFile(path.join(mapTilesRoot(), "client", name)); } catch { return null; }
    if (name.endsWith(".png")) return { bytes, contentType: "image/png", encoding: null };
    return { bytes: await gzipAsync(bytes, { level: 9 }), contentType: REGISTRY_CONTENT_TYPE, encoding: "gzip" };
  })();
  assetCache.set(key, loading);
  // A missing file is not remembered (it may appear with the next asset build); at most four names stay.
  void loading.then(asset => { if (!asset && assetCache.get(key) === loading) assetCache.delete(key); });
  while (assetCache.size > 4) assetCache.delete(assetCache.keys().next().value as string);
  return loading;
}

// ---------------------------------------------------------------- responses
const SECURITY = { "X-Content-Type-Options": "nosniff" };
export const NO_STORE_HEADERS: Record<string, string> = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", ...SECURITY };
export const PUBLIC_SHORT_HEADERS: Record<string, string> = { "Cache-Control": "public, max-age=15", ...SECURITY };

export function tileJson(body: unknown, status = 200, headers: Record<string, string> = NO_STORE_HEADERS): Response {
  return Response.json(body, { status, headers });
}
export const tileNotFound = () => tileJson({ state: "not_found" }, 404);
export const tileBadRequest = () => tileJson({ state: "bad_request" }, 400);
export const tileRateLimited = () => tileJson({ state: "rate_limited" }, 429, { ...NO_STORE_HEADERS, "Retry-After": "1" });
export const tileUnavailable = () => tileJson({ state: "unavailable" }, 503, { ...NO_STORE_HEADERS, "Retry-After": "2" });
/** A pack too large for one region response; the client fetches its tiles one by one instead. */
export const tileTooLarge = () => tileJson({ state: "too_large" }, 413);

/** Caching policy: immutable only when the URL names the exact content hash. `encoding` null: a body sent as is (no X-Tile-Encoding). */
export function tileHeaders(access: TileAccess, immutable: boolean, hash: string, encoding: TileEncoding | null, contentType = TILE_CONTENT_TYPE): Record<string, string> {
  const cache = immutable ? "max-age=31536000, immutable" : "no-cache";
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    ETag: `"${hash}"`,
    "Cache-Control": `${access === "public" ? "public" : "private"}, ${cache}`,
    ...SECURITY,
  };
  if (encoding) headers["X-Tile-Encoding"] = encoding;
  if (access === "private") headers.Vary = "Cookie";
  return headers;
}

export function etagMatches(request: Request, hash: string): boolean {
  const header = request.headers.get("if-none-match");
  if (!header) return false;
  return header.split(",").some(tag => { const t = tag.trim(); return t === "*" || t === `"${hash}"` || t === `W/"${hash}"`; });
}

/** A body in memory, or one read slice by slice as it is sent (region packs: TilePackStore.regionPack). */
export type TileBodySource = Buffer | { size: number; read(offset: number, length: number): Promise<Buffer> };

/**
 * Streams a body through the site-wide download budget (same weighted fair queue as file downloads),
 * in 64 KiB slices; a sliced source is read only once its slice has passed the budget. `onDone` runs
 * exactly once when the body ends, errors or is cancelled, and also when nobody reads it: a request
 * already aborted (the client left before Next piped the body, so no abort event comes), or a body
 * left unread for IDLE_BODY_MS (a HEAD answered by a GET handler). Routes answer HEAD without a body.
 */
export function pacedTileBody(source: TileBodySource, viewer: TileViewer, signal: AbortSignal, onDone: () => void): ReadableStream<Uint8Array> {
  const size = Buffer.isBuffer(source) ? source.length : source.size;
  // A body without a usable size would never end (no slice is ever due): fail before taking a budget session.
  if (!Number.isSafeInteger(size) || size < 0 || (!Buffer.isBuffer(source) && typeof source.read !== "function")) throw new TypeError("Tile body without a size or reader");
  let session: ReturnType<typeof openDownloadSession> = null;
  try { session = openDownloadSession(viewer.weight, viewer.key.startsWith("account:") ? viewer.key.slice(8) : viewer.key); }
  catch { session = null; }
  let offset = 0, finished = false, idle: ReturnType<typeof setTimeout> | null = null;
  const stopIdle = () => { if (idle) { clearTimeout(idle); idle = null; } };
  const finish = () => {
    if (finished) return;
    finished = true; stopIdle(); session?.end(); signal.removeEventListener("abort", finish); onDone();
  };
  const armIdle = () => {
    stopIdle();
    if (finished) return;
    idle = setTimeout(finish, IDLE_BODY_MS);
    (idle as { unref?: () => void }).unref?.();
  };
  if (signal.aborted) finish();
  else { signal.addEventListener("abort", finish, { once: true }); armIdle(); }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      stopIdle();
      const close = () => { try { controller.close(); } catch { /* already closed or cancelled */ } };
      if (finished) { close(); return; }
      try {
        const end = Math.min(offset + SLICE_BYTES, size);
        if (session && end > offset) await session.gate(end - offset);
        if (finished) { close(); return; }
        if (end > offset) {
          const slice = Buffer.isBuffer(source) ? source.subarray(offset, end) : await source.read(offset, end - offset);
          if (finished) { close(); return; }
          controller.enqueue(new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength));
        }
        offset = end;
        if (offset >= size) { finish(); close(); } else armIdle();
      } catch (error) {
        finish();
        controller.error(error instanceof Error ? error : new Error("Tile transfer failed"));
      }
    },
    cancel: () => finish(),
  }, { highWaterMark: 0 });
}

/**
 * The 200 answer of a paced body; `onDone` (the limiter slot) runs once it ends. HEAD, which Next
 * answers with the GET handler, gets the headers only: Next ends a HEAD response without reading the
 * body, so a streamed one would hold its slot and budget session until the idle timeout.
 */
export function pacedResponse(request: Request, source: TileBodySource, headers: Record<string, string>, viewer: TileViewer, onDone: () => void): Response {
  if (request.method === "HEAD") { onDone(); return new Response(null, { status: 200, headers }); }
  return new Response(pacedTileBody(source, viewer, request.signal, onDone), { status: 200, headers });
}

/** A JSON answer sent through the paced path like tile bodies (an index answer can reach ~200 KiB). */
export function pacedJson(request: Request, body: unknown, headers: Record<string, string>, viewer: TileViewer, onDone: () => void): Response {
  return pacedResponse(request, Buffer.from(JSON.stringify(body)), { ...headers, "Content-Type": "application/json" }, viewer, onDone);
}
