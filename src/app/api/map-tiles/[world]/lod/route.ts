import { MAX_QUERY_SPAN, isValidWorldName, parseLodLevel, parseLodRotation, parseRegionCoordinate } from "@/lib/map-tiles/pack-store";
import {
  NO_STORE_HEADERS, PUBLIC_SHORT_HEADERS, mapTilesEnabled, pacedJson, tileBadRequest, tileLimiter, tileNotFound,
  tileRateLimited, tileStore, tileUnavailable, tileViewer, tileWorldAccess,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Baked far-view packs (scripts/map-lod.mjs, format: src/lib/map-tiles/client/lod.ts) of one rotation
 * and level inside an inclusive rectangle of pack coordinates:
 * /api/map-tiles/{world}/lod?r=<0..3>&l=<0..5>&x0=&z0=&x1=&z1= (at most 64x64 packs).
 * Each pack is then requested as /api/map-tiles/{world}/lod/{r}/{l}/{px}/{pz}?v=<version>.
 * `fresh` is false while the bake lags behind the extraction: its merged images may then disagree with
 * the tiles (level-0 images name the tile they were drawn from, so those stay checkable). 404: no bake.
 * Sent through the paced download path like the tile index.
 */
export async function GET(request: Request, { params }: { params: Promise<{ world: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  const { world } = await params;
  const search = new URL(request.url).searchParams;
  const rotation = parseLodRotation(search.get("r")), level = parseLodLevel(search.get("l"));
  const [x0, z0, x1, z1] = ["x0", "z0", "x1", "z1"].map(key => parseRegionCoordinate(search.get(key)));
  if (!isValidWorldName(world) || rotation === null || level === null || x0 === null || z0 === null || x1 === null || z1 === null ||
    x1 < x0 || z1 < z0 || x1 - x0 >= MAX_QUERY_SPAN || z1 - z0 >= MAX_QUERY_SPAN) return tileBadRequest();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  let streaming = false;
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    // Authorization precedes every manifest/pack access; unknown and forbidden worlds look the same.
    const access = await tileWorldAccess(request, world);
    if (!access) return tileNotFound();
    const lod = await tileStore().lodQuery(world, rotation, level, x0, z0, x1, z1);
    if (!lod) return tileNotFound();
    const response = pacedJson(request, {
      world, registryHash: lod.registryHash, atlasHash: lod.atlasHash, fresh: lod.fresh, rotation, level,
      packs: lod.packs.map(pack => [pack.px, pack.pz, pack.version, pack.units, pack.bytes]),
    }, access === "public" ? PUBLIC_SHORT_HEADERS : NO_STORE_HEADERS, viewer, () => ticket.release());
    streaming = true;
    return response;
  } catch {
    return tileUnavailable();
  } finally {
    if (!streaming) ticket.release();
  }
}
