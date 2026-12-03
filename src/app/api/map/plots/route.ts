import { getAuthorizedMapWorld, MAP_RESPONSE_HEADERS } from "@/lib/native-map/catalog";
import { getNativeMapPlots, isPublicPlotWorld } from "@/lib/native-map/plots";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, pacedMapJson } from "@/lib/native-map/request-admission";
import { awaitMapTask, throwIfMapAborted } from "@/lib/native-map/request-abort";
import { mapServiceFailureHeaders } from "@/lib/native-map/service-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const world = new URL(request.url).searchParams.get("world");
  if (!world || !isPublicPlotWorld(world)) {
    return Response.json({ error: "플롯 지도를 찾을 수 없습니다." }, { status: 404, headers: MAP_RESPONSE_HEADERS });
  }
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  let lease: ReturnType<typeof acquireMapTransfer> = null;
  try {
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    throwIfMapAborted(request.signal);
    // Authorization remains ahead of cache hits and shared in-flight upstream requests.
    if (!await awaitMapTask(getAuthorizedMapWorld(world), request.signal)) {
      return Response.json({ error: "플롯 지도를 찾을 수 없습니다." }, { status: 404, headers: MAP_RESPONSE_HEADERS });
    }
    throwIfMapAborted(request.signal);
    lease = acquireMapTransfer(admission, "control");
    if (!lease) return mapRateLimited();
    const plots = await awaitMapTask(getNativeMapPlots(world), request.signal);
    throwIfMapAborted(request.signal);
    const response = pacedMapJson(request, plots, lease);
    lease = null;
    return response;
  } catch (error) {
    return Response.json({ error: "플롯 정보를 불러올 수 없습니다." }, { status: 503, headers: { ...MAP_RESPONSE_HEADERS, ...mapServiceFailureHeaders(error) } });
  } finally { lease?.release(); admission?.release(); }
}
