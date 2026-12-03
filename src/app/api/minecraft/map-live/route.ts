import { verifyInboundSignature } from "@/lib/minecraft";
import { parseMapLiveSnapshot, setMapLiveSnapshot } from "@/lib/presence";

export const runtime = "nodejs";
const HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const MAX_BODY_BYTES = 256 * 1024;

/** Map telemetry only: no database activity, identity, quest or ordinary presence writes. */
export async function POST(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "Invalid body" }, { status: 400, headers: HEADERS });
  try {
    const parts: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        return Response.json({ error: "Snapshot too large" }, { status: 413, headers: HEADERS });
      }
      parts.push(value);
    }
    const raw = Buffer.concat(parts).toString("utf8");
    if (!verifyInboundSignature(raw, request.headers.get("X-Timestamp"), request.headers.get("X-Signature"))) {
      return Response.json({ error: "Unauthorized" }, { status: 401, headers: HEADERS });
    }
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || (body as Record<string, unknown>).server_id !== "main") {
      return Response.json({ error: "Unsupported map server" }, { status: 400, headers: HEADERS });
    }
    const snapshot = parseMapLiveSnapshot(body);
    if (!snapshot) return Response.json({ error: "Invalid snapshot" }, { status: 400, headers: HEADERS });
    if (!setMapLiveSnapshot(snapshot)) return Response.json({ error: "Stale snapshot" }, { status: 409, headers: HEADERS });
    return Response.json({ accepted: true }, { headers: HEADERS });
  } catch {
    return Response.json({ error: "Invalid snapshot" }, { status: 400, headers: HEADERS });
  } finally {
    reader.releaseLock();
  }
}
