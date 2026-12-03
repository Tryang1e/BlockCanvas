import { TileStoreError, isValidTileHash, isValidWorldName, parseLodLevel, parseLodRotation, parseRegionCoordinate } from "@/lib/map-tiles/pack-store";
import {
  LOD_PACK_CONTENT_TYPE, etagMatches, mapTilesEnabled, pacedResponse, tileBadRequest, tileHeaders, tileJson, tileLimiter,
  tileNotFound, tileRateLimited, tileStore, tileTooLarge, tileUnavailable, tileViewer, tileWorldAccess,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One baked far-view pack (up to 8x8 units of one rotation and level; format:
 * src/lib/map-tiles/client/lod.ts) as stored. ?v=<pack version> (listed by /api/map-tiles/{world}/lod)
 * makes the response immutable; a version that no longer matches answers 409 with the current one.
 */
export async function GET(request: Request, { params }: { params: Promise<{ world: string; rotation: string; level: string; px: string; pz: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  const { world, rotation: rawRotation, level: rawLevel, px: rawX, pz: rawZ } = await params;
  const rotation = parseLodRotation(rawRotation), level = parseLodLevel(rawLevel), px = parseRegionCoordinate(rawX), pz = parseRegionCoordinate(rawZ);
  const version = new URL(request.url).searchParams.get("v");
  if (!isValidWorldName(world) || rotation === null || level === null || px === null || pz === null || (version !== null && !isValidTileHash(version))) return tileBadRequest();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  let streaming = false;
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    // Authorization precedes every pack access; unknown and forbidden worlds look the same.
    const access = await tileWorldAccess(request, world);
    if (!access) return tileNotFound();
    const pack = await tileStore().lodPack(world, rotation, level, px, pz);
    if (!pack) return tileNotFound();
    if (version !== null && version !== pack.version) return tileJson({ state: "stale", hash: pack.version }, 409);
    const headers = tileHeaders(access, version !== null, pack.version, null, LOD_PACK_CONTENT_TYPE);
    if (etagMatches(request, pack.version)) return new Response(null, { status: 304, headers });
    // Only the header and index were read so far; the images go out slice by slice like region packs,
    // holding the limiter slot until the paced body finishes.
    const response = pacedResponse(request, pack, headers, viewer, () => ticket.release());
    streaming = true;
    return response;
  } catch (error) {
    return error instanceof TileStoreError && error.code === "TOO_LARGE" ? tileTooLarge() : tileUnavailable();
  } finally {
    if (!streaming) ticket.release();
  }
}
