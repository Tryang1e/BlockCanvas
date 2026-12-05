import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { validateNickname } from "../../src/lib/nicknameFilter.ts";
import { normalizeMinecraftUuid } from "../../src/lib/minecraftUuid.ts";

const source = await readFile(new URL("../../src/lib/shopPurchase.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const profile = { id: "profile-1", creator_name: "builder", minecraft_uuid: "11111111-2222-3333-4444-555555555555" };
const username = "Builder_Name1234";

function harness(options: { applyStatus?: number; chargeStatus?: number; beforeApply?: () => Promise<void> } = {}) {
  const { applyStatus = 200, chargeStatus = 200, beforeApply } = options;
  const calls: unknown[][] = [];
  const dependencies: Record<string, object> = {
    "@/lib/prisma": {
      prisma: {
        profile: { update: async ({ data }: { data: { minecraft_nick: string | null } }) => {
          calls.push(["profile", data.minecraft_nick]);
          return { minecraft_uuid: profile.minecraft_uuid, minecraft_username: username };
        } },
        creatorLog: { create: async ({ data }: { data: { action: string } }) => { calls.push(["audit", data.action]); } },
      },
    },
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
    "@/lib/minecraftUuid": { normalizeMinecraftUuid },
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
  const exported = {} as typeof import("../../src/lib/shopPurchase");
  runInNewContext(compiled, { exports: exported, require: (id: string) => dependencies[id] ?? {} });
  return { purchase: (nick: string | null) => exported.changeNicknameForProfile(profile, nick), calls };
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
