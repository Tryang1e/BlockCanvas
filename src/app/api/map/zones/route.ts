import { MAP_RESPONSE_HEADERS, resolveNativeMapWorldSource } from "@/lib/native-map/catalog";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, mapBrowserCacheScope, pacedMapJson } from "@/lib/native-map/request-admission";
import { getNativeMapZoneStore, nativeMapZonesEnabled } from "@/lib/native-map/zone-runtime";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";
import { validZoneCoordinate } from "@/lib/native-map/zone-mesh";
import { awaitMapTask, throwIfMapAborted } from "@/lib/native-map/request-abort";
import { mapServiceFailureHeaders } from "@/lib/native-map/service-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const HEADERS = { ...MAP_RESPONSE_HEADERS, Vary: "Cookie" };

async function parseBody(request: Request) {
  throwIfMapAborted(request.signal);
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") || "") || !request.body || !Number.isSafeInteger(declared) || declared < 0 || declared > 8192) throw new Error("Invalid body");
  const reader = request.body.getReader(), parts: Uint8Array[] = [];
  let size = 0, expired = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const timer = setTimeout(() => { expired = true; cancel(); }, 5000);
  request.signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (expired || request.signal.aborted) throw new Error("Cancelled body");
      if (done) break;
      size += value.length; if (size > 8192) throw new Error("Large body"); parts.push(value);
    }
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
    if (input?.sourceRevision !== undefined && (typeof input.sourceRevision !== "string" || !/^[a-f0-9]{64}$/.test(input.sourceRevision))) throw new Error("Invalid source revision");
    if (!input || input.format !== undefined && input.format !== 2 || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(input.world) || !Array.isArray(input.zones) || input.zones.length < 1 || input.zones.length > 32) throw new Error("Invalid zones");
    const seen = new Set<string>();
    const zones = input.zones.map((zone: { x: number; z: number }) => {
      if (!zone || !validZoneCoordinate(zone.x) || !validZoneCoordinate(zone.z) || seen.has(`${zone.x}:${zone.z}`)) throw new Error("Invalid zone coordinate");
      seen.add(`${zone.x}:${zone.z}`); return { x: zone.x, z: zone.z };
    });
    return { world: input.world as string, zones, ...(input.format === 2 ? { format: 2 as const } : {}), ...(input.sourceRevision ? { sourceRevision: input.sourceRevision as string } : {}) };
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { clearTimeout(timer); request.signal.removeEventListener("abort", cancel); reader.releaseLock(); }
}

export async function POST(request: Request) {
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null, lease: ReturnType<typeof acquireMapTransfer> = null;
  try {
    if (!nativeMapZonesEnabled()) return new Response(null, { status: 404, headers: HEADERS });
    admission = await admitMapRequest(request); if (!admission) return mapRateLimited();
    let input;
    try { input = await awaitMapTask(parseBody(request), request.signal); } catch { return Response.json({ error: "잘못된 지도 구역 요청입니다." }, { status: 400, headers: HEADERS }); }
    const source = await awaitMapTask(resolveNativeMapWorldSource(input.world), request.signal);
    if (!source?.directory) return new Response(null, { status: 404, headers: HEADERS });
    lease = acquireMapTransfer(admission, "control"); if (!lease) return mapRateLimited();
    const result = nativeMapCompilerEnabled() ? await mapCompilerCall("manifest", { directory: source.directory, zones: input.zones, ...(input.format ? { format: input.format } : {}), ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}) }, request.signal) :
      await awaitMapTask(getNativeMapZoneStore().manifest(source.directory, input.zones, request.signal, input.format ?? 1), request.signal);
    throwIfMapAborted(request.signal);
    const cacheScope = mapBrowserCacheScope(admission.key);
    const response = pacedMapJson(request, { version: 1, world: input.world, cacheScope, ...result }, lease, { ...HEADERS, "X-Map-Cache-Scope": cacheScope });
    lease = null; return response;
  } catch (error) { return new Response(null, { status: 503, headers: { ...HEADERS, ...mapServiceFailureHeaders(error) } }); }
  finally { lease?.release(); admission?.release(); }
}
