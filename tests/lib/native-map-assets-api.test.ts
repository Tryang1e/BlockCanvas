import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";

const source = ts.transpileModule(readFileSync(new URL("../../src/app/api/map/assets/route.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const revision = "ab".repeat(32);
function harness(options: { admissionLimited?: boolean; limited?: boolean } = {}) {
  let loads = 0, failed = false;
  const exports: Record<string, unknown> = {};
  runInNewContext(source, { exports, URL, Response, Uint8Array, require: (name: string) => {
    if (name.endsWith("/request-admission")) return mapAdmissionMock(options);
    if (name.endsWith("/qos")) return { pacedMapBody: (bytes: Uint8Array, lease: { release(): void }) => { lease.release(); return bytes; } };
    assert.equal(name, "@/lib/native-map/block-assets");
    return { getBlockAssets: async () => { loads++; if (failed) throw new Error("private filesystem location"); return { revision, manifest: { revision, width: 4096, height: 4096 }, atlasPng: Buffer.from([137, 80, 78, 71]) }; } };
  } });
  return { get: exports.GET as (request: Request) => Promise<Response>, loads: () => loads, fail: () => { failed = true; } };
}

test("map assets route serves only an atlas or public manifest and rejects arbitrary files before IO", async () => {
  const h = harness();
  assert.equal((await h.get(new Request("https://example.invalid/api/map/assets?file=../../.env"))).status, 400);
  assert.equal(h.loads(), 0);
  const manifest = await h.get(new Request("https://example.invalid/api/map/assets"));
  assert.equal(manifest.status, 200); assert.equal((await manifest.json()).revision, revision);
  const atlas = await h.get(new Request(`https://example.invalid/api/map/assets?file=atlas&revision=${revision}`));
  assert.equal(atlas.headers.get("Content-Type"), "image/png");
  assert.equal(atlas.headers.get("Content-Length"), "4");
  assert.match(atlas.headers.get("Cache-Control") || "", /immutable/);
  assert.equal(atlas.headers.get("X-Content-Type-Options"), "nosniff");
});

test("asset revalidation and old revision conflicts cannot return mismatched texture coordinates", async () => {
  const h = harness();
  const old = await h.get(new Request(`https://example.invalid/api/map/assets?file=atlas&revision=${"cd".repeat(32)}`));
  assert.equal(old.status, 409); assert.equal(old.headers.get("Cache-Control"), "no-store");
  const fresh = await h.get(new Request("https://example.invalid/api/map/assets?file=atlas", { headers: { "If-None-Match": `"${revision}-atlas"` } }));
  assert.equal(fresh.status, 304); assert.equal(await fresh.text(), "");
});

test("asset source errors stay private and retryable", async () => {
  const h = harness(); h.fail();
  const response = await h.get(new Request("https://example.invalid/api/map/assets"));
  assert.equal(response.status, 503); assert.equal(response.headers.get("Retry-After"), "5");
  assert.equal((await response.text()).includes("private filesystem"), false);
});

test("asset floods cannot reach texture preparation", async () => {
  for (const options of [{ admissionLimited: true }, { limited: true }]) {
    const h = harness(options), response = await h.get(new Request("https://example.invalid/api/map/assets"));
    assert.equal(response.status, 429); assert.equal(response.headers.get("Retry-After"), "1"); assert.equal(h.loads(), 0);
  }
});
