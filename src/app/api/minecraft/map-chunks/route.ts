import { verifyInboundSignature } from "@/lib/minecraft";
import { loadedChunks, parseLoadedChunkSnapshot } from "@/lib/native-map/loaded-chunks";
export const runtime = "nodejs";
const HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
export async function POST(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "Invalid body" }, { status: 400, headers: HEADERS });
  try {
    const parts: Uint8Array[] = []; let length = 0;
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > 4 * 1024 * 1024) { await reader.cancel(); return Response.json({ error: "Snapshot too large" }, { status: 413, headers: HEADERS }); }
      parts.push(value);
    }
    const raw = Buffer.concat(parts).toString("utf8");
    if (!verifyInboundSignature(raw, request.headers.get("X-Timestamp"), request.headers.get("X-Signature"))) return Response.json({ error: "Unauthorized" }, { status: 401, headers: HEADERS });
    const body = JSON.parse(raw);
    if (body.server_id !== "main") return Response.json({ error: "Unsupported map server" }, { status: 400, headers: HEADERS });
    const snapshot = parseLoadedChunkSnapshot(body);
    if (!snapshot) return Response.json({ error: "Invalid snapshot" }, { status: 400, headers: HEADERS });
    return Response.json({ accepted: loadedChunks.update(snapshot) }, { headers: HEADERS });
  } catch { return Response.json({ error: "Invalid snapshot" }, { status: 400, headers: HEADERS }); }
  finally { reader.releaseLock(); }
}
