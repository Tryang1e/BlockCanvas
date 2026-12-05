import { MAP_RESPONSE_HEADERS, resolveNativeMapWorldSource } from "@/lib/native-map/catalog";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, mapBrowserCacheScope } from "@/lib/native-map/request-admission";
import { pacedMapBody, MAP_BYTES_PER_SECOND } from "@/lib/native-map/qos";
import { getNativeMapZoneStore, nativeMapZonesEnabled } from "@/lib/native-map/zone-runtime";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";
import { meshETag, selectMeshEncoding } from "@/lib/native-map/mesh-http";
import { validZoneCoordinate } from "@/lib/native-map/zone-mesh";
import { MAP_SERVICE_ERROR_HEADER, mapServiceFailureHeaders } from "@/lib/native-map/service-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const HEADERS = { ...MAP_RESPONSE_HEADERS, Vary: "Cookie, Accept-Encoding" };
const shared = globalThis as typeof globalThis & { __bcZonePageTransfersV1?: { active: number } };
const transfers = shared.__bcZonePageTransfersV1 ??= { active: 0 };

export async function GET(request: Request, context: { params: Promise<{ world: string; zoneX: string; zoneZ: string; revision: string }> }) {
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null, lease: ReturnType<typeof acquireMapTransfer> = null, reserved = false;
  try {
    if (!nativeMapZonesEnabled()) return new Response(null, { status: 404, headers: HEADERS });
    const { world, zoneX, zoneZ, revision } = await context.params;
    const x = Number(zoneX), z = Number(zoneZ);
    if (!/^-?(?:0|[1-9]\d*)$/.test(zoneX) || !/^-?(?:0|[1-9]\d*)$/.test(zoneZ) || !validZoneCoordinate(x) || !validZoneCoordinate(z) || !/^[a-f0-9]{64}$/.test(revision)) return new Response(null, { status: 400, headers: HEADERS });
    admission = await admitMapRequest(request); if (!admission) return mapRateLimited();
    const source = await resolveNativeMapWorldSource(world);
    if (!source?.directory) return new Response(null, { status: 404, headers: HEADERS });
    const encoding = selectMeshEncoding(request.headers.get("Accept-Encoding"));
    if (!encoding) return new Response(null, { status: 406, headers: HEADERS });
    if (transfers.active >= 2) return mapRateLimited();
    lease = acquireMapTransfer(admission); if (!lease) return mapRateLimited();
    transfers.active++; reserved = true;
    const ifNoneMatch = request.headers.get("If-None-Match");
    const result = nativeMapCompilerEnabled() ? await mapCompilerCall("page", { directory: source.directory, x, z, revision, encoding, ifNoneMatch }, request.signal) :
      await getNativeMapZoneStore().page(source.directory, x, z, revision, encoding, ifNoneMatch);
    if (request.signal.aborted) throw new Error("Cancelled zone page");
    const scope = mapBrowserCacheScope(admission.key), headers = { ...HEADERS, "X-Map-Cache-Scope": scope };
    if (result.status === "queued" || result.status === "busy" || result.status === "stale") return new Response(null, {
      status: result.status === "queued" ? 202 : result.status === "stale" ? 409 : 503,
      headers: { ...headers, "Retry-After": "1", [MAP_SERVICE_ERROR_HEADER]: result.status === "queued" ? "pending" : result.status === "stale" ? "source_changed" : "processor_busy" },
    });
    const validated = { ...headers, "X-Map-Assets-Revision": result.assetsRevision, "X-Map-Revision": result.revision, ETag: meshETag(result.assetsRevision, result.revision) };
    if (result.status === "not-modified") return new Response(null, { status: 304, headers: validated });
    const transfer = lease; let released = false;
    const bounded = { ...transfer, release: () => { if (!released) { released = true; transfers.active--; transfer.release(); } } };
    lease = null; reserved = false;
    try {
      return new Response(pacedMapBody(result.bytes, bounded, request.signal), { headers: { ...validated, "Content-Type": "application/vnd.blockcanvas.zone",
        "Content-Length": String(result.bytes.length), "X-Map-Decoded-Length": String(result.rawBytes), "X-Map-Bytes-Per-Second": String(MAP_BYTES_PER_SECOND),
        "X-Accel-Buffering": "no", ...(result.encoding === "identity" ? {} : { "Content-Encoding": result.encoding }) } });
    } catch (error) { bounded.release(); throw error; }
  } catch (error) { return new Response(null, { status: 503, headers: { ...HEADERS, ...mapServiceFailureHeaders(error) } }); }
  finally { if (reserved) transfers.active--; lease?.release(); admission?.release(); }
}
