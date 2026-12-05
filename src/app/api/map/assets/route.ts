import { getBlockAssets } from "@/lib/native-map/block-assets";
import { pacedMapBody } from "@/lib/native-map/qos";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, pacedMapJson } from "@/lib/native-map/request-admission";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url), file = url.searchParams.get("file") || "manifest";
  if (file !== "manifest" && file !== "atlas") return Response.json({ error: "알 수 없는 지도 리소스입니다." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  let lease: ReturnType<typeof acquireMapTransfer> = null;
  try {
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    lease = acquireMapTransfer(admission);
    if (!lease) return mapRateLimited();
    const assets = await getBlockAssets();
    const requestedRevision = url.searchParams.get("revision");
    if (requestedRevision && requestedRevision !== assets.revision) return Response.json({ error: "지도 리소스 버전이 변경되었습니다." }, { status: 409, headers: { "Cache-Control": "no-store" } });
    const etag = `"${assets.revision}-${file}"`;
    const headers = { "ETag": etag, "Cache-Control": requestedRevision ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate", "X-Content-Type-Options": "nosniff", "X-Map-Assets-Revision": assets.revision };
    if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
    const response = file === "manifest" ? pacedMapJson(request, assets.manifest, lease, headers)
      : new Response(pacedMapBody(new Uint8Array(assets.atlasPng), lease, request.signal), { headers: { ...headers, "Content-Type": "image/png", "Content-Length": String(assets.atlasPng.length), "X-Accel-Buffering": "no" } });
    lease = null;
    return response;
  } catch {
    return Response.json({ error: "마인크래프트 지도 텍스처를 준비하지 못했습니다." }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } });
  } finally { lease?.release(); admission?.release(); }
}
