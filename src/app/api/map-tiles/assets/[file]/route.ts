import {
  mapTilesEnabled, pacedResponse, readClientAsset, tileBadRequest, tileLimiter, tileNotFound, tileRateLimited, tileUnavailable, tileViewer,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Content-addressed renderer assets: immutable once published. A query string is refused: the bytes
 * never depend on one, and a cache keyed by it (the CDN default) would otherwise let anyone make the
 * origin send the assets again and again by varying it. Bodies go through the paced download path in
 * the viewer's limiter lane like tiles; the block registry is sent gzip-compressed (X-Tile-Encoding).
 */
export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  if (new URL(request.url).search) return tileBadRequest();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  let streaming = false;
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    const asset = await readClientAsset((await params).file);
    if (!asset) return tileNotFound();
    const headers: Record<string, string> = {
      "Content-Type": asset.contentType, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
    };
    if (asset.encoding) headers["X-Tile-Encoding"] = asset.encoding;
    const response = pacedResponse(request, asset.bytes, headers, viewer, () => ticket.release());
    streaming = true;
    return response;
  } catch {
    return tileUnavailable();
  } finally {
    if (!streaming) ticket.release();
  }
}
