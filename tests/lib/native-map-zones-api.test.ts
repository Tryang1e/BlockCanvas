import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import ts from "typescript";
import * as meshHttp from "../../src/lib/native-map/mesh-http.ts";
import { validZoneCoordinate } from "../../src/lib/native-map/zone-mesh.ts";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
import { MapCompilerError } from "../../src/lib/native-map/compiler-client.ts";

const revision = "b".repeat(64), assetsRevision = "a".repeat(64), raw = Buffer.from("zone GPU data".repeat(1000));
function harness(options: { allowed?: boolean; enabled?: boolean; limited?: boolean; admissionLimited?: boolean; result?: Record<string, unknown>; page?: () => Promise<Record<string, unknown>>; holdStream?: boolean; compiler?: boolean; compilerFail?: boolean; compilerError?: unknown } = {}) {
  const calls: unknown[][] = [], transfers: number[] = [], releaseBodies: (() => void)[] = [], formats: unknown[] = [];
  let releases = 0, admissionReleases = 0;
  const admissions = mapAdmissionMock({ ...options, release: () => releases++ });
  const require = (name: string) => {
    if (name.endsWith("/request-abort")) return requestAbort;
    if (name.endsWith("/service-status")) return serviceStatus;
    if (name.endsWith("/catalog")) return { MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
      resolveNativeMapWorldSource: async (world: string) => { calls.push(["authorize", world]); return options.allowed === false ? null : { directory: "authorized-region" }; } };
    if (name.endsWith("/zone-runtime")) return { nativeMapZonesEnabled: () => options.enabled !== false, getNativeMapZoneStore: () => ({
      manifest: async (...args: unknown[]) => { assert.ok(args[2] instanceof AbortSignal); formats.push(args[3]); calls.push(["manifest", ...args.slice(0, 2)]); return { assetsRevision, zones: [{ x: 0, z: 0, status: "queued" }] }; },
      page: async (...args: unknown[]) => { calls.push(["page", ...args]); return options.page ? options.page() : options.result ?? { status: "ready", bytes: gzipSync(raw), rawBytes: raw.length, encoding: "gzip", revision, assetsRevision }; },
    }) };
    if (name.endsWith("/zone-mesh")) return { validZoneCoordinate };
    if (name.endsWith("/mesh-http")) return meshHttp;
    if (name.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => options.compiler === true, mapCompilerCall: async (command: string, input: Record<string, unknown>, signal: AbortSignal) => {
      assert.ok(signal instanceof AbortSignal); assert.notEqual(options.allowed, false); assert.notEqual(options.limited, true);
      assert.equal(calls.at(-1)?.[0], "lease"); calls.push(["compiler", command]);
      assert.equal(input.directory, "authorized-region");
      if (command === "manifest") formats.push(input.format ?? 1);
      if (options.compilerFail) throw new Error("Compiler offline");
      if (options.compilerError !== undefined) throw options.compilerError;
      return command === "manifest" ? { assetsRevision, zones: [{ x: 0, z: 0, status: "queued" }], ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}) } :
        options.result ?? { status: "ready", bytes: gzipSync(raw), rawBytes: raw.length, encoding: "gzip", revision, assetsRevision };
    } };
    if (name.endsWith("/request-admission")) return { ...admissions,
      admitMapRequest: async () => { const value = await admissions.admitMapRequest(); return value ? { ...value, release: () => admissionReleases++ } : null; },
      acquireMapTransfer: (_admission: unknown, kind: unknown) => { calls.push(["lease", kind]); return options.limited ? null : { release: () => releases++ }; },
    };
    if (name.endsWith("/qos")) return { MAP_BYTES_PER_SECOND: 4 * 1024 * 1024,
      pacedMapBody: (bytes: Uint8Array, lease: { release(): void }) => { transfers.push(bytes.length); if (options.holdStream) releaseBodies.push(lease.release); else lease.release(); return bytes; } };
    throw new Error(`Unexpected import ${name}`);
  };
  function load(file: string) {
    const code = ts.transpileModule(readFileSync(path.resolve(file), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const evaluated = { exports: {} as { POST(request: Request): Promise<Response>; GET(request: Request, context: { params: Promise<{ world: string; zoneX: string; zoneZ: string; revision: string }> }): Promise<Response> } };
    new Function("require", "module", "exports", code)(require, evaluated, evaluated.exports); return evaluated.exports;
  }
  const manifest = load("src/app/api/map/zones/route.ts"), page = load("src/app/api/map/zones/[world]/[zoneX]/[zoneZ]/[revision]/route.ts");
  return { calls, transfers, formats, releases: () => releases, admissionReleases: () => admissionReleases,
    releaseBodies: () => { for (const release of releaseBodies.splice(0)) release(); },
    post: (body: unknown = { world: "private", zones: [{ x: 0, z: 0 }] }, headers: HeadersInit = {}) => manifest.POST(new Request("http://localhost/api/map/zones", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) })),
    get: (x = "0", z = "0", hash = revision, headers: HeadersInit = {}) => page.GET(new Request("http://localhost/api/map/zones/private", { headers }), { params: Promise.resolve({ world: "private", zoneX: x, zoneZ: z, revision: hash }) }),
  };
}

test("zone endpoints require current world authorization before any manifest/page cache access, including conditional reuse", async () => {
  const denied = harness({ allowed: false, result: { status: "not-modified", revision, assetsRevision } });
  assert.equal((await denied.post()).status, 404); assert.equal((await denied.get("0", "0", revision, { "If-None-Match": meshHttp.meshETag(assetsRevision, revision) })).status, 404);
  assert.deepEqual(denied.calls, [["authorize", "private"], ["authorize", "private"]]); assert.equal(denied.admissionReleases(), 2); assert.equal(denied.releases(), 0);
  const disabled = harness({ enabled: false }); assert.equal((await disabled.post()).status, 404); assert.equal((await disabled.get()).status, 404); assert.deepEqual(disabled.calls, []);
});

test("compact format is explicitly negotiated after authorization and legacy readers remain format one", async () => {
  for (const compiler of [false, true]) {
    const h = harness({ compiler });
    assert.equal((await h.post({ world: "private", zones: [{ x: 0, z: 0 }], format: 2 })).status, 200);
    assert.equal((await h.post()).status, 200); assert.deepEqual(h.formats, [2, 1]);
    const before = h.calls.length;
    for (const format of [0, 1, 3, "2", null]) assert.equal((await h.post({ world: "private", zones: [{ x: 0, z: 0 }], format })).status, 400);
    assert.equal(h.calls.length, before);
  }
});

test("zone coverage binding validates the requested source epoch and only relays a compiler echo", async () => {
  const sourceRevision = "c".repeat(64), input = { world: "private", zones: [{ x: 0, z: 0 }], sourceRevision };
  assert.equal((await (await harness().post(input)).json()).sourceRevision, undefined);
  const h = harness({ compiler: true });
  assert.equal((await (await h.post(input)).json()).sourceRevision, sourceRevision);
  const calls = h.calls.length;
  for (const invalid of [null, 12, "short", "G".repeat(64)]) assert.equal((await h.post({ ...input, sourceRevision: invalid })).status, 400);
  assert.equal(h.calls.length, calls);
});

test("compiler zone routes retain current authorization, shared wire-byte QoS and fail closed without local preparation", async () => {
  const denied = harness({ compiler: true, allowed: false });
  assert.equal((await denied.post()).status, 404); assert.equal((await denied.get()).status, 404);
  assert.ok(denied.calls.every(call => call[0] === "authorize"));
  const h = harness({ compiler: true });
  assert.equal((await h.post()).status, 200); const response = await h.get(); assert.equal(response.status, 200);
  assert.deepEqual(gunzipSync(Buffer.from(await response.arrayBuffer())), raw);
  assert.deepEqual(h.transfers, [gzipSync(raw).length]);
  assert.ok(!h.calls.some(call => call[0] === "page" || call[0] === "manifest"));
  const failed = harness({ compiler: true, compilerFail: true }); assert.equal((await failed.get()).status, 503); assert.equal(failed.releases(), 1);
});

test("zone manifests use control QoS and expose matching private account scope in JSON and headers", async () => {
  const h = harness(), response = await h.post(), body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.version, 1); assert.equal(body.world, "private"); assert.equal(body.assetsRevision, assetsRevision);
  assert.equal(body.cacheScope, mapBrowserCacheScope("account:viewer")); assert.equal(response.headers.get("X-Map-Cache-Scope"), body.cacheScope);
  assert.match(response.headers.get("Cache-Control")!, /private, no-store/); assert.equal(response.headers.get("Vary"), "Cookie");
  assert.deepEqual(h.calls, [["authorize", "private"], ["lease", "control"], ["manifest", "authorized-region", [{ x: 0, z: 0 }]]]);
  assert.equal(h.releases(), 1); assert.equal(h.admissionReleases(), 1);
});

test("zone page failures preserve sanitized compiler status and retry delay without retaining transfer slots", async () => {
  for (const [error, issue, retry] of [
    [new MapCompilerError("AUTH_FAILED", 17), "processor_configuration", "17"],
    [new MapCompilerError("CREDENTIAL_UNAVAILABLE", 5), "processor_configuration", "5"],
    [new MapCompilerError("SERVICE_BUSY", 2), "processor_busy", "2"],
    [new MapCompilerError("CONNECTION_FAILED", 5), "processor_unavailable", "5"],
    [new MapCompilerError("SOURCE_CHANGED", 1), "source_changed", "1"],
    [new Error("secret credential and internal file path"), "unavailable", "5"],
  ] as const) {
    const failed = harness({ compiler: true, compilerError: error });
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await failed.get();
      assert.equal(response.status, 503, "Failures must not look like a successful map response");
      assert.equal(response.headers.get(serviceStatus.MAP_SERVICE_ERROR_HEADER), issue);
      assert.equal(response.headers.get("Retry-After"), retry);
      assert.equal(await response.text(), "");
      assert.equal(JSON.stringify([...response.headers]).includes("secret"), false);
      assert.equal(failed.releases(), attempt + 1);
      assert.equal(failed.admissionReleases(), attempt + 1);
    }
    const healthy = harness();
    assert.equal((await healthy.get()).status, 200, "A previous compiler failure must not consume the global page slots");
  }
});

test("zone pages charge encoded wire bytes to the existing role lease and preserve decoded-size/revision/atlas/scope contracts", async () => {
  const h = harness(), response = await h.get("-1", "2", revision, { "Accept-Encoding": "gzip" });
  assert.equal(response.status, 200); assert.equal(response.headers.get("Content-Encoding"), "gzip");
  assert.deepEqual(gunzipSync(Buffer.from(await response.arrayBuffer())), raw);
  assert.equal(response.headers.get("X-Map-Revision"), revision); assert.equal(response.headers.get("X-Map-Assets-Revision"), assetsRevision);
  assert.equal(response.headers.get("X-Map-Cache-Scope"), mapBrowserCacheScope("account:viewer"));
  assert.equal(response.headers.get("X-Map-Decoded-Length"), String(raw.length)); assert.equal(response.headers.get("Content-Length"), String(gzipSync(raw).length));
  assert.equal(response.headers.get("X-Map-Bytes-Per-Second"), "4194304"); assert.equal(response.headers.get("ETag"), meshHttp.meshETag(assetsRevision, revision));
  assert.equal(response.headers.get("Vary"), "Cookie, Accept-Encoding"); assert.deepEqual(h.transfers, [gzipSync(raw).length]);
  assert.deepEqual(h.calls[2], ["page", "authorized-region", -1, 2, revision, "gzip", null]); assert.equal(h.releases(), 1); assert.equal(h.admissionReleases(), 1);
});

test("old page revisions and transient preparation never look like a revoked world; 304 retains authorization headers", async () => {
  for (const [status, expected] of [["queued", 202], ["busy", 503], ["stale", 409], ["not-modified", 304]] as const) {
    const h = harness({ result: { status, revision, assetsRevision } }), response = await h.get();
    assert.equal(response.status, expected); assert.equal(await response.text(), ""); assert.equal(response.headers.get("X-Map-Cache-Scope"), mapBrowserCacheScope("account:viewer"));
    if (status === "not-modified") { assert.equal(response.headers.get("X-Map-Revision"), revision); assert.equal(response.headers.get("X-Map-Assets-Revision"), assetsRevision); }
    else {
      assert.equal(response.headers.get("Retry-After"), "1");
      assert.equal(response.headers.get(serviceStatus.MAP_SERVICE_ERROR_HEADER), status === "queued" ? "pending" : status === "stale" ? "source_changed" : "processor_busy");
    }
    assert.equal(h.releases(), 1); assert.deepEqual(h.transfers, []);
  }
});

test("invalid or oversized zone requests do not access worlds or storage and overload always releases reservations", async () => {
  const h = harness();
  for (const body of [{ world: "../private", zones: [{ x: 0, z: 0 }] }, { world: "private", zones: [] }, { world: "private", zones: [{ x: 0, z: 0 }, { x: 0, z: 0 }] },
    { world: "private", zones: Array.from({ length: 33 }, (_, x) => ({ x, z: 0 })) }, { world: "private", zones: [{ x: 937501, z: 0 }] }, "x".repeat(8193)]) assert.equal((await h.post(body)).status, 400);
  for (const x of ["1.5", "NaN", "937501", "../0", "1e3", "01"]) assert.equal((await h.get(x)).status, 400);
  assert.equal((await h.get("0", "0", "bad")).status, 400); assert.deepEqual(h.calls, []);
  for (const options of [{ admissionLimited: true }, { limited: true }]) {
    const limited = harness(options); assert.equal((await limited.post()).status, 429); assert.equal((await limited.get()).status, 429);
    assert.equal(limited.calls.filter(call => call[0] === "page" || call[0] === "manifest").length, 0);
  }
});

test("at most two encoded page bodies stay resident across viewers, and stream completion releases the global slot", async () => {
  const h = harness({ holdStream: true });
  try {
    assert.equal((await h.get()).status, 200); assert.equal((await h.get()).status, 200);
    const otherViewer = harness(); assert.equal((await otherViewer.get()).status, 429); assert.equal(otherViewer.calls.some(call => call[0] === "page"), false);
    assert.equal(h.releases(), 0); h.releaseBodies(); assert.equal(h.releases(), 2);
    assert.equal((await otherViewer.get()).status, 200); assert.equal(otherViewer.releases(), 1);
  } finally { h.releaseBodies(); }
});
