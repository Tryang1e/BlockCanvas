import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { MapTransferScheduler, MapRequestScheduler, pacedMapBody } from "../../src/lib/native-map/qos.ts";
import type * as Admission from "../../src/lib/native-map/request-admission.ts";
import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";

const source = ts.transpileModule(readFileSync("src/lib/native-map/request-admission.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture() {
  const transfers = new MapTransferScheduler(Date.now, 64 * 1024 * 1024), requests = new MapRequestScheduler();
  const state = { limited: false, failAuth: false, authCalls: 0, ended: 0, released: 0, block: false,
    viewer: { key: "account:profile-id", weight: 2 }, authGate: null as Promise<void> | null, sessions: [] as { weight: number; user: string }[], gates: [] as number[], wakes: [] as (() => void)[] };
  const exports = {};
  runInNewContext(source, { exports, Response, TextEncoder, require(id: string) {
    if (id === "./request-abort") return requestAbort;
    if (id === "./cache-scope") return { mapBrowserCacheScope };
    if (id === "./catalog") return { MAP_RESPONSE_HEADERS: { "Cache-Control": "private, no-store", Vary: "Cookie" } };
    if (id === "./qos") return { MAP_BYTES_PER_SECOND: 4194304, pacedMapBody, mapTransfers: transfers,
      mapRequests: { acquire() {
        if (state.limited) return null;
        const slot = requests.acquire();
        return slot && { identify: slot.identify, release() { state.released++; slot.release(); } };
      } } };
    if (id === "./qos-viewer") return { mapViewer: async () => { state.authCalls++; if (state.authGate) await state.authGate; if (state.failAuth) throw new Error("auth failed"); return state.viewer; } };
    if (id === "@/lib/uploadThrottle") return {
      downloadThrottleBytesPerSec: () => 4194304,
      openDownloadSession(weight: number, user: string) {
        state.sessions.push({ weight, user });
        return { gate: async (length: number) => { state.gates.push(length); if (state.block) await new Promise<void>(resolve => state.wakes.push(resolve)); },
          end: () => { state.ended++; state.wakes.splice(0).forEach(wake => wake()); } };
      },
    };
    throw new Error(id);
  } });
  return { api: exports as typeof Admission, state, transfers };
}

test("overload is rejected before authentication, and failed authentication releases admission", async () => {
  const f = fixture(), request = new Request("https://example.invalid/api/map/worlds");
  f.state.limited = true;
  assert.equal(await f.api.admitMapRequest(request), null); assert.equal(f.state.authCalls, 0);
  f.state.limited = false; f.state.failAuth = true;
  await assert.rejects(f.api.admitMapRequest(request), /auth failed/); assert.equal(f.state.released, 1);
  f.state.failAuth = false;
  const slot = await f.api.admitMapRequest(request);
  assert.ok(slot); assert.equal(slot.key, "account:profile-id"); assert.equal(slot.weight, 2); slot.release();
});

test("cancelling authentication immediately frees admission and late failure cannot release twice", async () => {
  const f = fixture(), controller = new AbortController();
  let fail!: (error: Error) => void;
  f.state.authGate = new Promise<void>((_resolve, reject) => { fail = reject; });
  const pending = f.api.admitMapRequest(new Request("https://example.invalid/api/map/chunks", { signal: controller.signal }));
  assert.equal(f.state.authCalls, 1); assert.equal(f.state.released, 0);
  controller.abort(); assert.equal(f.state.released, 1);
  assert.equal(await pending, null);
  f.state.authGate = null;
  const next = await f.api.admitMapRequest(new Request("https://example.invalid/api/map/chunks")); assert.ok(next);
  fail(new Error("late auth rejection")); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.state.released, 1); next.release(); next.release(); assert.equal(f.state.released, 2);
});

test("admitted request abort is idempotent and completed requests detach their listener", async () => {
  const f = fixture(), first = new AbortController(), second = new AbortController();
  const a = await f.api.admitMapRequest(new Request("https://example.invalid", { signal: first.signal })); assert.ok(a);
  first.abort(); a.release(); assert.equal(f.state.released, 1);
  const b = await f.api.admitMapRequest(new Request("https://example.invalid", { signal: second.signal })); assert.ok(b);
  b.release(); second.abort(); assert.equal(f.state.released, 2);
  assert.equal(await f.api.admitMapRequest(new Request("https://example.invalid", { signal: first.signal })), null);
  assert.equal(f.state.authCalls, 2);
});

test("map geometry and metadata use the existing profile identity and role weight in shared downloads", async () => {
  const f = fixture(), request = new Request("https://example.invalid/api/map/chunks");
  const viewer = (await f.api.admitMapRequest(request))!;
  const geometry = f.api.acquireMapTransfer(viewer)!, metadata = f.api.acquireMapTransfer(viewer, "control")!;
  assert.deepEqual(f.state.sessions, [{ user: "profile-id", weight: 2 }, { user: "profile-id", weight: 2 }]);
  const response = f.api.pacedMapJson(request, { chunks: [[1, 2]], players: [] }, metadata);
  assert.deepEqual(await response.json(), { chunks: [[1, 2]], players: [] });
  assert.equal(response.headers.get("X-Map-Global-Bytes-Per-Second"), "4194304");
  assert.equal(f.state.gates.length, 1); assert.equal(f.state.ended, 1);
  geometry.release(); geometry.release(); viewer.release(); assert.equal(f.state.ended, 2);
});

test("guest transfer identities remain grouped and no shared session opens when map slots are full", () => {
  const f = fixture(), viewer = { key: "guest:shared", weight: 1 };
  const a = f.api.acquireMapTransfer(viewer)!, b = f.api.acquireMapTransfer(viewer)!;
  assert.equal(f.api.acquireMapTransfer(viewer), null);
  assert.deepEqual(f.state.sessions, [{ user: "guest:shared", weight: 1 }, { user: "guest:shared", weight: 1 }]);
  a.release(); b.release();
});

test("aborting while waiting for the shared download budget releases both scheduler slots", async () => {
  const f = fixture(), abort = new AbortController(); f.state.block = true;
  const viewer = { key: "account:alice", weight: 1 }, lease = f.api.acquireMapTransfer(viewer)!;
  const reader = pacedMapBody(new Uint8Array(65536), lease, abort.signal).getReader();
  const pending = reader.read();
  await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(f.state.gates.length, 1);
  abort.abort(); await assert.rejects(pending, /expired/); assert.equal(f.state.ended, 1);
  const a = f.api.acquireMapTransfer(viewer)!, b = f.api.acquireMapTransfer(viewer)!;
  assert.ok(a); assert.ok(b); a.release(); b.release();
});

test("F5 cancellation releases a control transfer even before a response body exists", async () => {
  const f = fixture(), abort = new AbortController();
  const viewer = await f.api.admitMapRequest(new Request("https://example.invalid/api/map/worlds", { signal: abort.signal }));
  assert.ok(viewer);
  const lease = f.api.acquireMapTransfer(viewer, "control"); assert.ok(lease);
  // The route is still awaiting metadata/authorization/storage and has not yet
  // constructed pacedMapBody, whose abort handler would otherwise be too late.
  assert.equal(f.transfers.acquire(viewer.key, "control"), null);
  abort.abort();
  assert.equal(f.state.ended, 1, "The old metadata request must release its shared download session immediately");
  const replacement = f.transfers.acquire(viewer.key, "control"); assert.ok(replacement); replacement.release();
  lease.release(); viewer.release(); assert.equal(f.state.ended, 1); assert.equal(f.state.released, 1);
});

test("an already cancelled admitted request cannot open a new transfer session", async () => {
  const f = fixture(), abort = new AbortController();
  const viewer = await f.api.admitMapRequest(new Request("https://example.invalid/api/map/worlds", { signal: abort.signal }));
  assert.ok(viewer); abort.abort();
  assert.equal(f.api.acquireMapTransfer(viewer, "control"), null);
  assert.equal(f.state.sessions.length, 0);
  const replacement = f.transfers.acquire(viewer.key, "control"); assert.ok(replacement); replacement.release();
});

test("idle cancellation and JSON serialization errors release shared registrations", async () => {
  const f = fixture(), viewer = { key: "account:alice", weight: 1 }, request = new Request("https://example.invalid/api/map/chunks");
  const response = f.api.pacedMapJson(request, { chunks: [] }, f.api.acquireMapTransfer(viewer, "control")!);
  await response.body!.cancel(); assert.equal(f.state.ended, 1);
  const cyclic: { self?: unknown } = {}; cyclic.self = cyclic;
  assert.throws(() => f.api.pacedMapJson(request, cyclic, f.api.acquireMapTransfer(viewer, "control")!));
  assert.equal(f.state.ended, 2);
});
