import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { BlockAssets } from "../../src/lib/native-map/block-assets.ts";
import { BIOME_COLOR_DATA_REVISION } from "../../src/lib/native-map/biome-color-data.ts";

const compile = (file: string) => ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const assetCode = compile("../../src/lib/native-map/block-assets.ts");
const routeCode = compile("../../src/app/api/map/assets/route.ts");
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const runtimeRevision = (base: string) => digest(`blockcanvas-exterior-v1\0${base}`);

/** Only an in-memory filesystem is available: loading a prepared atlas must never
 * fall back to texture traversal, writes, or sharp. The preparation case opts in.
 */
function harness({ prepared = true, baseRevision = "a".repeat(64), allowPreparation = false } = {}) {
  const root = path.resolve("virtual-map-policy-cache"), cache = path.join(root, "assets");
  const source = path.resolve("virtual-map-policy-source"), report = path.join(source, "blocks.json");
  const currentFile = path.join(cache, "current.json");
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const manifest = {
    format: 5, revision: baseRevision, minecraftVersion: "26.3", width: 4096, height: 4096,
    tileSize: 64, padding: 4, textureCount: 1, blockstateCount: 0, defaultStateCount: 0,
    animatedTextureCount: 0, missingTextures: [], animation: "first-frame", biomeColorsRevision: BIOME_COLOR_DATA_REVISION,
  };
  const bundle = {
    format: 5, revision: baseRevision, biomeColorsRevision: BIOME_COLOR_DATA_REVISION,
    blockstates: [], defaults: [], models: [], textures: [], missing: { atlas: [0, 0, 1, 1], opaque: true },
  };
  const files = new Map<string, Buffer>();
  const reads: string[] = [], writes: string[] = [], scans: string[] = [];
  const resolvers: object[] = [];
  let sharpCalls = 0;
  if (prepared) {
    files.set(currentFile, Buffer.from(JSON.stringify({ revision: baseRevision, atlasHash: digest(png) })));
    files.set(path.join(cache, baseRevision, "manifest.json"), Buffer.from(JSON.stringify(manifest)));
    files.set(path.join(cache, baseRevision, "models.json"), Buffer.from(JSON.stringify(bundle)));
    files.set(path.join(cache, baseRevision, "atlas.png"), png);
  }
  if (allowPreparation) files.set(report, Buffer.from("{}"));
  const read = (file: string) => {
    const value = files.get(file);
    if (!value) throw Object.assign(new Error("Missing synthetic file"), { code: "ENOENT" });
    return value;
  };
  const mutate = (file: string) => {
    writes.push(file);
    assert.ok(allowPreparation, "Runtime policy changes cannot write or rebuild prepared assets");
  };
  class Resolver {
    constructor() { resolvers.push(this); }
  }
  const exports: Record<string, unknown> = {};
  runInNewContext(assetCode, {
    exports, Buffer, process: { env: { BLOCKCANVAS_MAP_CACHE_DIR: root, BLOCKCANVAS_MAP_ASSETS_DIR: source, BLOCKCANVAS_MAP_BLOCK_REPORT: report }, cwd: () => root },
    require: (name: string) => {
      if (name === "node:path") return path;
      if (name === "node:crypto") return { createHash, randomUUID };
      if (name === "./biome-color-data") return { BIOME_COLOR_DATA_REVISION };
      if (name === "./model-resolver") return { BlockModelResolver: Resolver, resourceId: (value: string) => value, SPECIAL_TEXTURES: [] };
      if (name === "node:fs/promises") return {
        lstat: async (file: string) => ({ size: read(file).length, isFile: () => true, isSymbolicLink: () => false }),
        readFile: async (file: string) => { reads.push(file); return read(file); },
        stat: async (file: string) => { scans.push(file); assert.ok(allowPreparation); assert.equal(file, source); return { isDirectory: () => true }; },
        readdir: async (file: string) => { scans.push(file); assert.ok(allowPreparation); return []; },
        mkdir: async (file: string) => { mutate(file); },
        writeFile: async (file: string, value: string | Buffer) => { mutate(file); files.set(file, Buffer.isBuffer(value) ? value : Buffer.from(value)); },
        rename: async (from: string, to: string) => { mutate(to); files.set(to, read(from)); files.delete(from); },
      };
      if (name === "sharp") return () => {
        sharpCalls++; assert.ok(allowPreparation, "Restoring prepared assets must not process textures");
        return { png: () => ({ toBuffer: async () => png }) };
      };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  const api = exports as unknown as { getBlockAssets(): Promise<BlockAssets>; prepareBlockAssets(): Promise<BlockAssets> };
  return { api, cache, currentFile, files, reads, writes, scans, resolvers, png, manifest, sharpCalls: () => sharpCalls };
}

function assetRoute(getBlockAssets: () => Promise<BlockAssets>) {
  const exports: Record<string, unknown> = {};
  runInNewContext(routeCode, { exports, URL, Response, Uint8Array, require: (name: string) => {
    if (name === "@/lib/native-map/block-assets") return { getBlockAssets };
    if (name.endsWith("/qos")) return { pacedMapBody: (bytes: Uint8Array) => bytes };
    assert.ok(name.endsWith("/request-admission"));
    return {
      admitMapRequest: async () => ({ key: "synthetic-viewer", release() {} }),
      acquireMapTransfer: () => ({ release() {} }),
      pacedMapJson: (_request: Request, data: unknown, _lease: unknown, headers: Record<string, string>) => Response.json(data, { headers }),
      mapRateLimited: () => new Response(null, { status: 429 }),
    };
  } });
  return exports.GET as (request: Request) => Promise<Response>;
}

test("prepared textures gain a memoized runtime revision without rebuilding or changing their source files", async () => {
  const h = harness(), before = new Map([...h.files].map(([key, value]) => [key, Buffer.from(value)]));
  const first = h.api.getBlockAssets(), second = h.api.getBlockAssets();
  assert.equal(first, second, "Concurrent callers share a single resource load and policy wrapper");
  const [assets, repeated] = await Promise.all([first, second]);
  assert.equal(assets, repeated); assert.equal(await h.api.getBlockAssets(), assets);
  assert.equal(assets.revision, runtimeRevision(h.manifest.revision));
  assert.notEqual(assets.revision, h.manifest.revision);
  assert.equal(assets.manifest.revision, assets.revision);
  assert.equal(assets.atlasPng, h.png); assert.equal(assets.resolver, h.resolvers[0]);
  assert.equal(h.resolvers.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify({ ...assets.manifest, revision: h.manifest.revision })), h.manifest);
  assert.deepEqual(h.files, before, "Runtime wrapping must leave current.json, manifest and atlas bytes untouched");
  assert.equal(h.reads.length, 4);
  assert.ok(h.reads.every(file => file === h.currentFile || file.startsWith(path.join(h.cache, h.manifest.revision) + path.sep)));
  assert.deepEqual(h.writes, []); assert.deepEqual(h.scans, []); assert.equal(h.sharpCalls(), 0);
});

test("web and worker reloads agree on the new revision and old HTTP validators cannot conceal the policy change", async () => {
  const web = harness(), worker = harness(), changedResources = harness({ baseRevision: "b".repeat(64) });
  const [assets, workerAssets, changed] = await Promise.all([web.api.getBlockAssets(), worker.api.getBlockAssets(), changedResources.api.getBlockAssets()]);
  assert.equal(assets.revision, workerAssets.revision);
  assert.notEqual(assets.revision, changed.revision);
  const get = assetRoute(web.api.getBlockAssets);
  const old = await get(new Request("https://example.invalid/api/map/assets?file=manifest", {
    headers: { "If-None-Match": `"${web.manifest.revision}-manifest"` },
  }));
  assert.equal(old.status, 200); assert.equal((await old.json()).revision, assets.revision);
  assert.equal(old.headers.get("ETag"), `"${assets.revision}-manifest"`);
  assert.equal((await get(new Request(`https://example.invalid/api/map/assets?file=atlas&revision=${web.manifest.revision}`))).status, 409);
  const atlas = await get(new Request(`https://example.invalid/api/map/assets?file=atlas&revision=${assets.revision}`));
  assert.equal(atlas.status, 200); assert.deepEqual(Buffer.from(await atlas.arrayBuffer()), web.png);
  const current = await get(new Request("https://example.invalid/api/map/assets?file=manifest", {
    headers: { "If-None-Match": `"${assets.revision}-manifest"` },
  }));
  assert.equal(current.status, 304);
  for (const h of [web, worker, changedResources]) { assert.equal(h.writes.length, 0); assert.equal(h.sharpCalls(), 0); }
});

test("explicit preparation publishes only base revisions and cold runtime preparation wraps exactly once", async () => {
  const explicit = harness({ prepared: false, allowPreparation: true });
  const base = await explicit.api.prepareBlockAssets();
  const pointer = JSON.parse(explicit.files.get(explicit.currentFile)!.toString());
  assert.equal(pointer.revision, base.revision); assert.equal(base.manifest.revision, base.revision);
  const before = explicit.writes.length;
  const assets = await explicit.api.getBlockAssets();
  assert.equal(assets.revision, runtimeRevision(base.revision));
  assert.equal(explicit.writes.length, before, "Loading the newly prepared bundle must not rewrite it");
  assert.equal(explicit.sharpCalls(), 1);

  const cold = harness({ prepared: false, allowPreparation: true });
  const runtime = await cold.api.getBlockAssets();
  const published = JSON.parse(cold.files.get(cold.currentFile)!.toString());
  assert.equal(published.revision, base.revision);
  assert.equal(runtime.revision, assets.revision);
  assert.equal(runtime.manifest.revision, runtime.revision);
  assert.notEqual(runtime.revision, runtimeRevision(assets.revision), "The preparation fallback must not apply the policy twice");
  assert.equal(cold.sharpCalls(), 1);
});
