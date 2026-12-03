import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";
import { MAP_SELECTOR_WASM } from "../../src/lib/native-map/wasm-selector-manifest.ts";
import { nativeMapEnabled } from "../../src/lib/map-provider.ts";

const require = createRequire(import.meta.url);
const { pathToRegexp } = require("next/dist/compiled/path-to-regexp") as { pathToRegexp(path: string): RegExp };
type HeaderRule = { source: string; headers: { key: string; value: string }[] };
type ProxyRequest = { url: string; nextUrl: URL & { clone(): URL }; headers: Headers };
type ProxyResult = { kind: "next" | "rewrite" | "redirect" | "json"; url?: string; status?: number };
type Env = Record<string, string | undefined>;
function compile(source: string) { return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText; }
const configSource = await readFile(new URL("../../next.config.ts", import.meta.url), "utf8");
const proxyCode = compile(await readFile(new URL("../../src/proxy.ts", import.meta.url), "utf8"));
// Map provider states the proxy distinguishes: the unset default keeps the native map, either flag retires it.
const MAP_STATES: Env[] = [{}, { MAP_PROVIDER: "dynmap" }, { BLOCKCANVAS_NATIVE_MAP_ENABLED: "0" }];

async function headersFor(path: string) {
  const exports: { default?: { headers(): Promise<HeaderRule[]> } } = {};
  runInNewContext(compile(configSource), { exports, process: { env: { NODE_ENV: "production" } } });
  const headers = new Map<string, string>();
  for (const rule of await exports.default!.headers()) if (pathToRegexp(rule.source).test(path)) {
    for (const header of rule.headers) headers.set(header.key.toLowerCase(), header.value);
  }
  return headers;
}
function proxyFor(path: string, host: string, forwardedHost?: string, env: Env = {}): ProxyResult {
  const exports: { proxy?: (request: ProxyRequest) => ProxyResult } = {};
  // Production reads one process.env for both the proxy and map-provider; the sandbox shares one env the same way.
  runInNewContext(proxyCode, { exports, URL, process: { env },
    require(name: string) {
      if (name === "next/server") return { NextResponse: { next: () => ({ kind: "next" }), rewrite: (url: URL) => ({ kind: "rewrite", url: String(url) }), redirect: (url: URL) => ({ kind: "redirect", url: String(url) }), json: (_body: unknown, init?: ResponseInit) => ({ kind: "json", status: init?.status }) } };
      if (name === "@/lib/staleActionGuard") return { handleStaleServerAction: () => null };
      if (name === "@/lib/map-provider") return { nativeMapEnabled: () => nativeMapEnabled(env) };
      throw new Error(`Unexpected proxy dependency: ${name}`);
    },
  });
  const url = `https://${host}${path}`, nextUrl = Object.assign(new URL(url), { clone() { return new URL(url); } });
  const headers = new Headers({ host }); if (forwardedHost) headers.set("x-forwarded-host", forwardedHost);
  return exports.proxy!({ url, nextUrl, headers });
}

test("production documents and unrelated scripts do not gain WASM or JavaScript eval permission", async () => {
  for (const path of ["/", "/map", "/minecraft", "/_next/static/chunks/page.abc123.js", "/_next/static/chunks/other-worker.abc123.js", "/_next/static/chunks/map-mesh.invalid.js", "/_next/static/chunks/map-mesh.abc123.js/extra", MAP_SELECTOR_WASM.url]) {
    const csp = (await headersFor(path)).get("content-security-policy")!;
    assert.ok(csp); assert.ok(!csp.includes("'wasm-unsafe-eval'"), path); assert.ok(!csp.includes("'unsafe-eval'"), path);
  }
});

test("only the named hashed map worker gets a self-hosted WASM-only execution policy", async () => {
  const headers = await headersFor("/_next/static/chunks/map-mesh.43db5e3fa097b6b4.js");
  const csp = headers.get("content-security-policy")!;
  assert.match(csp, /(?:^|;\s*)script-src 'self' 'wasm-unsafe-eval'(?:;|$)/);
  assert.ok(!csp.includes("'unsafe-eval'")); assert.ok(!csp.includes("'unsafe-inline'"));
  assert.match(csp, /(?:^|;\s*)connect-src 'self'(?:;|$)/);
  assert.match(csp, /(?:^|;\s*)worker-src 'none'(?:;|$)/);
  assert.equal(headers.get("x-content-type-options"), "nosniff");
});

test("the content-addressed WASM asset has the expected MIME and immutable cache policy", async () => {
  const headers = await headersFor(MAP_SELECTOR_WASM.url);
  assert.equal(headers.get("content-type"), "application/wasm");
  assert.equal(headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal((await headersFor("/map-wasm/map-selector.invalid.wasm")).get("cache-control"), undefined);
});

test("the pinned WASM asset is never creator/auth rewritten, including forwarded tunnel hosts", () => {
  for (const env of MAP_STATES) {
    const state = JSON.stringify(env);
    // The state is live in the sandbox: only a retired provider closes the native map API.
    assert.equal(proxyFor("/api/map/worlds", "craftopia.work", undefined, env).kind, nativeMapEnabled(env) ? "next" : "json", state);
    for (const host of ["craftopia.work", "www.craftopia.work", "tryangle.craftopia.work", "auth.craftopia.work", "wiki.craftopia.work", "tryangle.localhost:3000"]) {
      assert.equal(proxyFor(MAP_SELECTOR_WASM.url, host, undefined, env).kind, "next", `${host} ${state}`);
      assert.equal(proxyFor(MAP_SELECTOR_WASM.url, "127.0.0.1:3000", host, env).kind, "next", `forwarded:${host} ${state}`);
    }
  }
});

test("malformed WASM names do not broaden the creator routing exemption", () => {
  for (const env of MAP_STATES) for (const path of ["/map-wasm/map-selector.invalid.wasm", "/map-wasm/other.wasm", "/map-wasm/map-selector.abc.wasm", `${MAP_SELECTOR_WASM.url}/extra`, "/map-wasm/"]) {
    const result = proxyFor(path, "tryangle.craftopia.work", undefined, env);
    assert.equal(result.kind, "rewrite", `${path} ${JSON.stringify(env)}`); assert.ok(result.url?.includes("/sites/tryangle/"), path);
  }
});
