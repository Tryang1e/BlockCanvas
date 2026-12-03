import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type * as Qos from "../../src/lib/native-map/qos.ts";

const source = ts.transpileModule(readFileSync("src/lib/native-map/qos.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture() {
  let now = 0, nextId = 0, released = 0;
  const timers = new Map<number, { at: number; run(): void }>();
  const exports = {};
  runInNewContext(source, {
    exports, process: { env: {} }, Uint8Array, ReadableStream, Error,
    Date: class extends Date { static now() { return now; } },
    setTimeout(run: () => void, delay: number) { const id = ++nextId; timers.set(id, { at: now + delay, run }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const api = exports as typeof Qos;
  const microtasks = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
  return {
    api, released: () => released, pendingTimers: () => timers.size,
    lease: (delay = 0, gate?: (length: number) => Promise<void>) => ({
      reserve: (length: number) => { assert.ok(length > 0 && length <= 65536); return delay; },
      release: () => { released++; }, gate,
    }),
    async advance(to: number) {
      assert.ok(to >= now);
      await microtasks();
      for (;;) {
        const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > to) { now = to; await microtasks(); return; }
        now = entry[1].at; timers.delete(entry[0]); entry[1].run(); await microtasks();
      }
    },
  };
}

test("healthy paced transfers continue beyond 30 seconds and release once on completion", async () => {
  const f = fixture(), abort = new AbortController();
  const bytes = Uint8Array.from({ length: 65536 * 2 + 17 }, (_, index) => index % 251);
  const body = f.api.pacedMapBody(bytes, f.lease(40_000), abort.signal);
  let completed = false;
  const received = new Response(body).arrayBuffer().then(result => { completed = true; return result; });
  await f.advance(30_001);
  assert.equal(f.released(), 0); assert.equal(completed, false);
  await f.advance(120_000);
  assert.deepEqual(new Uint8Array(await received), bytes);
  assert.equal(f.released(), 1); assert.equal(f.pendingTimers(), 0);
  abort.abort(); assert.equal(f.released(), 1);
});

test("consumer inactivity expires relative to the last enqueued slice", async () => {
  const f = fixture(), abort = new AbortController();
  const reader = f.api.pacedMapBody(new Uint8Array(65537), f.lease(40_000), abort.signal).getReader();
  void reader.closed.catch(() => {});
  const first = reader.read();
  await f.advance(40_000); assert.equal((await first).value?.byteLength, 65536);
  await f.advance(129_999); assert.equal(f.released(), 0);
  await f.advance(130_000); assert.equal(f.released(), 1);
  await assert.rejects(reader.read(), /expired while idle/);
  abort.abort(); assert.equal(f.released(), 1); assert.equal(f.pendingTimers(), 0);
});

test("a never-consumed response cannot retain its slot for the whole maximum duration", async () => {
  const f = fixture();
  const body = f.api.pacedMapBody(new Uint8Array(64), f.lease(), new AbortController().signal);
  await f.advance(f.api.MAP_TRANSFER_IDLE_MS - 1); assert.equal(f.released(), 0);
  await f.advance(f.api.MAP_TRANSFER_IDLE_MS); assert.equal(f.released(), 1);
  await assert.rejects(body.getReader().read(), /expired while idle/);
  assert.equal(f.pendingTimers(), 0);
});

test("server-imposed fair-share waits are not mistaken for an idle consumer", async () => {
  const f = fixture();
  let grant!: () => void;
  const gate = new Promise<void>(resolve => { grant = resolve; });
  const reader = f.api.pacedMapBody(new Uint8Array([1, 2, 3]), f.lease(0, () => gate), new AbortController().signal).getReader();
  const reading = reader.read();
  await f.advance(120_000); assert.equal(f.released(), 0);
  grant(); await f.advance(120_000);
  assert.deepEqual((await reading).value, new Uint8Array([1, 2, 3]));
  assert.equal((await reader.read()).done, true);
  assert.equal(f.released(), 1); assert.equal(f.pendingTimers(), 0);
});

test("progress never bypasses the absolute maximum duration", async () => {
  const f = fixture();
  const body = f.api.pacedMapBody(new Uint8Array(65536 * 8), f.lease(80_000), new AbortController().signal);
  const rejected = assert.rejects(new Response(body).arrayBuffer(), /maximum duration/);
  await f.advance(f.api.MAP_TRANSFER_MAX_MS - 1); assert.equal(f.released(), 0);
  await f.advance(f.api.MAP_TRANSFER_MAX_MS); await rejected;
  assert.equal(f.released(), 1); assert.equal(f.pendingTimers(), 0);
});

test("cancellation during a shared-budget wait releases once and never enqueues late bytes", async () => {
  const f = fixture(), abort = new AbortController();
  let grant!: () => void;
  const gate = new Promise<void>(resolve => { grant = resolve; });
  const reader = f.api.pacedMapBody(new Uint8Array(64), f.lease(0, () => gate), abort.signal).getReader();
  const reading = reader.read();
  await f.advance(1000);
  await reader.cancel(); assert.equal((await reading).done, true);
  assert.equal(f.released(), 1);
  grant(); abort.abort(); await f.advance(700_000);
  assert.equal(f.released(), 1); assert.equal(f.pendingTimers(), 0);
});

test("a stalled shared gate is bounded and gate errors release the transfer", async () => {
  const f = fixture();
  const reader = f.api.pacedMapBody(new Uint8Array(64), f.lease(0, () => new Promise(() => {})), new AbortController().signal).getReader();
  const rejected = assert.rejects(reader.read(), /maximum duration/);
  await f.advance(f.api.MAP_TRANSFER_MAX_MS); await rejected;
  assert.equal(f.released(), 1); assert.equal(f.pendingTimers(), 0);
  const broken = f.api.pacedMapBody(new Uint8Array(64), f.lease(0, async () => { throw new Error("Shared gate failed"); }), new AbortController().signal).getReader();
  const failure = assert.rejects(broken.read(), /Shared gate failed/);
  await f.advance(f.api.MAP_TRANSFER_MAX_MS); await failure;
  assert.equal(f.released(), 2); assert.equal(f.pendingTimers(), 0);
});
