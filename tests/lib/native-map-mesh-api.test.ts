import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";
import * as meshHttp from "../../src/lib/native-map/mesh-http.ts";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";

function route(allowed: boolean, result: Record<string, unknown>, options: { limited?: boolean; admissionLimited?: boolean } = {}) {
  const calls: unknown[][] = [];
  const requests: unknown[] = [], transmitted: number[] = [];
  let releases = 0;
  const code = ts.transpileModule(readFileSync(path.resolve("src/app/api/map/mesh/[world]/[x]/[z]/route.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const evaluated = { exports: {} as { GET: (request: Request, context: { params: Promise<{ world: string; x: string; z: string }> }) => Promise<Response> } };
  new Function("require", "module", "exports", code)((name: string) => {
    if (name.endsWith("/catalog")) return {
      MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff" },
      resolveNativeRegion: async (...args: unknown[]) => { calls.push(["authorize", ...args]); return allowed ? "authorized.mca" : null; },
    };
    if (name.endsWith("/store")) return { getNativeMapStore: () => ({ get: async (...args: unknown[]) => { calls.push(["cache", ...args.slice(0, 3)]); requests.push(args[3]); return result; } }) };
    if (name.endsWith("/mesh-http")) return meshHttp;
    if (name.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => false };
    if (name.endsWith("/request-admission")) return mapAdmissionMock({ ...options, release: () => releases++ });
    if (name.endsWith("/qos")) return { MAP_BYTES_PER_SECOND: 4194304,
      pacedMapBody: (bytes: Uint8Array, lease: { release(): void }) => { transmitted.push(bytes.byteLength); lease.release(); return bytes; },
    };
    if (name.endsWith("/mcServerDir")) return { MC_SERVER_DIR: "private-server-root" };
    throw new Error(`Unexpected import ${name}`);
  }, evaluated, evaluated.exports);
  return { calls, requests, transmitted, releases: () => releases, get: (world = "private", x = "-1", z = "-33", headers?: HeadersInit) => evaluated.exports.GET(new Request("http://localhost/api/map/mesh", { headers }), { params: Promise.resolve({ world, x, z }) }) };
}

test("mesh cache cannot bypass world authorization and negative chunks select correct regions", async () => {
  const denied = route(false, { status: "ready", bytes: Buffer.from("private mesh") });
  assert.equal((await denied.get()).status, 404);
  assert.deepEqual(denied.calls, [["authorize", "private", -1, -2]]);
  const allowed = route(true, { status: "ready", bytes: Buffer.from("BCM2"), modifiedAt: 123, revision: "abc", assetsRevision: "assets" });
  const response = await allowed.get();
  assert.equal(response.status, 200); assert.equal(await response.text(), "BCM2");
  assert.match(response.headers.get("Cache-Control") || "", /private, no-store/);
  assert.equal(response.headers.get("Vary"), "Cookie, Accept-Encoding");
  assert.equal(response.headers.get("X-Map-Revision"), "abc");
  assert.equal(response.headers.get("X-Map-Assets-Revision"), "assets");
  assert.equal(response.headers.get("X-Map-Cache-Scope"), mapBrowserCacheScope("account:viewer"));
  assert.equal(response.headers.get("X-Map-Bytes-Per-Second"), "4194304");
  assert.deepEqual(allowed.calls, [["authorize", "private", -1, -2], ["cache", "authorized.mca", -1, -33]]);
});

test("saved mesh is served without a game-server feed while concurrency and missing-slot checks remain", async () => {
  // No loaded-chunks dependency is supplied by this harness: game/server presence cannot gate saved geometry.
  const saved = route(true, { status: "ready", bytes: Buffer.from("saved geometry") });
  const response = await saved.get();
  assert.equal(response.status, 200); assert.equal(await response.text(), "saved geometry");
  assert.equal(saved.releases(), 1);
  const limited = route(true, { status: "ready" }, { limited: true });
  assert.equal((await limited.get()).status, 429);
  assert.deepEqual(limited.calls, [["authorize", "private", -1, -2]]);
  const missing = route(true, { status: "missing" });
  assert.equal((await missing.get()).status, 404); assert.equal(missing.releases(), 1);
  const queued = route(true, { status: "queued" });
  assert.equal((await queued.get()).status, 202); assert.equal(queued.releases(), 1);
});

test("unchanged geometry returns no body while changed assets, deleted chunks and revoked access cannot reuse it", async () => {
  const result = { status: "ready", bytes: Buffer.from("geometry"), revision: "terrain-v1", assetsRevision: "assets-v1" };
  const headers = { "If-None-Match": '"assets-v1:terrain-v1"' };
  const unchanged = route(true, result);
  const response = await unchanged.get("private", "-1", "-33", headers);
  assert.equal(response.status, 304); assert.equal(await response.text(), "");
  assert.equal(response.headers.get("ETag"), `W/${headers["If-None-Match"]}`);
  assert.equal(response.headers.get("X-Map-Cache-Scope"), mapBrowserCacheScope("account:viewer"));
  assert.equal(response.headers.get("Vary"), "Cookie, Accept-Encoding"); assert.equal(unchanged.releases(), 1);
  assert.deepEqual(unchanged.calls, [["authorize", "private", -1, -2], ["cache", "authorized.mca", -1, -33]]);
  for (const changed of [{ ...result, revision: "terrain-v2" }, { ...result, assetsRevision: "assets-v2" }]) {
    const fresh = await route(true, changed).get("private", "-1", "-33", headers);
    assert.equal(fresh.status, 200); assert.equal(await fresh.text(), "geometry");
  }
  assert.equal((await route(true, { status: "missing" }).get("private", "-1", "-33", headers)).status, 404);
  const denied = route(false, result);
  assert.equal((await denied.get("private", "-1", "-33", headers)).status, 404);
  assert.deepEqual(denied.calls, [["authorize", "private", -1, -2]]);
});

test("invalid coordinates never touch storage; queue and overload provide bounded retry signals", async () => {
  const rejected = route(true, { status: "ready" }, { admissionLimited: true });
  const overloaded = await rejected.get();
  assert.equal(overloaded.status, 429); assert.equal(overloaded.headers.get("Retry-After"), "1");
  assert.deepEqual(rejected.calls, []);
  const invalid = route(true, { status: "ready" });
  for (const x of ["1.5", "NaN", "1875001", "../0", "1e3"]) assert.equal((await invalid.get("plotworld", x, "0")).status, 400);
  assert.deepEqual(invalid.calls, []);
  for (const [state, status, retry] of [["queued", 202, "1"], ["busy", 503, "5"], ["error", 503, "5"], ["missing", 404, null]] as const) {
    const response = await route(true, { status: state }).get();
    assert.equal(response.status, status); assert.equal(response.headers.get("Retry-After"), retry);
  }
});

test("precompressed lossless mesh bytes, not decoded bytes, consume the shared transfer budget", async () => {
  const raw = Buffer.from("BCM2".repeat(4096)), encoded = brotliCompressSync(raw);
  const h = route(true, { status: "ready", bytes: encoded, rawBytes: raw.length, encoding: "br", revision: "r1", assetsRevision: "a1" });
  const response = await h.get("private", "0", "0", { "Accept-Encoding": "gzip, br" });
  assert.equal(response.headers.get("Content-Encoding"), "br");
  assert.equal(response.headers.get("Content-Length"), String(encoded.length));
  assert.equal(response.headers.get("X-Map-Decoded-Length"), String(raw.length));
  assert.deepEqual(brotliDecompressSync(Buffer.from(await response.arrayBuffer())), raw);
  assert.deepEqual(h.transmitted, [encoded.length]);
  assert.deepEqual(h.requests, [{ ifNoneMatch: null, encoding: "br" }]);
});

test("source-only not-modified result never opens a body and unsupported encodings never touch cache", async () => {
  const h = route(true, { status: "not-modified", revision: "r1", assetsRevision: "a1" });
  const tag = meshHttp.meshETag("a1", "r1");
  const response = await h.get("private", "0", "0", { "Accept-Encoding": "br", "If-None-Match": tag });
  assert.equal(response.status, 304); assert.equal(await response.text(), "");
  assert.deepEqual(h.transmitted, []); assert.equal(h.releases(), 1);
  assert.deepEqual(h.requests, [{ ifNoneMatch: tag, encoding: "br" }]);
  const unsupported = route(true, { status: "ready" });
  assert.equal((await unsupported.get("private", "0", "0", { "Accept-Encoding": "br;q=0,gzip;q=0,identity;q=0" })).status, 406);
  assert.deepEqual(unsupported.calls, [["authorize", "private", 0, 0]]);
});
