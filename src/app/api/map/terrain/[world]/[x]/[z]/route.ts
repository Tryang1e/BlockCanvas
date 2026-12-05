import { MAP_RESPONSE_HEADERS, parseRegionCoordinate, resolveNativeRegion } from "@/lib/native-map/catalog";
import { getNativeTerrainStore } from "@/lib/native-map/terrain-store";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { regionMapResponse } from "@/lib/native-map/region-response";
import { admitMapRequest, mapRateLimited } from "@/lib/native-map/request-admission";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ world: string; x: string; z: string }> }) {
  const { world, x: rawX, z: rawZ } = await context.params;
  const x = parseRegionCoordinate(rawX), z = parseRegionCoordinate(rawZ);
  if (x === null || z === null) return Response.json({ error: "잘못된 지도 좌표입니다." }, { status: 400, headers: MAP_RESPONSE_HEADERS });
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  try {
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    // Recheck access before consulting even a previously generated terrain cache.
    const file = await resolveNativeRegion(world, x, z);
    if (!file) return Response.json({ error: "지도 지형을 찾을 수 없습니다." }, { status: 404, headers: MAP_RESPONSE_HEADERS });
    const result = await getNativeTerrainStore(MC_SERVER_DIR).get(file);
    if (result.status === "ready") return regionMapResponse(request, result.bytes,
      { ...MAP_RESPONSE_HEADERS, "Content-Type": "application/vnd.blockcanvas.terrain", "X-Map-Updated-At": String(result.modifiedAt), "X-Map-Ground-Y": String(result.groundY) }, admission);
    const status = result.status === "missing" ? 404 : result.status === "queued" ? 202 : 503;
    return Response.json({ state: result.status }, { status, headers: { ...MAP_RESPONSE_HEADERS, ...(status !== 404 ? { "Retry-After": status === 202 ? "1" : "5" } : {}) } });
  } catch {
    return Response.json({ error: "지도 지형을 불러올 수 없습니다." }, {
      status: 503, headers: { ...MAP_RESPONSE_HEADERS, "Retry-After": "5" },
    });
  } finally { admission?.release(); }
}
