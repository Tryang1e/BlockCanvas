import path from "node:path";

/** Where the extractor writes the tile maps: BLOCKCANVAS_MAP_TILES_DIR, else .blockcanvas-map-cache/tiles-v1 under the app. */
export function mapTilesRoot(): string {
  return path.resolve(process.env.BLOCKCANVAS_MAP_TILES_DIR || path.join(process.cwd(), ".blockcanvas-map-cache", "tiles-v1"));
}
