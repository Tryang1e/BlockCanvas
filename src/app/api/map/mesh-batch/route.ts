import path from "node:path";
import { MAP_RESPONSE_HEADERS, resolveNativeMapWorldSource } from "@/lib/native-map/catalog";
import { getNativeMapStore } from "@/lib/native-map/store";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { pacedMapBody, MAP_BYTES_PER_SECOND } from "@/lib/native-map/qos";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, mapBrowserCacheScope } from "@/lib/native-map/request-admission";
import { meshETag } from "@/lib/native-map/mesh-http";
import { encodeMeshBatchHeader, MAX_ENCODED_BATCH_BYTES, MAX_MESH_BATCH_BYTES, MAX_MESH_BATCH_HEADER_BYTES, MAX_MESH_BATCH_REQUEST_BYTES, MAX_MESH_BYTES,
  validateMeshBatchRequest, type MeshBatchEntry } from "@/lib/native-map/mesh-batch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const shared = globalThis as typeof globalThis & { __bcMeshBatchAssembliesV1?: { active: number } };
const assemblies = shared.__bcMeshBatchAssembliesV1 ??= { active: 0 };
const HEADERS = { ...MAP_RESPONSE_HEADERS, Vary: "Cookie, Accept-Encoding" };
const TARGET_BATCH_PAYLOAD = 8 * 1024 * 1024;

async function requestBody(request: Request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") || "")) throw new Error("Invalid content type");
  const declared = Number(request.headers.get("Content-Length") || "0");
  if (!Number.isSafeInteger(declared) || declared < 0 || declared > MAX_MESH_BATCH_REQUEST_BYTES || !request.body) throw new Error("Invalid request size");
  const reader = request.body.getReader(), parts: Uint8Array[] = [];
  let bytes = 0, timedOut = false;
  const abort = () => { void reader.cancel().catch(() => {}); };
  const timer = setTimeout(() => { timedOut = true; abort(); }, 5000);
  request.signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      if (request.signal.aborted || timedOut) throw new Error("Request cancelled");
      const { value, done } = await reader.read();
      if (request.signal.aborted || timedOut) throw new Error("Request cancelled");
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_MESH_BATCH_REQUEST_BYTES) throw new Error("Request too large");
      parts.push(value);
    }
    return validateMeshBatchRequest(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, bytes))));
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { clearTimeout(timer); request.signal.removeEventListener("abort", abort); reader.releaseLock(); }
}

export async function POST(request: Request) {
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  let lease: ReturnType<typeof acquireMapTransfer> = null, assembling = false;
  try {
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    let batch;
    try { batch = await requestBody(request); }
    catch { return Response.json({ error: "잘못된 지도 묶음 요청입니다." }, { status: 400, headers: HEADERS }); }
    // Authorize once before reading any source/cache. The store revalidates exact canonical paths per chunk.
    const source = await resolveNativeMapWorldSource(batch.world);
    if (!source?.directory) return Response.json({ error: "지도를 찾을 수 없습니다." }, { status: 404, headers: HEADERS });
    // Artifact encoding is explicit and independent of HTTP Content-Encoding. Chromium ignores
    // gzip members after the first, so the browser decompresses each bounded cached member itself.
    const encoding = batch.encoding ?? "gzip";
    if (assemblies.active >= 2) return mapRateLimited();
    lease = acquireMapTransfer(admission);
    if (!lease) return mapRateLimited();
    assemblies.active++; assembling = true;
    const compiler = nativeMapCompilerEnabled(), store = compiler ? null : getNativeMapStore(MC_SERVER_DIR), entries: MeshBatchEntry[] = [], payloads: Buffer[] = [];
    let assetsRevision = "", decodedPayloadBytes = 0, encodedPayloadBytes = 0;
    for (const item of batch.chunks) {
      if (request.signal.aborted) throw new Error("Batch request cancelled");
      // An unusually large first mesh is still useful; defer its neighbours rather than truncate geometry.
      if (decodedPayloadBytes >= TARGET_BATCH_PAYLOAD) { entries.push({ x: item.x, z: item.z, status: "busy", bytes: 0, retryAfter: 1 }); continue; }
      const file = path.join(source.directory, `r.${Math.floor(item.x / 32)}.${Math.floor(item.z / 32)}.mca`);
      const options = { encoding, ifNoneMatch: item.revision && item.assetsRevision ? meshETag(item.assetsRevision, item.revision) : undefined };
      const result = compiler ? await mapCompilerCall("mesh", { file, x: item.x, z: item.z, options }, request.signal) : await store!.get(file, item.x, item.z, options);
      if (request.signal.aborted) throw new Error("Batch request cancelled");
      if (result.status === "ready" || result.status === "not-modified") {
        if (assetsRevision && assetsRevision !== result.assetsRevision) throw new Error("Batch atlas changed");
        assetsRevision = result.assetsRevision;
        if (result.status === "not-modified") {
          entries.push({ x: item.x, z: item.z, status: "not-modified", bytes: 0, revision: result.revision });
          continue;
        }
        if (!Number.isSafeInteger(result.rawBytes) || result.rawBytes < 64 || result.rawBytes > MAX_MESH_BYTES || result.encoding !== encoding) throw new Error("Invalid stored batch payload");
        if (decodedPayloadBytes + result.rawBytes + 8 + MAX_MESH_BATCH_HEADER_BYTES > MAX_MESH_BATCH_BYTES || encodedPayloadBytes + result.bytes.byteLength + MAX_MESH_BATCH_HEADER_BYTES + 1024 > MAX_ENCODED_BATCH_BYTES) {
          entries.push({ x: item.x, z: item.z, status: "busy", bytes: 0, retryAfter: 1 }); continue;
        }
        entries.push({ x: item.x, z: item.z, status: "ready", bytes: result.rawBytes, wireBytes: result.bytes.byteLength, encoding, revision: result.revision });
        payloads.push(result.bytes); decodedPayloadBytes += result.rawBytes; encodedPayloadBytes += result.bytes.byteLength;
      } else entries.push({ x: item.x, z: item.z, status: result.status, bytes: 0, ...(result.status === "missing" ? {} : { retryAfter: result.status === "queued" ? 1 : 5 }) });
    }
    const cacheScope = mapBrowserCacheScope(admission.key);
    const prefix = encodeMeshBatchHeader({ version: 2, world: batch.world, cacheScope, assetsRevision,
      entries: entries.map(entry => ({ ...entry, wireBytes: entry.wireBytes ?? 0, encoding })) });
    if (request.signal.aborted) throw new Error("Batch request cancelled");
    const bytes = Buffer.concat([prefix, ...payloads]);
    if (bytes.byteLength > MAX_ENCODED_BATCH_BYTES) throw new Error("Batch response exceeds budget");
    const transfer = lease;
    let released = false;
    const boundedLease = { ...transfer, release: () => {
      if (released) return;
      released = true; assemblies.active--; transfer.release();
    } };
    // The counter bounds live response buffers, including time spent waiting for shared QoS.
    // Its ownership follows the transfer lease until completion, cancellation or expiry.
    lease = null; assembling = false;
    try {
      const body = pacedMapBody(bytes, boundedLease, request.signal);
      return new Response(body, { headers: { ...HEADERS, "Content-Type": "application/vnd.blockcanvas.mesh-batch",
        "Content-Length": String(bytes.byteLength), "X-Map-Decoded-Length": String(bytes.byteLength), "X-Map-Cache-Scope": cacheScope,
        "X-Map-Assets-Revision": assetsRevision, "X-Map-Bytes-Per-Second": String(MAP_BYTES_PER_SECOND), "X-Accel-Buffering": "no" } });
    } catch (error) { boundedLease.release(); throw error; }
  } catch { return Response.json({ error: "지도 묶음을 불러올 수 없습니다." }, { status: 503, headers: { ...HEADERS, "Retry-After": "5" } }); }
  finally { if (assembling) assemblies.active--; lease?.release(); admission?.release(); }
}
