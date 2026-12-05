import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mapAdmissionMock } from "./native-map-api-mocks.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";
import * as serviceStatus from "../../src/lib/native-map/service-status.ts";
import { signSession, verifySessionFull } from "../../src/lib/session.ts";
import { sameMinecraftUuid } from "../../src/lib/minecraftUuid.ts";
import * as mapShare from "../../src/lib/map-tiles/share.ts";

process.env.SESSION_SECRET = "native-map-tests-synthetic-key-at-least-32-characters";
const sources = {
  catalog: "../../src/lib/native-map/catalog.ts",
  auth: "../../src/lib/server-auth.ts",
  tile: "../../src/app/api/map/tiles/[world]/[x]/[z]/route.ts",
  terrain: "../../src/app/api/map/terrain/[world]/[x]/[z]/route.ts",
  worlds: "../../src/app/api/map/worlds/route.ts",
};
const compiled = Object.fromEntries(Object.entries(sources).map(([key, file]) => [key, ts.transpileModule(
  readFileSync(new URL(file, import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } },
).outputText]));

type World = { id?: string; mv_world: string; name: string; owner_id: string; status: string; explore_shared: boolean; explore_suspended: boolean; trusted_players: string | null; flags: string | null };
const row = (name: string, overrides: Partial<World> = {}): World => ({ mv_world: name, name, owner_id: "other", status: "active", explore_shared: false, explore_suspended: false, trusted_players: null, flags: null, ...overrides });
const UUID = "01234567-89ab-cdef-0123-456789abcdef";
type Catalog = {
  listNativeMapPrebuildSources(): Promise<{ name: string; directory: string }[]>;
  getAuthorizedMapWorld(name: string): Promise<{ name: string } | null>;
  getSharedMapWorld(token: string): Promise<{ name: string; title: string; center: { x: number; y: number; z: number } } | null>;
  listNativeMapWorlds(): Promise<{ name: string; center: { x: number; y: number; z: number } }[]>;
  resolveNativeRegion(name: string, x: number, z: number): Promise<string | null>;
  parseRegionCoordinate(value: string): number | null;
};
type Route = { GET(request?: Request, context?: { params: Promise<{ world: string; x: string; z: string }> }): Promise<Response> };

async function harness(t: { after(fn: () => Promise<void>): void }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bc-native-map-"));
  t.after(async () => {
    const relative = path.relative(os.tmpdir(), root);
    assert.ok(relative.startsWith("bc-native-map-") && !relative.includes(path.sep));
    await fs.rm(root, { recursive: true, force: true });
  });
  const profile = { id: "viewer-id", creator_name: "viewer", minecraft_uuid: UUID, token_version: 2 };
  const state = {
    token: undefined as string | undefined, rows: [] as World[], shares: {} as Record<string, { world: string; owner: string }>, shareLookups: 0, fsReads: 0, renders: 0, tileState: "ready",
    terrainReads: 0, terrainState: "ready", terrainError: false,
    presence: { players: [] as { uuid: string; name: string; world: string; x: number; y: number; z: number }[], playersAvailable: false, updatedAt: null as number | null },
    environment: { worlds: [] as { name: string; time: number; storm: boolean; thunder: boolean }[], environmentAvailable: false, updatedAt: null as number | null },
  };
  const prisma = {
    profile: { findUnique: async () => profile },
    minecraftWorld: { findMany: async ({ where }: { where: { mv_world?: string | { not: null }; status: string } }) => state.rows.filter((world) => world.status === where.status && (typeof where.mv_world !== "string" || world.mv_world === where.mv_world)) },
    // WorldMapShare: token -> the world and the owner who made the link; the world as the relation gives it (any status).
    worldMapShare: {
      findUnique: async ({ where }: { where: { token: string } }) => {
        state.shareLookups++;
        const share = state.shares[where.token], world = state.rows.find(entry => entry.id === share?.world);
        return share && world ? { world_id: share.world, owner_id: share.owner, world: { mv_world: world.mv_world } } : null;
      },
    },
  };
  let auth: Record<string, unknown> = {}, catalog: Record<string, unknown> = {};
  function load(key: keyof typeof sources) {
    const exports: Record<string, unknown> = {};
    runInNewContext(compiled[key], {
      exports, Buffer, Response, Date,
      require(specifier: string) {
        if (specifier === "node:fs/promises") return { ...fs, realpath: async (file: string) => { state.fsReads++; return fs.realpath(file); } };
        if (specifier === "node:path") return path;
        if (specifier === "@/lib/prisma" || specifier === "./prisma") return { prisma };
        if (specifier === "next/headers") return { cookies: async () => ({ get: () => state.token ? { value: state.token } : undefined }) };
        if (specifier === "./session") return { verifySessionFull };
        if (specifier === "./roles" || specifier === "./authResult") return {};
        if (specifier === "@/lib/server-auth") return auth;
        if (specifier === "@/lib/minecraftUuid") return { sameMinecraftUuid };
        if (specifier === "@/lib/map-tiles/share") return mapShare;
        if (specifier === "@/lib/mcServerDir") return { MC_SERVER_DIR: root };
        if (specifier === "@/lib/native-map/catalog") return catalog;
        if (specifier === "@/lib/native-map/request-admission") return mapAdmissionMock();
        if (specifier === "@/lib/native-map/request-abort") return requestAbort;
        if (specifier === "@/lib/native-map/service-status") return serviceStatus;
        if (specifier === "@/lib/native-map/region-response") return { regionMapResponse: async (_request: Request, bytes: Uint8Array, headers: HeadersInit) => new Response(bytes, { headers }) };
        if (specifier === "@/lib/native-map/tile-store") return { getNativeTileStore: () => ({ get: async () => { state.renders++; return { status: state.tileState, png: Buffer.from([137, 80, 78, 71]), modifiedAt: 123, groundY: 65 }; } }) };
        if (specifier === "@/lib/native-map/terrain-store") return { getNativeTerrainStore: () => ({ get: async () => { state.terrainReads++; if (state.terrainError) throw new Error(`Internal path ${root}`); return { status: state.terrainState, bytes: Buffer.from("BCT1"), modifiedAt: 123, groundY: 65 }; } }) };
        if (specifier === "@/lib/presence") return { getMapPresence: () => state.presence, getMapEnvironment: () => state.environment };
        throw new Error(`Unexpected dependency: ${specifier}`);
      },
    });
    return exports;
  }
  auth = load("auth");
  catalog = load("catalog");
  async function region(world: string, modern = true, x = 0, z = 0) {
    const directory = modern ? path.join(root, "world", "dimensions", "minecraft", world, "region") : path.join(root, world, "region");
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, `r.${x}.${z}.mca`);
    await fs.writeFile(file, Buffer.alloc(8192));
    return file;
  }
  return { root, profile, state, region, catalog: catalog as unknown as Catalog, tile: load("tile") as unknown as Route, terrain: load("terrain") as unknown as Route, worlds: load("worlds") as unknown as Route };
}

test("catalog lists only saved explicit plots and active public, owned or exact-UUID invited worlds", async (t) => {
  const h = await harness(t);
  h.state.token = signSession("viewer", 2);
  h.state.rows = [
    row("w_public", { explore_shared: true }),
    row("w_owned", { owner_id: h.profile.id, flags: '{"borderCenterX":123,"borderCenterZ":-456}' }),
    row("w_invited", { trusted_players: JSON.stringify([{ uuid: UUID.replace(/-/g, "").toUpperCase() }]) }),
    row("w_name_only", { trusted_players: '[{"name":"viewer"}]' }),
    row("w_private"), row("w_suspended", { explore_shared: true, explore_suspended: true }),
    row("w_inactive", { owner_id: h.profile.id, status: "archived" }), row("w_empty", { explore_shared: true }),
  ];
  for (const world of h.state.rows.filter((world) => world.mv_world !== "w_empty")) await h.region(world.mv_world);
  await h.region("plotworld");
  await h.region("arbitrary_folder");
  const worlds = await h.catalog.listNativeMapWorlds();
  assert.deepEqual(Array.from(worlds, (world) => world.name).sort(), ["plotworld", "w_invited", "w_owned", "w_public"]);
  assert.deepEqual({ ...worlds.find((world) => world.name === "w_owned")!.center }, { x: 123, y: 64, z: -456 });
  assert.equal(await h.catalog.getAuthorizedMapWorld("arbitrary_folder"), null);
});

test("a folder named by two active worlds opens to nobody: a grant on one must not open the other", async (t) => {
  const h = await harness(t);
  h.state.token = signSession("viewer", 2);
  h.state.rows = [row("w_shared"), row("w_shared", { name: "mine too", owner_id: h.profile.id }), row("w_mine", { owner_id: h.profile.id })];
  await h.region("w_shared"); await h.region("w_mine");
  assert.equal(await h.catalog.getAuthorizedMapWorld("w_shared"), null);
  assert.deepEqual(Array.from(await h.catalog.listNativeMapWorlds(), world => world.name), ["w_mine"]);
  h.state.rows = h.state.rows.slice(1);
  assert.equal((await h.catalog.getAuthorizedMapWorld("w_shared"))?.name, "w_shared", "once one world names it, its owner reads it again");
});

test("internal prebuild inventory includes active private worlds without a session but grants no viewer access", async t => {
  const h = await harness(t);
  h.state.rows = [row("w_private"), row("w_archived", { status: "archived" }), row("../outside"), row("w_empty")];
  await h.region("plotworld"); await h.region("w_private"); await h.region("w_archived"); await h.region("deleted-world-files");
  const sources = await h.catalog.listNativeMapPrebuildSources();
  assert.deepEqual(Array.from(sources, source => source.name).sort(), ["plotworld", "w_private"]);
  assert.equal(await h.catalog.getAuthorizedMapWorld("w_private"), null);
  assert.deepEqual(Array.from(await h.catalog.listNativeMapWorlds(), world => world.name), ["plotworld"]);
  h.state.rows = [];
  assert.deepEqual(Array.from(await h.catalog.listNativeMapPrebuildSources(), source => source.name), ["plotworld"]);
});

test("revoked sessions and removed sharing cannot reuse renderer cache or access private files", async (t) => {
  const h = await harness(t);
  h.state.token = signSession("viewer", 2);
  h.state.rows = [row("w_owned", { owner_id: h.profile.id }), row("w_public", { explore_shared: true })];
  await h.region("w_owned"); await h.region("w_public");
  const request = (world: string) => h.tile.GET(new Request("https://example.invalid/api/map/tiles"), { params: Promise.resolve({ world, x: "0", z: "0" }) });
  assert.equal((await request("w_owned")).status, 200);
  h.profile.token_version++;
  h.state.fsReads = 0;
  assert.equal((await request("w_owned")).status, 404);
  assert.equal(h.state.fsReads, 0);
  assert.equal(h.state.renders, 1);
  assert.equal((await request("w_public")).status, 200);
  h.state.rows[1].explore_shared = false;
  h.state.fsReads = 0;
  const denied = await request("w_public");
  assert.equal(denied.status, 404);
  assert.equal(h.state.fsReads, 0);
  assert.equal(h.state.renders, 2);
  assert.match(denied.headers.get("cache-control") || "", /private.*no-store/);
});

test("archived and deleted worlds disappear even when source files and rendered tiles remain", async (t) => {
  const h = await harness(t);
  h.state.token = signSession("viewer", 2);
  const world = row("w_lifecycle", { owner_id: h.profile.id, explore_shared: true });
  h.state.rows = [world];
  const source = await h.region(world.mv_world);
  const request = () => h.tile.GET(new Request("https://example.invalid/api/map/tiles"), {
    params: Promise.resolve({ world: world.mv_world, x: "0", z: "0" }),
  });
  assert.equal((await request()).status, 200);
  assert.equal((await h.catalog.listNativeMapWorlds()).length, 1);
  for (const state of ["archived", "deleted"] as const) {
    if (state === "archived") world.status = "archived";
    else h.state.rows = [];
    assert.equal((await h.catalog.listNativeMapWorlds()).length, 0);
    h.state.fsReads = 0;
    assert.equal(await h.catalog.getAuthorizedMapWorld(world.mv_world), null);
    assert.equal((await request()).status, 404);
    assert.equal(h.state.fsReads, 0, "Authorization must reject the old cached world before filesystem lookup");
    assert.equal(h.state.renders, 1, "An already rendered tile cannot bypass the current world lifecycle");
    assert.equal((await fs.stat(source)).isFile(), true, "The test deliberately retains old source data");
  }
});

test("region resolution supports both layouts, rejects traversal, and never substitutes a missing tile", async (t) => {
  const h = await harness(t);
  const modern = await h.region("plotworld", true, -2, 3);
  const legacy = await h.region("plot_300", false, 4, -5);
  assert.equal(await h.catalog.resolveNativeRegion("plotworld", -2, 3), await fs.realpath(modern));
  assert.equal(await h.catalog.resolveNativeRegion("plot_300", 4, -5), await fs.realpath(legacy));
  assert.equal(await h.catalog.resolveNativeRegion("plotworld", 999, 0), null);
  for (const world of ["../plotworld", "plotworld/region", "plotworld\\region", "__proto__", "constructor"]) {
    assert.equal(await h.catalog.resolveNativeRegion(world, 0, 0), null);
  }
  for (const value of ["60001", "-60001", "1e2", "1.0", "+1", "01", "", "NaN", "../0"]) assert.equal(h.catalog.parseRegionCoordinate(value), null);
  assert.equal(h.catalog.parseRegionCoordinate("-60000"), -60000);
  assert.equal(h.catalog.parseRegionCoordinate("60000"), 60000);
  const invalid = await h.tile.GET(new Request("https://example.invalid"), { params: Promise.resolve({ world: "plotworld", x: "1.0", z: "0" }) });
  assert.equal(invalid.status, 400);
  assert.match(invalid.headers.get("cache-control") || "", /no-store/);
});

test("overview API returns worker queue states and terrain height without exposing internal paths", async (t) => {
  const h = await harness(t);
  await h.region("plotworld");
  const request = () => h.tile.GET(new Request("https://example.invalid/api/map/tiles"), { params: Promise.resolve({ world: "plotworld", x: "0", z: "0" }) });
  const ready = await request();
  assert.equal(ready.status, 200); assert.equal(ready.headers.get("X-Map-Ground-Y"), "65");
  for (const [state, status, retry] of [["queued", 202, "1"], ["busy", 503, "5"], ["error", 503, "5"], ["missing", 404, null]] as const) {
    h.state.tileState = state;
    const response = await request();
    assert.equal(response.status, status); assert.equal(response.headers.get("Retry-After"), retry);
    assert.deepEqual(await response.json(), { state });
    assert.match(response.headers.get("Cache-Control") || "", /private.*no-store/);
  }
});

test("3D terrain rechecks sessions and sharing before reading cached height data", async (t) => {
  const h = await harness(t);
  h.state.token = signSession("viewer", 2);
  h.state.rows = [row("w_owned", { owner_id: h.profile.id }), row("w_public", { explore_shared: true })];
  await h.region("w_owned"); await h.region("w_public");
  const request = (world: string) => h.terrain.GET(new Request("https://example.invalid/api/map/terrain"), { params: Promise.resolve({ world, x: "0", z: "0" }) });
  assert.equal((await request("w_owned")).status, 200);
  h.profile.token_version++;
  h.state.fsReads = 0;
  assert.equal((await request("w_owned")).status, 404);
  assert.equal(h.state.fsReads, 0);
  assert.equal(h.state.terrainReads, 1);
  assert.equal((await request("w_public")).status, 200);
  h.state.rows[1].explore_shared = false;
  h.state.fsReads = 0;
  const denied = await request("w_public");
  assert.equal(denied.status, 404);
  assert.equal(h.state.fsReads, 0);
  assert.equal(h.state.terrainReads, 2);
  assert.match(denied.headers.get("Cache-Control") || "", /private.*no-store/);
  assert.equal(denied.headers.get("Vary"), "Cookie");
});

test("saved overview routes work without a game-server loaded-chunk feed", async (t) => {
  const h = await harness(t);
  await h.region("plotworld");
  for (const route of [h.tile, h.terrain]) {
    const response = await route.GET(new Request("https://example.invalid"), { params: Promise.resolve({ world: "plotworld", x: "0", z: "0" }) });
    assert.equal(response.status, 200);
  }
  assert.equal(h.state.renders, 1); assert.equal(h.state.terrainReads, 1);
});

test("3D terrain API handles signed region coordinates, queue states and private error responses", async (t) => {
  const h = await harness(t);
  await h.region("plotworld", true, -2, 3);
  const request = (x = "-2", z = "3") => h.terrain.GET(new Request("https://example.invalid/api/map/terrain"), { params: Promise.resolve({ world: "plotworld", x, z }) });
  const ready = await request();
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get("Content-Type"), "application/vnd.blockcanvas.terrain");
  assert.equal(ready.headers.get("X-Map-Ground-Y"), "65");
  assert.equal(ready.headers.get("X-Map-Updated-At"), "123");
  assert.equal(await ready.text(), "BCT1");
  const responses = [ready, await request("1.5"), await request("-60001"), await request("999")];
  assert.deepEqual(responses.map((response) => response.status), [200, 400, 400, 404]);
  assert.equal(h.state.terrainReads, 1);
  for (const [state, status, retry] of [["queued", 202, "1"], ["busy", 503, "5"], ["error", 503, "5"], ["missing", 404, null]] as const) {
    h.state.terrainState = state;
    const response = await request();
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Retry-After"), retry);
    assert.deepEqual(await response.json(), { state });
    responses.push(response);
  }
  h.state.terrainError = true;
  const failed = await request();
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("Retry-After"), "5");
  assert.equal((await failed.text()).includes(h.root), false);
  responses.push(failed);
  for (const response of responses) {
    assert.match(response.headers.get("Cache-Control") || "", /private.*no-store/);
    assert.equal(response.headers.get("Vary"), "Cookie");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
});

test("world aliases cannot escape the server root or expose another private world inside it", async (t) => {
  const h = await harness(t);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "bc-native-map-outside-"));
  t.after(async () => {
    assert.ok(path.relative(os.tmpdir(), outside).startsWith("bc-native-map-outside-"));
    await fs.rm(outside, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(outside, "region"));
  await fs.writeFile(path.join(outside, "region", "r.0.0.mca"), Buffer.alloc(8192));
  await fs.symlink(outside, path.join(h.root, "plotworld"), "junction");
  await h.region("w_private", false);
  await fs.symlink(path.join(h.root, "w_private"), path.join(h.root, "plot_300"), "junction");
  assert.equal(await h.catalog.resolveNativeRegion("plotworld", 0, 0), null);
  assert.equal(await h.catalog.resolveNativeRegion("plot_300", 0, 0), null);
  assert.deepEqual(Array.from(await h.catalog.listNativeMapWorlds()), []);
});

test("world and successful tile responses are always private and non-cacheable", async (t) => {
  const h = await harness(t);
  await h.region("plotworld");
  const listing = await h.worlds.GET(new Request("https://example.invalid/api/map/worlds"));
  assert.equal(listing.status, 200);
  const body = await listing.json();
  assert.equal(body.playersAvailable, false);
  assert.deepEqual(body.players, []);
  assert.deepEqual(body.worlds.map((world: { name: string }) => world.name), ["plotworld"]);
  const tile = await h.tile.GET(new Request("https://example.invalid"), { params: Promise.resolve({ world: "plotworld", x: "0", z: "0" }) });
  assert.equal(tile.status, 200);
  assert.equal(tile.headers.get("content-type"), "image/png");
  for (const response of [listing, tile]) {
    assert.match(response.headers.get("cache-control") || "", /private.*no-store/);
    assert.equal(response.headers.get("vary"), "Cookie");
  }
});

test("player coordinates are filtered by the exact authorized catalog, including revoked sessions", async (t) => {
  const h = await harness(t);
  await h.region("plotworld"); await h.region("w_private");
  h.state.rows = [row("w_private", { owner_id: h.profile.id })];
  h.state.presence = {
    playersAvailable: true, updatedAt: Date.now(),
    players: ["plotworld", "w_private", "unpublished"].map((world) => ({ uuid: world, name: world, world, x: 1, y: 64, z: 2 })),
  };
  h.state.token = signSession("viewer", 2);
  const owned = await (await h.worlds.GET(new Request("https://example.invalid/api/map/worlds"))).json();
  assert.deepEqual(owned.players.map((player: { world: string }) => player.world), ["plotworld", "w_private"]);
  h.profile.token_version++;
  const revoked = await (await h.worlds.GET(new Request("https://example.invalid/api/map/worlds"))).json();
  assert.equal(revoked.playersAvailable, true);
  assert.deepEqual(revoked.players.map((player: { world: string }) => player.world), ["plotworld"]);
});

test("world environment is merged only into authorized worlds and removed after access revocation", async (t) => {
  const h = await harness(t);
  await h.region("plotworld"); await h.region("plot_300"); await h.region("w_private");
  h.state.rows = [row("w_private", { owner_id: h.profile.id })];
  h.state.environment = {
    environmentAvailable: true, updatedAt: Date.now(),
    worlds: ["plotworld", "w_private", "unpublished"].map((name) => ({ name, time: 18000, storm: true, thunder: false })),
  };
  h.state.token = signSession("viewer", 2);
  const owned = await (await h.worlds.GET(new Request("https://example.invalid/api/map/worlds"))).json();
  assert.equal(owned.worlds.find((world: { name: string }) => world.name === "w_private").time, 18000);
  assert.equal(owned.worlds.some((world: { name: string }) => world.name === "unpublished"), false);
  assert.equal("time" in owned.worlds.find((world: { name: string }) => world.name === "plot_300"), false);
  h.profile.token_version++;
  const revoked = await (await h.worlds.GET(new Request("https://example.invalid/api/map/worlds"))).json();
  assert.equal(revoked.worlds.some((world: { name: string }) => world.name === "w_private"), false);
  assert.equal(revoked.worlds.find((world: { name: string }) => world.name === "plotworld").storm, true);
  h.state.environment = { environmentAvailable: false, updatedAt: 1, worlds: [] };
  const stale = await (await h.worlds.GET(new Request("https://example.invalid/api/map/worlds"))).json();
  assert.equal(stale.worlds.some((world: Record<string, unknown>) => "time" in world || "storm" in world || "thunder" in world), false);
});

test("a map share link opens its own world, by the rules that keep a folder to one world", async (t) => {
  const h = await harness(t); // no session: someone who only has the link
  const token = "A".repeat(31) + "b", other = "Z".repeat(32);
  h.state.rows = [
    row("w_linked", { id: "world-1", name: "링크 월드", flags: '{"borderCenterX":10,"borderCenterZ":-20}' }),
    row("w_twice", { id: "world-2" }), row("w_twice", { id: "world-3" }),
    row("w_gone", { id: "world-4", status: "archived" }),
  ];
  h.state.shares = { [token]: { world: "world-1", owner: "other" }, [other]: { world: "world-2", owner: "other" } };
  const shared = await h.catalog.getSharedMapWorld(token);
  assert.deepEqual(shared && { name: shared.name, title: shared.title, center: { ...shared.center } }, { name: "w_linked", title: "링크 월드", center: { x: 10, y: 64, z: -20 } });
  assert.equal(await h.catalog.getAuthorizedMapWorld("w_linked"), null, "the link is no grant without it");
  assert.equal(await h.catalog.getSharedMapWorld(other), null, "a folder two active worlds name opens to nobody");

  // Given to someone else (the link was the old owner's), archived, suspended from sharing by staff, or a share
  // left on another world under the same folder: closed.
  h.state.rows[0].owner_id = "new owner";
  assert.equal(await h.catalog.getSharedMapWorld(token), null, "transferred");
  h.state.rows[0].owner_id = "other";
  h.state.shares = { [token]: { world: "world-4", owner: "other" } };
  assert.equal(await h.catalog.getSharedMapWorld(token), null, "archived");
  h.state.rows.push(row("w_gone", { id: "world-5" })); // a new active world in that folder
  assert.equal(await h.catalog.getSharedMapWorld(token), null, "the link was for the archived world, not this one");
  h.state.shares = { [token]: { world: "world-1", owner: "other" } };
  h.state.rows[0].explore_suspended = true;
  assert.equal(await h.catalog.getSharedMapWorld(token), null, "suspended");

  // Not a token: refused without a lookup.
  const lookups = h.state.shareLookups;
  for (const junk of ["", "short", token + "x", "A".repeat(31) + "/", "A".repeat(31) + "."]) assert.equal(await h.catalog.getSharedMapWorld(junk), null, junk);
  assert.equal(h.state.shareLookups, lookups);
});
