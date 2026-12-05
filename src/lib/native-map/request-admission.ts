import { MAP_RESPONSE_HEADERS } from "./catalog";
import { mapRequests, mapTransfers, pacedMapBody, MAP_BYTES_PER_SECOND } from "./qos";
import { mapViewer } from "./qos-viewer";
import { openDownloadSession, downloadThrottleBytesPerSec } from "@/lib/uploadThrottle";
import { awaitMapTask } from "./request-abort";
export { mapBrowserCacheScope } from "./cache-scope";

export function mapRateLimited() {
  return Response.json({ state: "rate_limited" }, { status: 429, headers: { ...MAP_RESPONSE_HEADERS, "Retry-After": "1" } });
}

export async function admitMapRequest(request: Request) {
  if (request.signal.aborted) return null;
  // This global gate precedes session/database work; identity never replaces world authorization.
  const slot = mapRequests.acquire();
  if (!slot) return null;
  let released = false;
  const release = () => {
    if (released) return;
    released = true; request.signal.removeEventListener("abort", release); slot.release();
  };
  request.signal.addEventListener("abort", release, { once: true });
  try {
    const { key, weight } = await awaitMapTask(mapViewer(request), request.signal);
    if (request.signal.aborted || !slot.identify(key)) { release(); return null; }
    return { key, weight, signal: request.signal, release };
  } catch (error) { release(); if (request.signal.aborted) return null; throw error; }
}

export function acquireMapTransfer(viewer: { key: string; weight: number; signal?: AbortSignal }, kind: "data" | "control" = "data") {
  const { key, weight, signal } = viewer;
  if (signal?.aborted) return null;
  const lease = mapTransfers.acquire(key, kind);
  if (!lease) return null;
  try {
    // File-download routes use raw profile IDs; keep the same identity across map and files.
    const session = openDownloadSession(weight, key.startsWith("account:") ? key.slice(8) : key);
    let released = false;
    const release = () => {
      if (released) return;
      released = true; signal?.removeEventListener("abort", release); session?.end(); lease.release();
    };
    // Metadata/database preparation happens before pacedMapBody exists. Bind
    // cancellation at acquisition so an abandoned request cannot retain the
    // viewer's only control slot while the replacement request retries.
    signal?.addEventListener("abort", release, { once: true });
    if (signal?.aborted) { release(); return null; }
    return { reserve: lease.reserve, gate: session?.gate, release };
  } catch (error) { lease.release(); throw error; }
}

/** Acquire before computing a large response; callers transfer lease ownership here. */
export function pacedMapJson(request: Request, data: unknown, lease: NonNullable<ReturnType<typeof acquireMapTransfer>>, headers: Record<string, string> = MAP_RESPONSE_HEADERS) {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    return new Response(pacedMapBody(bytes, lease, request.signal), { headers: { ...headers,
      "Content-Type": "application/json", "Content-Length": String(bytes.byteLength), "X-Accel-Buffering": "no",
      "X-Map-Bytes-Per-Second": String(MAP_BYTES_PER_SECOND), "X-Map-Global-Bytes-Per-Second": String(downloadThrottleBytesPerSec()),
    } });
  } catch (error) { lease.release(); throw error; }
}
