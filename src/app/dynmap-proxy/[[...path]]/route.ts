import type { NextRequest } from "next/server";
import { Readable } from "node:stream";
import { dynmapResource, DYNMAP_URLS, filterDynmapConfiguration, filterDynmapUpdate, sanitizeDynmapMarkers } from "@/lib/dynmap";
import { getAuthorizedMapWorld, listAuthorizedMapWorlds } from "@/lib/native-map/catalog";
import { mapViewer } from "@/lib/native-map/qos-viewer";
import { openDownloadSession, throttledReadable } from "@/lib/uploadThrottle";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const PRIVATE = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff" };
const globals = globalThis as typeof globalThis & { __bcDynmapProxy?: { active: number } };
const requests = globals.__bcDynmapProxy ??= { active: 0 };
const MAX_RESPONSE = 4 * 1024 * 1024;

function error(status: number, message: string, html = false): Response {
  return html ? new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><title>지도 안내</title><body style="font:14px sans-serif;padding:24px">${message}</body></html>`, { status, headers: { ...PRIVATE, "Content-Type": "text/html; charset=utf-8" } })
    : Response.json({ error: message }, { status, headers: PRIVATE });
}

async function boundedBody(response: Response): Promise<Uint8Array> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE) { await response.body?.cancel(); throw new Error("Oversized Dynmap response"); }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > MAX_RESPONSE) throw new Error("Oversized Dynmap response");
      chunks.push(item.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

/** Same-origin, read-only Dynmap. Authorization precedes every private response, including 304s. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  const resource = dynmapResource(path);
  if (!resource) return error(404, "지도 파일을 찾을 수 없습니다.");
  if (requests.active >= 64) return new Response(null, { status: 503, headers: { ...PRIVATE, "Retry-After": "2" } });
  requests.active++;
  let streaming = false, released = false;
  const release = () => { if (!released) { released = true; requests.active--; } };
  try {
    const requestedWorld = resource.world || (resource.kind === "html" ? req.nextUrl.searchParams.get("worldname") : null);
    if (requestedWorld && !await getAuthorizedMapWorld(requestedWorld)) return error(404, "이 월드는 표시할 수 없습니다. 로그인 또는 월드 접근 권한을 확인해 주세요.", resource.kind === "html");
    if (resource.kind === "bootstrap") return new Response(`var config = ${JSON.stringify({ url: DYNMAP_URLS })};`, { headers: { ...PRIVATE, "Content-Type": "text/javascript; charset=utf-8" } });
    const base = new URL(process.env.DYNMAP_INTERNAL_URL || "http://localhost:8123");
    // Only the explicitly configured service is contacted; neither paths nor redirects can select another host.
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) throw new Error("Invalid Dynmap origin");
    const upstreamUrl = new URL(`${base.pathname.replace(/\/$/, "")}/${resource.path}`, base.origin);
    const headers = new Headers();
    const cacheable = resource.kind === "static" || resource.kind === "tile";
    if (cacheable) {
      const etag = req.headers.get("if-none-match");
      if (etag) headers.set("If-None-Match", etag);
      const modified = req.headers.get("if-modified-since");
      if (modified) headers.set("If-Modified-Since", modified);
    }
    const upstream = await fetch(upstreamUrl, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.any([req.signal, AbortSignal.timeout(15_000)]) });
    const responseHeaders = new Headers(PRIVATE);
    // Private browser storage is permitted, but every reuse must recheck authorization and the upstream ETag.
    if (cacheable) responseHeaders.set("Cache-Control", resource.world ? "private, no-cache" : "public, max-age=3600");
    const etag = upstream.headers.get("etag");
    if (cacheable && etag) responseHeaders.set("ETag", etag);
    const modified = upstream.headers.get("last-modified");
    if (cacheable && modified) responseHeaders.set("Last-Modified", modified);
    if (upstream.status === 304 && cacheable) return new Response(null, { status: 304, headers: responseHeaders });
    if (!upstream.ok) { await upstream.body?.cancel(); return error(upstream.status === 404 ? 404 : 502, "Dynmap 지도를 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.", resource.kind === "html"); }
    let bytes = await boundedBody(upstream);
    if (resource.kind === "markers") {
      bytes = new TextEncoder().encode(JSON.stringify(sanitizeDynmapMarkers(JSON.parse(new TextDecoder().decode(bytes)))));
      responseHeaders.set("Content-Type", "application/json; charset=utf-8");
    } else if (resource.kind === "configuration" || resource.kind === "update") {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid Dynmap payload");
      const allowed = new Set((await listAuthorizedMapWorlds()).map(world => world.name));
      const payload = resource.kind === "configuration" ? filterDynmapConfiguration(parsed as Record<string, unknown>, allowed) : filterDynmapUpdate(parsed as Record<string, unknown>, allowed, resource.world!);
      bytes = new TextEncoder().encode(JSON.stringify(payload));
      responseHeaders.set("Content-Type", "application/json; charset=utf-8");
    } else if (resource.kind === "html") {
      const html = new TextDecoder().decode(bytes).replace(/<head([^>]*)>/i, '<head$1><base href="/dynmap-proxy/"><script defer src="/dynmap-controls.js"></script>');
      bytes = new TextEncoder().encode(html);
      responseHeaders.set("Content-Type", "text/html; charset=utf-8");
    } else {
      const type = upstream.headers.get("content-type") || "application/octet-stream";
      if ((resource.kind === "tile" || /\.(?:png|jpe?g|webp|gif)$/i.test(resource.path)) && !/^image\/(?:png|jpeg|webp|gif)(?:;|$)/i.test(type)) throw new Error("Invalid Dynmap image");
      responseHeaders.set("Content-Type", type);
    }
    responseHeaders.set("Content-Length", String(bytes.byteLength));
    // Dynmap tiles share the existing file-download budget and role weights, without running a renderer.
    const viewer = await mapViewer(req);
    const session = openDownloadSession(viewer.weight, viewer.key.startsWith("account:") ? viewer.key.slice(8) : viewer.key);
    const source = Readable.from([Buffer.from(bytes)]);
    const body = throttledReadable(source, session, req.signal);
    const expiry = setTimeout(() => body.destroy(), 60_000);
    body.once("close", () => { clearTimeout(expiry); release(); });
    streaming = true;
    return new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { headers: responseHeaders });
  } catch {
    return error(502, "Dynmap에 연결할 수 없습니다. 지도 서버 상태를 확인해 주세요.", resource.kind === "html");
  } finally { if (!streaming) release(); }
}
