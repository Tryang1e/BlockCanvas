import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import * as abort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";

function fixture() {
  const state = { allowed: true, directory: true, admissionLimited: false, limited: false, compiler: true, fail: false, status: "ready", authorizations: 0, rpc: 0, local: 0, releases: 0, expired: false };
  const proof = () => { const checkedAt = Date.now() - (state.expired ? 100000 : 1000); return { sourceRevision: "b".repeat(64), checkedAt, expiresAt: checkedAt + 90000, serverNow: Date.now(), rechecking: false, regionBounds: { minX: 0, maxX: 31, minZ: 0, maxZ: 31 }, fileCount: 1 }; };
  const result = () => state.status === "ready" ? { status: "ready", proof: proof(), assetsRevision: "a".repeat(64) } : { status: state.status, serverNow: Date.now(), assetsRevision: "a".repeat(64) };
  const evaluated = { exports: {} as { GET(request: Request): Promise<Response> } };
  const code = ts.transpileModule(readFileSync("src/app/api/map/coverage/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "module", "exports", code)((id: string) => {
    if (id.endsWith("/catalog")) return { MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store", Vary: "Cookie" }, resolveNativeMapWorldSource: async () => { state.authorizations++; return state.allowed ? { directory: state.directory ? "authorized/region" : null } : null; } };
    if (id.endsWith("/request-admission")) return { ...mapAdmissionMock(state), acquireMapTransfer: (_viewer: unknown, kind: string) => { assert.equal(kind, "control"); return state.limited ? null : { release: () => state.releases++ }; } };
    if (id.endsWith("/request-abort")) return abort;
    if (id.endsWith("/service-status")) return serviceStatus;
    if (id.endsWith("/mcServerDir")) return { MC_SERVER_DIR: "private-root" };
    if (id.endsWith("/store")) return { getNativeMapStore: () => ({ artifactAssetsRevision: async () => "a".repeat(64) }) };
    if (id.endsWith("/world-source-proof")) return { getWorldSourceProofCache: () => ({ get: async () => { state.local++; return result(); } }) };
    if (id.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => state.compiler, mapCompilerCall: async (command: string, input: { directory: string }) => {
      state.rpc++; assert.equal(command, "coverage"); assert.equal(input.directory, "authorized/region"); assert.ok(state.allowed && !state.limited);
      if (state.fail) throw new Error("private filesystem detail"); return result();
    } };
    throw new Error(id);
  }, evaluated, evaluated.exports);
  return { state, get: (world = "private") => evaluated.exports.GET(new Request(`https://example.invalid/api/map/coverage?world=${encodeURIComponent(world)}`)) };
}
test("coverage leases authorize every request and bind world, viewer, assets, source and completed-scan expiry", async () => {
  const h = fixture(), response = await h.get(), body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.world, "private"); assert.equal(body.available, true); assert.match(body.cacheScope, /^[a-f0-9]{64}$/);
  assert.equal(response.headers.get("X-Map-Cache-Scope"), body.cacheScope); assert.match(response.headers.get("Cache-Control") || "", /private.*no-store/); assert.equal(response.headers.get("Vary"), "Cookie");
  assert.equal(body.sourceRevision, "b".repeat(64)); assert.equal(body.assetsRevision, "a".repeat(64)); assert.equal(body.expiresAt - body.checkedAt, 90000);
  h.state.allowed = false; assert.equal((await h.get()).status, 404); assert.equal(h.state.authorizations, 2); assert.equal(h.state.rpc, 1); assert.equal(h.state.local, 0); assert.equal(h.state.releases, 1);
});
test("pending, failed and expired coverage never masquerade as an authorized source lease", async () => {
  const h = fixture(); h.state.status = "pending"; const pending = await h.get(); assert.equal(pending.status, 202); assert.equal(pending.headers.get("Retry-After"), "1"); assert.equal((await pending.json()).available, false);
  h.state.status = "unavailable"; assert.equal((await h.get()).status, 503);
  h.state.status = "ready"; h.state.expired = true; assert.equal((await h.get()).status, 503);
  h.state.expired = false; h.state.fail = true; const failed = await h.get(); assert.equal(failed.status, 503); assert.equal((await failed.text()).includes("private filesystem detail"), false); assert.equal(h.state.local, 0);
  assert.equal(h.state.releases, 4);
});
test("coverage validates demand and control admission before scanning and supports the isolated local backend", async () => {
  const h = fixture(); assert.equal((await h.get("../private")).status, 400); assert.equal(h.state.authorizations, 0);
  h.state.admissionLimited = true; assert.equal((await h.get()).status, 429); assert.equal(h.state.rpc, 0);
  h.state.admissionLimited = false; h.state.limited = true; assert.equal((await h.get()).status, 429); assert.equal(h.state.rpc, 0);
  h.state.limited = false; h.state.compiler = false; assert.equal((await h.get()).status, 200); assert.equal(h.state.local, 1);
  h.state.directory = false; assert.equal((await h.get()).status, 404); assert.equal(h.state.local, 1);
});
