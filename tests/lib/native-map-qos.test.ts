import test from "node:test";
import assert from "node:assert/strict";
import { MapTransferScheduler, MapRequestScheduler, pacedMapBody, MAP_BYTES_PER_SECOND, mapBandwidthLimits } from "../../src/lib/native-map/qos.ts";

test("two transfers share a single 4MiB/s ceiling and a third cannot bypass concurrency", () => {
  let now = 0;
  const scheduler = new MapTransferScheduler(() => now);
  const a = scheduler.acquire("alice")!, b = scheduler.acquire("alice")!;
  assert.equal(scheduler.acquire("alice"), null);
  const first = a.reserve(65_536), second = b.reserve(65_536);
  assert.equal(first, 15.625); assert.equal(second, 31.25);
  assert.equal(scheduler.acquire("bob")!.reserve(65_536), 15.625);
  now = 1000;
  assert.equal(a.reserve(65_536), 15.625); // Idle time does not accumulate burst credit.
  assert.throws(() => a.reserve(MAP_BYTES_PER_SECOND));
  a.release(); a.release(); assert.ok(scheduler.acquire("alice"));
});

test("metadata reserves bounded slots but shares its viewer byte ceiling", () => {
  const scheduler = new MapTransferScheduler(() => 0), leases = [];
  for (let i = 0; i < 8; i++) leases.push(scheduler.acquire(`viewer-${i}`)!);
  assert.equal(scheduler.acquire("ninth"), null);
  const control = scheduler.acquire("viewer-0", "control")!;
  assert.ok(control); assert.equal(scheduler.acquire("viewer-0", "control"), null);
  assert.equal(leases[0].reserve(65536), 15.625); assert.equal(control.reserve(65536), 31.25);
  for (let i = 1; i < 4; i++) assert.ok(scheduler.acquire(`viewer-${i}`, "control"));
  assert.equal(scheduler.acquire("viewer-4", "control"), null);
  leases[0].release(); assert.ok(scheduler.acquire("ninth"));
});

test("request admission bounds concurrent authentication, per-user bursts and global bursts", () => {
  let now = 0;
  const concurrency = new MapRequestScheduler(() => now);
  const slots = Array.from({ length: 8 }, () => concurrency.acquire()!);
  assert.equal(concurrency.acquire(), null);
  assert.equal(slots[0].identify("alice"), true); assert.equal(slots[1].identify("alice"), true);
  assert.equal(slots[2].identify("alice"), false);
  slots.forEach(slot => { slot.release(); slot.release(); });
  assert.ok(concurrency.acquire());
  const viewers = new MapRequestScheduler(() => now);
  for (let i = 0; i < 24; i++) { const slot = viewers.acquire()!; assert.equal(slot.identify("alice"), true); slot.release(); }
  const denied = viewers.acquire()!; assert.equal(denied.identify("alice"), false); denied.release();
  now = 1000;
  const recovered = viewers.acquire()!; assert.equal(recovered.identify("alice"), true); recovered.release();
  const global = new MapRequestScheduler(() => now);
  for (let i = 0; i < 32; i++) { const slot = global.acquire()!; assert.equal(slot.identify(`viewer-${i}`), true); slot.release(); }
  assert.equal(global.acquire(), null);
  now += 1000 / 32; assert.ok(global.acquire());
});

test("completed work time replenishes the viewer request budget instead of becoming a false rate limit", () => {
  let now = 0;
  const scheduler = new MapRequestScheduler(() => now);
  // A normal serial request every 100 ms is 10/s, below the 12/s viewer limit.
  // There is no idle gap between finishing one request and starting the next.
  for (let i = 0; i < 240; i++) {
    const slot = scheduler.acquire(); assert.ok(slot, `Global admission at request ${i}`);
    assert.equal(slot.identify("alice"), true, `Viewer admission at request ${i}`);
    now += 100;
    slot.release();
  }
});

test("a slow request does not erase refill credit while another request remains active", () => {
  let now = 0;
  const scheduler = new MapRequestScheduler(() => now);
  const held = scheduler.acquire()!; assert.equal(held.identify("alice"), true);
  for (let i = 0; i < 100; i++) {
    const slot = scheduler.acquire()!;
    assert.equal(slot.identify("alice"), true, `Concurrent viewer admission at request ${i}`);
    now += 100; slot.release();
  }
  held.release();
});

test("invalid bandwidth settings fail safely instead of disabling limits", () => {
  assert.equal(mapBandwidthLimits({}).viewer, 4 * 1024 * 1024);
  for (const value of ["0", "-1", "Infinity", "oops", "9999"]) assert.equal(mapBandwidthLimits({ BLOCKCANVAS_MAP_MIB_PER_SECOND: value }).viewer, 4 * 1024 * 1024);
  assert.equal(mapBandwidthLimits({ BLOCKCANVAS_MAP_MIB_PER_SECOND: "2" }).viewer, 2 * 1024 * 1024);
});

test("paced stream preserves bytes, releases concurrency and cancels a no-longer-loaded chunk", async () => {
  const scheduler = new MapTransferScheduler(Date.now, 64 * 1024 * 1024);
  const signal = new AbortController();
  const bytes = new Uint8Array(140_000).map((_, index) => index % 251);
  const stream = pacedMapBody(bytes, scheduler.acquire("viewer")!, signal.signal, () => true);
  assert.deepEqual(new Uint8Array(await new Response(stream).arrayBuffer()), bytes);
  const a = scheduler.acquire("viewer"), b = scheduler.acquire("viewer");
  assert.ok(a); assert.ok(b); a.release(); b.release();
  let loaded = true;
  const revoked = pacedMapBody(bytes, scheduler.acquire("viewer")!, signal.signal, () => loaded);
  const reader = revoked.getReader();
  assert.equal((await reader.read()).value?.byteLength, 65_536);
  loaded = false;
  await assert.rejects(reader.read(), /expired/);
  const cancelled = pacedMapBody(bytes, scheduler.acquire("viewer")!, signal.signal, () => true);
  await cancelled.cancel();
  assert.ok(scheduler.acquire("viewer"));
});

test("disconnect stops an outstanding pace timer and releases its slot", async () => {
  const scheduler = new MapTransferScheduler(Date.now, 1);
  const abort = new AbortController();
  const reader = pacedMapBody(new Uint8Array(64), scheduler.acquire("viewer")!, abort.signal, () => true).getReader();
  const reading = reader.read(); abort.abort();
  await assert.rejects(reading, /expired/);
  assert.ok(scheduler.acquire("viewer")); assert.ok(scheduler.acquire("viewer"));
});

test("an idle response aborts before its first read and does not retain a transfer slot", async () => {
  const scheduler = new MapTransferScheduler();
  const abort = new AbortController();
  const stream = pacedMapBody(new Uint8Array(1024), scheduler.acquire("viewer")!, abort.signal, () => true);
  abort.abort();
  await assert.rejects(stream.getReader().read(), /expired/);
  assert.ok(scheduler.acquire("viewer")); assert.ok(scheduler.acquire("viewer"));
});
