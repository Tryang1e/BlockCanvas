import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { ZoneStream, spreadZoneTargets, validateZoneCatalog, type ZoneContext, type ZoneInfo } from "../../src/lib/native-map/zone-client.ts";
import { decodeZonePage, ZONE_MAX_BYTES, type DecodedZonePage } from "../../src/lib/native-map/zone-mesh.ts";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import type { BrowserMeshCache, CachedMesh, MeshCacheKey } from "../../src/lib/native-map/browser-mesh-cache.ts";
import { MapClientRequestQueue } from "../../src/lib/native-map/client-request-queue.ts";

const SCOPE = "a".repeat(64), ASSETS = "b".repeat(64);
function artifact(x = 0, z = 0, changed = false) {
  const bytes = new Uint8Array(64 + 4 * 64 + 6 * 4), data = new DataView(bytes.buffer);
  data.setUint32(0, 0x324d4342, true); data.setUint32(4, 2, true); data.setUint32(8, 4, true); data.setUint32(12, 6, true);
  data.setInt32(16, x, true); data.setInt32(20, z, true); data.setFloat32(28, 1, true); data.setFloat32(32, 1, true); data.setFloat64(40, 1000, true);
  const vertices = new Float32Array(bytes.buffer, 64, 64);
  for (const [index, [px, pz]] of [[0, 0], [0, 16], [16, 16], [16, 0]].entries()) vertices.set([px, 1, pz, 0, 1, 0, 1, 1, 1, px, pz, 0, 0, 1, 1, changed ? 1 : 0], index * 16);
  new Uint32Array(bytes.buffer, 320, 6).set([0, 1, 2, 0, 2, 3]);
  const encoded = encodeZonePages({ zoneX: Math.floor(x / 2), zoneZ: Math.floor(z / 2), assetsRevision: ASSETS, members: [{ revision: geometryRevision(bytes), buffer: bytes }] });
  const info: ZoneInfo = { x: Math.floor(x / 2), z: Math.floor(z / 2), status: "ready", revision: encoded.revision, members: encoded.members,
    pages: encoded.pages.map(page => ({ revision: page.revision, bytes: page.bytes.length, slots: page.slots })) };
  return { ...encoded, info };
}
const INITIAL = artifact();
test("wide requests cover every spatial sector early without losing or duplicating targets", () => {
  const targets = Array.from({ length: 256 }, (_, i) => ({ x: i % 16 - 8, z: Math.floor(i / 16) - 8, foreground: true }))
    .sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z);
  const ordered = spreadZoneTargets(targets);
  assert.equal(ordered[0], targets[0]);
  assert.equal(new Set(ordered).size, targets.length);
  assert.equal(new Set(ordered.slice(1, 17).map(t => `${Math.floor((t.x + 8) / 4)}:${Math.floor((t.z + 8) / 4)}`)).size, 16);
  assert.deepEqual(new Set(ordered), new Set(targets));
});
const coverage = (checkedAt: number, revision = "c".repeat(64)) => ({ world: "void", scope: SCOPE, assetsRevision: ASSETS, revision, checkedAt, expiresAt: checkedAt + 90_000 });
const initialContext = (): ZoneContext => ({ world: "void", scope: SCOPE, assetsRevision: ASSETS, targets: [{ x: 0, z: 0, foreground: true }] });
const catalog = (context: ZoneContext, zones: ZoneInfo[]) => ({ version: 1, world: context.world, cacheScope: context.scope, assetsRevision: context.assetsRevision, zones });
const cacheId = (key: MeshCacheKey) => JSON.stringify([key.scope, key.world, key.x, key.z, key.assetsRevision, key.pageRevision]);
const gate = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

function harness(t: TestContext, requestQueue?: MapClientRequestQueue) {
  let now = 1000, context = initialContext(), valid = true, depth = 0, currentArtifact = INITIAL;
  const requestTimers = new Set<{ at: number; callback: () => void }>();
  requestQueue ??= new MapClientRequestQueue({ now: () => now, random: () => 0, schedule: (callback, delay) => {
    const timer = { at: now + delay, callback }; requestTimers.add(timer); return () => { requestTimers.delete(timer); };
  } });
  let catalogResponse: ((body: { zones: { x: number; z: number }[]; sourceRevision?: string }) => Response | Promise<Response>) | undefined;
  let pageResponse: ((url: string, options?: RequestInit) => Response | Promise<Response>) | undefined;
  let decodeGate: ReturnType<typeof gate> | undefined, putGate: ReturnType<typeof gate> | undefined;
  const stored = new Map<string, CachedMesh>(), requests: { url: string; body?: { zones: { x: number; z: number }[] } }[] = [];
  const staged: DecodedZonePage[] = [], metadata: ZoneInfo[] = [], retained = new Set<string>();
  let denied = 0, assetsChanged = 0, decoded = 0, deletes = 0, puts = 0, stageDepth = false;
  const cache = {
    async get(key: MeshCacheKey) { const value = stored.get(cacheId(key)); return value ? { revision: value.revision, buffer: value.buffer.slice(0) } : null; },
    async put(key: MeshCacheKey, value: CachedMesh) { puts++; if (putGate) await putGate.promise; stored.set(cacheId(key), { revision: value.revision, buffer: value.buffer.slice(0) }); },
    async delete(key: MeshCacheKey) { deletes++; stored.delete(cacheId(key)); },
  };
  const stream = new ZoneStream(cache as unknown as BrowserMeshCache, {
    valid: () => valid, depth: () => depth, retained: revision => retained.has(revision),
    decode: async buffer => { decoded++; if (decodeGate) await decodeGate.promise; return decodeZonePage(buffer); },
    stage: page => { staged.push(page); retained.add(page.revision); if (stageDepth) depth++; }, metadata: info => metadata.push(info),
    denied: () => { denied++; valid = false; stream.reset(); }, assetsChanged: () => { assetsChanged++; valid = false; stream.reset(); }, redraw() {},
  }, requestQueue);
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    const url = String(input), body = options?.body ? JSON.parse(String(options.body)) : undefined;
    requests.push({ url, body });
    if (url === "/api/map/zones") {
      if (catalogResponse) return catalogResponse(body);
      return Response.json({ ...catalog(context, body.zones.map((target: { x: number; z: number }) => target.x === currentArtifact.info.x && target.z === currentArtifact.info.z ? currentArtifact.info : { ...target, status: "missing" })),
        ...(body.sourceRevision ? { sourceRevision: body.sourceRevision } : {}) }, { headers: { "X-Map-Cache-Scope": context.scope } });
    }
    if (pageResponse) return pageResponse(url, options);
    const page = currentArtifact.pages[0];
    return new Response(page.bytes.slice(), { headers: { "Content-Length": String(page.bytes.length), "X-Map-Decoded-Length": String(page.bytes.length), "X-Map-Cache-Scope": context.scope, "X-Map-Assets-Revision": context.assetsRevision, "X-Map-Revision": page.revision } });
  });
  const flush = async (turns = 8) => { for (let turn = 0; turn < turns; turn++) { stream.tick(context); await new Promise(resolve => setImmediate(resolve)); } };
  const key = () => ({ scope: context.scope, world: context.world, x: currentArtifact.info.x, z: currentArtifact.info.z, assetsRevision: context.assetsRevision, pageRevision: currentArtifact.pages[0].revision });
  return {
    stream, cache, stored, requests, staged, metadata, retained, flush, key,
    seed: (buffer = currentArtifact.pages[0].bytes.buffer as ArrayBuffer, revision = currentArtifact.pages[0].revision) => stored.set(cacheId(key()), { revision, buffer: buffer.slice(0) }),
    advance: (ms: number) => {
      now += ms;
      for (const timer of [...requestTimers]) if (timer.at <= now) { requestTimers.delete(timer); timer.callback(); }
    },
    setContext: (value: ZoneContext) => { context = value; }, context: () => context,
    setValid: (value: boolean) => { valid = value; }, setDepth: (value: number) => { depth = value; },
    countStagedDepth: () => { stageDepth = true; },
    setCatalog: (value: typeof catalogResponse) => { catalogResponse = value; }, setPage: (value: typeof pageResponse) => { pageResponse = value; },
    setArtifact: (value: typeof INITIAL) => { currentArtifact = value; },
    deferDecode: () => { decodeGate = gate(); return decodeGate; }, deferPut: () => { putGate = gate(); return putGate; },
    stats: () => ({ denied, assetsChanged, decoded, deletes, puts }),
    finish: () => { valid = false; stream.reset(); decodeGate?.resolve(); putGate?.resolve(); },
  };
}

test("panning away finishes a bounded page into disk cache without decoding, and returning reuses it", async t => {
  const h = harness(t), pending = gate(); t.after(() => { pending.resolve(); h.finish(); });
  h.setPage(async () => {
    await pending.promise;
    const page = INITIAL.pages[0];
    return new Response(page.bytes.slice(), { headers: { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": page.revision } });
  });
  await h.flush();
  assert.equal(h.requests.filter(request => request.url !== "/api/map/zones").length, 1);
  h.setContext({ ...h.context(), targets: [] }); await h.flush();
  pending.resolve(); await h.flush();
  assert.equal(h.stored.size, 1); assert.equal(h.stats().decoded, 0); assert.equal(h.staged.length, 0);
  h.setContext(initialContext()); await h.flush();
  assert.equal(h.staged.length, 1); assert.equal(h.stream.stats().cacheHits, 1);
  assert.equal(h.requests.filter(request => request.url !== "/api/map/zones").length, 1);
});

test("same-source authenticated coverage keeps old ready catalogs usable without repeated metadata or geometry downloads", async t => {
  const h = harness(t); t.after(h.finish);
  assert.equal(h.stream.setCoverageProof(coverage(1000), 1000), "accepted");
  await h.flush(); assert.equal(h.staged.length, 1);
  assert.equal(h.stream.sourceCurrent(h.staged[0], h.context()), true);
  assert.equal(h.stream.sourcePageCurrent(0, 0, h.staged[0].revision), true);
  assert.equal(h.stream.sourcePageCurrent(0, 0, "e".repeat(64)), false);
  assert.equal(h.stream.sourceZoneCurrent(0, 0), true);
  assert.equal(h.stream.sourceMissing(0, 0), false); assert.equal(h.stream.sourceMissing(1, 0), true);
  assert.equal(h.stream.sourceMissing(2, 0), false, "Unrequested zones do not certify missing membership");
  const catalogs = () => h.requests.filter(request => request.url === "/api/map/zones").length;
  assert.equal(catalogs(), 1);
  h.advance(90_001); h.stream.setCoverageProof(coverage(90_000), 91_001);
  await h.flush(); assert.equal(catalogs(), 1);
  assert.ok(h.stream.member(0, 0)); assert.equal(h.stream.current(h.staged[0], h.context()), true);
  h.retained.clear(); await h.flush();
  assert.equal(h.staged.length, 2, "An evicted GPU page can return from IDB under the same verified source epoch");
  assert.equal(h.stream.stats().networkPages, 1); assert.equal(h.stream.stats().cacheHits, 1);
  h.advance(90_000);
  assert.equal(h.stream.member(0, 0), undefined); assert.equal(h.stream.current(h.staged[0], h.context()), false);
  assert.equal(h.stream.sourcePageCurrent(0, 0, h.staged[0].revision), false); assert.equal(h.stream.sourceZoneCurrent(0, 0), false);
  assert.equal(h.stream.sourceMissing(1, 0), false);
  await h.flush(); assert.equal(catalogs(), 2, "Expired global authority falls back to ordinary catalog freshness checks");
});

test("coverage skips ready/missing catalog retries but leaves queued, busy and error work progressing", async t => {
  const h = harness(t); t.after(h.finish);
  h.setContext({ ...h.context(), targets: [0, 1, 2, 3, 4].map(x => ({ x, z: 0, foreground: true })) });
  const statuses = ["missing", "queued", "busy", "error", "missing"] as const;
  h.setCatalog(body => Response.json({ ...catalog(h.context(), body.zones.map(({ x, z }) => ({ x, z, status: statuses[x] }))), sourceRevision: body.sourceRevision }, { headers: { "X-Map-Cache-Scope": SCOPE } }));
  h.stream.setCoverageProof(coverage(1000), 1000); await h.flush();
  h.advance(11_000); await h.flush();
  const requests = h.requests.filter(request => request.url === "/api/map/zones");
  assert.equal(requests.length, 2); assert.deepEqual(requests[1].body!.zones.map(zone => zone.x).sort(), [1, 2, 3]);
  assert.equal(h.stream.sourceZoneCurrent(0, 0), true); assert.equal(h.stream.sourceZoneCurrent(1, 0), false);
  assert.equal(h.stream.sourceMissing(0, 0), true); assert.equal(h.stream.sourceMissing(1, 1), true); assert.equal(h.stream.sourceMissing(2, 0), false);
  assert.equal(h.stream.sourcePageCurrent(0, 0, INITIAL.pages[0].revision), false, "A missing zone does not authorize any page body");
});

test("first or changed global proof cannot retroactively extend a catalog that was fetched outside its epoch", async t => {
  for (const changedDuringRequest of [false, true]) {
    const h = harness(t), pending = gate();
    try {
      if (changedDuringRequest) h.stream.setCoverageProof(coverage(1000), 1000);
      h.setCatalog(async body => { await pending.promise; return Response.json({ ...catalog(h.context(), body.zones.map(() => INITIAL.info)), sourceRevision: body.sourceRevision }, { headers: { "X-Map-Cache-Scope": SCOPE } }); });
      await h.flush(1);
      h.stream.setCoverageProof(coverage(1000, "d".repeat(64)), 1000);
      pending.resolve(); await h.flush(); assert.equal(h.staged.length, 1);
      assert.equal(h.stream.sourceCurrent(h.staged[0], h.context()), false);
      h.advance(90_001); h.stream.setCoverageProof(coverage(90_000, "d".repeat(64)), 91_001);
      assert.equal(h.stream.current(h.staged[0], h.context()), false);
      assert.equal(h.stream.member(0, 0), undefined);
    } finally { pending.resolve(); h.finish(); }
  }
});

test("missing or mismatched server source echoes cannot bind a legacy catalog to global coverage", async t => {
  for (const echo of [undefined, "d".repeat(64)]) {
    const h = harness(t);
    try {
      h.stream.setCoverageProof(coverage(1000), 1000);
      h.setCatalog(body => {
        assert.equal(body.sourceRevision, coverage(1000).revision, "The authenticated epoch is sent with the source-bound metadata request");
        return Response.json({ ...catalog(h.context(), body.zones.map(() => INITIAL.info)), sourceRevision: echo }, { headers: { "X-Map-Cache-Scope": SCOPE } });
      });
      await h.flush(); assert.equal(h.staged.length, 1);
      assert.equal(h.stream.current(h.staged[0], h.context()), true, "Legacy short-lived validation still works");
      assert.equal(h.stream.sourceCurrent(h.staged[0], h.context()), false, "The page cannot enter a long-lived accumulated frame");
      h.advance(90_001); h.stream.setCoverageProof(coverage(90_000), 91_001);
      assert.equal(h.stream.current(h.staged[0], h.context()), false);
    } finally { h.finish(); }
  }
});

test("coverage scope/world/assets mismatches revoke extended catalog authority and reset forgets all epoch bindings", async t => {
  const h = harness(t); t.after(h.finish);
  h.stream.setCoverageProof(coverage(1000), 1000); await h.flush(); h.advance(90_001);
  h.stream.setCoverageProof(coverage(90_000), 91_001); assert.equal(h.stream.current(h.staged[0], h.context()), true);
  for (const wrong of [{ ...coverage(90_000), scope: "e".repeat(64) }, { ...coverage(90_000), world: "other" }, { ...coverage(90_000), assetsRevision: "e".repeat(64) }]) {
    assert.equal(h.stream.setCoverageProof(wrong, 91_001), "invalid");
    assert.equal(h.stream.current(h.staged[0], h.context()), false);
    h.stream.setCoverageProof(coverage(90_000), 91_001);
  }
  h.stream.reset(); assert.equal(h.stream.current(h.staged[0], h.context()), false);
});

test("wide-view catalog retention has a hard bound even when every old target remains in the viewport", async t => {
  const h = harness(t); t.after(h.finish);
  const targets = Array.from({ length: 32_770 }, (_, x) => ({ x, z: 0, foreground: true }));
  h.setContext({ ...h.context(), targets });
  const records = (h.stream as unknown as { records: Map<string, { info: ZoneInfo; validatedAt: number; retryAt: number }> }).records;
  for (let x = 0; x < 32_768; x++) records.set(`${x}:0`, { info: { x, z: 0, status: "missing" }, validatedAt: 1000, retryAt: 100_000 });
  await h.flush(2);
  assert.equal(records.size, 32_768);
  assert.ok(records.has("32768:0")); assert.ok(records.has("32769:0"));
  assert.equal(records.has("0:0"), false); assert.equal(records.has("1:0"), false);
});

function concurrentPages(t: TestContext) {
  const h = harness(t), prepared = [artifact(0), artifact(2), artifact(4)];
  const readers = new Map<number, ReadableStreamDefaultController<Uint8Array>>(), cancelled: number[] = [];
  h.countStagedDepth();
  h.setContext({ ...h.context(), targets: prepared.map(page => ({ x: page.info.x, z: 0, foreground: true })) });
  h.setCatalog(body => Response.json(catalog(h.context(), body.zones.map(target => prepared[target.x].info)), { headers: { "X-Map-Cache-Scope": SCOPE } }));
  h.setPage(url => {
    const index = prepared.findIndex(value => url.endsWith(value.pages[0].revision)); assert.ok(index >= 0);
    const page = prepared[index].pages[0];
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { readers.set(index, controller); }, cancel() { cancelled.push(index); } }), {
      headers: { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": page.revision, "X-Map-Decoded-Length": String(page.bytes.length) },
    });
  });
  return { ...h, prepared, readers, cancelled,
    complete: (index: number) => { const controller = readers.get(index); assert.ok(controller); controller.enqueue(prepared[index].pages[0].bytes.slice()); controller.close(); },
    payloadRequests: () => h.requests.filter(request => !request.body),
  };
}

test("pause retains fresh proofs and persistent payloads but suspends work without renewing expiry", async t => {
  const h = harness(t);
  try {
    await h.flush(); assert.equal(h.staged.length, 1);
    assert.deepEqual(h.stream.stats(), { cacheHits: 0, networkPages: 1, decodedPages: 1, serviceIssue: null });
    const requests = h.requests.length;
    h.setValid(false); h.stream.pause(); await h.flush();
    assert.equal(h.requests.length, requests); assert.equal(h.stream.current(h.staged[0], h.context()), false);
    h.setValid(true); await h.flush();
    assert.equal(h.requests.length, requests, "A short pause must not discard a still-fresh catalog");
    assert.equal(h.stream.current(h.staged[0], h.context()), true);
    h.setValid(false); h.stream.pause(); h.advance(91_000); h.setCatalog(() => new Response(null, { status: 503 }));
    h.setValid(true); await h.flush();
    assert.equal(h.stream.current(h.staged[0], h.context()), false, "Pause must never extend cached authorization");
  } finally { h.finish(); }
});

test("pause keeps both deferred decode reservations and counts only current valid cached decodes", async t => {
  const h = harness(t), gate = h.deferDecode();
  try {
    h.seed(); await h.flush(); assert.equal(h.stats().decoded, 1);
    h.setValid(false); h.stream.pause(); h.setValid(true); await h.flush();
    assert.equal(h.stats().decoded, 1, "The cancelled decoder still holds its page reservation until it settles");
    gate.resolve(); await h.flush();
    assert.equal(h.staged.length, 1); assert.deepEqual(h.stream.stats(), { cacheHits: 1, networkPages: 0, decodedPages: 1, serviceIssue: null });
  } finally { h.finish(); }
});

test("stable wide-view camera frames reuse target membership until selection changes", async t => {
  const h = harness(t);
  try {
    let coordinateReads = 0;
    const targets = Array.from({ length: 4096 }, (_, x) => ({
      get x() { coordinateReads++; return x; }, z: 0, foreground: true,
    }));
    h.setContext({ ...h.context(), targets });
    h.setDepth(2); // No payload capacity; isolate repeated membership work.
    await h.flush(1);
    const afterSelection = coordinateReads;
    await h.flush(30);
    assert.equal(coordinateReads, afterSelection, "Camera-only frames must not reread all target coordinates");
    h.setContext({ ...h.context(), targets: [{ x: 5000, z: 0, foreground: true }] });
    h.advance(200);
    await h.flush(1);
    assert.deepEqual(h.requests.at(-1)?.body?.zones, [{ x: 5000, z: 0 }], "A replaced viewport must discover its own target");
  } finally { h.finish(); }
});

test("zone catalog validates world, viewer, atlas, unique coverage and exact requested zones", () => {
  const context = initialContext(), good = catalog(context, [INITIAL.info]);
  assert.deepEqual(validateZoneCatalog(good, context, context.targets), [INITIAL.info].map(info => ({ ...info, members: info.members?.map(({ x, z, slot, revision, minY, maxY, groundY }) => ({ x, z, slot, revision, minY, maxY, groundY })) })));
  type MutableCatalog = ReturnType<typeof catalog> & { zones: (ZoneInfo & { members: NonNullable<ZoneInfo["members"]>; pages: NonNullable<ZoneInfo["pages"]> })[] };
  const faults: ((value: MutableCatalog) => void)[] = [
    value => { value.world = "elsewhere"; }, value => { value.cacheScope = "c".repeat(64); }, value => { value.assetsRevision = ""; },
    value => { value.assetsRevision = "c".repeat(64); }, value => { value.zones.push(value.zones[0]); },
    value => { value.zones[0].x = 1; }, value => { value.zones[0].members[0].x = 2; },
    value => { value.zones[0].members.push(value.zones[0].members[0]); }, value => { value.zones[0].members[0].maxY = Infinity; },
    value => { value.zones[0].pages[0].slots = [0, 0]; }, value => { value.zones[0].pages[0].slots = [1]; },
    value => { value.zones[0].pages = []; }, value => { value.zones[0].pages[0].bytes = ZONE_MAX_BYTES + 1; },
  ];
  for (const mutate of faults) { const bad = structuredClone(good) as MutableCatalog; mutate(bad); assert.throws(() => validateZoneCatalog(bad, context, context.targets)); }
});

test("a warm zone restores unchanged local geometry only after fresh authorization and downloads no page body", async t => {
  const h = harness(t);
  try {
    h.seed(); assert.equal(h.staged.length, 0);
    await h.flush();
    assert.equal(h.staged.length, 1); assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, "/api/map/zones");
    assert.equal(h.stats().puts, 0); assert.equal(h.stats().decoded, 1);
    assert.equal(h.stream.current(h.staged[0], h.context()), true);
    h.advance(90_000);
    assert.equal(h.stream.current(h.staged[0], h.context()), false);
    assert.equal(h.stream.member(0, 0), undefined);
  } finally { h.finish(); }
});

test("a cold zone downloads once, persists before worker ownership transfer, and respects staging depth", async t => {
  const h = harness(t);
  try {
    h.setDepth(2); await h.flush(); assert.equal(h.requests.length, 1); assert.equal(h.staged.length, 0);
    h.setDepth(0); const pending = h.deferPut(); await h.flush();
    assert.equal(h.stats().puts, 1); assert.equal(h.stats().decoded, 0);
    pending.resolve(); await h.flush();
    assert.equal(h.staged.length, 1); assert.equal(h.requests.length, 2); assert.equal(h.stored.size, 1);
  } finally { h.finish(); }
});

test("a queued obsolete catalog is cancelled before fetch while a new world waits its turn", async t => {
  const queue = new MapClientRequestQueue(), h = harness(t, queue);
  const first = await queue.acquire("data", new AbortController().signal);
  const second = await queue.acquire("control", new AbortController().signal);
  try {
    await h.flush(); assert.equal(h.requests.length, 0); assert.equal(queue.stats().pendingControl, 1);
    h.setContext({ ...h.context(), world: "next_world" }); await h.flush();
    assert.equal(h.requests.length, 0); assert.equal(queue.stats().pendingControl, 1, "Reset removed the obsolete world's waiter");
    first.release(); second.release(); await h.flush();
    assert.equal(h.requests.filter(request => request.body).length, 1);
    assert.equal(h.staged.length, 1); assert.equal(h.stream.current(h.staged[0], h.context()), true);
    assert.equal(queue.stats().active, 0); assert.equal(queue.stats().pending, 0);
  } finally { first.release(); second.release(); h.finish(); }
});

test("page persistence and worker decoding release shared HTTP capacity after the bounded body", async t => {
  const queue = new MapClientRequestQueue(), h = harness(t, queue), pending = h.deferPut();
  try {
    await h.flush(); assert.equal(h.stats().puts, 1); assert.equal(h.staged.length, 0);
    assert.equal(queue.stats().active, 0, "A slow IDB write must not block worlds/coverage requests");
    const metadata = await queue.acquire("control", new AbortController().signal); metadata.release();
    pending.resolve(); await h.flush(); assert.equal(h.staged.length, 1); assert.equal(queue.stats().active, 0);
  } finally { pending.resolve(); h.finish(); }
});

test("one page stream overlaps GPU staging while the shared pipeline stays at two pages", async t => {
  const h = concurrentPages(t);
  try {
    await h.flush(); assert.equal(h.payloadRequests().length, 1); assert.deepEqual([...h.readers.keys()], [0]);
    await h.flush(); assert.equal(h.payloadRequests().length, 1, "The second page waits for HTTP capacity without duplicating either reservation");
    h.complete(0); await h.flush(); assert.equal(h.staged.length, 1); assert.equal(h.payloadRequests().length, 2, "One staged page plus one reader fills the shared pipeline");
    h.complete(1); await h.flush(); assert.equal(h.staged.length, 2); assert.equal(h.payloadRequests().length, 2, "Two staged pages leave no transfer reservation");
    h.setDepth(1); await h.flush(); assert.equal(h.payloadRequests().length, 3); assert.ok(h.readers.has(2));
    h.complete(2); await h.flush(); assert.equal(h.staged.length, 3);
  } finally { h.finish(); }
});

test("one existing GPU staging job permits only one new page stream", async t => {
  const h = concurrentPages(t);
  try {
    h.setDepth(1); await h.flush(); assert.equal(h.payloadRequests().length, 1);
    h.complete(0); await h.flush(); assert.equal(h.staged.length, 1); assert.equal(h.payloadRequests().length, 1);
    h.setDepth(0); await h.flush(); assert.equal(h.payloadRequests().length, 2, "Releasing staging admits one reader while the next page waits in the queue");
    h.complete(1); await h.flush(); assert.equal(h.payloadRequests().length, 3, "The next download overlaps the completed page's staging");
  } finally { h.finish(); }
});

test("reset cancels the active reader and queued page before either can stage stale terrain", async t => {
  const h = concurrentPages(t);
  try {
    await h.flush(); assert.equal(h.readers.size, 1);
    h.setValid(false); h.stream.reset(); await h.flush();
    assert.deepEqual(h.cancelled, [0]); assert.equal(h.payloadRequests().length, 1); assert.equal(h.staged.length, 0); assert.equal(h.stats().decoded, 0);
  } finally { h.finish(); }
});

test("a failed page releases HTTP capacity to the next queued revision without losing retry delay", async t => {
  const h = concurrentPages(t);
  try {
    await h.flush(); h.readers.get(0)!.error(new Error("one transfer failed")); await h.flush();
    assert.equal(h.payloadRequests().length, 2); assert.ok(h.readers.has(1), "The next reserved page starts when the failed reader releases its slot");
    h.complete(1); await h.flush(); assert.deepEqual(h.staged.map(page => page.zoneX), [1]);
    assert.equal(h.payloadRequests().length, 3, "The failed revision retains its retry delay");
    h.complete(2); await h.flush(); assert.deepEqual(h.staged.map(page => page.zoneX), [1, 2]);
  } finally { h.finish(); }
});

test("reset keeps non-cancellable decodes reserved until their old generation finishes", async t => {
  const h = concurrentPages(t);
  try {
    const decode = h.deferDecode(); await h.flush(); h.complete(0); await h.flush(); h.complete(1); await h.flush();
    assert.equal(h.stats().decoded, 2); assert.equal(h.staged.length, 0);
    h.stream.reset(); await h.flush();
    assert.equal(h.payloadRequests().length, 2, "A new generation must not overlap two additional buffers with old decodes");
    decode.resolve(); await h.flush();
    assert.equal(h.staged.length, 2, "Only newly validated cached pages may stage after old decodes return");
    assert.equal(h.stats().decoded, 4); assert.equal(h.payloadRequests().length, 2);
  } finally { h.finish(); }
});

for (const phase of ["catalog", "page"] as const) {
  test(`a ${phase} viewer-scope mismatch denies access without decoding or caching private geometry`, async t => {
    const h = harness(t);
    try {
      if (phase === "catalog") h.setCatalog(() => Response.json(catalog(h.context(), [INITIAL.info]), { headers: { "X-Map-Cache-Scope": "c".repeat(64) } }));
      else h.setPage(() => new Response(INITIAL.pages[0].bytes.slice(), { headers: { "X-Map-Cache-Scope": "c".repeat(64) } }));
      await h.flush(); assert.equal(h.stats().denied, 1); assert.equal(h.stats().decoded, 0); assert.equal(h.staged.length, 0); assert.equal(h.stored.size, 0);
    } finally { h.finish(); }
  });
}

test("a catalog for another world and a page with another atlas cannot enter the active scene", async t => {
  const h = harness(t);
  try {
    h.setCatalog(() => Response.json({ ...catalog(h.context(), [INITIAL.info]), world: "other" }, { headers: { "X-Map-Cache-Scope": SCOPE } }));
    await h.flush(); assert.equal(h.metadata.length, 0); assert.equal(h.requests.length, 1);
    h.advance(2001); h.setCatalog(undefined);
    h.setPage(() => new Response(INITIAL.pages[0].bytes.slice(), { headers: { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": "c".repeat(64), "X-Map-Revision": INITIAL.pages[0].revision } }));
    await h.flush(); assert.equal(h.stats().assetsChanged, 1); assert.equal(h.stats().decoded, 0); assert.equal(h.staged.length, 0);
  } finally { h.finish(); }
});

for (const change of ["viewer", "expiry", "revision", "removed target"] as const) {
  test(`a delayed zone decode cannot publish after ${change}`, async t => {
    const h = harness(t), pending = h.deferDecode();
    try {
      h.seed(); await h.flush(); assert.equal(h.stats().decoded, 1);
      if (change === "viewer") h.setContext({ ...h.context(), scope: "c".repeat(64) });
      else if (change === "expiry") { h.advance(90_001); h.setCatalog(() => new Response(null, { status: 503, headers: { "Retry-After": "5" } })); }
      else if (change === "revision") { h.setArtifact(artifact(0, 0, true)); h.advance(10_001); }
      else h.setContext({ ...h.context(), targets: [] });
      h.setDepth(2); await h.flush(); pending.resolve(); await h.flush();
      assert.equal(h.staged.length, 0);
    } finally { h.finish(); }
  });
}

test("revocation during a delayed persistent write cannot resurrect an obsolete cache entry", async t => {
  const h = harness(t), pending = h.deferPut();
  try {
    await h.flush(); assert.equal(h.stats().puts, 1);
    h.setValid(false); h.stream.reset(); pending.resolve(); await h.flush();
    assert.equal(h.stored.size, 0); assert.equal(h.stats().decoded, 0); assert.equal(h.staged.length, 0);
  } finally { h.finish(); }
});

test("a corrupt local page retries from HTTP once without losing the current authorized zone", async t => {
  const h = harness(t);
  try {
    h.seed(new ArrayBuffer(64)); await h.flush();
    assert.equal(h.stats().decoded, 2); assert.equal(h.stats().deletes, 1); assert.equal(h.requests.length, 2); assert.equal(h.staged.length, 1);
  } finally { h.finish(); }
});

test("catalog refresh failure never renews authorization or permits stale local restoration", async t => {
  const h = harness(t);
  try {
    h.seed(); h.setDepth(2); await h.flush();
    h.advance(10_001); h.setDepth(0); h.setCatalog(() => new Response(null, { status: 503, headers: { "Retry-After": "2" } }));
    await h.flush(); assert.equal(h.stats().decoded, 0); assert.equal(h.staged.length, 0);
    h.advance(80_000); await h.flush(); assert.equal(h.stream.member(0, 0), undefined); assert.equal(h.staged.length, 0);
  } finally { h.finish(); }
});

test("page obsolescence retries catalog instead of revoking a still-authorized world", async t => {
  const h = harness(t);
  try {
    h.setPage(() => new Response(null, { status: 409, headers: { "Retry-After": "1", "X-Map-Cache-Scope": SCOPE } }));
    await h.flush(); assert.equal(h.stats().denied, 0); assert.equal(h.staged.length, 0);
    h.advance(1001); h.setPage(undefined); await h.flush(); assert.equal(h.staged.length, 1);
  } finally { h.finish(); }
});

for (const status of [202, 429, 503]) {
  test(`a pending or busy page (${status}) waits without resetting the atlas or flooding the catalog`, async t => {
    const h = harness(t); t.after(h.finish);
    h.setPage(() => new Response(null, { status, headers: { "Retry-After": "2", "X-Map-Cache-Scope": SCOPE } }));
    await h.flush();
    assert.equal(h.requests.length, 2); assert.equal(h.stats().assetsChanged, 0); assert.equal(h.stats().denied, 0);
    assert.equal(h.stream.stats().serviceIssue, status === 202 ? "pending" : status === 429 ? "rate_limited" : "unavailable");
    assert.equal(h.stats().decoded, 0); assert.equal(h.stats().puts, 0); assert.equal(h.stats().deletes, 0);
    h.advance(1999); await h.flush(); assert.equal(h.requests.length, 2, "Transient page pressure must not issue another catalog POST");
    h.setPage(undefined); h.advance(1); await h.flush();
    assert.equal(h.staged.length, 1); assert.equal(h.requests.filter(request => request.body).length, 1);
    assert.equal(h.requests.filter(request => !request.body).length, 2); assert.equal(h.stream.stats().networkPages, 1);
    assert.equal(h.stream.stats().serviceIssue, null, "A successful page clears the resolved transport issue");
  });
}

test("a stale page invalidates even source-covered catalog authority before restoring its replacement", async t => {
  const h = harness(t); t.after(h.finish);
  h.stream.setCoverageProof(coverage(1000), 1000);
  h.setPage(() => new Response(null, { status: 409, headers: { "Retry-After": "1", "X-Map-Cache-Scope": SCOPE } }));
  await h.flush(); assert.equal(h.staged.length, 0); assert.equal(h.stream.sourceZoneCurrent(0, 0), false);
  const revised = artifact(0, 0, true); h.setArtifact(revised); h.setPage(undefined);
  h.advance(151); await h.flush();
  assert.equal(h.requests.filter(request => request.body).length, 2, "An old source binding must not suppress replacement metadata after409");
  assert.equal(h.staged.length, 1); assert.equal(h.staged[0].revision, revised.pages[0].revision);
  assert.equal(h.stats().assetsChanged, 0); assert.equal(h.stats().denied, 0);
});

test("a slower old decode and successful catalogs cannot hide a newer page-service failure", async t => {
  const h = harness(t), pending = h.deferDecode(), second = artifact(2, 0);
  t.after(() => { pending.resolve(); h.finish(); });
  h.setContext({ ...h.context(), targets: [{ x: 0, z: 0, foreground: true }, { x: 1, z: 0, foreground: true }] });
  h.setCatalog(body => Response.json(catalog(h.context(), body.zones.map(target => target.x ? second.info : INITIAL.info)), { headers: { "X-Map-Cache-Scope": SCOPE } }));
  h.setPage(url => {
    if (url.includes("/1/0/")) return new Response(null, { status: 503, headers: { "Retry-After": "2", "X-Map-Service-Error": "processor_busy" } });
    const corrupt = INITIAL.pages[0].bytes.slice(); corrupt[0] = 0;
    return new Response(corrupt, { headers: { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": INITIAL.pages[0].revision } });
  });
  await h.flush(); assert.equal(h.stats().decoded, 1); assert.equal(h.stream.stats().serviceIssue, "processor_busy");
  pending.resolve(); await h.flush(); assert.equal(h.stream.stats().serviceIssue, "processor_busy", "An older failed decode must not overwrite the newer service diagnosis");
  h.setDepth(2); h.advance(10_001); await h.flush();
  assert.equal(h.requests.filter(request => request.body).length, 2);
  assert.equal(h.stream.stats().serviceIssue, "processor_busy", "Fresh metadata alone does not prove page transfers recovered");
  h.stream.reset(); assert.equal(h.stream.stats().serviceIssue, null, "A different world must not inherit this diagnostic");
});

test("compressed wire length is independent of the bounded decoded page length", async t => {
  const h = harness(t);
  try {
    h.setPage(() => new Response(INITIAL.pages[0].bytes.slice(), { headers: { "Content-Encoding": "gzip", "Content-Length": "80", "X-Map-Decoded-Length": String(INITIAL.pages[0].bytes.length),
      "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": INITIAL.pages[0].revision } }));
    await h.flush(); assert.equal(h.staged.length, 1); assert.equal(h.stats().decoded, 1);
  } finally { h.finish(); }
});

for (const field of ["X-Map-Revision", "X-Map-Decoded-Length"] as const) {
  test(`a page with mismatched ${field} cannot enter the persistent cache`, async t => {
    const h = harness(t);
    try {
      const headers = { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": INITIAL.pages[0].revision, "X-Map-Decoded-Length": String(INITIAL.pages[0].bytes.length) };
      headers[field] = field === "X-Map-Revision" ? "c".repeat(64) : "NaN";
      h.setPage(() => new Response(INITIAL.pages[0].bytes.slice(), { headers }));
      await h.flush(); assert.equal(h.staged.length, 0); assert.equal(h.stats().puts, 0); assert.equal(h.stats().decoded, 0);
    } finally { h.finish(); }
  });
}

for (const length of ["-1", "NaN", String(ZONE_MAX_BYTES + 1024 * 1024 + 1)]) {
  test(`invalid page Content-Length ${length} is cancelled before decode`, async t => {
    const h = harness(t); let cancelled = 0;
    try {
      h.setPage(() => new Response(new ReadableStream({ cancel() { cancelled++; } }), { headers: { "Content-Length": length, "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": INITIAL.pages[0].revision } }));
      await h.flush(); assert.equal(cancelled, 1); assert.equal(h.stats().decoded, 0); assert.equal(h.stored.size, 0);
    } finally { h.finish(); }
  });
}

test("oversized streaming catalogs stop reading before JSON parsing or page scheduling", async t => {
  const h = harness(t); let cancelled = 0;
  try {
    h.setCatalog(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(128 * 1024 + 1)); }, cancel() { cancelled++; } }), { headers: { "X-Map-Cache-Scope": SCOPE } }));
    await h.flush(); assert.equal(cancelled, 1); assert.equal(h.metadata.length, 0); assert.equal(h.requests.length, 1);
  } finally { h.finish(); }
});

test("a page stream cannot exceed the decoded 32MiB cap even without Content-Length", async t => {
  const h = harness(t); let cancelled = 0;
  try {
    h.setPage(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(ZONE_MAX_BYTES + 1)); }, cancel() { cancelled++; } }), {
      headers: { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": INITIAL.pages[0].revision },
    }));
    await h.flush(); assert.equal(cancelled, 1); assert.equal(h.stats().puts, 0); assert.equal(h.stats().decoded, 0);
  } finally { h.finish(); }
});

test("reset cancels an in-progress page reader even when its next stream read never resolves", async t => {
  const h = harness(t); let cancelled = 0;
  try {
    h.setPage(() => new Response(new ReadableStream({ cancel() { cancelled++; } }), { headers: { "X-Map-Cache-Scope": SCOPE, "X-Map-Assets-Revision": ASSETS, "X-Map-Revision": INITIAL.pages[0].revision } }));
    await h.flush(); assert.equal(h.requests.length, 2);
    h.setValid(false); h.stream.reset(); await h.flush();
    assert.equal(cancelled, 1); assert.equal(h.stats().decoded, 0); assert.equal(h.staged.length, 0);
  } finally { h.finish(); }
});

test("unknown height discovery batches at most sixteen per second while foreground catalogs remain bounded", async t => {
  const h = harness(t);
  try {
    h.setContext({ ...h.context(), targets: Array.from({ length: 40 }, (_, x) => ({ x, z: 0, foreground: false })) });
    h.setDepth(2); await h.flush(); assert.equal(h.requests[0].body?.zones.length, 16);
    h.advance(999); await h.flush(); assert.equal(h.requests.length, 1);
    h.advance(1); await h.flush(); assert.equal(h.requests.length, 2); assert.equal(h.requests[1].body?.zones.length, 16);
    h.setContext({ ...h.context(), targets: Array.from({ length: 40 }, (_, x) => ({ x: x + 100, z: 0, foreground: true })) });
    h.advance(151); await h.flush(); assert.equal(h.requests.at(-1)?.body?.zones.length, 16);
  } finally { h.finish(); }
});

test("queued foreground and unknown prefixes cannot starve undiscovered zones", async t => {
  const h = harness(t);
  try {
    h.setDepth(2);
    h.setContext({ ...h.context(), targets: Array.from({ length: 128 }, (_, x) => ({ x, z: 0, foreground: x < 64 })) });
    h.setCatalog(body => Response.json(catalog(h.context(), body.zones.map(target => ({ ...target, status: "queued" }))), { headers: { "X-Map-Cache-Scope": SCOPE } }));
    for (let i = 0; i < 5; i++) { if (i) h.advance(1000); await h.flush(); }
    const catalogs = h.requests.filter(request => request.body);
    assert.equal(catalogs.length, 5);
    assert.equal(new Set(catalogs.flatMap(request => request.body!.zones.map(zone => zone.x))).size, 128,
      "All 128 targets must be attempted even if every earlier target remains queued");
    for (const request of catalogs) {
      const zones = request.body!.zones;
      assert.equal(zones.length, 32); assert.ok(zones.slice(0, 16).every(zone => zone.x < 64));
      assert.ok(zones.slice(16).every(zone => zone.x >= 64));
    }
    assert.deepEqual(catalogs[1].body!.zones.slice(12, 16).map(zone => zone.x), [0, 1, 2, 3], "The oldest due foreground requests receive reserved retry capacity");
    assert.deepEqual(catalogs[2].body!.zones.slice(12, 16).map(zone => zone.x), [4, 5, 6, 7], "Retries rotate instead of repeatedly selecting the nearest four");
    assert.equal(h.stats().decoded, 0); assert.equal(h.requests.some(request => !request.body), false, "Discovery must not bypass payload depth limits");
  } finally { h.finish(); }
});

test("failed catalog requests rotate fairly without dropping server backoff", async t => {
  const h = harness(t);
  try {
    h.setDepth(2);
    h.setContext({ ...h.context(), targets: Array.from({ length: 64 }, (_, x) => ({ x, z: 0, foreground: true })) });
    h.setCatalog(() => new Response(null, { status: 503, headers: { "Retry-After": "1" } }));
    for (let i = 0; i < 5; i++) {
      if (i) h.advance(1);
      await h.flush(); const count = h.requests.length;
      h.advance([1000, 2000, 4000, 8000, 8000][i] - 1); await h.flush(); assert.equal(h.requests.length, count, "Shared503 backoff grows while all requested targets retain a fair turn");
    }
    assert.equal(new Set(h.requests.flatMap(request => request.body!.zones.map(zone => zone.x))).size, 64);
    assert.ok(h.requests.every(request => request.body!.zones.length <= 16));
  } finally { h.finish(); }
});

test("large first-discovery work reserves fair freshness checks for earlier ready catalogs", async t => {
  const h = harness(t), artifacts = new Map<number, ReturnType<typeof artifact>>();
  try {
    h.setDepth(2);
    h.setCatalog(body => Response.json(catalog(h.context(), body.zones.map(target => {
      let prepared = artifacts.get(target.x); if (!prepared) { prepared = artifact(target.x * 2); artifacts.set(target.x, prepared); }
      return prepared.info;
    })), { headers: { "X-Map-Cache-Scope": SCOPE } }));
    h.setContext({ ...h.context(), targets: Array.from({ length: 16 }, (_, x) => ({ x, z: 0, foreground: true })) });
    await h.flush(); h.advance(10_001);
    h.setContext({ ...h.context(), targets: Array.from({ length: 128 }, (_, x) => ({ x, z: 0, foreground: true })) });
    for (let i = 0; i < 4; i++) { if (i) h.advance(151); await h.flush(); }
    const refresh = h.requests.slice(1).flatMap(request => request.body!.zones.map(zone => zone.x));
    assert.deepEqual(refresh.filter(x => x < 16), Array.from({ length: 16 }, (_, x) => x), "Every earlier proof is refreshed while discovery still has a large backlog");
    assert.equal(new Set(refresh.filter(x => x >= 16)).size, 48, "New visible terrain keeps twelve of sixteen catalog places");
    assert.equal(h.stream.member(0, 0)?.revision, artifacts.get(0)!.members[0].revision);
    h.advance(30_001); assert.equal(h.stream.member(0, 0), undefined, "Fair scheduling must not extend the existing metadata TTL");
  } finally { h.finish(); }
});
