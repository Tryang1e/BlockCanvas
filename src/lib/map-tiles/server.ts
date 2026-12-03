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
import { getAuthorizedMapWorld, isPublicMapWorld, listAuthorizedMapWorlds } from "@/lib/native-map/catalog";
import { mapViewer } from "@/lib/native-map/qos-viewer";
import { openDownloadSession } from "@/lib/uploadThrottle";
import { TilePackStore, type TileEncoding, type WorldTiles } from "./pack-store";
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
const ALLOW_TTL_MS = 10_000;
const DENY_TTL_MS = 3_000;
const MAX_CACHE_ENTRIES = 4096;

export type TileAccess = "public" | "private";
export type TileViewer = { key: string; weight: number };

export function mapTilesEnabled(): boolean {
  return process.env.BLOCKCANVAS_MAP_TILES === "1";
}

export function mapTilesRoot(): string {
  return path.resolve(process.env.BLOCKCANVAS_MAP_TILES_DIR || path.join(process.cwd(), ".blockcanvas-map-cache", "tiles-v1"));
}

type Cached<T> = { value: T; expires: number };
type Globals = {
  __bcTileStoreV1?: TilePackStore;
  __bcTileLimiterV1?: TileRequestLimiter;
  __bcTileCachesV1?: { access: Map<string, Cached<TileAccess | null>>; viewers: Map<string, Cached<TileViewer>> };
};
const globals = globalThis as typeof globalThis & Globals;

/** One store per process and root; survives dev HMR. */
export function tileStore(): TilePackStore {
  const root = mapTilesRoot();
  if (!globals.__bcTileStoreV1 || globals.__bcTileStoreV1.root !== root) globals.__bcTileStoreV1 = new TilePackStore(root);
  return globals.__bcTileStoreV1;
}

export function tileLimiter(): TileRequestLimiter {
  return globals.__bcTileLimiterV1 ??= new TileRequestLimiter();
}

const caches = globals.__bcTileCachesV1 ??= { access: new Map(), viewers: new Map() };

function remember<T>(map: Map<string, Cached<T>>, key: string, value: T, ttl: number, now: number) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    for (const [k, entry] of map) if (entry.expires <= now) map.delete(k);
    while (map.size >= MAX_CACHE_ENTRIES) map.delete(map.keys().next().value as string);
  }
  map.set(key, { value, expires: now + ttl });
}

/** Hash of the session cookie only, so unrelated cookies do not fragment the caches. */
function sessionKey(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === "session") {
      const value = part.slice(at + 1).trim();
      return value ? createHash("sha256").update(value).digest("base64url") : null;
    }
  }
  return null;
}

/** Viewer identity for fairness/limits. Signed-in identities are cached briefly per session cookie. */
export async function tileViewer(request: Request): Promise<TileViewer> {
  const key = sessionKey(request);
  if (!key) return mapViewer(request);
  const now = Date.now(), hit = caches.viewers.get(key);
  if (hit && hit.expires > now) return hit.value;
  const value = await mapViewer(request);
  remember(caches.viewers, key, value, ALLOW_TTL_MS, now);
  return value;
}

/**
 * Access level for one world, or null (callers answer 404 so private names do not leak).
 * Decisions are cached for a few seconds per session so a burst of tile requests does not hit the
 * database each time; revocation therefore applies within ALLOW_TTL_MS.
 */
export async function tileWorldAccess(request: Request, world: string): Promise<TileAccess | null> {
  if (isPublicMapWorld(world)) return "public";
  const key = `${sessionKey(request) ?? "guest"}|${world}`;
  const now = Date.now(), hit = caches.access.get(key);
  if (hit && hit.expires > now) return hit.value;
  const value: TileAccess | null = (await getAuthorizedMapWorld(world)) ? "private" : null;
  remember(caches.access, key, value, value ? ALLOW_TTL_MS : DENY_TTL_MS, now);
  return value;
}

export type TileWorldListing = WorldTiles & { title: string; public: boolean; center: { x: number; y: number; z: number } };

/** Worlds the viewer may read that also have extracted tiles. */
export async function listTileWorlds(): Promise<TileWorldListing[]> {
  const store = tileStore(), result: TileWorldListing[] = [];
  for (const world of await listAuthorizedMapWorlds()) {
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
export async function readClientManifest(): Promise<Record<string, unknown> | null> {
  try { return JSON.parse(await readFile(path.join(mapTilesRoot(), "client", "client.json"), "utf8")); }
  catch { return null; }
}
export async function readClientAsset(name: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!CLIENT_ASSET.test(name)) return null;
  try {
    const bytes = await readFile(path.join(mapTilesRoot(), "client", name));
    return { bytes, contentType: name.endsWith(".png") ? "image/png" : "application/json" };
  } catch { return null; }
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

/**
 * Streams bytes through the site-wide download budget (same weighted fair queue as file downloads),
 * in 64 KiB slices. `onDone` runs exactly once when the body ends, errors or is cancelled.
 */
export function pacedTileBody(bytes: Buffer, viewer: TileViewer, signal: AbortSignal, onDone: () => void): ReadableStream<Uint8Array> {
  let session: ReturnType<typeof openDownloadSession> = null;
  try { session = openDownloadSession(viewer.weight, viewer.key.startsWith("account:") ? viewer.key.slice(8) : viewer.key); }
  catch { session = null; }
  let offset = 0, finished = false;
  const finish = () => {
    if (finished) return;
    finished = true; session?.end(); signal.removeEventListener("abort", finish); onDone();
  };
  signal.addEventListener("abort", finish, { once: true });
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const close = () => { try { controller.close(); } catch { /* already closed or cancelled */ } };
      if (finished) { close(); return; }
      try {
        const end = Math.min(offset + SLICE_BYTES, bytes.length);
        if (session && end > offset) await session.gate(end - offset);
        if (finished) { close(); return; }
        if (end > offset) controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset + offset, end - offset));
        offset = end;
        if (offset >= bytes.length) { finish(); close(); }
      } catch (error) {
        finish();
        controller.error(error instanceof Error ? error : new Error("Tile transfer failed"));
      }
    },
    cancel: () => finish(),
  }, { highWaterMark: 0 });
}
