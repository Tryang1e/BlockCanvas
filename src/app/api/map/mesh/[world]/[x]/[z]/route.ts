import { MAP_RESPONSE_HEADERS, resolveNativeRegion } from "@/lib/native-map/catalog";
import { getNativeMapStore } from "@/lib/native-map/store";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { pacedMapBody, MAP_BYTES_PER_SECOND } from "@/lib/native-map/qos";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, mapBrowserCacheScope } from "@/lib/native-map/request-admission";
import { meshETag, matchesMeshETag, selectMeshEncoding } from "@/lib/native-map/mesh-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function coordinate(value: string) {
  if (!/^-?\d{1,7}$/.test(value)) return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && Math.abs(result) <= 1_875_000 ? result : null;
}
export async function GET(request: Request, context: { params: Promise<{ world: string; x: string; z: string }> }) {
  const { world, x: rawX, z: rawZ } = await context.params;
  const x = coordinate(rawX), z = coordinate(rawZ);
  if (x === null || z === null) return Response.json({ error: "잘못된 청크 좌표입니다." }, { status: 400, headers: MAP_RESPONSE_HEADERS });
  let lease: ReturnType<typeof acquireMapTransfer> = null;
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  try {
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    // Authorization is evaluated even for disk cache hits. Private geometry never goes under public/.
    const file = await resolveNativeRegion(world, Math.floor(x / 32), Math.floor(z / 32));
    if (!file) return Response.json({ error: "지도 청크를 찾을 수 없습니다." }, { status: 404, headers: MAP_RESPONSE_HEADERS });
    const encoding = selectMeshEncoding(request.headers.get("Accept-Encoding"));
    const headers = { ...MAP_RESPONSE_HEADERS, Vary: "Cookie, Accept-Encoding" };
    if (!encoding) return Response.json({ error: "지원되는 지도 압축 형식이 없습니다." }, { status: 406, headers });
    lease = acquireMapTransfer(admission);
    if (!lease) return mapRateLimited();
    // The store validates the saved MCA slot and its content hash even on cache hits.
    // It reads existing files only; a missing slot returns 404 without loading/generating game chunks.
    const conditionalTag = request.headers.get("If-None-Match");
    const options = { ifNoneMatch: conditionalTag, encoding };
    const result = nativeMapCompilerEnabled() ? await mapCompilerCall("mesh", { file, x, z, options }, request.signal) :
      await getNativeMapStore(MC_SERVER_DIR).get(file, x, z, options);
    if (result.status === "ready" || result.status === "not-modified") {
      // Revalidate authorization and saved source above before honoring a browser-held mesh.
      const etag = meshETag(result.assetsRevision, result.revision);
      const cacheScope = mapBrowserCacheScope(admission.key);
      if (result.status === "not-modified" || matchesMeshETag(conditionalTag, result.assetsRevision, result.revision)) {
        return new Response(null, { status: 304, headers: { ...headers, ETag: etag,
          "X-Map-Revision": result.revision, "X-Map-Assets-Revision": result.assetsRevision, "X-Map-Cache-Scope": cacheScope } });
      }
      const body = pacedMapBody(result.bytes, lease, request.signal);
      lease = null; // The body owns the lease until completion/cancellation.
      return new Response(body, {
        headers: { ...headers, ETag: etag, "Content-Type": "application/vnd.blockcanvas.mesh", "X-Map-Revision": result.revision,
          ...(result.encoding && result.encoding !== "identity" ? { "Content-Encoding": result.encoding } : {}),
          "X-Map-Decoded-Length": String(result.rawBytes ?? result.bytes.byteLength),
          "X-Map-Assets-Revision": result.assetsRevision, "X-Map-Updated-At": String(result.modifiedAt), "X-Map-Cache-Scope": cacheScope,
          "X-Map-Bytes-Per-Second": String(MAP_BYTES_PER_SECOND), "Content-Length": String(result.bytes.byteLength), "X-Accel-Buffering": "no" },
      });
    }
    const status = result.status === "missing" ? 404 : result.status === "queued" ? 202 : 503;
    return Response.json({ state: result.status }, { status, headers: { ...MAP_RESPONSE_HEADERS, ...(status !== 404 ? { "Retry-After": status === 202 ? "1" : "5" } : {}) } });
  } catch {
    return Response.json({ error: "지도 청크를 불러올 수 없습니다." }, { status: 503, headers: { ...MAP_RESPONSE_HEADERS, "Retry-After": "5" } });
  } finally { lease?.release(); admission?.release(); }
}
