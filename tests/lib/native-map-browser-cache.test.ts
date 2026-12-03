import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import ts from "typescript";
import { BrowserMeshCache } from "../../src/lib/native-map/browser-mesh-cache.ts";

const key = { scope: "a".repeat(64), world: "void", x: 10, z: -4, assetsRevision: "b".repeat(64) };

test("mesh browser cache degrades to a miss when IndexedDB is unavailable", async () => {
  const cache = new BrowserMeshCache();
  assert.equal(await cache.get(key), null);
  assert.equal(await cache.getRevision(key), null);
  await cache.delete(key); await cache.deleteWorld(key.scope, key.world);
  cache.close();
  assert.equal(await cache.get(key), null);
});

test("privacy settings that deny the IndexedDB property do not break map loading", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, get() { throw new Error("Storage access denied"); } });
  try {
    const cache = new BrowserMeshCache();
    assert.equal(await cache.get(key), null);
    cache.close();
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous); else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

async function chromium() {
  for (const executable of [process.env.CHROME_BIN, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) {
    if (!executable) continue;
    try { await access(executable); return executable; } catch { /* Try the next installed browser. */ }
  }
  return null;
}

async function removeTestProfile(profile: string) {
  const relative = path.relative(path.resolve(tmpdir()), path.resolve(profile));
  assert.ok(!path.isAbsolute(relative) && !relative.includes(path.sep) && relative.startsWith("blockcanvas-idb-test-"), "Only remove the temporary profile created by this test");
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}

type ProtocolEvent = {
  method: string;
  sessionId?: string;
  params: {
    frameId?: string; loaderId?: string; name?: string;
    context?: { uniqueId: string; origin: string; auxData?: { frameId?: string; isDefault?: boolean } };
  };
};

function protocolEvents() {
  const received: ProtocolEvent[] = [];
  const listeners = new Set<(event: ProtocolEvent) => void>();
  return {
    receive(event: ProtocolEvent) {
      received.push(event);
      for (const listener of listeners) listener(event);
    },
    waitFor(sessionId: string, method: string, matches: (params: ProtocolEvent["params"]) => boolean) {
      const accepts = (event: ProtocolEvent) => event.sessionId === sessionId && event.method === method && matches(event.params);
      const existing = received.find(accepts);
      if (existing) return Promise.resolve(existing);
      return new Promise<ProtocolEvent>((resolve, reject) => {
        const timeout = setTimeout(() => {
          listeners.delete(listener);
          reject(new Error(`Timed out waiting for ${method} in the test page session`));
        }, 15_000);
        const listener = (event: ProtocolEvent) => {
          if (!accepts(event)) return;
          clearTimeout(timeout); listeners.delete(listener); resolve(event);
        };
        listeners.add(listener);
      });
    },
  };
}

async function loadedPageContext(events: ReturnType<typeof protocolEvents>, sessionId: string, frameId: string, loaderId: string, origin: string) {
  // CDP lifecycle events identify the exact document, unlike a generic load event.
  await events.waitFor(sessionId, "Page.lifecycleEvent", params => params.name === "load" && params.frameId === frameId && params.loaderId === loaderId);
  const created = await events.waitFor(sessionId, "Runtime.executionContextCreated", params => {
    const context = params.context;
    return context?.origin === origin && context.auxData?.frameId === frameId && context.auxData.isDefault === true;
  });
  assert.ok(created.params.context?.uniqueId, "The loaded main frame must have a unique execution context");
  return created.params.context.uniqueId;
}

test("browser navigation barrier ignores other documents and retains context events received before load", async () => {
  const events = protocolEvents();
  let loaded = false;
  const result = loadedPageContext(events, "test-session", "main-frame", "new-document", "http://127.0.0.1:1234").then(id => { loaded = true; return id; });
  events.receive({ sessionId: "other-session", method: "Page.lifecycleEvent", params: { name: "load", frameId: "main-frame", loaderId: "new-document" } });
  events.receive({ sessionId: "test-session", method: "Page.lifecycleEvent", params: { name: "load", frameId: "main-frame", loaderId: "old-document" } });
  events.receive({ sessionId: "test-session", method: "Page.lifecycleEvent", params: { name: "load", frameId: "child-frame", loaderId: "new-document" } });
  events.receive({ sessionId: "test-session", method: "Runtime.executionContextCreated", params: { context: { uniqueId: "blank-context", origin: "://", auxData: { frameId: "main-frame", isDefault: true } } } });
  events.receive({ sessionId: "test-session", method: "Runtime.executionContextCreated", params: { context: { uniqueId: "isolated-context", origin: "http://127.0.0.1:1234", auxData: { frameId: "main-frame", isDefault: false } } } });
  events.receive({ sessionId: "test-session", method: "Runtime.executionContextCreated", params: { context: { uniqueId: "loaded-context", origin: "http://127.0.0.1:1234", auxData: { frameId: "main-frame", isDefault: true } } } });
  await Promise.resolve();
  assert.equal(loaded, false, "A context alone does not prove navigation has finished");
  events.receive({ sessionId: "test-session", method: "Page.lifecycleEvent", params: { name: "load", frameId: "main-frame", loaderId: "new-document" } });
  assert.equal(await result, "loaded-context");
});

test("real IndexedDB persists scoped meshes, evicts by LRU, replaces atomically and tolerates corruption/storage failures", { timeout: 60_000, skip: process.env.BLOCKCANVAS_BROWSER_CACHE_TEST !== "1" ? "Set BLOCKCANVAS_BROWSER_CACHE_TEST=1 to launch an isolated headless browser." : false }, async context => {
  const executable = await chromium();
  if (!executable) { context.skip("Set CHROME_BIN to run the real browser IndexedDB integration test."); return; }
  const sources = new Map<string, string>();
  for (const moduleName of ["browser-mesh-cache", "browser-cache-codec", "client-3d", "zone-mesh", "quad-instances"]) {
    const source = await readFile(new URL(`../../src/lib/native-map/${moduleName}.ts`, import.meta.url), "utf8");
    sources.set(`/${moduleName}`, ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText);
  }
  const missingModules: string[] = [];
  const server = createServer((request, response) => {
    const source = sources.get(request.url || "");
    if (source) {
      response.setHeader("Content-Type", "text/javascript"); response.end(source); return;
    }
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html"); response.end("<!doctype html><title>Isolated map cache test</title>"); return;
    }
    if (request.url !== "/favicon.ico") missingModules.push(request.url || "");
    response.writeHead(404, { "Content-Type": "text/plain" }); response.end("Unknown test module");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const profile = await mkdtemp(path.join(tmpdir(), "blockcanvas-idb-test-"));
  let browser: ReturnType<typeof spawn>;
  try {
    browser = spawn(executable, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--disable-extensions", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    server.close(); await removeTestProfile(profile); throw error;
  }
  let socket: WebSocket | null = null;
  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error(`Chromium did not start: ${output.slice(-1000)}`)), 15_000);
      browser.once("error", error => { clearTimeout(timeout); reject(error); });
      browser.once("exit", code => { clearTimeout(timeout); reject(new Error(`Chromium exited: ${code}`)); });
      browser.stderr!.on("data", data => {
        output += String(data);
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    const websocket = socket;
    await new Promise<void>((resolve, reject) => { websocket.addEventListener("open", () => resolve(), { once: true }); websocket.addEventListener("error", reject, { once: true }); });
    let sequence = 0;
    type ProtocolResponse = { targetId?: string; sessionId?: string; frameId?: string; loaderId?: string; errorText?: string; exceptionDetails?: unknown; result?: { value?: unknown } };
    const pending = new Map<number, { resolve: (value: ProtocolResponse) => void; reject: (reason: Error) => void }>();
    const events = protocolEvents();
    websocket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)), request = pending.get(message.id);
      if (message.method === "Page.lifecycleEvent" || message.method === "Runtime.executionContextCreated") events.receive(message);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(JSON.stringify(message.error))); else request.resolve(message.result);
    });
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => new Promise<ProtocolResponse>((resolve, reject) => {
      const id = ++sequence; pending.set(id, { resolve, reject }); websocket.send(JSON.stringify({ id, method, params, sessionId }));
    });
    // Attach and enable notifications before navigating so even a fast local load
    // cannot race Runtime.evaluate or make us evaluate in the discarded blank page.
    const target = await send("Target.createTarget", { url: "about:blank" });
    assert.ok(target.targetId);
    const { sessionId } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    assert.ok(sessionId);
    await send("Page.enable", {}, sessionId);
    await send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId);
    await send("Runtime.enable", {}, sessionId);
    const navigation = await send("Page.navigate", { url: origin }, sessionId);
    assert.equal(navigation.errorText, undefined, navigation.errorText);
    assert.ok(navigation.frameId && navigation.loaderId, "A new document navigation must identify its frame and loader");
    const uniqueContextId = await loadedPageContext(events, sessionId, navigation.frameId, navigation.loaderId, origin);
    const expression = `(async () => {
      if (location.origin !== ${JSON.stringify(origin)} || document.readyState !== 'complete') throw new Error('Evaluation did not use the loaded test page');
      const { BrowserMeshCache } = await import(${JSON.stringify(`${origin}/browser-mesh-cache`)});
      const checks = [];
      const check = (value, name) => { if (!value) throw new Error(name); checks.push(name); };
      const base = ${JSON.stringify(key)};
      const revision = 'c'.repeat(64), revised = 'd'.repeat(64);
      const makeBody = (key, size = 64) => { const buffer = new ArrayBuffer(size), view = new DataView(buffer); view.setUint32(0, 0x324d4342, true); view.setInt32(16, key.x, true); view.setInt32(20, key.z, true); return buffer; };
      const a = base, b = { ...base, x: 11 }, c = { ...base, x: 12 };
      const options = { name: 'cache-test', maxEntries: 2, maxBytes: 256 };
      let cache = new BrowserMeshCache(options);
      const body = makeBody(a);
      await cache.put(a, { revision, buffer: body });
      new Uint8Array(body)[63] = 99;
      check(new Uint8Array((await cache.get(a)).buffer)[63] === 0, 'put stores an independent structured clone');
      cache.close(); cache = new BrowserMeshCache(options);
      check((await cache.get(a)).revision === revision, 'entry survives close and reopen');
      check(await cache.get({ ...a, scope: 'e'.repeat(64) }) === null, 'different account scope cannot retrieve the entry');
      check(await cache.get({ ...a, assetsRevision: 'f'.repeat(64) }) === null, 'different texture revision misses');
      await cache.put(b, { revision, buffer: makeBody(b) });
      await cache.get(a);
      await cache.put(c, { revision, buffer: makeBody(c) });
      check(await cache.get(b) === null && await cache.get(a) !== null && await cache.get(c) !== null, 'entry count limit evicts the least recently accessed mesh');
      await cache.put(a, { revision: revised, buffer: makeBody(a, 192) });
      check((await cache.get(a)).revision === revised, 'new revision replaces the previous revision');
      await cache.put(c, { revision, buffer: makeBody(c, 128) });
      check(await cache.get(a) === null && await cache.get(c) !== null, 'byte budget evicts without counting the replacement twice');
      await cache.put(b, { revision, buffer: makeBody(a) });
      check(await cache.get(b) === null, 'body coordinates must match the cache key');
      await cache.put(b, { revision: 'unsafe-etag', buffer: makeBody(b) });
      check(await cache.get(b) === null, 'invalid revision is not persisted');
      await cache.put(b, { revision, buffer: makeBody(b, 512) });
      check(await cache.get(b) === null && await cache.get(c) !== null, 'oversized payload does not evict useful entries');
      const other = { ...c, scope: 'e'.repeat(64) };
      await cache.put(other, { revision, buffer: makeBody(other) });
      await cache.deleteWorld(base.scope, base.world);
      check(await cache.get(c) === null && await cache.get(other) !== null, 'world purge is scoped to the authorized account');
      await cache.delete(other);
      check(await cache.get(other) === null, 'individual deletion invalidates a mesh');
      await cache.put(a, { revision, buffer: makeBody(a) });
      const open = () => new Promise((resolve, reject) => { const request = indexedDB.open(options.name, 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const database = await open();
      await new Promise((resolve, reject) => { const transaction = database.transaction('bodies', 'readwrite'); transaction.objectStore('bodies').put(new ArrayBuffer(2), JSON.stringify([a.scope, a.world, a.x, a.z, a.assetsRevision])); transaction.oncomplete = resolve; transaction.onabort = reject; });
      database.close();
      check(await cache.get(a) === null, 'corrupt persisted bodies become misses');
      await cache.put(a, { revision, buffer: makeBody(a) });
      check(await cache.get(a) !== null, 'corrupt entries can be repaired by a fresh response');
      const originalPut = IDBObjectStore.prototype.put;
      let injected = false;
      IDBObjectStore.prototype.put = function(...args) { if (this.name === 'bodies' && !injected) { injected = true; throw new DOMException('quota test', 'QuotaExceededError'); } return originalPut.apply(this, args); };
      await cache.put(b, { revision, buffer: makeBody(b) });
      IDBObjectStore.prototype.put = originalPut;
      check((await cache.get(b))?.revision === revision, 'quota failure can evict old entries and retry once');
      IDBObjectStore.prototype.put = function(...args) { if (this.name === 'bodies') throw new DOMException('denied test', 'UnknownError'); return originalPut.apply(this, args); };
      await cache.put(c, { revision, buffer: makeBody(c) });
      IDBObjectStore.prototype.put = originalPut;
      check(await cache.get(c) === null, 'persistent storage errors remain a cache miss');
      cache.close();
      check(await cache.get(b) === null, 'closed cache never reopens');
      const closing = new BrowserMeshCache({ name: 'close-during-open' });
      const closingRead = closing.get(a); closing.close();
      check(await closingRead === null, 'close during database open settles pending requests');
      const pendingCache = new BrowserMeshCache({ name: 'close-during-transaction' });
      await pendingCache.put(a, { revision, buffer: makeBody(a) });
      const pendingRead = pendingCache.get(a); pendingCache.close();
      check(await pendingRead === null, 'close during a request never returns cached data');
      return checks;
    })()`;
    const result = await send("Runtime.evaluate", { expression, uniqueContextId, awaitPromise: true, returnByValue: true }, sessionId);
    assert.deepEqual(missingModules, [], "The isolated test server must provide every imported browser module");
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    const checks = result.result?.value;
    assert.ok(Array.isArray(checks) && checks.length >= 19, JSON.stringify(result));
    context.diagnostic(`${checks.length} assertions passed against real Chromium IndexedDB`);
  } finally {
    socket?.close();
    browser.kill();
    await new Promise<void>(resolve => { if (browser.exitCode !== null) resolve(); else { browser.once("exit", () => resolve()); setTimeout(resolve, 3000).unref(); } });
    server.close();
    await removeTestProfile(profile).catch(() => {});
  }
});
