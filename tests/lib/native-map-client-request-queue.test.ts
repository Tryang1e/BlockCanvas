import test from "node:test";
import assert from "node:assert/strict";
import { MapClientRequestQueue, type MapClientRequestLease } from "../../src/lib/native-map/client-request-queue.ts";

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const gate = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
const signal = () => new AbortController().signal;
function clock() {
  let now = 1000, next = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return { now: () => now, schedule: (callback: () => void, delay: number) => {
    const id = next++; timers.set(id, { at: now + delay, callback }); return () => { timers.delete(id); };
  }, advance: (ms: number) => {
    const target = now + ms;
    for (let count = 0; count < 1000; count++) {
      const entry = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) { now = target; return; }
      now = entry[1].at; timers.delete(entry[0]); entry[1].callback();
    }
    throw new Error("Timer loop");
  }, timers: () => timers.size };
}

test("all viewers share one data and one control body reservation without starving either lane", async () => {
  const queue = new MapClientRequestQueue(), first = await queue.acquire("data", signal());
  const order: string[] = [];
  const data = queue.acquire("data", signal()).then(lease => { order.push("next data"); return lease; });
  const control = queue.acquire("control", signal()).then(lease => { order.push("coverage"); return lease; });
  const meta = await control;
  assert.deepEqual(order, ["coverage"]); assert.equal(queue.stats().active, 2);
  const nextControl = queue.acquire("control", signal()).then(lease => { order.push("worlds"); return lease; });
  await turn(); assert.deepEqual(order, ["coverage"]);
  first.release(); const nextData = await data;
  assert.deepEqual(order, ["coverage", "next data"], "A second control cannot overlap the first or starve data");
  assert.equal(queue.stats().control, 1); assert.equal(queue.stats().active, 2);
  meta.release(); const worlds = await nextControl;
  assert.deepEqual(order, ["coverage", "next data", "worlds"]);
  nextData.release(); worlds.release(); assert.equal(queue.stats().active, 0); assert.equal(queue.stats().pending, 0);
});

test("a hanging data body leaves coverage and player authorization refreshes runnable", async () => {
  const queue = new MapClientRequestQueue(), body = gate(); let secondDataStarted = false, controls = 0;
  const streaming = queue.run("data", signal(), async () => { await body.promise; });
  const following = queue.run("data", signal(), async () => { secondDataStarted = true; });
  try {
    for (let index = 0; index < 4; index++) {
      await queue.run("control", signal(), async () => {
        controls++; assert.equal(queue.stats().active, 2);
        assert.equal(secondDataStarted, false, "The spare slot belongs to authorization, even before the previous body finishes");
      });
    }
    assert.equal(controls, 4); assert.equal(queue.stats().active, 1); assert.equal(queue.stats().pending, 1);
  } finally { body.resolve(); await streaming; await following; }
  assert.equal(secondDataStarted, true); assert.equal(queue.stats().active, 0);
});

test("queued deadlines cancel without fetching or blocking a later viewer", async () => {
  const queue = new MapClientRequestQueue(), occupied = await queue.acquire("control", signal());
  const abandoned = new AbortController(); let fetched = false;
  const obsolete = queue.run("control", abandoned.signal, async () => { fetched = true; });
  const failure = assert.rejects(obsolete, { name: "TimeoutError" });
  abandoned.abort(new DOMException("Request deadline", "TimeoutError")); await failure;
  const next = queue.acquire("control", signal());
  assert.equal(queue.stats().pending, 1); occupied.release(); const lease = await next;
  assert.equal(fetched, false); assert.equal(queue.stats().pending, 0); lease.release();
});

test("aborting an active caller keeps its reservation until its response task actually settles", async () => {
  const queue = new MapClientRequestQueue(), controller = new AbortController(), held = gate();
  let started = false;
  const current = queue.run("control", controller.signal, async () => { await held.promise; });
  await turn(); controller.abort();
  const following = queue.run("control", signal(), async () => { started = true; });
  await turn(); assert.equal(started, false); assert.equal(queue.stats().control, 1);
  held.resolve(); await current; await following; assert.equal(started, true); assert.equal(queue.stats().active, 0);
});

test("run releases on rejection and explicit release is idempotent", async () => {
  const queue = new MapClientRequestQueue();
  await assert.rejects(queue.run("data", signal(), async () => { throw new Error("body failed"); }), /body failed/);
  assert.equal(queue.stats().active, 0);
  const lease = await queue.acquire("control", signal()); lease.release(); lease.release();
  lease.observe(new Response(null, { status: 429 }));
  assert.deepEqual(queue.stats(), { active: 0, control: 0, pending: 0, pendingControl: 0, cooldownMs: 0, limitedResponses: 0, unavailableResponses: 0 });
});

test("429 pauses every lane, adds jitter, and unrelated success does not reset repeated backoff", async () => {
  const timer = clock(), queue = new MapClientRequestQueue({ ...timer, random: () => .5 });
  const first = await queue.acquire("data", signal()), second = await queue.acquire("control", signal());
  first.observe(new Response(null, { status: 429, headers: { "Retry-After": "1" } }));
  second.observe(new Response(null, { status: 200 })); first.release(); second.release();
  let started = 0;
  const pending = queue.run("data", signal(), async lease => {
    started++; lease.observe(new Response(null, { status: 429, headers: { "Retry-After": "1" } }));
  });
  const control = queue.run("control", signal(), async () => { started++; });
  assert.equal(queue.stats().cooldownMs, 1125); assert.equal(timer.timers(), 1);
  timer.advance(1124); await turn(); assert.equal(started, 0);
  timer.advance(1); await pending; await control; assert.equal(started, 2);
  assert.equal(queue.stats().cooldownMs, 2250, "Repeated 429 uses a shared exponential cooldown despite another successful route");
  assert.equal(timer.timers(), 0, "Idle cooldown does not leave a timer running");
});

test("Retry-After dates and long delays are lower bounds, and cancellation clears a queued wakeup", async () => {
  const timer = clock(), queue = new MapClientRequestQueue({ ...timer, random: () => 0 });
  const lease = await queue.acquire("control", signal());
  lease.observe(new Response(null, { status: 429, headers: { "Retry-After": new Date(timer.now() + 60_000).toUTCString() } }));
  lease.release(); assert.equal(queue.stats().cooldownMs, 60_000);
  const controller = new AbortController(); let called = false;
  const pending = queue.run("control", controller.signal, async () => { called = true; });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  timer.advance(59_999); await turn(); assert.equal(called, false);
  controller.abort(); await rejected; assert.equal(timer.timers(), 0);
  timer.advance(1);
  await queue.run("control", signal(), async () => { called = true; }); assert.equal(called, true);
});

test("503 pauses every queued page while control authorization stays available", async () => {
  const timer = clock(), queue = new MapClientRequestQueue({ ...timer, random: () => 0 });
  const first = await queue.acquire("data", signal());
  let fetched = 0;
  const queued = queue.run("data", signal(), async lease => { fetched++; lease.observe(new Response(null, { status: 200 })); });
  first.observe(new Response(null, { status: 503, headers: { "Retry-After": "30" } })); first.release();
  await queue.run("control", signal(), async () => {});
  assert.equal(queue.stats().unavailableResponses, 1); assert.equal(fetched, 0);
  timer.advance(29_999); await turn(); assert.equal(fetched, 0, "Another revision cannot bypass the shared data cooldown");
  timer.advance(1); await queued; assert.equal(fetched, 1); assert.equal(queue.stats().active, 0);
});

test("503 backoff grows across revisions, respects dates and cancels idle wakeups", async () => {
  const timer = clock(), queue = new MapClientRequestQueue({ ...timer, random: () => 0 });
  for (const delay of [1000, 2000, 4000, 8000]) {
    const failed = await queue.acquire("data", signal());
    failed.observe(new Response(null, { status: 503, headers: { "Retry-After": "1" } })); failed.release();
    await queue.run("control", signal(), async lease => { lease.observe(new Response(null, { status: 200 })); });
    assert.equal(queue.stats().cooldownMs, delay, "An unrelated control success cannot restart data retries at one second");
    timer.advance(delay);
  }
  const dated = await queue.acquire("data", signal());
  dated.observe(new Response(null, { status: 503, headers: { "Retry-After": new Date(timer.now() + 60_000).toUTCString() } })); dated.release();
  const controller = new AbortController();
  const pending = queue.acquire("data", controller.signal), rejected = assert.rejects(pending, { name: "AbortError" });
  assert.equal(timer.timers(), 1); controller.abort(); await rejected; assert.equal(timer.timers(), 0);
  timer.advance(60_000);
  await queue.run("data", signal(), async lease => { lease.observe(new Response(null, { status: 200 })); });
  const failedAgain = await queue.acquire("data", signal()); failedAgain.observe(new Response(null, { status: 503 })); failedAgain.release();
  assert.equal(queue.stats().cooldownMs, 1000, "A successful page resets a recovered data service's streak");
});

test("control 503 does not stall ready page bodies, but 429 still gates both lanes", async () => {
  const timer = clock(), queue = new MapClientRequestQueue({ ...timer, random: () => 0 });
  const control = await queue.acquire("control", signal());
  control.observe(new Response(null, { status: 503, headers: { "Retry-After": "10" } })); control.release();
  const page = await queue.acquire("data", signal());
  page.observe(new Response(null, { status: 429, headers: { "Retry-After": "2" } })); page.release();
  let controls = 0, pages = 0;
  const pendingControl = queue.run("control", signal(), async () => { controls++; });
  const pendingPage = queue.run("data", signal(), async () => { pages++; });
  timer.advance(1999); await turn(); assert.equal(pages, 0); assert.equal(controls, 0);
  timer.advance(1); await pendingPage; assert.equal(pages, 1); assert.equal(controls, 0);
  timer.advance(8000); await pendingControl; assert.equal(controls, 1); assert.equal(timer.timers(), 0);
});

test("a finite pending bound rejects excess callers without leaking abort listeners or reservations", async () => {
  const queue = new MapClientRequestQueue(), leases: MapClientRequestLease[] = [await queue.acquire("data", signal()), await queue.acquire("control", signal())];
  const controllers = Array.from({ length: 64 }, () => new AbortController());
  const waiting = controllers.map(controller => assert.rejects(queue.acquire("data", controller.signal), { name: "AbortError" }));
  await assert.rejects(queue.acquire("control", signal()), /queue is full/);
  controllers.forEach(controller => controller.abort()); await Promise.all(waiting);
  leases.forEach(lease => lease.release()); assert.equal(queue.stats().pending, 0); assert.equal(queue.stats().active, 0);
});

test("an already aborted caller never occupies a slot", async () => {
  const queue = new MapClientRequestQueue(), controller = new AbortController(); controller.abort();
  await assert.rejects(queue.acquire("data", controller.signal), { name: "AbortError" });
  assert.equal(queue.stats().active, 0); assert.equal(queue.stats().pending, 0);
});
