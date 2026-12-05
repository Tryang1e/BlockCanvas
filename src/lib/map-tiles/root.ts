import path from "node:path";

/**
 * Where the extractor writes the tile maps: BLOCKCANVAS_MAP_TILES_DIR, else .blockcanvas-map-cache/tiles-v2 under the app
 * (tile version 2, which lights each face from its own side). Sites built before version 2 read tiles-v1, which
 * scripts/map-refresh.mjs keeps up to date in version 1 while that folder is there.
 */
export function mapTilesRoot(): string {
  return path.resolve(process.env.BLOCKCANVAS_MAP_TILES_DIR || path.join(process.cwd(), ".blockcanvas-map-cache", "tiles-v2"));
}
