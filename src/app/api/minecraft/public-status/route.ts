import { getPublicMinecraftStatus } from "@/lib/minecraftPublicStatus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Authentication is intentionally unnecessary: the service exposes only a fixed
// public server's allowlisted status. Query parameters never select a target.
export async function GET() {
  return Response.json(await getPublicMinecraftStatus(), {
    headers: {
      // The service owns the 60s cache; avoid a second HTTP cache extending its age.
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
