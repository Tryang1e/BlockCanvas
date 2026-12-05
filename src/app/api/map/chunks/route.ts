import { resolveNativeMapWorldSource, MAP_RESPONSE_HEADERS } from "@/lib/native-map/catalog";
import { defaultSavedChunkBounds, parseSavedChunkBounds, savedChunks } from "@/lib/native-map/saved-chunks";
import { MAP_BYTES_PER_SECOND, MAP_CONCURRENCY } from "@/lib/native-map/qos";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, pacedMapJson, mapBrowserCacheScope } from "@/lib/native-map/request-admission";
import { getNativeMapStore } from "@/lib/native-map/store";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { awaitMapTask, throwIfMapAborted } from "@/lib/native-map/request-abort";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";
import { mapServiceFailureHeaders } from "@/lib/native-map/service-status";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  let lease: ReturnType<typeof acquireMapTransfer> = null;
  try {
    const query = new URL(request.url).searchParams;
    const requestedBounds = parseSavedChunkBounds(query);
    const sourceRevision = query.get("sourceRevision") ?? undefined;
    if (sourceRevision !== undefined && !/^[a-f0-9]{64}$/.test(sourceRevision)) return Response.json({ available: false }, { status: 400, headers: MAP_RESPONSE_HEADERS });
    if (requestedBounds === false) return Response.json({ error: "잘못된 지도 범위입니다." }, { status: 400, headers: MAP_RESPONSE_HEADERS });
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    const source = await awaitMapTask(resolveNativeMapWorldSource(query.get("world") || ""), request.signal);
    if (!source) return Response.json({ error: "지도를 찾을 수 없습니다." }, { status: 404, headers: MAP_RESPONSE_HEADERS });
    lease = acquireMapTransfer(admission, "control");
    if (!lease) return mapRateLimited();
    const bounds = requestedBounds ?? defaultSavedChunkBounds(source.world.center);
    const useCompiler = !!source.directory && nativeMapCompilerEnabled();
    const compiled = useCompiler ? await mapCompilerCall("chunks", { directory: source.directory!, bounds, ...(sourceRevision ? { sourceRevision } : {}) }, request.signal) : null;
    // A malformed RPC response must not create a second cache owner on the web server.
    if (useCompiler && (!compiled || !Array.isArray(compiled.chunks))) throw Object.assign(new Error("Invalid map compiler response"), { code: "INVALID_RESPONSE" });
    const chunks = useCompiler ? compiled!.chunks : (source.directory ? await awaitMapTask(savedChunks.get(source.directory, bounds, request.signal), request.signal) : []);
    const metadata = compiled ? { assetsRevision: compiled.assetsRevision, metadata: compiled.metadata } :
      source.directory ? await awaitMapTask(getNativeMapStore(MC_SERVER_DIR).getMetadata(source.directory, chunks, request.signal), request.signal) : {};
    throwIfMapAborted(request.signal);
    const response = pacedMapJson(request, { available: true, source: "saved", updatedAt: Date.now(), chunks, bounds,
      ...metadata, ...(compiled?.sourceRevision ? { sourceRevision: compiled.sourceRevision } : {}), cacheScope: mapBrowserCacheScope(admission.key), batchSize: 8,
      ...(process.env.BLOCKCANVAS_MAP_ZONES === "1" ? { zoneSize: 2 } : {}),
      bytesPerSecond: MAP_BYTES_PER_SECOND, concurrency: MAP_CONCURRENCY }, lease);
    lease = null;
    return response;
  } catch (error) {
    return Response.json({ available: false, source: "saved", updatedAt: null, chunks: [] }, { status: 503, headers: { ...MAP_RESPONSE_HEADERS, ...mapServiceFailureHeaders(error) } });
  }
  finally { lease?.release(); admission?.release(); }
}
