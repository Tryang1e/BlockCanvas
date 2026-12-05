import test from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fsPromises from "node:fs/promises";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import * as pathModule from "node:path";
import * as util from "node:util";
import vm from "node:vm";
import * as zlib from "node:zlib";
import ts from "typescript";
import * as packStore from "../../src/lib/map-tiles/pack-store.ts";
import * as limiterModule from "../../src/lib/map-tiles/limiter.ts";
import * as shareModule from "../../src/lib/map-tiles/share.ts";
import { encodeLodPack, lodIndexBytes } from "../../src/lib/map-tiles/client/lod.ts";
// @ts-expect-error -- plain ESM helper shared with the extractor (no type declarations)
import { compressTile, decodeTile, encodePack, encodeTile, tileHash, tileTop } from "../../scripts/map-extract-lib.mjs";

const compile = (file: string) => ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const SERVER = compile("src/lib/map-tiles/server.ts");
/** Loaded in the harness's context too, so the tiles root comes from its process.env (never the repository's own). */
const ROOT = compile("src/lib/map-tiles/root.ts");
const ROUTES = {
  worlds: compile("src/app/api/map-tiles/worlds/route.ts"),
  tiles: compile("src/app/api/map-tiles/[world]/tiles/route.ts"),
  tile: compile("src/app/api/map-tiles/[world]/[tx]/[tz]/route.ts"),
  region: compile("src/app/api/map-tiles/[world]/region/[rx]/[rz]/route.ts"),
  assetsClient: compile("src/app/api/map-tiles/assets/client/route.ts"),
  assetsFile: compile("src/app/api/map-tiles/assets/[file]/route.ts"),
  lod: compile("src/app/api/map-tiles/[world]/lod/route.ts"),
  lodPack: compile("src/app/api/map-tiles/[world]/lod/[rotation]/[level]/[px]/[pz]/route.ts"),
  players: compile("src/app/api/map-tiles/players/route.ts"),
};

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function fixture() {
  const root = await mkdtemp(pathModule.join(os.tmpdir(), "bc-tile-routes-"));
  const tiles: Record<string, { raw: Buffer; compressed: Buffer; hash: string; pack: Buffer }> = {};
  for (const world of ["plotworld", "privateworld", "hiddenworld"]) {
    const dir = pathModule.join(root, world);
    await mkdir(dir, { recursive: true });
    const body = Buffer.alloc(4096 + 8);
    body[0] = 1; body.writeInt16LE(65, 1); body[5] = 1; body[6] = 0xf0; body[8] = 1;
    const raw: Buffer = encodeTile({ tx: 1, tz: 2, minY: -64, height: 384, stateNames: [`minecraft:${world === "plotworld" ? "grass_block[snowy=false]" : "stone"}`], biomeNames: ["minecraft:plains"], body });
    const compressed: Buffer = compressTile(raw), hash: string = tileHash(raw), top: number = tileTop(body);
    const pack: Buffer = encodePack({ rx: 0, rz: 0, registryHash: "00112233aabbccdd", tiles: [{ tx: 1, tz: 2, compressed, rawLength: raw.length, hash, top }] });
    tiles[world] = { raw, compressed, hash, pack };
    await writeFile(pathModule.join(dir, "r.0.0.bctp"), pack);
    await writeFile(pathModule.join(dir, "manifest.json"), JSON.stringify({ format: 1, world, registryHash: "00112233aabbccdd", sections: 24, minSection: -4, generatedAt: "2026-12-02T00:00:00Z", regions: { "0,0": { stamp: "s", tiles: 1, bytes: 1, top } } }));
  }
  return { root, tiles };
}

type FakeTimer = { fn: () => void; ms: number; cleared: boolean; unref(): FakeTimer };

type PresenceFixture = { playersAvailable: boolean; players: { uuid: string; name: string; nick?: string; world: string; x: number; y: number; z: number }[]; updatedAt: number | null };

function harness(root: string, options: { enabled?: boolean; allowed?: string[]; shares?: Record<string, string>; limiter?: limiterModule.TileRequestLimiter; store?: packStore.TilePackStore; fakeTimers?: boolean; presence?: PresenceFixture } = {}) {
  const calls = { authorizations: [] as string[], shareLookups: [] as string[], lists: 0, viewers: 0, gates: [] as { weight: number; key: string; len: number }[], ended: 0 };
  const allowed = new Set(options.allowed ?? []);
  const timers: FakeTimer[] = [];
  const fakeSetTimeout = (fn: () => void, ms: number) => { const timer: FakeTimer = { fn, ms, cleared: false, unref: () => timer }; timers.push(timer); return timer; };
  const fakeClearTimeout = (timer?: FakeTimer | null) => { if (timer) timer.cleared = true; };
  const context = vm.createContext({
    Response, Request, Headers, URL, ReadableStream, Uint8Array, Buffer, TextEncoder, TextDecoder, AbortController, AbortSignal,
    setTimeout: options.fakeTimers ? fakeSetTimeout : setTimeout, clearTimeout: options.fakeTimers ? fakeClearTimeout : clearTimeout,
    console, process: { env: { BLOCKCANVAS_MAP_TILES: options.enabled === false ? "0" : "1", BLOCKCANVAS_MAP_TILES_DIR: root }, cwd: () => root },
  }) as Record<string, unknown>;
  if (options.limiter) context.__bcTileLimiterV1 = options.limiter;
  if (options.store) context.__bcTileStoreV1 = options.store;
  const dependencies: Record<string, unknown> = {
    "node:crypto": crypto, "node:fs/promises": fsPromises, "node:path": pathModule, "node:util": util, "node:zlib": zlib,
    "./pack-store": packStore, "./limiter": limiterModule, "@/lib/map-tiles/pack-store": packStore, "./share": shareModule,
    "@/lib/native-map/catalog": {
      isPublicMapWorld: (name: string) => name === "plotworld",
      getAuthorizedMapWorld: async (name: string) => { calls.authorizations.push(name); return allowed.has(name) ? { name, title: name, center: { x: 0, y: 64, z: 0 } } : null; },
      listAuthorizedMapWorlds: async () => { calls.lists++; return ["plotworld", ...allowed].map(name => ({ name, title: `T:${name}`, center: { x: 5, y: 64, z: 6 }, maps: [] })); },
      getSharedMapWorld: async (token: string) => {
        calls.shareLookups.push(token);
        const name = options.shares?.[token];
        return name ? { name, title: `S:${name}`, center: { x: 1, y: 64, z: 2 }, maps: [] } : null;
      },
    },
    "@/lib/native-map/qos-viewer": { mapViewer: async (request: Request) => { calls.viewers++; return { key: request.headers.get("cookie") ? "account:profile-1" : "guest:shared", weight: 2 }; } },
    "@/lib/presence": { getMapPresence: () => options.presence ?? { playersAvailable: false, players: [], updatedAt: null } },
    "@/lib/uploadThrottle": { openDownloadSession: (weight: number, key: string) => ({ gate: async (len: number) => { calls.gates.push({ weight, key, len }); }, end: () => { calls.ended++; } }) },
  };
  const load = (code: string) => {
    const loaded = { exports: {} as Record<string, unknown> };
    const factory = vm.runInContext(`(function (exports, require, module) {${code}\n})`, context) as (e: unknown, r: (id: string) => unknown, m: unknown) => void;
    factory(loaded.exports, (id: string) => { assert.ok(id in dependencies, `Unexpected dependency: ${id}`); return dependencies[id]; }, loaded);
    return loaded.exports;
  };
  dependencies["./root"] = load(ROOT);
  dependencies["@/lib/map-tiles/server"] = load(SERVER);
  const handlers = Object.fromEntries(Object.entries(ROUTES).map(([name, code]) => [name, load(code).GET as Handler])) as Record<keyof typeof ROUTES, Handler>;
  const request = (route: keyof typeof ROUTES, path: string, params: Record<string, string> = {}, init: RequestInit = {}) =>
    handlers[route](new Request(`https://site.invalid${path}`, init), { params: Promise.resolve(params) });
  const get = (route: keyof typeof ROUTES, path: string, params: Record<string, string> = {}, headers: Record<string, string> = {}) => request(route, path, params, { headers });
  return {
    get, request, calls, limiter: () => context.__bcTileLimiterV1 as limiterModule.TileRequestLimiter,
    server: dependencies["@/lib/map-tiles/server"] as { sessionCookie(header: string | null): { value: string | null; pairs: number } },
    /** Fires every pending fake timer (fakeTimers only). */
    runTimers: () => { for (const timer of timers.splice(0)) if (!timer.cleared) timer.fn(); },
  };
}

const tileParams = (world: string) => ({ world, tx: "1", tz: "2" });
const regionParams = (world: string, rx = "0", rz = "0") => ({ world, rx, rz });

test("everything answers 404 while the feature flag is off", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { enabled: false });
    assert.equal((await h.get("worlds", "/api/map-tiles/worlds")).status, 404);
    assert.equal((await h.get("tiles", "/x?x0=0&z0=0&x1=1&z1=1", { world: "plotworld" })).status, 404);
    assert.equal((await h.get("tile", "/x", tileParams("plotworld"))).status, 404);
    assert.equal((await h.get("region", "/x", regionParams("plotworld"))).status, 404);
    assert.equal(h.calls.viewers, 0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("public tile with its hash is immutable, sent as the stored gzip payload, paced by the shared budget", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root), hash = f.tiles.plotworld.hash;
    const response = await h.get("tile", `/x?v=${hash}`, tileParams("plotworld"), { "accept-encoding": "gzip, deflate, br" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("content-encoding"), null, "Next.js strips Content-Encoding; the codec travels separately");
    assert.equal(response.headers.get("x-tile-encoding"), "gzip");
    assert.equal(response.headers.get("etag"), `"${hash}"`);
    assert.equal(response.headers.get("vary"), null, "bytes never vary by request headers");
    assert.equal(response.headers.get("content-type"), "application/vnd.blockcanvas.tile");
    const body = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(body, f.tiles.plotworld.compressed);
    assert.equal(decodeTile(zlib.gunzipSync(body)).columns[0][0].y, 65);
    assert.deepEqual(h.calls.gates, [{ weight: 2, key: "guest:shared", len: body.length }]);
    assert.equal(h.calls.ended, 1);
    assert.equal(h.limiter().inFlight, 0, "limiter slot released once the body finished");
    assert.deepEqual(h.calls.authorizations, [], "public plot worlds need no database lookup");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("unversioned, stale and conditional requests; Accept-Encoding never changes the bytes", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root), hash = f.tiles.plotworld.hash;
    const plain = await h.get("tile", "/x", tileParams("plotworld"), { "accept-encoding": "br" });
    assert.equal(plain.headers.get("cache-control"), "public, no-cache");
    await plain.arrayBuffer();
    const stale = await h.get("tile", `/x?v=${"0".repeat(32)}`, tileParams("plotworld"));
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { state: "stale", hash });
    assert.match(stale.headers.get("cache-control")!, /no-store/);
    const conditional = await h.get("tile", `/x?v=${hash}`, tileParams("plotworld"), { "if-none-match": `W/"${hash}"` });
    assert.equal(conditional.status, 304);
    assert.equal((await conditional.arrayBuffer()).byteLength, 0);
    const identity = await h.get("tile", `/x?v=${hash}`, tileParams("plotworld"), { "accept-encoding": "identity" });
    assert.deepEqual(Buffer.from(await identity.arrayBuffer()), f.tiles.plotworld.compressed);
    assert.equal(h.limiter().inFlight, 0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("private worlds: unauthorized looks like missing; authorized stays browser-private", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { allowed: ["privateworld"] });
    const denied = await h.get("tile", `/x?v=${f.tiles.hiddenworld.hash}`, tileParams("hiddenworld"));
    assert.equal(denied.status, 404);
    assert.equal(h.calls.gates.length, 0, "no bytes for forbidden worlds");
    const response = await h.get("tile", `/x?v=${f.tiles.privateworld.hash}`, tileParams("privateworld"), { cookie: "session=abc; theme=dark", "accept-encoding": "br" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(response.headers.get("vary"), "Cookie");
    await response.arrayBuffer();
    // A burst from the same session reuses the short-lived authorization and identity.
    const again = await h.get("tile", `/x?v=${f.tiles.privateworld.hash}`, tileParams("privateworld"), { cookie: "theme=light; session=abc", "accept-encoding": "br" });
    await again.arrayBuffer();
    assert.deepEqual(h.calls.authorizations, ["hiddenworld", "privateworld"]);
    assert.equal(h.calls.viewers, 2, "guest lookup + one cached session lookup");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("rectangle index: hashes for allowed worlds, cache policy by access, strict bounds", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { allowed: ["privateworld"] });
    const pub = await h.get("tiles", "/x?x0=0&z0=0&x1=7&z1=7", { world: "plotworld" });
    assert.equal(pub.status, 200);
    assert.equal(pub.headers.get("cache-control"), "public, max-age=15");
    const version = packStore.packVersion(f.tiles.plotworld.pack.subarray(0, 64));
    assert.deepEqual(await pub.json(), {
      world: "plotworld", registryHash: "00112233aabbccdd", minY: -64, height: 384, top: 66, tiles: [[1, 2, f.tiles.plotworld.hash, f.tiles.plotworld.compressed.length, 66]],
      regions: [[0, 0, version, 1, f.tiles.plotworld.pack.length]],
    });
    const priv = await h.get("tiles", "/x?x0=0&z0=0&x1=7&z1=7", { world: "privateworld" });
    assert.match(priv.headers.get("cache-control")!, /private, no-store/);
    assert.equal(priv.headers.get("content-type"), "application/json");
    await priv.arrayBuffer();
    assert.deepEqual(h.calls.gates.map(gate => gate.len > 0), [true, true], "index answers are paced like tile bodies");
    assert.equal((await h.get("tiles", "/x?x0=0&z0=0&x1=7&z1=7", { world: "hiddenworld" })).status, 404);
    for (const query of ["x0=0&z0=0&x1=64&z1=0", "x0=1&z0=0&x1=0&z1=0", "x0=0&z0=0&x1=1", "x0=a&z0=0&x1=1&z1=1"]) {
      assert.equal((await h.get("tiles", `/x?${query}`, { world: "plotworld" })).status, 400, query);
    }
    assert.equal((await h.get("tiles", "/x?x0=0&z0=0&x1=1&z1=1", { world: "../etc" })).status, 400);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("region responses: the stored pack under the version the index lists; stale, conditional, private, missing, bad and oversized", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { allowed: ["privateworld"] });
    const index = await (await h.get("tiles", "/x?x0=0&z0=0&x1=7&z1=7", { world: "plotworld" })).json() as { regions: [number, number, string, number, number][] };
    const version = index.regions[0][2];
    const response = await h.get("region", `/x?v=${version}`, regionParams("plotworld"), { "accept-encoding": "br" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("content-type"), "application/vnd.blockcanvas.tile-pack");
    assert.equal(response.headers.get("x-tile-encoding"), "gzip");
    assert.equal(response.headers.get("etag"), `"${version}"`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), f.tiles.plotworld.pack, "the stored pack, byte for byte");
    assert.deepEqual(h.calls.gates.at(-1), { weight: 2, key: "guest:shared", len: f.tiles.plotworld.pack.length }, "paced by the shared budget");
    const stale = await h.get("region", `/x?v=${"0".repeat(32)}`, regionParams("plotworld"));
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { state: "stale", hash: version });
    const conditional = await h.get("region", `/x?v=${version}`, regionParams("plotworld"), { "if-none-match": `"${version}"` });
    assert.equal(conditional.status, 304);
    assert.equal((await h.get("region", "/x", regionParams("plotworld", "1", "0"))).status, 404, "no pack there");
    assert.equal((await h.get("region", "/x", regionParams("hiddenworld"))).status, 404, "forbidden looks missing");
    const priv = await h.get("region", "/x", regionParams("privateworld"), { cookie: "session=abc" });
    assert.equal(priv.status, 200);
    assert.equal(priv.headers.get("cache-control"), "private, no-cache");
    assert.equal(priv.headers.get("vary"), "Cookie");
    await priv.arrayBuffer();
    for (const [params, query] of [[regionParams("plotworld", "62501"), ""], [regionParams("plotworld", "0.5"), ""], [regionParams(".."), ""], [regionParams("plotworld"), "?v=XYZ"]] as [Record<string, string>, string][]) {
      assert.equal((await h.get("region", `/x${query}`, params)).status, 400, JSON.stringify(params) + query);
    }
    assert.equal(h.limiter().inFlight, 0);
    const capped = harness(f.root, { store: new packStore.TilePackStore(f.root, { maxPackBytes: 64 }) });
    const tooLarge = await capped.get("region", "/x", regionParams("plotworld"));
    assert.equal(tooLarge.status, 413, "oversized packs send the client back to single tiles");
    assert.deepEqual(await tooLarge.json(), { state: "too_large" });
    assert.equal((await capped.get("tile", `/x?v=${f.tiles.plotworld.hash}`, tileParams("plotworld"))).status, 200);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("a damaged pack answers 404 for its tiles and its region (not 503), and the index leaves it out", async () => {
  const f = await fixture();
  try {
    await writeFile(pathModule.join(f.root, "plotworld", "r.0.0.bctp"), Buffer.from("damaged beyond repair: not a pack"));
    const h = harness(f.root);
    assert.equal((await h.get("tile", `/x?v=${f.tiles.plotworld.hash}`, tileParams("plotworld"))).status, 404);
    assert.equal((await h.get("region", "/x", regionParams("plotworld"))).status, 404);
    const index = await h.get("tiles", "/x?x0=0&z0=0&x1=7&z1=7", { world: "plotworld" });
    assert.equal(index.status, 200);
    assert.deepEqual((await index.json() as { tiles: unknown[]; regions: unknown[] }), { world: "plotworld", registryHash: "00112233aabbccdd", minY: -64, height: 384, top: 66, tiles: [], regions: [] });
    assert.equal(h.limiter().inFlight, 0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("bad tile parameters are rejected before any work", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root);
    for (const [params, query] of [[{ world: "plotworld", tx: "1.5", tz: "2" }, ""], [{ world: "plotworld", tx: "01", tz: "2" }, ""],
      [tileParams("plotworld"), "?v=XYZ"], [{ world: "..", tx: "1", tz: "2" }, ""]] as [Record<string, string>, string][]) {
      assert.equal((await h.get("tile", `/x${query}`, params)).status, 400, JSON.stringify(params) + query);
    }
    assert.equal(h.calls.viewers, 0);
    assert.equal((await h.get("tile", "/x", { world: "plotworld", tx: "5", tz: "5" })).status, 404, "missing tile");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("world list contains only readable worlds that have tiles", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { allowed: ["privateworld", "notiles"] });
    const response = await h.get("worlds", "/api/map-tiles/worlds", {}, { cookie: "session=xyz" });
    const body = await response.json() as { worlds: { name: string; public: boolean; bounds: unknown; title: string }[] };
    assert.deepEqual(body.worlds.map(w => [w.name, w.public, w.title]), [["plotworld", true, "T:plotworld"], ["privateworld", false, "T:privateworld"]]);
    assert.deepEqual(body.worlds[0].bounds, { minTx: 0, maxTx: 7, minTz: 0, maxTz: 7 });
    assert.match(response.headers.get("cache-control")!, /no-store/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("rate limits answer 429 with Retry-After instead of queueing", async () => {
  const f = await fixture();
  try {
    const limiter = new limiterModule.TileRequestLimiter({ viewerRate: 0.001, viewerBurst: 1, viewerConcurrency: 4, globalRate: 1000, globalBurst: 1000, globalConcurrency: 100 });
    const h = harness(f.root, { limiter });
    const first = await h.get("tile", `/x?v=${f.tiles.plotworld.hash}`, tileParams("plotworld"));
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    const second = await h.get("tile", `/x?v=${f.tiles.plotworld.hash}`, tileParams("plotworld"));
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("retry-after"), "1");
    assert.equal(limiter.inFlight, 0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("renderer assets: manifest is short-cached, hashed files are immutable, other names are refused", async () => {
  const f = await fixture();
  try {
    const dir = pathModule.join(f.root, "client");
    await mkdir(dir, { recursive: true });
    const registry = JSON.stringify({ format: 2 }), registryName = "registry-0123456789abcdef.json", atlasName = "atlas-fedcba9876543210.png";
    await writeFile(pathModule.join(dir, registryName), registry);
    await writeFile(pathModule.join(dir, atlasName), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(pathModule.join(dir, "client.json"), JSON.stringify({ format: 2, registry: registryName, atlas: atlasName }));
    const h = harness(f.root);
    const manifest = await h.get("assetsClient", "/api/map-tiles/assets/client");
    assert.equal(manifest.status, 200);
    assert.equal(manifest.headers.get("cache-control"), "public, max-age=60");
    assert.deepEqual(await manifest.json(), { format: 2, registry: registryName, atlas: atlasName });
    const file = await h.get("assetsFile", `/api/map-tiles/assets/${registryName}`, { file: registryName });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(file.headers.get("content-type"), "application/vnd.blockcanvas.registry+json", "an opaque type, so nothing compresses it again");
    assert.equal(file.headers.get("x-tile-encoding"), "gzip");
    assert.equal(zlib.gunzipSync(Buffer.from(await file.arrayBuffer())).toString(), registry);
    const atlas = await h.get("assetsFile", "/x", { file: atlasName });
    assert.equal(atlas.headers.get("content-type"), "image/png");
    assert.equal(atlas.headers.get("x-tile-encoding"), null, "sent as stored");
    assert.deepEqual(Buffer.from(await atlas.arrayBuffer()), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    assert.equal(h.calls.gates.length, 2, "paced like tiles");
    for (const name of ["client.json", "../plotworld/manifest.json", "registry-XYZ.json", "atlas-0123456789abcdef.png.bak"]) {
      assert.equal((await h.get("assetsFile", "/x", { file: name })).status, 404, name);
    }
    // The bytes never depend on a query string, so none is accepted: a cache keyed by it could be bypassed at will.
    assert.equal((await h.get("assetsFile", `/api/map-tiles/assets/${registryName}?bust=1`, { file: registryName })).status, 400);
    assert.equal((await h.get("assetsClient", "/api/map-tiles/assets/client?v=2")).status, 400);
    const head = await h.request("assetsFile", "/x", { file: registryName }, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.body, null);
    assert.equal(h.limiter().inFlight, 0);
    const disabled = harness(f.root, { enabled: false });
    assert.equal((await disabled.get("assetsClient", "/x")).status, 404);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

/** A baked LOD (one level-0 pack) for each fixture world, made from its current extraction. */
async function bakeLod(root: string) {
  const packs: Record<string, { bytes: Uint8Array; version: string }> = {};
  for (const world of ["plotworld", "privateworld", "hiddenworld"]) {
    const dir = pathModule.join(root, world, "lod");
    await mkdir(dir, { recursive: true });
    const bytes = encodeLodPack({ rotation: 0, level: 0, px: 0, pz: 0, registryHash: "0123456789abcdef", atlasHash: "fedcba9876543210" },
      [{ lx: 1, lz: 2, ox: -33, oy: -45, w: 66, h: 50, png: new Uint8Array([9, 9, 9]), contentHash: "", sourceHash: "", inputHash: "" }]);
    const version = crypto.createHash("sha256").update(bytes.subarray(0, lodIndexBytes(bytes))).digest("hex").slice(0, 32);
    await writeFile(pathModule.join(dir, "0.0.0.0.bclp"), bytes);
    const extraction = JSON.parse(readFileSync(pathModule.join(root, world, "manifest.json"), "utf8"));
    await writeFile(pathModule.join(dir, "manifest.json"), JSON.stringify({
      format: 1, world, registryHash: "0123456789abcdef", atlasHash: "fedcba9876543210", source: packStore.extractionStamp(extraction),
      generatedAt: "2026-12-03T00:00:00Z", regions: {}, packs: { "0.0.0.0": { version, units: 1, bytes: bytes.length } },
    }));
    packs[world] = { bytes, version };
  }
  return packs;
}

const lodParams = (world: string, rotation = "0", level = "0", px = "0", pz = "0") => ({ world, rotation, level, px, pz });

test("LOD index: packs by rotation, level and pack rectangle, with the bake's assets and freshness", async () => {
  const f = await fixture();
  try {
    const packs = await bakeLod(f.root);
    const h = harness(f.root, { allowed: ["privateworld"] });
    const index = await h.get("lod", "/x?r=0&l=0&x0=-1&z0=-1&x1=1&z1=1", { world: "plotworld" });
    assert.equal(index.status, 200);
    assert.equal(index.headers.get("cache-control"), "public, max-age=15");
    assert.deepEqual(await index.json(), {
      world: "plotworld", registryHash: "0123456789abcdef", atlasHash: "fedcba9876543210", fresh: true, rotation: 0, level: 0,
      packs: [[0, 0, packs.plotworld.version, 1, packs.plotworld.bytes.length]],
    });
    assert.deepEqual((await (await h.get("lod", "/x?r=1&l=0&x0=-1&z0=-1&x1=1&z1=1", { world: "plotworld" })).json() as { packs: unknown[] }).packs, [], "another rotation");
    const priv = await h.get("lod", "/x?r=0&l=0&x0=0&z0=0&x1=0&z1=0", { world: "privateworld" }, { cookie: "session=abc" });
    assert.equal(priv.status, 200);
    assert.match(priv.headers.get("cache-control")!, /private, no-store/);
    await priv.arrayBuffer();
    assert.equal((await h.get("lod", "/x?r=0&l=0&x0=0&z0=0&x1=0&z1=0", { world: "hiddenworld" })).status, 404, "forbidden looks missing");
    for (const query of ["r=4&l=0&x0=0&z0=0&x1=0&z1=0", "r=0&l=6&x0=0&z0=0&x1=0&z1=0", "r=0&l=0&x0=1&z0=0&x1=0&z1=0", "r=0&l=0&x0=0&z0=0&x1=64&z1=0",
      "r=0&l=0&x0=0&z0=0&x1=0", "r=00&l=0&x0=0&z0=0&x1=0&z1=0", "l=0&x0=0&z0=0&x1=0&z1=0"]) {
      assert.equal((await h.get("lod", `/x?${query}`, { world: "plotworld" })).status, 400, query);
    }
    // Re-extracted after the bake: still listed, but no longer fresh.
    const manifestPath = pathModule.join(f.root, "plotworld", "manifest.json"), extraction = JSON.parse(readFileSync(manifestPath, "utf8"));
    extraction.regions["0,0"].stamp = "re-extracted";
    await writeFile(manifestPath, JSON.stringify(extraction));
    const lagging = harness(f.root, { store: new packStore.TilePackStore(f.root) });
    assert.equal((await (await lagging.get("lod", "/x?r=0&l=0&x0=0&z0=0&x1=0&z1=0", { world: "plotworld" })).json() as { fresh: boolean }).fresh, false);
    await rm(pathModule.join(f.root, "plotworld", "lod", "manifest.json"));
    const unbaked = harness(f.root, { store: new packStore.TilePackStore(f.root) });
    assert.equal((await unbaked.get("lod", "/x?r=0&l=0&x0=0&z0=0&x1=0&z1=0", { world: "plotworld" })).status, 404, "no bake");
    assert.equal(h.limiter().inFlight, 0);
    assert.equal((await harness(f.root, { enabled: false }).get("lod", "/x?r=0&l=0&x0=0&z0=0&x1=0&z1=0", { world: "plotworld" })).status, 404);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("LOD packs: stored bytes under the listed version; immutable, paced, stale, conditional, private, missing and bad", async () => {
  const f = await fixture();
  try {
    const packs = await bakeLod(f.root);
    const h = harness(f.root, { allowed: ["privateworld"] });
    const { version, bytes } = packs.plotworld;
    const response = await h.get("lodPack", `/x?v=${version}`, lodParams("plotworld"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("content-type"), "application/vnd.blockcanvas.lod-pack");
    assert.equal(response.headers.get("x-tile-encoding"), null, "sent as stored: its images are compressed already");
    assert.equal(response.headers.get("etag"), `"${version}"`);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
    assert.deepEqual(h.calls.gates.at(-1), { weight: 2, key: "guest:shared", len: bytes.length }, "paced by the shared budget");
    const stale = await h.get("lodPack", `/x?v=${"0".repeat(32)}`, lodParams("plotworld"));
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { state: "stale", hash: version });
    assert.equal((await h.get("lodPack", `/x?v=${version}`, lodParams("plotworld"), { "if-none-match": `"${version}"` })).status, 304);
    assert.equal((await h.get("lodPack", "/x", lodParams("plotworld", "0", "1"))).status, 404, "no pack there");
    assert.equal((await h.get("lodPack", "/x", lodParams("hiddenworld"))).status, 404, "forbidden looks missing");
    assert.equal(h.calls.gates.length, 1, "no bytes for forbidden, missing, stale or unchanged packs");
    const priv = await h.get("lodPack", `/x?v=${packs.privateworld.version}`, lodParams("privateworld"), { cookie: "session=abc" });
    assert.equal(priv.status, 200);
    assert.equal(priv.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(priv.headers.get("vary"), "Cookie");
    await priv.arrayBuffer();
    for (const [params, query] of [[lodParams("plotworld", "4"), ""], [lodParams("plotworld", "0", "6"), ""], [lodParams("plotworld", "0", "0", "0.5"), ""],
      [lodParams("plotworld", "0", "0", "62501"), ""], [lodParams("plotworld", "01"), ""], [lodParams(".."), ""], [lodParams("plotworld"), "?v=XYZ"]] as [Record<string, string>, string][]) {
      assert.equal((await h.get("lodPack", `/x${query}`, params)).status, 400, JSON.stringify(params) + query);
    }
    assert.equal(h.limiter().inFlight, 0);
    const capped = harness(f.root, { store: new packStore.TilePackStore(f.root, { maxPackBytes: 64 }) });
    assert.equal((await capped.get("lodPack", "/x", lodParams("plotworld"))).status, 413);
    assert.equal((await harness(f.root, { enabled: false }).get("lodPack", "/x", lodParams("plotworld"))).status, 404);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("HEAD answers the headers only and gives the limiter slot back at once", async () => {
  const f = await fixture();
  try {
    const packs = await bakeLod(f.root);
    const h = harness(f.root), hash = f.tiles.plotworld.hash;
    const head = (route: keyof typeof ROUTES, path: string, params: Record<string, string>) => h.request(route, path, params, { method: "HEAD" });
    const tile = await head("tile", `/x?v=${hash}`, tileParams("plotworld"));
    assert.equal(tile.status, 200);
    assert.equal(tile.body, null);
    assert.equal(tile.headers.get("etag"), `"${hash}"`);
    assert.equal(tile.headers.get("x-tile-encoding"), "gzip");
    assert.equal(h.limiter().inFlight, 0, "Next never reads a HEAD body, so none may wait for it");
    for (const [route, path, params] of [
      ["region", "/x", regionParams("plotworld")],
      ["lodPack", `/x?v=${packs.plotworld.version}`, lodParams("plotworld")],
      ["tiles", "/x?x0=0&z0=0&x1=7&z1=7", { world: "plotworld" }],
      ["lod", "/x?r=0&l=0&x0=0&z0=0&x1=0&z1=0", { world: "plotworld" }],
    ] as [keyof typeof ROUTES, string, Record<string, string>][]) {
      const response = await head(route, path, params);
      assert.equal(response.status, 200, route);
      assert.equal(response.body, null, route);
      assert.equal(h.limiter().inFlight, 0, route);
    }
    assert.equal(h.calls.gates.length, 0, "no bytes paced");
    assert.equal(h.calls.ended, 0, "no download session opened");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("a request aborted before or while its body waits gives its limiter slot back", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root), hash = f.tiles.plotworld.hash;
    const gone = new AbortController();
    gone.abort();
    const early = await h.request("tile", `/x?v=${hash}`, tileParams("plotworld"), { signal: gone.signal });
    assert.equal(early.status, 200);
    assert.equal(h.limiter().inFlight, 0, "left before Next piped the body: no abort event comes later");
    const leaving = new AbortController();
    const late = await h.request("region", "/x", regionParams("plotworld"), { signal: leaving.signal });
    assert.equal(late.status, 200);
    assert.equal(h.limiter().inFlight, 1, "held while the body waits to be read");
    leaving.abort();
    assert.equal(h.limiter().inFlight, 0);
    assert.equal(h.calls.ended, 2, "both budget sessions closed");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("a body nobody reads gives its limiter slot back after the idle timeout", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { fakeTimers: true });
    const unread = await h.get("tile", `/x?v=${f.tiles.plotworld.hash}`, tileParams("plotworld"));
    assert.equal(unread.status, 200);
    assert.equal(h.limiter().inFlight, 1);
    h.runTimers();
    assert.equal(h.limiter().inFlight, 0);
    assert.equal(h.calls.ended, 1);
    const read = await h.get("tile", `/x?v=${f.tiles.plotworld.hash}`, tileParams("plotworld"));
    assert.deepEqual(Buffer.from(await read.arrayBuffer()), f.tiles.plotworld.compressed);
    h.runTimers();
    assert.equal(h.calls.ended, 2, "a finished body leaves no timer that would end it twice");
    assert.equal(h.limiter().inFlight, 0);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("several session cookies are decided afresh and never cached under the guest key", async () => {
  const f = await fixture();
  try {
    const h = harness(f.root, { allowed: ["privateworld"] });
    const cookie = (header: string | null) => ({ ...h.server.sessionCookie(header) }); // a plain object of this realm
    assert.deepEqual(cookie("session=; session=abc"), { value: "abc", pairs: 2 }, "the last pair wins, as in Next's cookies()");
    assert.deepEqual(cookie("theme=dark;session=a%20b"), { value: "a b", pairs: 1 });
    assert.deepEqual(cookie("session=%E0%A4%A; x=1"), { value: null, pairs: 1 }, "a value that does not decode is skipped");
    assert.deepEqual(cookie("session"), { value: "true", pairs: 1 });
    assert.deepEqual(cookie(null), { value: null, pairs: 0 });
    const url = `/x?v=${f.tiles.privateworld.hash}`;
    for (let i = 0; i < 2; i++) await (await h.get("tile", url, tileParams("privateworld"), { cookie: "session=; session=abc" })).arrayBuffer();
    assert.deepEqual(h.calls.authorizations, ["privateworld", "privateworld"], "never cached");
    assert.equal(h.calls.viewers, 2);
    await (await h.get("tile", url, tileParams("privateworld"))).arrayBuffer();
    assert.equal(h.calls.authorizations.length, 3, "an anonymous request is decided on its own, not from a grant filed as guest");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("a map share link opens its world to anyone with the link, and that world only", async () => {
  const f = await fixture();
  try {
    const token = "k".repeat(32), unknown = "u".repeat(32);
    const h = harness(f.root, { shares: { [token]: "hiddenworld" } });
    const url = `/x?v=${f.tiles.hiddenworld.hash}`, link = { "x-map-share": token };
    const shared = await h.get("tile", url, tileParams("hiddenworld"), link);
    assert.equal(shared.status, 200);
    assert.equal(shared.headers.get("cache-control"), "private, max-age=31536000, immutable");
    await shared.arrayBuffer();
    assert.equal((await h.get("tile", url, tileParams("hiddenworld"))).status, 404, "not without the link: its grant is not filed under the guest");
    const index = await h.get("tiles", "/x?x0=0&z0=0&x1=1&z1=2", { world: "hiddenworld" }, link);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("cache-control")!, /no-store/, "asked afresh: a link turned off stops the map");
    await index.arrayBuffer();
    assert.equal((await h.get("tile", `/x?v=${f.tiles.privateworld.hash}`, tileParams("privateworld"), link)).status, 404, "the link opens its own world only");
    assert.equal((await h.get("tile", url, tileParams("hiddenworld"), { "x-map-share": unknown })).status, 404, "a link turned off, or never made");
    const lookups = h.calls.shareLookups.length;
    for (const junk of ["short", token + "!", "k".repeat(31) + "/"]) assert.equal((await h.get("tile", url, tileParams("hiddenworld"), { "x-map-share": junk })).status, 404, junk);
    assert.equal(h.calls.shareLookups.length, lookups, "not a token: no lookup");

    // The world list adds the linked world for the link's map, and nothing else private.
    const listed = await h.get("worlds", "/api/map-tiles/worlds", {}, link);
    const body = await listed.json() as { worlds: { name: string; public: boolean; title: string }[] };
    assert.deepEqual(body.worlds.map(w => [w.name, w.public, w.title]), [["plotworld", true, "T:plotworld"], ["hiddenworld", false, "S:hiddenworld"]]);
    assert.match(listed.headers.get("cache-control")!, /no-store/);
    const plain = await (await h.get("worlds", "/api/map-tiles/worlds")).json() as { worlds: { name: string }[] };
    assert.deepEqual(plain.worlds.map(w => w.name), ["plotworld"]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("online players: only in worlds the session may read, never through a share link, rounded, and none while the game server is quiet", async () => {
  const f = await fixture();
  try {
    const at = (world: string, name: string, x: number, nick?: string) => ({ uuid: crypto.randomUUID(), name, ...(nick ? { nick } : {}), world, x, y: 64.04, z: -3.26 });
    const presence: PresenceFixture = {
      playersAvailable: true, updatedAt: 1,
      players: [at("plotworld", "Zed", 10.123, "가나"), at("privateworld", "Amy", -5.55), at("hiddenworld", "Hid", 1), at("otherworld", "Out", 2), at("plotworld", "Bob", 0)],
    };
    const token = "k".repeat(32);
    const h = harness(f.root, { allowed: ["privateworld"], shares: { [token]: "hiddenworld" }, presence });
    const response = await h.get("players", "/api/map-tiles/players");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    const body = await response.json() as { available: boolean; players: { name: string; label: string; world: string; x: number; y: number; z: number }[] };
    assert.equal(body.available, true);
    assert.deepEqual(body.players, [
      { name: "Zed", label: "가나", world: "plotworld", x: 10.1, y: 64, z: -3.3 },
      { name: "Amy", label: "Amy", world: "privateworld", x: -5.5, y: 64, z: -3.3 },
      { name: "Bob", label: "Bob", world: "plotworld", x: 0, y: 64, z: -3.3 },
    ].sort((a, b) => a.label.localeCompare(b.label, "ko") || a.name.localeCompare(b.name)), "a public world, a readable private world; not the linked or an unreadable one");
    assert.ok(!JSON.stringify(body).includes("uuid"), "no account ids");
    assert.deepEqual(h.calls.authorizations, [], "one lookup of every readable world, not one per world");
    assert.equal(h.calls.lists, 1);
    const linked = await (await h.get("players", "/api/map-tiles/players", {}, { "x-map-share": token })).json() as { players: { world: string }[] };
    assert.ok(!linked.players.some(player => player.world === "hiddenworld"), "a share link opens the world's map, not who is in it");
    assert.equal(h.calls.lists, 1, "the session's answer is cached (share links play no part in it)");
    await h.get("players", "/api/map-tiles/players", {}, { cookie: "session=a" });
    await h.get("players", "/api/map-tiles/players", {}, { cookie: "session=a" });
    assert.equal(h.calls.lists, 2, "per session");
    await h.get("players", "/api/map-tiles/players", {}, { cookie: "session=; session=a" });
    assert.equal(h.calls.lists, 3, "never cached for a request with two session cookies (as tileWorldAccess)");

    presence.playersAvailable = false; presence.players = [];
    assert.deepEqual(await (await h.get("players", "/api/map-tiles/players")).json(), { available: false, players: [] });
    assert.equal((await harness(f.root, { enabled: false, presence }).get("players", "/api/map-tiles/players")).status, 404);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
