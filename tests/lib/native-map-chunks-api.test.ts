import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import { LoadedChunkRegistry, parseLoadedChunkSnapshot } from "../../src/lib/native-map/loaded-chunks.ts";
import { defaultSavedChunkBounds, parseSavedChunkBounds } from "../../src/lib/native-map/saved-chunks.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
const HEADERS = { "Cache-Control": "private, no-store", Vary: "Cookie" };
function fixture(zones = false) {
  const registry = new LoadedChunkRegistry(() => 1000);
  const state = { allowed: true, signature: true, reads: 0, metadataReads: 0, source: true, fail: false, sourceChanged: false, admissionLimited: false, limited: false, compiler: false, compilerReads: 0, compilerError: "", malformedCompiler: false };
  function load(file: string) {
    const evaluated = { exports: {} as Record<string, (request: Request) => Promise<Response>> };
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function("require", "module", "exports", "process", code)((id: string) => {
      if (id.endsWith("/request-abort")) return requestAbort;
      if (id.endsWith("/service-status")) return serviceStatus;
      if (id.endsWith("/loaded-chunks")) return { loadedChunks: registry, parseLoadedChunkSnapshot };
      if (id.endsWith("/minecraft")) return { verifyInboundSignature: () => state.signature };
      if (id.endsWith("/catalog")) return { resolveNativeMapWorldSource: async () => state.allowed ? { world: { center: { x: 1535.5, z: 759.5 } }, directory: state.source ? "authorized/region" : null } : null, MAP_RESPONSE_HEADERS: HEADERS };
      if (id.endsWith("/saved-chunks")) return { defaultSavedChunkBounds, parseSavedChunkBounds, savedChunks: { get: async () => { state.reads++; if (state.sourceChanged) throw Object.assign(new Error("private filesystem detail"), { code: "SOURCE_CHANGED" }); if (state.fail) throw new Error("private filesystem detail"); return [[95, 47]]; } } };
      if (id.endsWith("/qos")) return { MAP_BYTES_PER_SECOND: 4194304, MAP_CONCURRENCY: 2 };
      if (id.endsWith("/store")) return { getNativeMapStore: () => ({ getMetadata: async (directory: string, chunks: number[][]) => {
        state.metadataReads++; assert.equal(directory, "authorized/region"); assert.deepEqual(chunks, [[95, 47]]);
        return { assetsRevision: "a".repeat(64), metadata: [[95, 47, -20, 21, "b".repeat(64)]] };
      } }) };
      if (id.endsWith("/mcServerDir")) return { MC_SERVER_DIR: "private-root" };
      if (id.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => state.compiler, mapCompilerCall: async (command: string, input: { sourceRevision?: string }) => {
        assert.ok(state.allowed && !state.limited && !state.admissionLimited); assert.equal(command, "chunks"); state.compilerReads++;
        if (state.fail) throw Object.assign(new Error("private compiler endpoint and token"), { code: state.compilerError, retryAfterSeconds: 3 });
        if (state.malformedCompiler) return {};
        return { chunks: [[95, 47]], assetsRevision: "a".repeat(64), metadata: [[95, 47, -20, 21, "b".repeat(64)]], ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}) };
      } };
      if (id.endsWith("/request-admission")) return { ...mapAdmissionMock(),
        admitMapRequest: async () => mapAdmissionMock(state).admitMapRequest(), acquireMapTransfer: () => mapAdmissionMock(state).acquireMapTransfer() };
      throw new Error(id);
    // Keep the response contract independent of the developer/server environment.
    }, evaluated, evaluated.exports, { env: { ...process.env, BLOCKCANVAS_MAP_ZONES: zones ? "1" : "0" } });
    return evaluated.exports;
  }
  const incoming = load("src/app/api/minecraft/map-chunks/route.ts"), outgoing = load("src/app/api/map/chunks/route.ts");
  return { registry, state,
    post: (body: unknown) => incoming.POST(new Request("https://example.invalid/api/minecraft/map-chunks", { method: "POST", body: JSON.stringify(body) })),
    get: (query = "world=private") => outgoing.GET(new Request(`https://example.invalid/api/map/chunks?${query}`)),
  };
}

test("saved chunk API serves authorized saved terrain without any live feed", async () => {
  const h = fixture();
  const response = await h.get("world=private&minX=92&maxX=99&minZ=44&maxZ=51");
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual({ ...result, updatedAt: 0 }, { available: true, source: "saved", updatedAt: 0, chunks: [[95, 47]], bounds: { minX: 92, maxX: 99, minZ: 44, maxZ: 51 }, bytesPerSecond: 4194304, concurrency: 2, batchSize: 8,
    assetsRevision: "a".repeat(64), metadata: [[95, 47, -20, 21, "b".repeat(64)]], cacheScope: mapBrowserCacheScope("account:viewer") });
  assert.ok(result.updatedAt > 0); assert.equal(h.state.reads, 1);
  assert.equal(response.headers.get("Vary"), "Cookie"); assert.match(response.headers.get("Cache-Control") || "", /private.*no-store/);
  h.state.allowed = false;
  assert.equal((await h.get()).status, 404); assert.equal(h.state.reads, 1); assert.equal(h.state.metadataReads, 1);
});

test("zone-enabled chunk listings advertise the two-chunk mesh size on local and compiler paths", async () => {
  for (const compiler of [false, true]) {
    const h = fixture(true); h.state.compiler = compiler;
    const response = await h.get();
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.zoneSize, 2);
    assert.equal(result.batchSize, 8);
    assert.deepEqual(result.chunks, [[95, 47]]);
    assert.deepEqual(result.metadata, [[95, 47, -20, 21, "b".repeat(64)]]);
    assert.equal(h.state.compilerReads, compiler ? 1 : 0);
    assert.equal(h.state.reads, compiler ? 0 : 1);
  }
});

test("compiler chunk path authorizes and takes the control lease before RPC, with no duplicate local cache owner on failure", async () => {
  const h = fixture(); h.state.compiler = true; h.state.allowed = false;
  assert.equal((await h.get()).status, 404); assert.equal(h.state.compilerReads, 0);
  h.state.allowed = true; h.state.limited = true;
  assert.equal((await h.get()).status, 429); assert.equal(h.state.compilerReads, 0);
  h.state.limited = false;
  assert.deepEqual((await (await h.get()).json()).chunks, [[95, 47]]); assert.equal(h.state.compilerReads, 1);
  h.state.fail = true; assert.equal((await h.get()).status, 503);
  assert.equal(h.state.reads, 0); assert.equal(h.state.metadataReads, 0);
});

test("chunk coverage binding forwards and echoes only a compiler-verified source revision", async () => {
  const h = fixture(), sourceRevision = "d".repeat(64), query = `world=private&sourceRevision=${sourceRevision}`;
  assert.equal((await (await h.get(query)).json()).sourceRevision, undefined, "Local fallback has no compiler source fence");
  h.state.compiler = true;
  assert.equal((await (await h.get(query)).json()).sourceRevision, sourceRevision);
  const reads = h.state.compilerReads;
  assert.equal((await h.get("world=private&sourceRevision=not-a-proof")).status, 400);
  assert.equal(h.state.compilerReads, reads);
});

test("compiler outage is explicit and retryable without leaking credentials or starting local rendering", async () => {
  const h = fixture(); h.state.compiler = true; h.state.fail = true; h.state.compilerError = "CONNECTION_FAILED";
  const failed = await h.get();
  assert.equal(failed.status, 503); assert.equal(failed.headers.get("X-Map-Service-Error"), "processor_unavailable");
  assert.equal(failed.headers.get("Retry-After"), "3");
  assert.equal((await failed.text()).includes("private compiler endpoint and token"), false);
  assert.equal(h.state.reads, 0); assert.equal(h.state.metadataReads, 0);
  h.state.allowed = false;
  assert.equal((await h.get()).headers.get("X-Map-Service-Error"), null, "Denied viewers do not query processor state");
  assert.equal(h.state.compilerReads, 1);
  h.state.allowed = true; h.state.fail = false;
  const recovered = await h.get(); assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get("X-Map-Service-Error"), null);
});

test("malformed successful compiler responses never fall through to local scanning or preparation", async () => {
  const h = fixture(); h.state.compiler = true; h.state.malformedCompiler = true;
  const response = await h.get();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("X-Map-Service-Error"), "processor_unavailable");
  assert.equal(h.state.reads, 0); assert.equal(h.state.metadataReads, 0);
});

test("saved chunk API validates viewport before disk access and defaults to the permitted world center", async () => {
  const h = fixture();
  for (const query of ["world=private&minX=1", "world=private&minX=0&maxX=511&minZ=0&maxZ=511"]) assert.equal((await h.get(query)).status, 400);
  assert.equal(h.state.reads, 0);
  assert.deepEqual((await (await h.get()).json()).bounds, { minX: 31, maxX: 158, minZ: -17, maxZ: 110 });
  h.state.source = false;
  const empty = await (await h.get()).json(); assert.equal(empty.available, true); assert.deepEqual(empty.chunks, []); assert.equal(h.state.reads, 1);
  h.state.source = true; h.state.fail = true;
  const failed = await h.get(); assert.equal(failed.status, 503); assert.equal(failed.headers.get("Retry-After"), "5"); assert.equal((await failed.text()).includes("private filesystem detail"), false);
});

test("legacy signed loaded feed still rejects malformed and other-server snapshots", async () => {
  const h = fixture(), body = { server_id: "main", startedAt: 1000, sequence: 1, worlds: [{ name: "plotworld", chunks: [[-1, 2]] }] };
  h.state.signature = false; assert.equal((await h.post(body)).status, 401);
  h.state.signature = true; assert.equal((await h.post({ ...body, server_id: "project" })).status, 400);
  assert.equal((await h.post({ ...body, worlds: [{ name: "plotworld", chunks: [[0, Infinity]] }] })).status, 400);
  assert.equal((await h.post(body)).status, 200);
  assert.deepEqual(h.registry.get("plotworld").chunks, [[-1, 2]]);
});

test("a region write race returns retryable unavailability without publishing an authoritative empty catalog", async () => {
  const h = fixture();
  assert.equal((await h.get()).status, 200);
  h.state.sourceChanged = true;
  const response = await h.get();
  assert.equal(response.status, 503); assert.equal(response.headers.get("Retry-After"), "1");
  const body = await response.json();
  assert.equal(body.available, false); assert.equal(body.updatedAt, null);
  assert.equal(JSON.stringify(body).includes("private filesystem detail"), false);
  assert.equal(h.state.metadataReads, 1, "A failed directory snapshot must not proceed to prepared mesh metadata");
  h.state.allowed = false;
  assert.equal((await h.get()).status, 404, "Access revocation must still fail closed immediately");
  assert.equal(h.state.reads, 2);
});

test("overloaded chunk listings are rejected before directory scans", async () => {
  for (const field of ["admissionLimited", "limited"] as const) {
    const h = fixture(); h.state[field] = true;
    const response = await h.get();
    assert.equal(response.status, 429); assert.equal(response.headers.get("Retry-After"), "1");
    assert.equal(h.state.reads, 0);
  }
});
