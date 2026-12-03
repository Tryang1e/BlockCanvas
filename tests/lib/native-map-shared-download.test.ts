import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { Readable } from "node:stream";
import ts from "typescript";

type Session = { gate(length: number): Promise<void>; end(): void };
type Throttle = {
  openDownloadSession(weight?: number, user?: string): Session;
  throttledReadable(source: Readable, session: Session | null, signal?: AbortSignal): Readable;
  getThrottleStats(): { download: { active: { activeSessions: number; users: { user: string; sessions: number; weight: number }[] } } };
};
const source = ts.transpileModule(readFileSync("src/lib/uploadThrottle.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture() {
  let now = 0, nextId = 0;
  const timers = new Map<number, { at: number; callback(): void }>();
  const context = createContext({
    console: { log() {}, warn() {} }, process: { env: {} },
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback: () => void, delay: number) { const id = ++nextId; timers.set(id, { at: now + delay, callback }); return id; },
    clearTimeout(id: number) { timers.delete(id); },
    require(id: string) {
      if (id === "stream") return { Readable };
      if (id === "@/lib/qosPolicy") return { QOS_TOTAL_DEFAULT_MBPS: 4, parseMbpsEnv: (_value: unknown, _name: string, fallback: number) => fallback * 1024 * 1024 };
      throw new Error(id);
    },
  });
  function load(): Throttle { context.exports = {}; runInContext(`(function(exports, require) { ${source}\n })(exports, require)`, context); return context.exports as Throttle; }
  async function flushMicrotasks() {
    // Cross-realm gate promises need several jobs before a consumer schedules its next slice.
    for (let i = 0; i < 8; i++) await Promise.resolve();
  }
  return { load, async advance(to: number) {
    await flushMicrotasks();
    while (true) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > to) { now = to; break; }
      now = next[1].at; timers.delete(next[0]); next[1].callback();
      await flushMicrotasks();
    }
  } };
}

function consume(session: Session, record: () => void) {
  let stopped = false;
  const done = (async () => { while (!stopped) { await session.gate(65536); if (!stopped) record(); } })();
  return async () => { stopped = true; session.end(); await done; };
}

function consumeShortResponses(api: Throttle, user: string, weight: number, record: () => void) {
  let stopped = false, current: Session | undefined;
  const done = (async () => {
    while (!stopped) {
      current = api.openDownloadSession(weight, user);
      await current.gate(65536);
      if (!stopped) record();
      current.end();
    }
  })();
  return async () => { stopped = true; current?.end(); await done; };
}

test("map and file route modules share one 4MiB/s outbound budget and user-level fairness", async () => {
  const f = fixture(), maps = f.load(), files = f.load();
  const counts = { alice: 0, bob: 0 };
  const stops = [
    consume(maps.openDownloadSession(1, "alice"), () => counts.alice++),
    consume(files.openDownloadSession(1, "alice"), () => counts.alice++),
    consume(maps.openDownloadSession(1, "bob"), () => counts.bob++),
  ];
  await f.advance(4000);
  assert.ok(Math.abs(counts.alice - counts.bob) <= 3, JSON.stringify(counts));
  assert.ok(counts.alice > 110 && counts.bob > 110, JSON.stringify(counts));
  assert.ok((counts.alice + counts.bob) * 65536 <= 4 * 1024 * 1024 * 4 + 65536);
  assert.equal(files.getThrottleStats().download.active.activeSessions, 3);
  for (const stop of stops) await stop();
  assert.equal(maps.getThrottleStats().download.active.activeSessions, 0);
});

test("existing role weights remain effective across map and file sessions", async () => {
  const f = fixture(), api = f.load();
  const counts = { ordinary: 0, premium: 0 };
  const stops = [
    consume(api.openDownloadSession(1, "ordinary"), () => counts.ordinary++),
    consume(api.openDownloadSession(2, "premium"), () => counts.premium++),
    consume(api.openDownloadSession(2, "premium"), () => counts.premium++),
  ];
  await f.advance(4000);
  assert.ok(Math.abs(counts.premium - counts.ordinary * 2) <= 4, JSON.stringify(counts));
  for (const stop of stops) await stop();
});

test("file downloads split large source buffers into bounded grants without corrupting bytes", async () => {
  const f = fixture(), api = f.load(), grants: number[] = [];
  let ended = 0;
  const bytes = Buffer.alloc(1024 * 1024 + 123, 91);
  const output = api.throttledReadable(Readable.from([bytes]), { gate: async length => { grants.push(length); }, end: () => { ended++; } });
  const received: Buffer[] = [];
  for await (const part of output) received.push(part);
  assert.deepEqual(Buffer.concat(received), bytes);
  assert.ok(grants.every(length => length <= 65536)); assert.equal(grants.reduce((sum, length) => sum + length, 0), bytes.length);
  assert.ok(ended >= 1);
});

test("ending a pending shared session immediately releases its gate and user registration", async () => {
  const f = fixture(), api = f.load();
  const first = api.openDownloadSession(1, "alice"), second = api.openDownloadSession(1, "bob");
  await first.gate(65536);
  let completed = false;
  const pending = second.gate(65536).then(() => { completed = true; });
  await Promise.resolve(); assert.equal(completed, false);
  second.end(); await pending; assert.equal(completed, true);
  first.end(); first.end();
  assert.equal(api.getThrottleStats().download.active.activeSessions, 0);
});

test("short map responses cannot reset their user's share against a long file transfer", async () => {
  const f = fixture(), api = f.load();
  const counts = { maps: 0, file: 0 };
  const stops = [
    consume(api.openDownloadSession(1, "file-user"), () => counts.file++),
    consumeShortResponses(api, "map-user", 1, () => counts.maps++),
  ];
  await f.advance(4000);
  assert.ok(counts.file > 110 && counts.maps > 110, JSON.stringify(counts));
  assert.ok(Math.abs(counts.file - counts.maps) <= 2, JSON.stringify(counts));
  for (const stop of stops) await stop();
  assert.equal(api.getThrottleStats().download.active.activeSessions, 0);
});

test("multiple short map responses and a file share one user's weighted entitlement", async () => {
  const f = fixture(), api = f.load();
  const counts = { premium: 0, ordinary: 0 };
  const stops = [
    consume(api.openDownloadSession(1, "ordinary"), () => counts.ordinary++),
    consume(api.openDownloadSession(2, "premium"), () => counts.premium++),
    consumeShortResponses(api, "premium", 2, () => counts.premium++),
    consumeShortResponses(api, "premium", 2, () => counts.premium++),
  ];
  await f.advance(4000);
  assert.ok(counts.ordinary > 70, JSON.stringify(counts));
  assert.ok(Math.abs(counts.premium - counts.ordinary * 2) <= 3, JSON.stringify(counts));
  for (const stop of stops) await stop();
});

test("unready map streams do not reduce their own user's active file share", async () => {
  const f = fixture(), api = f.load();
  const idleMaps = [api.openDownloadSession(1, "alice"), api.openDownloadSession(1, "alice")];
  const counts = { alice: 0, bob: 0 };
  const stops = [
    consume(api.openDownloadSession(1, "alice"), () => counts.alice++),
    consume(api.openDownloadSession(1, "bob"), () => counts.bob++),
  ];
  await f.advance(4000);
  assert.ok(Math.abs(counts.alice - counts.bob) <= 2, JSON.stringify(counts));
  for (const stop of stops) await stop();
  idleMaps.forEach(session => session.end());
});

test("one remaining user immediately reclaims the shared outbound capacity", async () => {
  const f = fixture(), api = f.load();
  const counts = { alice: 0, bob: 0 };
  const stopAlice = consume(api.openDownloadSession(1, "alice"), () => counts.alice++);
  const stopBob = consume(api.openDownloadSession(1, "bob"), () => counts.bob++);
  await f.advance(2000);
  await stopBob();
  const before = counts.alice;
  await f.advance(4000);
  assert.ok(counts.alice - before >= 120, JSON.stringify(counts));
  await stopAlice();
});
