import { verifyInboundSignature } from "@/lib/minecraft";
import { parseMapDirtySnapshot } from "@/lib/native-map/dirty-chunks";
import { mapCompilerCall, nativeMapCompilerEnabled } from "@/lib/native-map/compiler-client";

export const runtime = "nodejs";
const HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const shared = globalThis as typeof globalThis & { __bcMapDirtyRequests?: { active: number } };
const inflight = shared.__bcMapDirtyRequests ??= { active: 0 };
export async function POST(request: Request) {
  if (!nativeMapCompilerEnabled()) return Response.json({ accepted: false }, { status: 503, headers: HEADERS });
  if (inflight.active >= 2) return Response.json({ accepted: false }, { status: 503, headers: { ...HEADERS, "Retry-After": "2" } });
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "Invalid body" }, { status: 400, headers: HEADERS });
  inflight.active++;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => {}); }, 5000);
  try {
    const parts: Uint8Array[] = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (timedOut || request.signal.aborted) throw new Error("Aborted body");
      if (done) break;
      size += value.byteLength;
      if (size > 128 * 1024) { await reader.cancel(); return Response.json({ error: "Snapshot too large" }, { status: 413, headers: HEADERS }); }
      parts.push(value);
    }
    const raw = Buffer.concat(parts, size).toString("utf8");
    if (!verifyInboundSignature(raw, request.headers.get("X-Timestamp"), request.headers.get("X-Signature"))) return Response.json({ error: "Unauthorized" }, { status: 401, headers: HEADERS });
    let input;
    try { input = parseMapDirtySnapshot(JSON.parse(raw)); } catch { /* Invalid payload below. */ }
    if (!input) return Response.json({ error: "Invalid snapshot" }, { status: 400, headers: HEADERS });
    const result = await mapCompilerCall("dirty", input, request.signal);
    return Response.json(result, { headers: HEADERS });
  } catch (error) {
    const conflict = error && typeof error === "object" && "code" in error && error.code === "DIRTY_CONFLICT";
    return Response.json({ accepted: false }, { status: conflict ? 409 : 503, headers: HEADERS });
  } finally { clearTimeout(timer); reader.releaseLock(); inflight.active--; }
}
