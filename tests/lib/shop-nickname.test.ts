import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { validateNickname } from "../../src/lib/nicknameFilter.ts";
import { normalizeMinecraftUuid, sameMinecraftUuid } from "../../src/lib/minecraftUuid.ts";

const compiledSources = new Map<string, string>();
function compile(path: string): string {
  let compiled = compiledSources.get(path);
  if (compiled === undefined) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    compiledSources.set(path, compiled);
  }
  return compiled;
}

function load<T>(compiled: string, require: (id: string) => unknown): T {
  const exported = {} as T;
  runInNewContext(compiled, { exports: exported, require });
  return exported;
}

// 닉네임 중복 검사는 실제 코드로 돌린다 — DB(prisma)와 접속 목록(presence)만 가짜로 둔다.
const realModules: Record<string, string> = {
  "@/lib/nicknameAvailability": "../../src/lib/nicknameAvailability.ts",
};

const profile = { id: "profile-1", creator_name: "builder", minecraft_uuid: "11111111-2222-3333-4444-555555555555" };
const username = "Builder_Name1234";
const rivalProfile = { id: "profile-2", creator_name: "rival", minecraft_uuid: "66666666-7777-8888-9999-000000000000" };

type StoredProfile = { id: string; minecraft_uuid: string | null; minecraft_username: string | null; minecraft_nick: string | null };
type LivePlayer = { uuid: string; name: string; nick?: string };

function harness(options: {
  applyStatus?: number;
  chargeStatus?: number;
  beforeApply?: () => Promise<void>;
  profiles?: StoredProfile[];
  live?: Partial<Record<"main" | "project", LivePlayer[]>>;
} = {}) {
  const { applyStatus = 200, chargeStatus = 200, beforeApply, profiles = [], live = {} } = options;
  const calls: unknown[][] = [];
  const rows = profiles.map((stored) => ({ ...stored }));
  const presence = (players: LivePlayer[] | undefined) => players
    ? { online: true, count: players.length, players, updatedAt: Date.now() }
    : { online: false, count: 0, players: [], updatedAt: null };
  const dependencies: Record<string, object> = {
    "@/lib/prisma": {
      prisma: {
        profile: {
          findMany: async () => rows.map((stored) => ({ ...stored })),
          update: async ({ where, data }: { where: { id: string }; data: { minecraft_nick: string | null } }) => {
            calls.push(["profile", data.minecraft_nick]);
            const row = rows.find((stored) => stored.id === where.id);
            if (row) row.minecraft_nick = data.minecraft_nick;
            else rows.push({ id: where.id, minecraft_uuid: null, minecraft_username: null, minecraft_nick: data.minecraft_nick });
            return { minecraft_uuid: profile.minecraft_uuid, minecraft_username: username };
          },
        },
        creatorLog: { create: async ({ data }: { data: { action: string } }) => { calls.push(["audit", data.action]); } },
      },
    },
    "@/lib/presence": { getAllPresence: () => ({ main: presence(live.main), project: presence(live.project) }) },
    "@/lib/minecraftIdentitySnapshots": {
      refreshMinecraftIdentitySnapshots: async ({ username, nickname }: { username: string; nickname: string | null }) => {
        calls.push(["identity", nickname ?? username]);
      },
    },
    "@/lib/minecraft": {
      chargeCoins: async (_uuid: string, price: number) => {
        calls.push(["charge", price]);
        return { success: chargeStatus === 200, status: chargeStatus, balance: 7000 };
      },
      setMinecraftNickname: async (_uuid: string, nick: string | null) => {
        calls.push(["apply", nick]);
        await beforeApply?.();
        return { success: applyStatus === 200, status: applyStatus };
      },
    },
    "@/lib/nicknameFilter": { validateNickname },
    "@/lib/minecraftUuid": { normalizeMinecraftUuid, sameMinecraftUuid },
    "@/lib/economyConfig": {
      getEconomyConfig: async () => ({ nickPrice: 10000, nickResetPrice: 3000 }),
      logCoinSpend: async ({ source, amount }: { source: string; amount: number }) => { calls.push(["spend", source, amount]); },
    },
    "@/lib/shopChargeGuard": {
      beginCharge: async ({ purpose }: { purpose: string }) => { calls.push(["intent", purpose]); return "intent-1"; },
      markCharged: async (id: string) => { calls.push(["charged", id]); },
      resolveIntent: async (id: string) => { calls.push(["resolve", id]); },
      refundIntent: async (id: string, { amount }: { amount: number }) => { calls.push(["refund", id, amount]); },
    },
  };
  const requireDependency = (id: string): unknown => {
    if (!(id in dependencies) && realModules[id]) dependencies[id] = load<object>(compile(realModules[id]), requireDependency);
    return dependencies[id] ?? {};
  };
  const exported = load<typeof import("../../src/lib/shopPurchase")>(compile("../../src/lib/shopPurchase.ts"), requireDependency);
  return {
    purchase: (nick: string | null) => exported.changeNicknameForProfile(profile, nick),
    purchaseAs: (buyer: typeof profile, nick: string | null) => exported.changeNicknameForProfile(buyer, nick),
    calls,
  };
}

test("초기화권은 3,000코인을 차감하고 닉네임 사본도 원래 계정명으로 되돌린다", async () => {
  const h = harness();
  const result = await h.purchase(null);
  assert.equal(result.success, true);
  assert.equal(result.nick, null);
  assert.deepEqual(h.calls, [
    ["intent", "shop_nickname_reset"], ["charge", 3000], ["charged", "intent-1"], ["apply", null],
    ["profile", null], ["identity", username], ["resolve", "intent-1"],
    ["audit", "SHOP_NICK_RESET"], ["spend", "shop_nickname_reset", 3000],
  ]);
});

test("이미 초기화됐거나 서버 적용에 실패하면 3,000코인을 환불하고 구매를 기록하지 않는다", async () => {
  for (const applyStatus of [409, 500]) {
    const h = harness({ applyStatus });
    assert.equal((await h.purchase(null)).success, false);
    assert.deepEqual(h.calls.slice(-2), [["apply", null], ["refund", "intent-1", 3000]]);
  }
});

test("코인이 부족하면 초기화를 적용하지 않는다", async () => {
  const h = harness({ chargeStatus: 402 });
  assert.equal((await h.purchase(null)).error, "코인이 부족합니다.");
  assert.deepEqual(h.calls, [["intent", "shop_nickname_reset"], ["charge", 3000], ["resolve", "intent-1"]]);
});

test("처리 중인 닉네임 초기화와 겹치는 변경 요청은 차감 전에 거부한다", async () => {
  const applied = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const h = harness({ beforeApply: () => { applied.resolve(); return release.promise; } });
  const resetting = h.purchase(null);
  await applied.promise;
  try {
    assert.equal((await h.purchase("건축왕")).error, "이전 닉네임 요청을 처리 중입니다.");
    assert.deepEqual(h.calls.filter(([event]) => event === "charge"), [["charge", 3000]]);
  } finally {
    release.resolve();
    await resetting;
  }
});

// CMI 의 /nick 검사(PreventRealNames·사용 중)를 건너뛰는 /api/cmi/nick 로 적용되므로 상점이 직접 막아야 한다.
test("다른 계정이 이미 쓰는 닉네임은 대소문자가 달라도 코인을 빼기 전에 거부한다", async () => {
  const setups = [
    // 웹에 남은 다른 계정의 닉 사본(앞뒤 공백이 섞인 옛 값 포함)
    { profiles: [{ ...rivalProfile, minecraft_username: "Rival", minecraft_nick: " Builder " }] },
    // 웹 연동은 안 했지만 지금 다른 서버에 접속 중인 플레이어의 CMI 닉
    { live: { project: [{ uuid: "77777777-8888-9999-aaaa-bbbbbbbbbbbb", name: "Rival", nick: "BUILDER" }] } },
  ];
  for (const setup of setups) {
    const h = harness(setup);
    const result = await h.purchase("builder");
    assert.equal(result.success, false);
    assert.equal(result.error, "이미 다른 계정이 사용 중인 닉네임이에요.");
    assert.deepEqual(h.calls, []);
  }
});

test("다른 유저의 마인크래프트 계정명과 같은 닉네임은 코인을 빼기 전에 거부한다", async () => {
  const setups = [
    // 웹 연동 계정의 계정명
    { profiles: [{ ...rivalProfile, minecraft_username: "Steve", minecraft_nick: "건축왕" }] },
    // 웹 연동은 안 했지만 지금 접속 중인 플레이어의 계정명
    { live: { main: [{ uuid: "77777777-8888-9999-aaaa-bbbbbbbbbbbb", name: "Steve" }] } },
  ];
  for (const setup of setups) {
    const h = harness(setup);
    const result = await h.purchase("STEVE");
    assert.equal(result.success, false);
    assert.equal(result.error, "다른 유저의 마인크래프트 계정명과 같은 닉네임은 사용할 수 없어요.");
    assert.deepEqual(h.calls, []);
  }
});

test("자기 마인크래프트 계정명은 대소문자만 바꿔 닉네임으로 살 수 있다", async () => {
  const setups = [
    { profiles: [{ ...profile, minecraft_username: "Steve", minecraft_nick: null }] },
    // 하트비트 UUID 가 대시 없이 와도 같은 사람이다.
    { live: { main: [{ uuid: "11111111222233334444555555555555", name: "Steve" }] } },
  ];
  for (const setup of setups) {
    const h = harness(setup);
    assert.equal((await h.purchase("steve")).success, true);
    assert.deepEqual(h.calls.filter(([event]) => event === "charge" || event === "apply"), [["charge", 10000], ["apply", "steve"]]);
  }
});

test("이름이 비슷하기만 한 닉네임·계정명은 막지 않는다", async () => {
  const h = harness({
    profiles: [{ ...rivalProfile, minecraft_username: "Steve2", minecraft_nick: "TheSteve" }],
    live: { main: [{ uuid: "77777777-8888-9999-aaaa-bbbbbbbbbbbb", name: "Steve1", nick: "Steve3" }] },
  });
  assert.equal((await h.purchase("Steve")).success, true);
  assert.deepEqual(h.calls.filter(([event]) => event === "charge"), [["charge", 10000]]);
});

test("닉네임을 산 뒤에는 다른 계정이 같은 닉네임을 살 수 없다", async () => {
  const h = harness();
  assert.equal((await h.purchase("Builder")).success, true);
  const result = await h.purchaseAs(rivalProfile, "builder");
  assert.equal(result.success, false);
  assert.equal(result.error, "이미 다른 계정이 사용 중인 닉네임이에요.");
  assert.deepEqual(h.calls.filter(([event]) => event === "charge"), [["charge", 10000]]);
});

test("두 계정이 같은 닉네임을 동시에 사면 나중 요청은 코인을 빼기 전에 거부한다", async () => {
  const applied = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let holding = false;
  // 첫 적용만 붙잡는다 — 두 번째 요청까지 붙잡으면 막지 못했을 때 실패 대신 멈춘다.
  const h = harness({ beforeApply: () => {
    if (holding) return Promise.resolve();
    holding = true;
    applied.resolve();
    return release.promise;
  } });
  const first = h.purchase("Builder");
  await applied.promise;
  try {
    const second = await h.purchaseAs(rivalProfile, "builder");
    assert.equal(second.success, false);
    assert.equal(second.error, "다른 계정이 같은 닉네임을 신청하는 중이에요. 잠시 후 다시 시도해주세요.");
    assert.deepEqual(h.calls.filter(([event]) => event === "charge"), [["charge", 10000]]);
  } finally {
    release.resolve();
    await first;
  }
  assert.equal((await first).success, true);
});
