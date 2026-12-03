import { resolveNativeMapWorldSource, MAP_RESPONSE_HEADERS } from "@/lib/native-map/catalog";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, pacedMapJson, mapBrowserCacheScope } from "@/lib/native-map/request-admission";
import { getNativeMapStore } from "@/lib/native-map/store";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { awaitMapTask, throwIfMapAborted } from "@/lib/native-map/request-abort";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";
import { getWorldSourceProofCache } from "@/lib/native-map/world-source-proof";
import { mapServiceFailureHeaders } from "@/lib/native-map/service-status";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null, lease: ReturnType<typeof acquireMapTransfer> = null;
  try {
    const world = new URL(request.url).searchParams.get("world") || "";
    if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(world)) return Response.json({ available: false }, { status: 400, headers: MAP_RESPONSE_HEADERS });
    admission = await admitMapRequest(request); if (!admission) return mapRateLimited();
    const source = await awaitMapTask(resolveNativeMapWorldSource(world), request.signal);
    if (!source?.directory) return Response.json({ available: false }, { status: 404, headers: MAP_RESPONSE_HEADERS });
    lease = acquireMapTransfer(admission, "control"); if (!lease) return mapRateLimited();
    const result = nativeMapCompilerEnabled() ? await mapCompilerCall("coverage", { directory: source.directory }, request.signal) :
      { ...await awaitMapTask(getWorldSourceProofCache(MC_SERVER_DIR).get(source.directory), request.signal), assetsRevision: await awaitMapTask(getNativeMapStore(MC_SERVER_DIR).artifactAssetsRevision(), request.signal) };
    throwIfMapAborted(request.signal);
    const serverNow = Date.now();
    if (result.status === "ready" && (result.proof.checkedAt > serverNow || result.proof.expiresAt <= serverNow)) throw new Error("Expired map source proof");
    const cacheScope = mapBrowserCacheScope(admission.key);
    if (result.status === "ready" && !/^[a-f0-9]{64}$/.test(result.assetsRevision)) throw new Error("Invalid map assets");
    const status = result.status === "ready" ? 200 : result.status === "pending" ? 202 : 503;
    const headers = { ...MAP_RESPONSE_HEADERS, "X-Map-Cache-Scope": cacheScope, ...(status === 200 ? {} : { "Retry-After": "1" }) };
    const body = result.status === "ready" ? { version: 1, available: true, world, cacheScope, assetsRevision: result.assetsRevision, ...result.proof, serverNow } :
      { version: 1, available: false, world, cacheScope, serverNow };
    const response = pacedMapJson(request, body, lease, headers); lease = null;
    return status === 200 ? response : new Response(response.body, { status, headers: response.headers });
  } catch (error) {
    return Response.json({ available: false }, { status: 503, headers: { ...MAP_RESPONSE_HEADERS, ...mapServiceFailureHeaders(error) } });
  } finally { lease?.release(); admission?.release(); }
}
