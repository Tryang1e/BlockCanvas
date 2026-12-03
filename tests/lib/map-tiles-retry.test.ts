import test from "node:test";
import assert from "node:assert/strict";
import { RETRY_BASE_MS, RETRY_MAX_MS, fetchWithRetry, retryDelay, retryable } from "../../src/lib/map-tiles/client/retry.ts";

test("retryDelay doubles from 1 s up to 30 s, spread ±25%", () => {
  const low = () => 0, high = () => 0.999999;
  assert.equal(retryDelay(1, null, low), RETRY_BASE_MS * 0.75);
  assert.ok(Math.abs(retryDelay(1, null, high) - RETRY_BASE_MS * 1.25) < 1);
  assert.equal(retryDelay(2, null, low), 2 * RETRY_BASE_MS * 0.75);
  assert.equal(retryDelay(4, null, low), 8 * RETRY_BASE_MS * 0.75);
  // Capped before the spread, so the longest wait stays within 30 s +25%.
  assert.equal(retryDelay(20, null, low), RETRY_MAX_MS * 0.75);
  assert.ok(retryDelay(1000, null, high) <= RETRY_MAX_MS * 1.25);
  // Zero or negative counts behave like the first failure (never a shorter wait).
  assert.equal(retryDelay(0, null, low), RETRY_BASE_MS * 0.75);
});

test("retryDelay never comes back before Retry-After (delta seconds, capped at 5 minutes)", () => {
  const low = () => 0;
  assert.equal(retryDelay(1, "7", low), 7000);
  assert.equal(retryDelay(1, "0.5", low), 750); // shorter than the back-off: the back-off wins
  assert.equal(retryDelay(1, "100000", low), 300_000);
  // HTTP dates, junk and non-positive values are ignored rather than trusted.
  assert.equal(retryDelay(1, "Wed, 21 Oct 2026 07:28:00 GMT", low), 750);
  assert.equal(retryDelay(1, "-5", low), 750);
  assert.equal(retryDelay(1, "", low), 750);
  assert.equal(retryDelay(3, "1", low), 3000);
});

test("retryable: refusals, server errors and no answer only", () => {
  for (const status of [null, 429, 500, 502, 503, 504]) assert.equal(retryable(status), true, String(status));
  for (const status of [200, 304, 400, 403, 404, 409, 413]) assert.equal(retryable(status), false, String(status));
});

/** Runs `body` with fetch and setTimeout replaced: timers fire at once (their delays are recorded). */
async function withFakes<T>(answers: (Response | Error)[], body: (calls: string[], delays: number[]) => Promise<T>) {
  const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout;
  const calls: string[] = [], delays: number[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    const answer = answers.shift();
    if (!answer) throw new Error("no more answers");
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  globalThis.setTimeout = ((fn: () => void, ms: number) => { delays.push(ms); return realTimeout(fn, 0); }) as typeof setTimeout;
  try { return await body(calls, delays); }
  finally { globalThis.fetch = realFetch; globalThis.setTimeout = realTimeout; }
}

test("fetchWithRetry tries again after refusals and network errors, then returns the answer", async () => {
  await withFakes([new Response(null, { status: 429, headers: { "Retry-After": "3" } }), new TypeError("offline"), new Response("ok")], async (calls, delays) => {
    const response = await fetchWithRetry("/x");
    assert.equal(response.status, 200);
    assert.equal(calls.length, 3);
    assert.equal(delays.length, 2);
    assert.ok(delays[0] >= 3000, `Retry-After honoured (${delays[0]})`);
  });
});

test("fetchWithRetry returns final answers at once: success, client errors, and the last try", async () => {
  await withFakes([new Response(null, { status: 404 })], async calls => {
    assert.equal((await fetchWithRetry("/x")).status, 404);
    assert.equal(calls.length, 1);
  });
  await withFakes([new Response(null, { status: 503 }), new Response(null, { status: 503 })], async calls => {
    assert.equal((await fetchWithRetry("/x", {}, 2)).status, 503);
    assert.equal(calls.length, 2);
  });
  await withFakes([new TypeError("offline"), new TypeError("offline")], async calls => {
    await assert.rejects(fetchWithRetry("/x", {}, 2), TypeError);
    assert.equal(calls.length, 2);
  });
});

test("fetchWithRetry stops waiting when aborted", async () => {
  const controller = new AbortController();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(null, { status: 503 }); }) as typeof fetch;
  try {
    const pending = fetchWithRetry("/x", { signal: controller.signal });
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await assert.rejects(pending);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = realFetch; }
});
