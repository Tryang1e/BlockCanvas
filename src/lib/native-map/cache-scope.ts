import { createHash } from "node:crypto";

/** A cache namespace, never an authorization token. Every reuse still requires a mesh request. */
export function mapBrowserCacheScope(viewerKey: string) {
  return createHash("sha256").update(`blockcanvas-map-cache-v1:${viewerKey}`).digest("hex");
}
