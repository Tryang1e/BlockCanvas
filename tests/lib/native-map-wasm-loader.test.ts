import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { MAP_SELECTOR_WASM } from "../../src/lib/native-map/wasm-selector-manifest.ts";
import { WasmSavedChunkSelector } from "../../src/lib/native-map/wasm-selector.ts";

const source = await readFile(new URL("../../src/lib/native-map/wasm-selector-loader.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const binary = new Uint8Array(await readFile(new URL(`../../public${MAP_SELECTOR_WASM.url}`, import.meta.url)));
type Loader = () => Promise<WasmSavedChunkSelector | null>;

function loader(fetcher: typeof fetch, options: { timeout?: number; manifest?: unknown; wasm?: unknown; crypto?: unknown } = {}): Loader {
  const exports: { createMapSelectorLoader?: (fetcher: typeof fetch, timeout?: number) => Loader } = {};
  runInNewContext(compiled, {
    exports, fetch: fetcher, WebAssembly: "wasm" in options ? options.wasm : WebAssembly,
    crypto: "crypto" in options ? options.crypto : webcrypto, Uint8Array, AbortController, setTimeout, clearTimeout,
    require(name: string) {
      if (name === "./wasm-selector") return { WasmSavedChunkSelector };
      if (name === "./wasm-selector-manifest") return { MAP_SELECTOR_WASM: options.manifest ?? MAP_SELECTOR_WASM };
      throw new Error(`Unexpected loader dependency: ${name}`);
    },
  });
  return exports.createMapSelectorLoader!(fetcher, options.timeout ?? 5000);
}
const response = (bytes: Uint8Array = binary, headers: Record<string, string> = {}) => new Response(bytes.slice(), { headers });
const wasmFacade = (overrides: Record<string, unknown> = {}) => ({ compile: WebAssembly.compile, instantiate: WebAssembly.instantiate, Module: WebAssembly.Module, ...overrides });

test("the pinned release asset loads once, verifies its exact digest and uses no credentials or redirects", async () => {
  assert.equal(binary.byteLength, MAP_SELECTOR_WASM.bytes);
  assert.equal(createHash("sha256").update(binary).digest("hex"), MAP_SELECTOR_WASM.sha256);
  let requests = 0; let signal: AbortSignal | undefined;
  const load = loader(async (url, options) => {
    requests++; assert.equal(url, MAP_SELECTOR_WASM.url);
    assert.equal(options?.credentials, "omit"); assert.equal(options?.redirect, "error"); assert.equal(options?.cache, "force-cache");
    signal = options?.signal ?? undefined;
    return response(binary, { "content-length": String(binary.byteLength) });
  });
  const first = load(); assert.equal(load(), first);
  const selector = await first; assert.ok(selector);
  selector.setChunks([[0, 0]]);
  assert.equal(selector.select({ x: 8, y: 64, z: 8, zoom: 2, yaw: 0, pitch: 90, map: "surface" }, 1280, 720).length, 3);
  assert.equal(load(), first); assert.equal(requests, 1); assert.equal(signal?.aborted, true);
});

test("compressed wire Content-Length does not replace exact decoded length and hash validation", async () => {
  for (const encoding of ["br", "gzip"]) {
    assert.ok(await loader(async () => response(binary, { "content-encoding": encoding, "content-length": "17" }))());
    assert.equal(await loader(async () => response(binary.subarray(0, binary.length - 1), { "content-encoding": encoding, "content-length": "17" }))(), null);
  }
});

test("HTTP failure, missing body, invalid length, truncation, overflow and same-size corruption never compile", async () => {
  const corrupt = binary.slice(); corrupt[corrupt.length - 1] ^= 1;
  const factories = [
    () => new Response("unavailable", { status: 404 }),
    () => new Response(null, { status: 204 }),
    () => response(binary, { "content-length": "invalid" }),
    () => response(binary, { "content-length": String(binary.length - 1) }),
    () => response(binary.subarray(0, binary.length - 1)),
    () => response(new Uint8Array(binary.length + 1)),
    () => response(corrupt),
  ];
  for (const makeResponse of factories) {
    let compiles = 0, requests = 0;
    const load = loader(async () => { requests++; return makeResponse(); }, { wasm: wasmFacade({ compile: async () => { compiles++; throw new Error("must not compile"); } }) });
    assert.equal(await load(), null); assert.equal(await load(), null); assert.equal(compiles, 0); assert.equal(requests, 1);
  }
});

test("invalid pinned manifest and oversized module declarations fail before any request", async () => {
  const invalid = [
    { ...MAP_SELECTOR_WASM, bytes: 0 }, { ...MAP_SELECTOR_WASM, bytes: 256 * 1024 + 1 },
    { ...MAP_SELECTOR_WASM, bytes: 12.5 }, { ...MAP_SELECTOR_WASM, sha256: "bad" },
    { ...MAP_SELECTOR_WASM, url: "https://invalid.example/module.wasm" },
    { ...MAP_SELECTOR_WASM, url: "/map-wasm/other.wasm" }, { ...MAP_SELECTOR_WASM, abiVersion: 2 },
  ];
  for (const manifest of invalid) {
    let requests = 0;
    assert.equal(await loader(async () => { requests++; return response(); }, { manifest })(), null);
    assert.equal(requests, 0);
  }
});

test("CSP compile denial, imported host functions, bad ABI and crypto failure keep the JS fallback available", async () => {
  const environments = [
    { wasm: wasmFacade({ compile: async () => { throw new WebAssembly.CompileError("blocked by CSP"); } }) },
    { wasm: wasmFacade({ Module: { imports: () => [{ module: "env", name: "host", kind: "function" }] } }) },
    { wasm: wasmFacade({ instantiate: async () => ({ exports: {} }) }) },
    { crypto: { subtle: { digest: async () => { throw new Error("crypto unavailable"); } } } },
  ];
  for (const environment of environments) assert.equal(await loader(async () => response(), environment)(), null);
  for (const environment of [{ wasm: undefined }, { crypto: undefined }, { crypto: {} }]) {
    let requests = 0;
    assert.equal(await loader(async () => { requests++; return response(); }, environment)(), null);
    assert.equal(requests, 0);
  }
});

test("fetch and stalled-body timeouts abort the single attempt without a retry loop", async () => {
  for (const stalledBody of [false, true]) {
    let requests = 0, aborted = false;
    const load = loader(async (_url, options) => {
      requests++; const signal = options!.signal!;
      if (!stalledBody) return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true }));
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(binary.subarray(0, 4));
        signal.addEventListener("abort", () => { aborted = true; controller.error(new Error("aborted")); }, { once: true });
      } }));
    }, { timeout: 15 });
    assert.equal(await load(), null); assert.equal(await load(), null); assert.equal(aborted, true); assert.equal(requests, 1);
  }
});

test("a streaming overflow cancels the reader after bounded bytes instead of accumulating the body", async () => {
  let cancelled = false, compiles = 0;
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(binary); controller.enqueue(new Uint8Array([0])); }, cancel() { cancelled = true; } });
  const load = loader(async () => new Response(body), { wasm: wasmFacade({ compile: async () => { compiles++; throw new Error("must not compile"); } }) });
  assert.equal(await load(), null); assert.equal(compiles, 0); assert.equal(cancelled, true);
});
