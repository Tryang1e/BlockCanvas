import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { Readable } from "node:stream";
import ts from "typescript";
import * as dynmap from "../../src/lib/dynmap.ts";

// Old Dynmap bookmarks (/dynmap-proxy/?worldname=…&x=…) are served in place again now that the map is Dynmap.
// The route's `@/` imports are injected, as in routes/dynmap-proxy.test.ts: the test loader does not resolve aliases.
const source = await readFile(new URL("../../src/app/dynmap-proxy/[[...path]]/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const UPSTREAM = "http://internal-dynmap.invalid:8123";
// getAuthorizedMapWorld for a signed-out visitor: only the fixed public plot worlds; malformed names never match.
const PUBLIC_WORLDS = new Set(["plotworld", "plot_300", "plot_500", "plot_1000"]);

function harness() {
  const calls: string[] = [], authorizations: string[] = [];
  const dependencies: Record<string, unknown> = {
    "node:stream": { Readable }, "@/lib/dynmap": dynmap,
    "@/lib/native-map/catalog": {
      getAuthorizedMapWorld: async (world: string) => { authorizations.push(world); return PUBLIC_WORLDS.has(world) ? { name: world } : null; },
      listAuthorizedMapWorlds: async () => [...PUBLIC_WORLDS].map(name => ({ name })),
    },
    "@/lib/native-map/qos-viewer": { mapViewer: async () => ({ key: "guest:legacy-link", weight: 1 }) },
    "@/lib/uploadThrottle": { openDownloadSession: () => null, throttledReadable: (stream: Readable) => stream },
  };
  const exported: { GET?: (request: Request & { nextUrl: URL }, context: { params: Promise<{ path?: string[] }> }) => Promise<Response> } = {};
  runInNewContext(compiled, {
    exports: exported, Response, Request, Headers, URL, AbortSignal, Uint8Array, TextEncoder, TextDecoder, Buffer, setTimeout, clearTimeout,
    process: { env: { DYNMAP_INTERNAL_URL: UPSTREAM } },
    fetch: async (url: URL) => { calls.push(String(url)); return new Response("<!doctype html><html><head><title>Dynmap</title></head><body></body></html>", { headers: { "Content-Type": "text/html" } }); },
    require: (id: string) => { assert.ok(id in dependencies, `Unexpected dependency: ${id}`); return dependencies[id]; },
  });
  return {
    // Next passes `{}` for the bare optional catch-all (/dynmap-proxy/), which is how old bookmarks arrive.
    get(url: string, path?: string[]) {
      const request = new Request(url) as Request & { nextUrl: URL };
      request.nextUrl = new URL(url);
      return exported.GET!(request, { params: Promise.resolve(path ? { path } : {}) });
    }, calls, authorizations,
  };
}

test("old map bookmarks keep world and coordinates by being served in place after world authorization", async () => {
  const h = harness();
  const response = await h.get("https://untrusted.example/dynmap-proxy/?worldname=plot_300&x=-125&z=240&zoom=6");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.match(await response.text(), /<base href="\/dynmap-proxy\/">/);
  assert.deepEqual(h.authorizations, ["plot_300"]);
  // Neither the request host nor the bookmark query selects or reaches the upstream document.
  assert.deepEqual(h.calls, [`${UPSTREAM}/index.html`]);
});

test("legacy asset paths and invalid bookmark worlds stop locally before Dynmap is contacted", async () => {
  const h = harness();
  const url = "http://localhost/dynmap-proxy?worldname=../../private&x=Infinity&y=&z=30000001";
  const gone = await h.get(url, ["tiles", "private.png"]);
  assert.equal(gone.status, 404);
  assert.deepEqual(h.authorizations, []);
  const page = await h.get(url, ["index.html"]);
  assert.equal(page.status, 404);
  assert.match(page.headers.get("content-type")!, /^text\/html/);
  assert.equal(page.headers.get("location"), null);
  assert.deepEqual(h.authorizations, ["../../private"]);
  assert.deepEqual(h.calls, []);
});
