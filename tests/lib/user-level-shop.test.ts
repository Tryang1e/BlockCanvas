import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as worldQuota from "../../src/lib/worldQuota.ts";
import * as userLevel from "../../src/lib/userLevel.ts";
import * as roles from "../../src/lib/roles.ts";

const { USER_LEVEL_DEFAULTS } = userLevel;

const source = await readFile(new URL("../../src/lib/userLevelPurchase.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

type HarnessOptions = {
  updateCount?: number;
  updateThrows?: boolean;
  chargeStatus?: number;
  quotaThrows?: boolean;
  logSink?: string[];
  cfg?: typeof USER_LEVEL_DEFAULTS;
};

/** 실제 순수 모듈 3개 + 기록용 스텁. 구매 코어 테스트는 테스트마다 새로 만들어 calls 를 비운다. */
function harness(opts: HarnessOptions = {}) {
  const calls: unknown[][] = [];
  const begun: { amount: number; profileId: string }[] = [];
  const errors: unknown[][] = [];
  const dependencies: Record<string, object> = {
    "@/lib/worldQuota": worldQuota,
    "@/lib/userLevel": userLevel,
    "@/lib/roles": roles,
    "@/lib/prisma": {
      prisma: {
        profile: {
          updateMany: async ({ where, data }: { where: { id: string; user_level: number }; data: { user_level: number } }) => {
            calls.push(["level", where.id, where.user_level, data.user_level]);
            if (opts.updateThrows) throw new Error("db down");
            return { count: opts.updateCount ?? 1 };
          },
        },
        creatorLog: {
          create: async ({ data }: { data: { action: string; target_id: string; details: string } }) => { calls.push(["audit", data.action, data.target_id]); opts.logSink?.push(data.details); return {}; },
        },
      },
    },
    "@/lib/minecraft": {
      chargeCoins: async (_uuid: string, price: number) => {
        calls.push(["charge", price]);
        return opts.chargeStatus ? { success: false, status: opts.chargeStatus } : { success: true, status: 200, balance: 7000 };
      },
    },
    "@/lib/economyConfig": {
      getEconomyConfig: async () => opts.cfg ?? USER_LEVEL_DEFAULTS,
      logCoinSpend: async ({ source, amount }: { source: string; amount: number }) => { calls.push(["spend", source, amount]); },
    },
    "@/lib/shopChargeGuard": {
      beginCharge: async ({ purpose, amount, profileId }: { purpose: string; amount: number; profileId: string }) => { calls.push(["intent", purpose]); begun.push({ amount, profileId }); return "intent-1"; },
      markCharged: async (id: string) => { calls.push(["charged", id]); },
      resolveIntent: async (id: string) => { calls.push(["resolve", id]); },
      refundIntent: async (id: string, { amount }: { amount: number }) => { calls.push(["refund", id, amount]); },
    },
    "@/lib/worldQuotaEnforcement": {
      evaluateQuota: async (id: string) => { calls.push(["quota", id]); if (opts.quotaThrows) throw new Error("quota down"); },
    },
  };
  const exported = {} as typeof import("../../src/lib/userLevelPurchase");
  runInNewContext(compiled, { exports: exported, require: (id: string) => dependencies[id] ?? {}, console: { error: (...a: unknown[]) => errors.push(a) } });
  // VM 안에서 만든 결과는 structuredClone 으로 이쪽 realm 객체로 바꿔 strict deepEqual 이 되게 한다.
  const buy = async (profile: Parameters<typeof exported.purchaseUserLevelForProfile>[0], target: unknown) =>
    structuredClone(await exported.purchaseUserLevelForProfile(profile, target as number));
  return { exported, calls, buy, begun, errors };
}

const GB = 1024 ** 3;
const { exported } = harness();
// VM 안에서 만든 객체는 프로토타입이 달라 strict deepEqual 이 실패하므로 structuredClone 으로 이쪽 realm 객체로 바꾼다.
const snap = (p: Partial<{ role: string; user_level: number; playtime_minutes_total: number; block_net_total: number }>) =>
  structuredClone(exported.buildUserLevelSnapshot(USER_LEVEL_DEFAULTS, { role: "user", user_level: 1, playtime_minutes_total: 0, block_net_total: 0, ...p }));

test("Lv.2 일반 사용자: 지금 3GB, 다음은 Lv.3 5GB·50,000코인", () => {
  const s = snap({ user_level: 2, playtime_minutes_total: 2280, block_net_total: 31204 });
  assert.equal(s.available, true);
  assert.equal(s.level, 2);
  assert.equal(s.quotaBytes, 3 * GB);
  assert.equal(s.effectiveQuotaBytes, 3 * GB);
  assert.equal(s.subscriptionOverrides, false);
  assert.deepEqual(s.levels.map((l) => l.quotaBytes), [1, 3, 5, 10].map((n) => n * GB));
  assert.deepEqual(s.next, { level: 3, price: 50000, quotaBytes: 5 * GB, playtime: { haveMinutes: 2280, needMinutes: 3000, met: false }, blocks: { have: 31204, need: 30000, met: true }, eligible: false });
});
test("라이트 구독 중 Lv.3: 실제 10GB, 레벨 효과는 가려져 있다", () => {
  const s = snap({ role: "lite", user_level: 3 });
  assert.equal(s.effectiveQuotaBytes, 10 * GB);
  assert.equal(s.subscriptionOverrides, true);
  assert.equal(s.next!.level, 4);
});
test("Lv.4 는 다음이 없다", () => assert.equal(snap({ user_level: 4 }).next, null));
test("공식 크리에이터·운영진은 숨김, 무제한은 null", () => {
  const o = snap({ role: "official", user_level: 1 });
  assert.equal(o.available, false);
  assert.equal(o.next, null);
  assert.equal(o.effectiveQuotaBytes, 50 * GB);
  assert.equal(snap({ role: "admin" }).effectiveQuotaBytes, null);
});

// ── 구매 코어(태스크 6) ── 테스트마다 새 하네스를 만들어 calls 를 비운다.
const buyer = (p: Partial<{ id: string; creator_name: string; role: string; minecraft_uuid: string | null; user_level: number; playtime_minutes_total: number; block_net_total: number }> = {}) => ({
  id: "p1",
  creator_name: "builder",
  role: "user",
  minecraft_uuid: "11111111222233334444555555555555" as string | null,
  user_level: 2,
  playtime_minutes_total: 3000,
  block_net_total: 30000,
  ...p,
});

test("Lv.2 → Lv.3 성공: 결제 → 레벨 → 기록 순서", async () => {
  const h = harness();
  const r = await h.buy(buyer(), 3);
  assert.deepEqual(r, { success: true, message: "Lv.3 해금! 클라우드 용량이 5GB가 됐어요.", level: 3, quotaBytes: 5 * GB, balance: 7000 });
  assert.deepEqual(structuredClone(h.begun), [{ amount: 50000, profileId: "p1" }]);
  assert.deepEqual(structuredClone(h.calls), [
    ["intent", "shop_user_level"], ["charge", 50000], ["charged", "intent-1"], ["level", "p1", 2, 3],
    ["resolve", "intent-1"], ["audit", "SHOP_USER_LEVEL", "3"], ["spend", "shop_user_level", 50000], ["quota", "p1"],
  ]);
});

test("코인 부족이면 레벨을 올리지 않는다", async () => {
  const h = harness({ chargeStatus: 402 });
  const r = await h.buy(buyer(), 3);
  assert.deepEqual(r, { success: false, error: "코인이 부족합니다." });
  assert.deepEqual(structuredClone(h.calls), [["intent", "shop_user_level"], ["charge", 50000], ["resolve", "intent-1"]]);
  const h503 = harness({ chargeStatus: 503 });
  assert.deepEqual(await h503.buy(buyer(), 3), { success: false, error: "경제 시스템이 비활성 상태입니다. (관리자 문의)" });
  const h500 = harness({ chargeStatus: 500 });
  assert.deepEqual(await h500.buy(buyer(), 3), { success: false, error: "결제에 실패했습니다." });
});

test("동시 구매로 레벨이 이미 바뀌었으면 환불한다", async () => {
  const h = harness({ updateCount: 0 });
  const r = await h.buy(buyer(), 3);
  assert.deepEqual(r, { success: false, error: "구매 처리 중 오류가 발생했습니다. (코인 환불됨)" });
  assert.deepEqual(structuredClone(h.calls).slice(-2), [["level", "p1", 2, 3], ["refund", "intent-1", 50000]]);
  assert.equal(h.calls.some((c) => c[0] === "audit" || c[0] === "spend"), false);
  // DB 예외도 같은 환불 경로
  const t = harness({ updateThrows: true });
  assert.deepEqual(await t.buy(buyer(), 3), { success: false, error: "구매 처리 중 오류가 발생했습니다. (코인 환불됨)" });
  assert.deepEqual(structuredClone(t.calls).slice(-2), [["level", "p1", 2, 3], ["refund", "intent-1", 50000]]);
  assert.equal(t.errors.length, 1);
  assert.equal(t.errors[0][0], "[shop] user level update failed:");
});

test("더블클릭: 이미 Lv.3 인데 같은 화면(Lv.3 구매)으로 또 오면 결제 전에 거절", async () => {
  const stale = { success: false, error: "화면이 오래됐어요. 상점을 다시 열어 주세요." };
  const a = harness();
  assert.deepEqual(await a.buy(buyer({ user_level: 3 }), 3), stale);
  assert.deepEqual(a.calls, []);
  const b = harness();
  assert.deepEqual(await b.buy(buyer({ user_level: 2 }), 4), stale);
  assert.deepEqual(await b.buy(buyer({ user_level: 2 }), "3"), stale);
  assert.deepEqual(b.calls, []);
});

test("자격이 모자라면 결제 전에 무엇이 모자란지 알려 준다", async () => {
  const h = harness();
  const r = await h.buy(buyer({ user_level: 1, playtime_minutes_total: 1199, block_net_total: 10000 }), 2);
  assert.deepEqual(r, { success: false, error: "아직 조건이 모자라요 — 접속시간 19/20시간" });
  assert.deepEqual(h.calls, []);
});

test("미연동·Lv.4·공식 크리에이터 이상은 결제 없이 거절", async () => {
  const h = harness();
  assert.deepEqual(await h.buy(buyer({ minecraft_uuid: null }), 3), { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." });
  assert.deepEqual(await h.buy(buyer({ user_level: 4 }), 5), { success: false, error: "이미 최고 레벨(Lv.4)이에요." });
  for (const role of ["official", "manager", "admin"]) {
    assert.deepEqual(await h.buy(buyer({ role }), 3), { success: false, error: "이 계정은 이미 더 큰 클라우드 용량을 쓰고 있어 레벨을 살 수 없어요." });
  }
  assert.deepEqual(h.calls, []);
});

test("가격 0 이면 결제·원장 없이 해금한다", async () => {
  const h = harness({ cfg: { ...USER_LEVEL_DEFAULTS, userLevel2Price: 0 } });
  const r = await h.buy(buyer({ user_level: 1, playtime_minutes_total: 1200, block_net_total: 10000 }), 2);
  assert.equal(r.success, true);
  assert.equal((r as { balance: number | null }).balance, null);
  assert.deepEqual(structuredClone(h.calls), [["level", "p1", 1, 2], ["audit", "SHOP_USER_LEVEL", "2"], ["quota", "p1"]]);
});

test("무료 해금의 기록 문구에 -0코인이 없다, 유료는 -N코인", async () => {
  const sink: string[] = [];
  const free = harness({ cfg: { ...USER_LEVEL_DEFAULTS, userLevel2Price: 0 }, logSink: sink });
  await free.buy(buyer({ user_level: 1, playtime_minutes_total: 1200, block_net_total: 10000 }), 2);
  const paid = harness({ logSink: sink });
  await paid.buy(buyer(), 3);
  assert.deepEqual(sink, ["무료 (Lv.1 → Lv.2, 레벨 용량 3GB)", "-50000코인 (Lv.2 → Lv.3, 레벨 용량 5GB)"]);
});

test("라이트 구독자(10GB)가 Lv.4(10GB)를 사면 용량이 그대로라고 알려 준다", async () => {
  const h = harness();
  const r = await h.buy(buyer({ role: "lite", user_level: 3, playtime_minutes_total: 100000, block_net_total: 10000000 }), 4);
  assert.equal(r.success && r.message, "Lv.4 해금! 지금 용량(10GB)은 그대로이고, 레벨 용량 10GB는 구독·역할이 바뀌어도 계속 남아요.");
});

test("구독 중이면 레벨이 구독 뒤에도 남는다고 알려 준다", async () => {
  const h = harness();
  const r = await h.buy(buyer({ role: "lite" }), 3);
  assert.equal(r.success && r.message, "Lv.3 해금! 지금 용량(10GB)은 그대로이고, 레벨 용량 5GB는 구독·역할이 바뀌어도 계속 남아요.");
});

test("용량 재평가가 실패해도 구매는 성공으로 끝난다", async () => {
  const h = harness({ quotaThrows: true });
  const r = await h.buy(buyer(), 3);
  assert.equal(r.success, true);
});
