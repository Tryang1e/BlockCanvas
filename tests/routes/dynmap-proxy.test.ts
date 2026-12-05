import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { Readable } from "node:stream";
import ts from "typescript";
import * as dynmap from "../../src/lib/dynmap.ts";

const source = await readFile(new URL("../../src/app/dynmap-proxy/[[...path]]/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function harness(options: { allowed?: string[]; response?: () => Response } = {}) {
  const calls: { url: string; options: RequestInit }[] = [];
  const authorizations: string[] = [];
  const sessions: { weight: number; key: string }[] = [];
  const allowed = new Set(options.allowed ?? ["plotworld"]);
  const dependencies: Record<string, unknown> = {
    "node:stream": { Readable }, "@/lib/dynmap": dynmap,
    "@/lib/native-map/catalog": {
      getAuthorizedMapWorld: async (world: string) => { authorizations.push(world); return allowed.has(world) ? { name: world } : null; },
      listAuthorizedMapWorlds: async () => [...allowed].map(name => ({ name })),
    },
    "@/lib/native-map/qos-viewer": { mapViewer: async () => ({ key: "account:test-viewer", weight: 2 }) },
    "@/lib/uploadThrottle": {
      openDownloadSession: (weight: number, key: string) => { sessions.push({ weight, key }); return null; },
      throttledReadable: (stream: Readable) => stream,
    },
  };
  const exported: { GET?: (request: Request & { nextUrl: URL }, context: { params: Promise<{path: string[]}> }) => Promise<Response> } = {};
  runInNewContext(compiled, {
    exports: exported, Response, Request, Headers, URL, AbortSignal, Uint8Array, TextEncoder, TextDecoder, Buffer, setTimeout, clearTimeout,
    process: { env: { DYNMAP_INTERNAL_URL: "http://internal-dynmap.invalid:8123" } },
    fetch: async (url: URL, options: RequestInit) => { calls.push({ url: String(url), options }); return (optionsForResponse.response ?? (() => new Response("tile", { headers: { "Content-Type": "image/png" } })))(); },
    require: (id: string) => { assert.ok(id in dependencies, `Unexpected dependency: ${id}`); return dependencies[id]; },
  });
  const optionsForResponse = options;
  return {
    async get(path: string[], headers: Record<string, string> = {}) {
      const request = new Request(`https://site.invalid/dynmap-proxy/${path.join("/")}`, { headers }) as Request & { nextUrl: URL };
      request.nextUrl = new URL(request.url);
      return exported.GET!(request, { params: Promise.resolve({ path }) });
    }, calls, authorizations, sessions,
  };
}

test("private tile and marker authorization runs before upstream or conditional 304", async () => {
  const h = harness({ response: () => new Response(null, { status: 304 }) });
  for (const path of [["tiles", "secret", "flat", "0_0.png"], ["tiles", "_markers_", "marker_secret.json"], ["up", "world", "secret", "0"]]) {
    const response = await h.get(path, { "if-none-match": "cached" });
    assert.equal(response.status, 404);
    assert.match(response.headers.get("cache-control")!, /no-store/);
  }
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.authorizations, ["secret", "secret", "secret"]);
});

test("authorized tile revalidation retains private caching and forwards only validators", async () => {
  const h = harness({ response: () => new Response(null, { status: 304, headers: { ETag: '"tile-v1"', "Last-Modified": "Mon, 16 Nov 2026 00:00:00 GMT" } }) });
  const response = await h.get(["tiles", "plotworld", "flat", "0_0.png"], { "if-none-match": '"tile-v1"', cookie: "session=never-forward", authorization: "never-forward" });
  assert.equal(response.status, 304);
  assert.equal(response.headers.get("cache-control"), "private, no-cache");
  assert.equal(response.headers.get("vary"), "Cookie");
  assert.equal(response.headers.get("etag"), '"tile-v1"');
  const headers = h.calls[0].options.headers as Headers;
  assert.equal(headers.get("if-none-match"), '"tile-v1"');
  assert.equal(headers.has("cookie"), false);
  assert.equal(headers.has("authorization"), false);
  assert.equal(h.calls[0].options.redirect, "error");
});

test("configuration and player responses filter private worlds and share file QoS identity", async () => {
  let configuration = true;
  const h = harness({ response: () => Response.json(configuration
    ? { worlds: [{ name: "plotworld" }, { name: "secret" }], defaultworld: "secret", components: [] }
    : { players: [{ account: "Visible", world: "plotworld" }, { account: "Hidden", world: "secret" }], updates: [{ type: "playerjoin", playerName: "Hidden" }] }) });
  const config = await h.get(["up", "configuration"]);
  assert.equal(config.status, 200);
  assert.deepEqual((await config.json()).worlds, [{ name: "plotworld" }]);
  configuration = false;
  const update = await h.get(["up", "world", "plotworld", "0"]);
  const data = await update.json();
  assert.equal(data.players.length, 1);
  assert.equal(data.players[0].account, "Visible");
  assert.deepEqual(data.updates, []);
  assert.equal(data.currentcount, 1);
  assert.deepEqual(h.sessions, [{ weight: 2, key: "test-viewer" }, { weight: 2, key: "test-viewer" }]);
});

test("markers are authorized and escaped; disallowed HTTP paths never reach upstream", async () => {
  const h = harness({ response: () => Response.json({ sets: { public: { label: "<img onerror=bad>", markers: { spawn: { desc: "<script>bad</script>" } } } } }) });
  const marker = await h.get(["tiles", "_markers_", "marker_plotworld.json"]);
  const data = await marker.json();
  assert.equal(data.sets.public.label, "&lt;img onerror=bad&gt;");
  assert.match(marker.headers.get("cache-control")!, /no-store/);
  const calls = h.calls.length;
  for (const path of [["up", "sendmessage"], ["up", "login"], ["tiles", "plotworld", "..", "secret.png"]]) assert.equal((await h.get(path)).status, 404);
  assert.equal(h.calls.length, calls);
});

test("Dynmap HTML loads the same-origin control bridge without enabling write endpoints", async () => {
  const h = harness({ response: () => new Response('<!doctype html><html><head><title>Dynmap</title></head><body></body></html>', { headers: { "Content-Type": "text/html" } }) });
  const response = await h.get([]);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<base href="\/dynmap-proxy\/">/);
  assert.match(html, /<script defer src="\/dynmap-controls\.js"><\/script>/);
  assert.match(response.headers.get("cache-control")!, /no-store/);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "http://internal-dynmap.invalid:8123/index.html");
});
