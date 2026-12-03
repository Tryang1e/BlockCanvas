import { mapTilesEnabled, readClientManifest, tileJson, tileLimiter, tileNotFound, tileRateLimited } from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Names of the current content-addressed renderer assets (registry + atlas). */
export async function GET() {
  if (!mapTilesEnabled()) return tileNotFound();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  try {
    const manifest = await readClientManifest();
    if (!manifest) return tileNotFound();
    return tileJson(manifest, 200, { "Cache-Control": "public, max-age=60", "X-Content-Type-Options": "nosniff" });
  } finally { ticket.release(); }
}
