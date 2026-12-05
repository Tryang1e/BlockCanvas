import { listTileWorlds, mapShareToken, mapTilesEnabled, tileJson, tileLimiter, tileNotFound, tileRateLimited, tileUnavailable, tileViewer } from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Worlds the viewer may read that have extracted tiles (feature-flagged: BLOCKCANVAS_MAP_TILES=1). */
export async function GET(request: Request) {
  if (!mapTilesEnabled()) return tileNotFound();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    const worlds = await listTileWorlds(mapShareToken(request));
    return tileJson({
      format: 1, tileBlocks: 64,
      worlds: worlds.map(world => ({
        name: world.world, title: world.title, public: world.public, center: world.center,
        minY: world.minY, height: world.height, top: world.top, registryHash: world.registryHash,
        generatedAt: world.generatedAt, tiles: world.tiles, bounds: world.bounds,
      })),
    });
  } catch {
    return tileUnavailable();
  } finally { ticket.release(); }
}
