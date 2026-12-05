import { pacedMapBody } from "./qos";
import { acquireMapTransfer, mapRateLimited } from "./request-admission";
/** Call only after world authorization and a successful read-only saved-region render. */
export function regionMapResponse(request: Request, bytes: Uint8Array, headers: Record<string, string>, viewer: { key: string; weight: number }) {
  const lease = acquireMapTransfer(viewer);
  if (!lease) return mapRateLimited();
  return new Response(pacedMapBody(bytes, lease, request.signal), { headers: { ...headers, "X-Accel-Buffering": "no" } });
}
