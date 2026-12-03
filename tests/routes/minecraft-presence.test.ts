import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../../src/app/api/minecraft/presence/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
type Player = { uuid: string; world?: string | null };
const player = { uuid: "11111111-2222-3333-4444-555555555555", name: "Builder", world: "w_home" };

function harness(options: { signed?: boolean; record?: () => Promise<void> } = {}) {
  const activities: { serverId: string; players: Player[] }[] = [];
  const visits: Player[][] = [];
  const presence: unknown[][] = [];
  const errors: unknown[][] = [];
  let heartbeats = 0;
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/minecraft": { verifyInboundSignature: () => options.signed !== false },
    "@/lib/presence": { setPresence: (...args: unknown[]) => presence.push(args) },
    "@/lib/mcServers": { isKnownMcServerId: (id: unknown) => id === "main" || id === "project" },
    "@/lib/serverUptime": { recordHeartbeat: async () => { heartbeats++; } },
    "@/lib/minecraftNick": { syncMinecraftIdentitiesFromPresence: async () => {} },
    "@/lib/questActivity": { recordWorldVisits: async (players: Player[]) => { visits.push(structuredClone(players)); } },
    "@/lib/worldActivity": {
      recordWorldActivity: async (serverId: string, players: Player[]) => {
        activities.push({ serverId, players: structuredClone(players) });
        await options.record?.();
      },
    },
  };
  const exported: { POST?: (request: Request) => Promise<Response> } = {};
  runInNewContext(compiled, {
    exports: exported,
    require: (id: string) => {
      assert.ok(id in dependencies, `Unexpected dependency: ${id}`);
      return dependencies[id];
    },
    console: { error: (...args: unknown[]) => errors.push(args) },
  });
  return {
    post: (body: unknown) => exported.POST!(new Request("http://localhost/api/minecraft/presence", {
      method: "POST", body: JSON.stringify(body),
    })),
    activities, visits, presence, errors,
    heartbeats: () => heartbeats,
  };
}

test("서명 검증 실패 시 월드 사용일이나 접속 정보를 기록하지 않는다", async () => {
  const h = harness({ signed: false });
  assert.equal((await h.post({ players: [player] })).status, 401);
  assert.equal(h.activities.length, 0);
  assert.equal(h.presence.length, 0);
  assert.equal(h.visits.length, 0);
});

test("메인 서버와 server_id 없는 기존 플러그인의 월드 위치를 수명 갱신에 연결한다", async () => {
  for (const serverId of ["main", undefined]) {
    const h = harness();
    assert.equal((await h.post({ server_id: serverId, players: [player] })).status, 200);
    assert.deepEqual(h.activities, [{ serverId: "main", players: [{ uuid: player.uuid, world: player.world }] }]);
    assert.deepEqual(h.visits, [[{ uuid: player.uuid, world: player.world }]]);
    assert.equal(h.heartbeats(), 1);
  }
});

test("프로젝트 서버의 동명 월드는 메인 월드 사용일에 반영하지 않는다", async () => {
  const h = harness();
  assert.equal((await h.post({ server_id: "project", players: [player] })).status, 200);
  assert.equal(h.presence.length, 1);
  assert.equal(h.activities.length, 0);
  assert.equal(h.visits.length, 0);
});

test("월드 정보 없는 구버전 플레이어와 잘못된 항목은 사용 기록에서 제외한다", async () => {
  const h = harness();
  const response = await h.post({ players: [
    { uuid: player.uuid, name: player.name },
    { ...player, world: 42 },
    { uuid: 42, name: player.name, world: player.world },
    { ...player, name: null },
    null,
    player,
  ] });
  assert.equal(response.status, 200);
  assert.deepEqual(h.activities[0].players, [{ uuid: player.uuid, world: player.world }]);
});

test("하트비트의 기존 500명 상한을 월드 사용일 처리에도 적용한다", async () => {
  const h = harness();
  await h.post({ players: Array.from({ length: 501 }, () => player) });
  assert.equal(h.activities[0].players.length, 500);
  assert.equal(h.visits[0].length, 500);
});

test("사용일 저장이 실패해도 접속 정보를 유지하고 다음 하트비트에서 재시도한다", async () => {
  let attempts = 0;
  const h = harness({ record: async () => { if (++attempts === 1) throw new Error("temporary DB failure"); } });
  for (let i = 0; i < 2; i++) assert.equal((await h.post({ players: [player] })).status, 200);
  assert.equal(attempts, 2);
  assert.equal(h.presence.length, 2);
  assert.equal(h.visits.length, 2);
  assert.equal(h.errors.length, 1);
});

test("응답을 반환하기 전에 월드 사용일 저장 완료를 기다린다", async () => {
  let release!: () => void;
  let started!: () => void;
  const inRecord = new Promise<void>((resolve) => { started = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const h = harness({ record: async () => { started(); await pending; } });
  let replied = false;
  const response = h.post({ players: [player] }).then((value) => { replied = true; return value; });
  await inRecord;
  assert.equal(replied, false);
  release();
  assert.equal((await response).status, 200);
});
