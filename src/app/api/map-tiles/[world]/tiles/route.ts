import { MAX_QUERY_SPAN, isValidWorldName, parseTileCoordinate } from "@/lib/map-tiles/pack-store";
import {
  NO_STORE_HEADERS, PUBLIC_SHORT_HEADERS, mapTilesEnabled, pacedJson, tileBadRequest, tileLimiter, tileNotFound,
  tileRateLimited, tileStore, tileUnavailable, tileViewer, tileWorldAccess,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Tile hashes inside an inclusive tile rectangle: /api/map-tiles/{world}/tiles?x0=&z0=&x1=&z1= (at most 64x64 tiles).
 * Clients request tiles with ?v=<hash> so those URLs can be cached as immutable. A full rectangle answers
 * ~200 KiB, so it goes through the paced download path like tile bodies, holding its limiter slot.
 */
export async function GET(request: Request, { params }: { params: Promise<{ world: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  const { world } = await params;
  const search = new URL(request.url).searchParams;
  const [x0, z0, x1, z1] = ["x0", "z0", "x1", "z1"].map(key => parseTileCoordinate(search.get(key)));
  if (!isValidWorldName(world) || x0 === null || z0 === null || x1 === null || z1 === null ||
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
    const store = tileStore();
    const summary = await store.world(world);
    if (!summary) return tileNotFound();
    const { entries, regions } = await store.queryRegions(world, x0, z0, x1, z1);
    const response = pacedJson(request, {
      world, registryHash: summary.registryHash, minY: summary.minY, height: summary.height, top: summary.top,
      // [tx, tz, hash, stored bytes, top (the Y just above the tile's highest block, or null when not recorded)]
      tiles: entries.map(entry => [entry.tx, entry.tz, entry.hash, entry.length, entry.top]),
      // Packs holding these tiles, for whole-region requests: /api/map-tiles/{world}/region/{rx}/{rz}?v=<version>.
      regions: regions.map(region => [region.rx, region.rz, region.version, region.tiles, region.bytes]),
    }, access === "public" ? PUBLIC_SHORT_HEADERS : NO_STORE_HEADERS, viewer, () => ticket.release());
    streaming = true;
    return response;
  } catch {
    return tileUnavailable();
  } finally {
    if (!streaming) ticket.release();
  }
}
