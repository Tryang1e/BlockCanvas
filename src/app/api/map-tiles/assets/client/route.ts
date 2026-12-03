import {
  mapTilesEnabled, readClientManifest, tileBadRequest, tileJson, tileLimiter, tileNotFound, tileRateLimited, tileUnavailable, tileViewer,
} from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Names of the current content-addressed renderer assets (registry + atlas). No query string, like the assets. */
export async function GET(request: Request) {
  if (!mapTilesEnabled()) return tileNotFound();
  if (new URL(request.url).search) return tileBadRequest();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    const manifest = await readClientManifest();
    if (!manifest) return tileNotFound();
    return tileJson(manifest, 200, { "Cache-Control": "public, max-age=60", "X-Content-Type-Options": "nosniff" });
  } catch {
    return tileUnavailable();
  } finally { ticket.release(); }
}
