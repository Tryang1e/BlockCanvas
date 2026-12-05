import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
import { MapCompilerError } from "../../src/lib/native-map/compiler-client.ts";
import { MapRequestScheduler, MapTransferScheduler, pacedMapBody } from "../../src/lib/native-map/qos.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";

const compiled = Object.fromEntries(Object.entries({
  admission: "../../src/lib/native-map/request-admission.ts",
  worlds: "../../src/app/api/map/worlds/route.ts",
  plots: "../../src/app/api/map/plots/route.ts",
}).map(([key, file]) => [key, ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText]));

function fixture(kind: "worlds" | "plots", stage: "list" | "authorization" | "plots") {
  const requests = new MapRequestScheduler(), transfers = new MapTransferScheduler();
  const calls: string[] = [];
  let entered!: () => void, finish!: (value: unknown) => void, fail!: (error: unknown) => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const shared = new Promise<unknown>((resolve, reject) => { finish = resolve; fail = reject; });
  let waiting = true, released = 0, ended = 0;
  const run = (name: string, value: unknown) => {
    calls.push(name);
    if (waiting && name === stage) { entered(); return shared; }
    return Promise.resolve(value);
  };
  const require = (name: string): unknown => {
    if (name.endsWith("/request-abort")) return requestAbort;
    if (name.endsWith("/service-status")) return serviceStatus;
    if (name.endsWith("/cache-scope")) return { mapBrowserCacheScope };
    if (name.endsWith("/catalog")) return {
      MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store", Vary: "Cookie" },
      listNativeMapWorlds: () => run("list", [{ name: "plotworld" }]),
      getAuthorizedMapWorld: () => run("authorization", { name: "plotworld" }),
    };
    if (name.endsWith("/plots")) return { isPublicPlotWorld: () => true, getNativeMapPlots: () => run("plots", { plots: [], updatedAt: 1 }) };
    if (name.endsWith("/presence")) return {
      getMapEnvironment: () => { calls.push("environment"); return { worlds: [] }; },
      getMapPresence: () => { calls.push("presence"); return { players: [], playersAvailable: true }; },
    };
    if (name.endsWith("/qos")) return { MAP_BYTES_PER_SECOND: 4194304, pacedMapBody, mapTransfers: transfers,
      mapRequests: { acquire: () => { const slot = requests.acquire(); return slot && {
        identify: slot.identify, release: () => { released++; slot.release(); },
      }; } },
    };
    if (name.endsWith("/qos-viewer")) return { mapViewer: async () => ({ key: "account:viewer", weight: 1 }) };
    if (name.endsWith("/uploadThrottle")) return {
      downloadThrottleBytesPerSec: () => 4194304, openDownloadSession: () => ({ end: () => { ended++; } }),
    };
    if (name.endsWith("/request-admission")) return admission;
    throw new Error(`Unexpected module ${name}`);
  };
  function load<T>(key: string): T {
    const evaluated = { exports: {} };
    new Function("require", "module", "exports", compiled[key])(require, evaluated, evaluated.exports);
    return evaluated.exports as T;
  }
  const admission = load("admission");
  const route = load<{ GET(request: Request): Promise<Response> }>(kind);
  return { calls, transfers, reached, shared, finish, fail, released: () => released, ended: () => ended,
    resume: () => { waiting = false; },
    request: (signal?: AbortSignal) => route.GET(new Request(`https://example.invalid/api/map/${kind}?world=plotworld`, { signal })),
  };
}

for (const [kind, stage] of [["worlds", "list"], ["plots", "authorization"], ["plots", "plots"]] as const) {
  test(`${kind} GET cancels its ${stage} wait, observes late results and releases slots for the replacement`, { timeout: 2000 }, async () => {
    for (const reject of [false, true]) {
      const f = fixture(kind, stage), controller = new AbortController();
      const pending = f.request(controller.signal);
      await f.reached;
      if (stage !== "authorization") assert.equal(f.transfers.acquire("account:viewer", "control"), null);
      controller.abort();
      const response = await pending;
      assert.equal(response.status, 503);
      assert.equal(response.headers.get(serviceStatus.MAP_SERVICE_ERROR_HEADER), "unavailable");
      assert.equal(response.headers.get("Retry-After"), "5");
      assert.equal(f.released(), 1); assert.equal(f.ended(), stage === "authorization" ? 0 : 1);
      const replacement = f.transfers.acquire("account:viewer", "control");
      assert.ok(replacement); replacement.release();
      const calls = f.calls.length;
      if (reject) f.fail(new Error("late private database path")); else f.finish({ completed: true });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(f.calls.length, calls, "An abandoned request must not proceed to telemetry or plot data");
      assert.equal(f.released(), 1); assert.equal(f.ended(), stage === "authorization" ? 0 : 1);
      if (!reject) assert.deepEqual(await f.shared, { completed: true }, "Shared work remains usable");
      f.resume();
      const healthy = await f.request(); assert.equal(healthy.status, 200); await healthy.text();
      assert.equal(f.released(), 2); assert.equal(f.ended(), stage === "authorization" ? 1 : 2);
    }
  });

  test(`${kind} GET classifies ${stage} failures without leaking upstream details or retaining slots`, { timeout: 2000 }, async () => {
    for (const [error, issue, retry] of [
      [new MapCompilerError("AUTH_FAILED", 17), "processor_configuration", "17"],
      [new MapCompilerError("SERVICE_BUSY", 2), "processor_busy", "2"],
      [new MapCompilerError("CONNECTION_FAILED", 8), "processor_unavailable", "8"],
      [new Error("private database path and credential"), "unavailable", "5"],
    ] as const) {
      const f = fixture(kind, stage), pending = f.request();
      await f.reached; f.fail(error);
      const response = await pending;
      assert.equal(response.status, 503);
      assert.equal(response.headers.get(serviceStatus.MAP_SERVICE_ERROR_HEADER), issue);
      assert.equal(response.headers.get("Retry-After"), retry);
      assert.doesNotMatch(await response.text(), /private|credential|processor|origin|database/);
      assert.match(response.headers.get("Cache-Control") || "", /private, no-store/);
      assert.equal(response.headers.get("Vary"), "Cookie");
      assert.equal(f.released(), 1); assert.equal(f.ended(), stage === "authorization" ? 0 : 1);
      f.resume();
      const healthy = await f.request(); assert.equal(healthy.status, 200); await healthy.text();
      assert.equal(f.released(), 2); assert.equal(f.ended(), stage === "authorization" ? 1 : 2);
    }
  });
}
