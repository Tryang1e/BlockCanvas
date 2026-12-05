import { TileStoreError, isValidTileHash, isValidWorldName, parseTileCoordinate } from "@/lib/map-tiles/pack-store";
import {
  etagMatches, mapTilesEnabled, pacedResponse, tileBadRequest, tileHeaders, tileJson, tileLimiter, tileNotFound,
  tileRateLimited, tileStore, tileUnavailable, tileViewer, tileWorldAccess,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One BCT1 tile (64x64 blocks), as the stored compressed bytes; X-Tile-Encoding names the codec.
 * With ?v=<hash> the response is immutable; a hash that no longer matches answers 409 with the
 * current hash so the client refreshes its index instead of caching stale content under a new URL.
 */
export async function GET(request: Request, { params }: { params: Promise<{ world: string; tx: string; tz: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  const { world, tx: rawX, tz: rawZ } = await params;
  const tx = parseTileCoordinate(rawX), tz = parseTileCoordinate(rawZ);
  const version = new URL(request.url).searchParams.get("v");
  if (!isValidWorldName(world) || tx === null || tz === null || (version !== null && !isValidTileHash(version))) return tileBadRequest();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  let streaming = false;
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    const access = await tileWorldAccess(request, world);
    if (!access) return tileNotFound();
    const found = await tileStore().tile(world, tx, tz);
    if (!found) return tileNotFound();
    const { entry, bytes } = found;
    if (version !== null && version !== entry.hash) return tileJson({ state: "stale", hash: entry.hash }, 409);
    const headers = tileHeaders(access, version !== null, entry.hash, entry.encoding);
    if (etagMatches(request, entry.hash)) return new Response(null, { status: 304, headers });
    // The limiter slot is held until the paced body finishes, bounding concurrent streams per viewer.
    const response = pacedResponse(request, bytes, headers, viewer, () => ticket.release());
    streaming = true;
    return response;
  } catch (error) {
    // A damaged pack is not coming back until the next extraction rewrites it: like a missing tile (the
    // client forgets it and asks its index again, which leaves the pack out), not "busy, try again".
    return error instanceof TileStoreError && error.code === "INVALID_PACK" ? tileNotFound() : tileUnavailable();
  } finally {
    if (!streaming) ticket.release();
  }
}
