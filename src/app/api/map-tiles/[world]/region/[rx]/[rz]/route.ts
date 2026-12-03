import { TileStoreError, isValidTileHash, isValidWorldName, parseRegionCoordinate } from "@/lib/map-tiles/pack-store";
import {
  TILE_PACK_CONTENT_TYPE, etagMatches, mapTilesEnabled, pacedResponse, tileBadRequest, tileHeaders, tileJson, tileLimiter,
  tileNotFound, tileRateLimited, tileStore, tileTooLarge, tileUnavailable, tileViewer, tileWorldAccess,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Every tile of one region (512x512 blocks, up to 64 tiles) in one response: the stored BCTP pack as
 * is (header, index, stored compressed tiles; format: native/map-extract/README.md). Far views want
 * whole regions, and one request instead of up to 64 keeps them clear of per-request costs and limits.
 * ?v=<pack version> (listed by the rectangle index) makes the response immutable like tile URLs; a
 * version that no longer matches answers 409 with the current one.
 */
export async function GET(request: Request, { params }: { params: Promise<{ world: string; rx: string; rz: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  const { world, rx: rawX, rz: rawZ } = await params;
  const rx = parseRegionCoordinate(rawX), rz = parseRegionCoordinate(rawZ);
  const version = new URL(request.url).searchParams.get("v");
  if (!isValidWorldName(world) || rx === null || rz === null || (version !== null && !isValidTileHash(version))) return tileBadRequest();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  let streaming = false;
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    // Authorization precedes every pack access; unknown and forbidden worlds look the same.
    const access = await tileWorldAccess(request, world);
    if (!access) return tileNotFound();
    const pack = await tileStore().regionPack(world, rx, rz);
    if (!pack) return tileNotFound();
    if (version !== null && version !== pack.version) return tileJson({ state: "stale", hash: pack.version }, 409);
    const headers = tileHeaders(access, version !== null, pack.version, pack.encoding, TILE_PACK_CONTENT_TYPE);
    if (etagMatches(request, pack.version)) return new Response(null, { status: 304, headers });
    // The limiter slot is held until the paced body finishes, as for single tiles. The pack is read
    // slice by slice as it goes out; if it is replaced meanwhile the body is cut short (the client retries).
    const response = pacedResponse(request, pack, headers, viewer, () => ticket.release());
    streaming = true;
    return response;
  } catch (error) {
    if (error instanceof TileStoreError && error.code === "TOO_LARGE") return tileTooLarge();
    // Damaged: the client stops asking for this region (as for a missing one) instead of pausing everything.
    return error instanceof TileStoreError && error.code === "INVALID_PACK" ? tileNotFound() : tileUnavailable();
  } finally {
    if (!streaming) ticket.release();
  }
}
