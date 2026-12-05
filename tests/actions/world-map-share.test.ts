import test from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as shareModule from "../../src/lib/map-tiles/share.ts";

const compiled = ts.transpileModule(readFileSync(new URL("../../src/app/actions/worldMapShare.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

type State = { success: true; token: string | null } | { success: false; error: string };
type Actions = {
  getWorldMapShare(worldId: string): Promise<State>;
  shareWorldMap(worldId: string, renew?: boolean): Promise<State>;
  unshareWorldMap(worldId: string): Promise<State>;
};
type World = { id: string; owner_id: string; name: string; status: string; mv_world: string | null; explore_suspended: boolean };
type Share = { world_id: string; owner_id: string; token: string; created_at?: Date };

function harness() {
  const state = {
    profile: { id: "owner", creator_name: "owner_name" } as { id: string; creator_name: string } | null,
    worlds: [{ id: "world-1", owner_id: "owner", name: "내 월드", status: "active", mv_world: "w_one", explore_suspended: false }] as World[],
    shares: [] as Share[], logs: [] as string[], tilesOn: true, fail: false,
  };
  const prisma = {
    minecraftWorld: { findUnique: async ({ where }: { where: { id: string } }) => state.worlds.find(world => world.id === where.id) ?? null },
    worldMapShare: {
      findUnique: async ({ where }: { where: { world_id: string } }) => {
        if (state.fail) throw new Error("SQLITE_ERROR: no such table: WorldMapShare");
        return state.shares.find(share => share.world_id === where.world_id) ?? null;
      },
      upsert: async ({ where, create, update }: { where: { world_id: string }; create: Share; update: Partial<Share> }) => {
        const existing = state.shares.find(share => share.world_id === where.world_id);
        if (existing) Object.assign(existing, update); else state.shares.push({ ...create });
      },
      deleteMany: async ({ where }: { where: { world_id: string } }) => {
        const before = state.shares.length;
        state.shares = state.shares.filter(share => share.world_id !== where.world_id);
        return { count: before - state.shares.length };
      },
    },
  };
  const exports = {} as Actions;
  runInNewContext(compiled, {
    exports, Date, console: { error() {}, warn() {} },
    require: (id: string) => {
      if (id === "node:crypto") return crypto;
      if (id === "@/lib/prisma") return { prisma };
      if (id === "@/lib/server-auth") return { sessionProfile: async () => state.profile };
      if (id === "@/lib/worldManage") return { logWorld: async (_who: string, action: string, details: string) => { state.logs.push(`${action} ${details}`); } };
      if (id === "@/lib/map-tiles/server") return { mapTilesEnabled: () => state.tilesOn };
      if (id === "@/lib/map-tiles/share") return shareModule;
      throw new Error(`Unexpected dependency: ${id}`);
    },
  });
  return { state, actions: exports };
}
const tokenOf = (result: State) => (result.success ? result.token : assert.fail(result.error));

test("the owner turns link sharing on, gets the same link again, makes a new one, and turns it off", async () => {
  const { state, actions } = harness();
  assert.equal(tokenOf(await actions.getWorldMapShare("world-1")), null);
  const first = tokenOf(await actions.shareWorldMap("world-1"));
  assert.ok(shareModule.isMapShareToken(first), "32 base64url characters");
  assert.deepEqual(state.shares.map(share => [share.world_id, share.owner_id]), [["world-1", "owner"]]);
  assert.equal(tokenOf(await actions.shareWorldMap("world-1")), first, "on already: the same link");
  assert.equal(tokenOf(await actions.getWorldMapShare("world-1")), first);
  const renewed = tokenOf(await actions.shareWorldMap("world-1", true));
  assert.ok(shareModule.isMapShareToken(renewed));
  assert.notEqual(renewed, first, "a new link: the old one stops opening");
  assert.equal(state.shares.length, 1);
  assert.equal(tokenOf(await actions.unshareWorldMap("world-1")), null);
  assert.equal(state.shares.length, 0);
  assert.equal(tokenOf(await actions.unshareWorldMap("world-1")), null, "off already: nothing to do");
  assert.deepEqual(state.logs, ["WORLD_MAP_SHARE 지도 링크 공유 켬: 내 월드", "WORLD_MAP_SHARE 지도 링크 새로 만듦: 내 월드", "WORLD_MAP_SHARE 지도 링크 공유 끔: 내 월드"]);
});

test("only the owner: someone else, or nobody signed in, sees no link and changes nothing", async () => {
  const { state, actions } = harness();
  const token = tokenOf(await actions.shareWorldMap("world-1"));
  state.profile = { id: "someone", creator_name: "someone" };
  for (const result of [await actions.getWorldMapShare("world-1"), await actions.shareWorldMap("world-1", true), await actions.unshareWorldMap("world-1")]) {
    assert.deepEqual({ ...result }, { success: false, error: "월드를 찾을 수 없습니다." });
  }
  state.profile = null;
  assert.equal((await actions.shareWorldMap("world-1", true)).success, false);
  assert.deepEqual(state.shares.map(share => share.token), [token]);
  state.profile = { id: "owner", creator_name: "owner_name" };
  assert.equal((await actions.getWorldMapShare("missing")).success, false);
});

test("no link for a world that is not active, has no folder yet, or that staff suspended from sharing; nor while the web map is off", async () => {
  const { state, actions } = harness();
  const world = state.worlds[0];
  const refused = async (message: RegExp) => {
    const result = await actions.shareWorldMap("world-1");
    assert.equal(result.success, false);
    assert.match(result.success ? "" : result.error, message);
  };
  world.status = "archived"; await refused(/활성 월드/);
  world.status = "active"; world.mv_world = null; await refused(/활성 월드/);
  world.mv_world = "w_one"; world.explore_suspended = true; await refused(/정지/);
  world.explore_suspended = false; state.tilesOn = false; await refused(/웹 지도/);
  assert.equal(state.shares.length, 0);
  state.tilesOn = true;
  assert.equal((await actions.shareWorldMap("world-1")).success, true);
});

test("a link the world's previous owner made is not the new owner's: it shows as off, and sharing replaces it", async () => {
  const { state, actions } = harness();
  state.shares = [{ world_id: "world-1", owner_id: "previous", token: "p".repeat(32) }];
  assert.equal(tokenOf(await actions.getWorldMapShare("world-1")), null);
  const token = tokenOf(await actions.shareWorldMap("world-1"));
  assert.notEqual(token, "p".repeat(32));
  assert.deepEqual(state.shares.map(share => [share.owner_id, share.token]), [["owner", token]]);
});

test("a failure is reported plainly, without the database's own message", async () => {
  const { state, actions } = harness();
  state.fail = true;
  const result = await actions.shareWorldMap("world-1");
  assert.equal(result.success, false);
  assert.equal(result.success ? "" : result.error, "링크 공유를 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
});
