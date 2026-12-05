import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
import { defaultSavedChunkBounds, parseSavedChunkBounds } from "../../src/lib/native-map/saved-chunks.ts";
import { validZoneCoordinate } from "../../src/lib/native-map/zone-mesh.ts";
import { MapRequestScheduler, MapTransferScheduler, pacedMapBody } from "../../src/lib/native-map/qos.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";

function fixture(stage: "world" | "chunks" | "metadata" | "manifest", zone: boolean) {
  const requests = new MapRequestScheduler(), transfers = new MapTransferScheduler();
  const calls: string[] = [];
  let entered!: () => void, finish!: (value: unknown) => void, fail!: (error: Error) => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const shared = new Promise<unknown>((resolve, reject) => { finish = resolve; fail = reject; });
  let requestReleases = 0, ended = 0;
  const run = (name: string, value: unknown) => { calls.push(name); if (name === stage) { entered(); return shared; } return Promise.resolve(value); };
  const headers = { "Cache-Control": "private, no-store" };
  const require = (name: string): unknown => {
    if (name.endsWith("/compiler-client")) return { nativeMapCompilerEnabled: () => false };
    if (name.endsWith("/request-abort")) return requestAbort;
    if (name.endsWith("/service-status")) return serviceStatus;
    if (name.endsWith("/cache-scope")) return { mapBrowserCacheScope };
    if (name.endsWith("/catalog")) return { MAP_RESPONSE_HEADERS: headers, resolveNativeMapWorldSource: () => run("world", { directory: "authorized", world: { center: { x: 0, z: 0 } } }) };
    if (name.endsWith("/qos")) return { MAP_BYTES_PER_SECOND: 4194304, MAP_CONCURRENCY: 2, pacedMapBody, mapTransfers: transfers,
      mapRequests: { acquire: () => { const slot = requests.acquire(); return slot && { identify: slot.identify, release: () => { requestReleases++; slot.release(); } }; } } };
    if (name.endsWith("/qos-viewer")) return { mapViewer: async () => ({ key: "account:viewer", weight: 1 }) };
    if (name.endsWith("/uploadThrottle")) return { downloadThrottleBytesPerSec: () => 4194304, openDownloadSession: () => ({ end: () => { ended++; } }) };
    if (name.endsWith("/request-admission")) return admission;
    if (name.endsWith("/saved-chunks")) return { defaultSavedChunkBounds, parseSavedChunkBounds, savedChunks: { get: (_directory: string, _bounds: unknown, signal: AbortSignal) => {
      assert.ok(signal instanceof AbortSignal); return run("chunks", [[0, 0]]);
    } } };
    if (name.endsWith("/store")) return { getNativeMapStore: () => ({ getMetadata: (_directory: string, _chunks: unknown, signal: AbortSignal) => {
      assert.ok(signal instanceof AbortSignal); return run("metadata", { metadata: [], assetsRevision: "a".repeat(64) });
    } }) };
    if (name.endsWith("/mcServerDir")) return { MC_SERVER_DIR: "authorized-root" };
    if (name.endsWith("/zone-runtime")) return { nativeMapZonesEnabled: () => true, getNativeMapZoneStore: () => ({ manifest: (_directory: string, _zones: unknown, signal: AbortSignal) => {
      assert.ok(signal instanceof AbortSignal); return run("manifest", { assetsRevision: "a".repeat(64), zones: [] });
    } }) };
    if (name.endsWith("/zone-mesh")) return { validZoneCoordinate };
    throw new Error(`Unexpected module ${name}`);
  };
  function load(file: string) {
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const evaluated = { exports: {} as Record<string, (request: Request) => Promise<Response>> };
    new Function("require", "module", "exports", code)(require, evaluated, evaluated.exports); return evaluated.exports;
  }
  const admission = load("src/lib/native-map/request-admission.ts");
  const route = load(zone ? "src/app/api/map/zones/route.ts" : "src/app/api/map/chunks/route.ts");
  return { reached, shared, finish, fail, calls, transfers, requestReleases: () => requestReleases, ended: () => ended,
    request: (signal: AbortSignal) => zone ? route.POST(new Request("https://example.invalid/api/map/zones", { method: "POST", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ world: "plotworld", zones: [{ x: 0, z: 0 }] }) }))
      : route.GET(new Request("https://example.invalid/api/map/chunks?world=plotworld", { signal })),
  };
}

for (const [stage, zone] of [["world", false], ["world", true], ["chunks", false], ["metadata", false], ["manifest", true]] as const) {
  test(`${zone ? "zone" : "chunk"} control request releases immediately during ${stage} wait and observes late completion`, async () => {
    for (const reject of [false, true]) {
      const f = fixture(stage, zone), controller = new AbortController();
      const response = f.request(controller.signal);
      await f.reached;
      if (stage !== "world") assert.equal(f.transfers.acquire("account:viewer", "control"), null, "The original request holds its control lease");
      controller.abort();
      assert.equal((await response).status, 503);
      assert.equal(f.requestReleases(), 1); assert.equal(f.ended(), stage === "world" ? 0 : 1);
      const replacement = f.transfers.acquire("account:viewer", "control"); assert.ok(replacement); replacement.release();
      const callCount = f.calls.length;
      if (reject) f.fail(new Error("late shared failure")); else f.finish({ completed: true });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(f.calls.length, callCount, "The abandoned caller must not continue to another stage");
      assert.equal(f.requestReleases(), 1); assert.equal(f.ended(), stage === "world" ? 0 : 1);
      if (!reject) assert.deepEqual(await f.shared, { completed: true }, "Shared work remains usable after the caller returns");
    }
  });
}
