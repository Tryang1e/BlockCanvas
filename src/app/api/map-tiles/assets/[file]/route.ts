import { mapTilesEnabled, readClientAsset, tileLimiter, tileNotFound, tileRateLimited } from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Content-addressed renderer assets: immutable once published. */
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  if (!mapTilesEnabled()) return tileNotFound();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  try {
    const asset = await readClientAsset((await params).file);
    if (!asset) return tileNotFound();
    return new Response(new Uint8Array(asset.bytes), {
      headers: { "Content-Type": asset.contentType, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
    });
  } finally { ticket.release(); }
}
