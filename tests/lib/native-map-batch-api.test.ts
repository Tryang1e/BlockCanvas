import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import ts from "typescript";
import * as protocol from "../../src/lib/native-map/mesh-batch.ts";
import * as meshHttp from "../../src/lib/native-map/mesh-http.ts";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";
import { pacedMapBody } from "../../src/lib/native-map/qos.ts";

const revision = "a".repeat(64), assetsRevision = "b".repeat(64);
type RequestBody = { world: string; chunks: { x: number; z: number; revision?: string; assetsRevision?: string }[] };
type Result = Record<string, unknown>;
const defaultBody: RequestBody = { world: "private", chunks: [{ x: -1, z: -33 }, { x: 0, z: 0 }] };
const raw = Buffer.alloc(1024, 7);
function harness(options: { allowed?: boolean; results?: Result[]; get?: (x: number, encoding: string) => Promise<Result>; admissionLimited?: boolean; limited?: boolean; realStream?: boolean } = {}) {
  const calls: unknown[][] = [], transferred: number[] = [];
  let releases = 0, admissionReleases = 0;
  const code = ts.transpileModule(readFileSync(path.resolve("src/app/api/map/mesh-batch/route.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const evaluated = { exports: {} as { POST(request: Request): Promise<Response> } };
  const admissions = mapAdmissionMock({ ...options, release: () => releases++ });
  new Function("require", "module", "exports", code)((name: string) => {
    if (name === "node:path") return path;
    if (name.endsWith("/catalog")) return { MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store", Vary: "Cookie", "X-Content-Type-Options": "nosniff" },
      resolveNativeMapWorldSource: async (world: string) => { calls.push(["authorize", world]); return options.allowed === false ? null : { world: { name: world }, directory: "authorized-regions" }; } };
    if (name.endsWith("/store")) return { getNativeMapStore: () => ({ get: async (file: string, x: number, z: number, request: { encoding: string; ifNoneMatch?: string }) => {
      calls.push(["cache", file, x, z, request]);
      if (options.get) return options.get(x, request.encoding);
      const result = options.results?.[calls.filter(call => call[0] === "cache").length - 1];
      return result || { status: "ready", rawBytes: raw.length, bytes: request.encoding === "gzip" ? gzipSync(raw) : raw, encoding: request.encoding, revision, assetsRevision };
    } }) };
    if (name.endsWith("/mesh-http")) return meshHttp;
    if (name.endsWith("/mesh-batch")) return protocol;
    if (name.endsWith("/mcServerDir")) return { MC_SERVER_DIR: "private-root" };
    if (name.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => false };
    if (name.endsWith("/request-admission")) return { ...admissions,
      admitMapRequest: async (request: Request) => { const result = await admissions.admitMapRequest(request); return result ? { ...result, release: () => admissionReleases++ } : null; },
      acquireMapTransfer: () => options.limited ? null : { reserve: () => 0, release: () => releases++ } };
    if (name.endsWith("/qos")) return { MAP_BYTES_PER_SECOND: 4194304, pacedMapBody: (bytes: Uint8Array, lease: Parameters<typeof pacedMapBody>[1], signal: AbortSignal) => {
      transferred.push(bytes.length);
      if (options.realStream) return pacedMapBody(bytes, lease, signal);
      lease.release(); return bytes;
    } };
    throw new Error(`Unexpected import ${name}`);
  }, evaluated, evaluated.exports);
  return { calls, transferred, releases: () => releases, admissionReleases: () => admissionReleases,
    post: (body: unknown = defaultBody, headers: HeadersInit = {}, signal?: AbortSignal) => evaluated.exports.POST(new Request("http://localhost/api/map/mesh-batch", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body), signal })) };
}
async function parse(response: Response) {
  const bytes = Buffer.from(await response.arrayBuffer());
  const raw = response.headers.get("Content-Encoding") === "gzip" ? gunzipSync(bytes) : bytes;
  return protocol.parseMeshBatch(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}
const decodedData = (item: protocol.ParsedMeshBatch["entries"][number]) => item.encoding === "gzip" ? new Uint8Array(gunzipSync(item.data!)) : item.data;

test("batch authorizes before cache access and delivers independently encoded chunks without HTTP multi-member gzip", async () => {
  const denied = harness({ allowed: false });
  assert.equal((await denied.post()).status, 404);
  assert.deepEqual(denied.calls, [["authorize", "private"]]);
  assert.equal(denied.releases(), 0); assert.equal(denied.admissionReleases(), 1);
  const h = harness(), response = await h.post(defaultBody, { "Accept-Encoding": "br,gzip" }), parsed = await parse(response);
  assert.equal(response.status, 200); assert.equal(response.headers.get("Content-Encoding"), null);
  assert.equal(parsed.header.version, 2);
  assert.equal(response.headers.get("Vary"), "Cookie, Accept-Encoding");
  assert.match(response.headers.get("Cache-Control") || "", /private, no-store/);
  assert.equal(response.headers.get("X-Map-Cache-Scope"), mapBrowserCacheScope("account:viewer"));
  assert.equal(parsed.header.cacheScope, response.headers.get("X-Map-Cache-Scope"));
  assert.equal(parsed.header.assetsRevision, assetsRevision); assert.equal(parsed.header.world, "private");
  for (const item of parsed.entries) {
    assert.equal(item.encoding, "gzip"); assert.equal(item.wireBytes, item.data!.length);
    assert.deepEqual(decodedData(item), new Uint8Array(raw));
  }
  assert.equal(h.calls[1][1], path.join("authorized-regions", "r.-1.-2.mca"));
  assert.equal(h.transferred.length, 1); assert.equal(h.transferred[0], Number(response.headers.get("Content-Length")));
  assert.equal(h.transferred[0], Number(response.headers.get("X-Map-Decoded-Length")));
  assert.ok(h.transferred[0] < raw.length * 2);
  assert.equal(h.releases(), 1); assert.equal(h.admissionReleases(), 1);
});

test("batch keeps conditional, ready, missing and retry entries in requested order without retransmitting unchanged payload", async () => {
  const h = harness({ results: [{ status: "not-modified", revision, assetsRevision }, { status: "queued" }, { status: "missing" }, { status: "error" }, { status: "busy" }] });
  const body = { world: "private", chunks: Array.from({ length: 6 }, (_, x) => ({ x, z: 0, revision, assetsRevision })) };
  const parsed = await parse(await h.post(body, { "Accept-Encoding": "gzip" }));
  assert.deepEqual(parsed.entries.map(item => item.status), ["not-modified", "queued", "missing", "error", "busy", "ready"]);
  assert.deepEqual(parsed.entries.map(item => item.bytes), [0, 0, 0, 0, 0, raw.length]);
  assert.equal(parsed.entries[0].data, undefined);
  assert.deepEqual(h.calls.slice(1).map(call => (call[4] as { ifNoneMatch: string }).ifNoneMatch), Array(6).fill(meshHttp.meshETag(assetsRevision, revision)));
  const empty = harness({ results: [{ status: "queued" }, { status: "busy" }] });
  const waiting = await parse(await empty.post());
  assert.equal(waiting.header.assetsRevision, "");
});

test("invalid/oversized input and rejected artifact encodings perform no cache work and release admission", async () => {
  const h = harness();
  for (const body of [{ ...defaultBody, chunks: [] }, { ...defaultBody, chunks: Array(9).fill({ x: 0, z: 0 }) },
    { ...defaultBody, chunks: [{ x: 0, z: 0 }, { x: 0, z: 0 }] }, { ...defaultBody, world: "../world" }, "x".repeat(8193), "{", { ...defaultBody, encoding: "br" }]) assert.equal((await h.post(body)).status, 400);
  assert.deepEqual(h.calls, []); assert.equal(h.admissionReleases(), 7);
  const blocked = harness({ admissionLimited: true }); assert.equal((await blocked.post()).status, 429); assert.deepEqual(blocked.calls, []);
  const limited = harness({ limited: true }); assert.equal((await limited.post()).status, 429); assert.equal(limited.calls.length, 1);
});

test("large detailed mesh is never truncated; response budget defers neighbours", async () => {
  const large = Buffer.alloc(9 * 1024 * 1024, 9);
  const h = harness({ get: async (_x, encoding) => ({ status: "ready", rawBytes: large.length, bytes: encoding === "gzip" ? gzipSync(large) : large, encoding, revision, assetsRevision }) });
  const response = await h.post(defaultBody, { "Accept-Encoding": "gzip" }), result = await parse(response);
  assert.deepEqual(result.entries.map(item => item.status), ["ready", "busy"]);
  assert.deepEqual(decodedData(result.entries[0]), new Uint8Array(large));
  assert.equal(h.calls.filter(call => call[0] === "cache").length, 1);
  assert.ok(Number(response.headers.get("X-Map-Decoded-Length")) <= protocol.MAX_MESH_BATCH_BYTES);
});

test("explicit identity fallback remains lossless when native artifact decompression is unavailable", async () => {
  const h = harness(), response = await h.post({ ...defaultBody, encoding: "identity" });
  const result = await parse(response);
  assert.equal(response.headers.get("Content-Encoding"), null);
  for (const entry of result.entries) {
    assert.equal(entry.encoding, "identity"); assert.equal(entry.wireBytes, entry.bytes);
    assert.deepEqual(entry.data, new Uint8Array(raw));
  }
  assert.deepEqual(h.calls.slice(1).map(call => (call[4] as { encoding: string }).encoding), ["identity", "identity"]);
});

test("bounded assemblies reject extra work and abort/error/cancel release each lease", async () => {
  let finish!: (result: Result) => void;
  const gate = new Promise<Result>(resolve => { finish = resolve; });
  const h = harness({ get: () => gate });
  const controller = new AbortController();
  const a = h.post({ world: "private", chunks: [{ x: 0, z: 0 }] }, {}, controller.signal);
  const b = h.post({ world: "private", chunks: [{ x: 1, z: 0 }] });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await h.post()).status, 429);
  controller.abort(); finish({ status: "queued" });
  assert.equal((await a).status, 503); assert.equal((await b).status, 200);
  assert.equal(h.releases(), 2); assert.equal(h.admissionReleases(), 3);
  const failed = harness({ get: async () => { throw new Error("Disk error"); } });
  assert.equal((await failed.post()).status, 503); assert.equal(failed.releases(), 1);
  const stream = harness({ realStream: true }), response = await stream.post();
  assert.equal(stream.releases(), 0);
  await response.body!.cancel(); assert.equal(stream.releases(), 1);
});

test("slow consumers retain batch memory slots until stream completion or cancellation", async () => {
  const h = harness({ realStream: true });
  const first = await h.post(), second = await h.post();
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  assert.equal(h.releases(), 0);
  const cacheBefore = h.calls.filter(call => call[0] === "cache").length;
  assert.equal((await h.post()).status, 429);
  assert.equal(h.calls.filter(call => call[0] === "cache").length, cacheBefore);
  await first.body!.cancel(); assert.equal(h.releases(), 1);
  const replacement = await h.post(); assert.equal(replacement.status, 200);
  await second.arrayBuffer(); assert.equal(h.releases(), 2);
  await replacement.body!.cancel(); assert.equal(h.releases(), 3);
});
