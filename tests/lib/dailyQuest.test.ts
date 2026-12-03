import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as catalog from "../../src/lib/questCatalog.ts";
import { boostedCoinAmount } from "../../src/lib/subscription.ts";
import { minecraftUuidVariants } from "../../src/lib/minecraftUuid.ts";
import type * as DailyQuest from "../../src/lib/dailyQuest";

const compiled = ts.transpileModule(
  readFileSync(new URL("../../src/lib/dailyQuest.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

type Row = Record<string, unknown>;
type Query = { where?: Row; orderBy?: Row | Row[]; take?: number };
const comparable = (value: unknown) => value instanceof Date ? value.getTime() : value as string | number;

// Snapshot reads and synchronous conditional writes model Prisma's claim mutex.
// No production database, coin server, or network dependency is loaded.
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([field, expected]) => {
    if (field === "OR") return (expected as Row[]).some((branch) => matches(row, branch));
    if (expected && typeof expected === "object" && !(expected instanceof Date)) {
      const filter = expected as Row;
      if (!(field in row)) return matches(row, filter); // Compound unique key.
      return Object.entries(filter).every(([operator, value]) => {
        if (operator === "in") return (value as unknown[]).includes(row[field]);
        if (operator === "not") return row[field] !== value;
        if (operator === "gte") return comparable(row[field]) >= comparable(value);
        if (operator === "gt") return comparable(row[field]) > comparable(value);
        if (operator === "lt") return comparable(row[field]) < comparable(value);
        throw new Error(`Unsupported query operator: ${operator}`);
      });
    }
    return row[field] === expected;
  });
}

function harness() {
  const clock = { day: "2026-10-30" };
  const instant = () => catalog.dayKeyStart(clock.day).getTime() + 12 * 3600_000;
  class ClockDate extends Date {
    constructor(value: string | number | Date = instant()) { super(value instanceof Date ? value.getTime() : value); }
    static now() { return instant(); }
  }
  const cfg = {
    questCoin: 100, questDailyBonusCoin: 50, questWeeklyBonusCoin: 150, questWeeklyTargetDays: 1,
    questStreakBonusPercent: 0, questStreakBonusMaxPercent: 0, questFreezePerWeek: 0,
    questExcuseUptimeMinutes: 0, questClaimGraceDays: 2, questRerollCoin: 0,
    questRerollDailyMax: 0, subscriberBoostPercent: 50,
  };
  const profile = {
    id: "player", minecraft_uuid: "12345678-1234-1234-1234-123456789abc" as string | null,
    discord_id: "discord-player", block_net_total: 0, subscription_until: null as Date | null,
    lite_subscription_until: null, quest_streak: 0, quest_streak_best: 0,
    quest_last_day: null, quest_freeze_week: null, quest_freeze_used: 0,
  };
  const quests: Row[] = [];
  const bonuses: Row[] = [];
  const activity: Row[] = [];
  let sequence = 0;
  function model(rows: Row[], defaults: () => Row = () => ({}), unique: string[] = ["id"]) {
    const findMany = async ({ where, orderBy, take }: Query = {}) => {
      const found = rows.filter((row) => matches(row, where)).map((row) => ({ ...row }));
      const ordering = orderBy ? (Array.isArray(orderBy) ? orderBy : [orderBy]) : [];
      found.sort((a, b) => {
        for (const order of ordering) {
          for (const [key, direction] of Object.entries(order)) {
            if (a[key] === b[key]) continue;
            return (comparable(a[key]) < comparable(b[key]) ? -1 : 1) * (direction === "desc" ? -1 : 1);
          }
        }
        return 0;
      });
      return take == null ? found : found.slice(0, take);
    };
    const create = async ({ data }: { data: Row }) => {
      const row: Row = { id: `row-${++sequence}`, ...defaults(), ...data };
      if (rows.some((existing) => unique.every((key) => existing[key] === row[key]))) throw new Error("Unique constraint");
      rows.push(row);
      return { ...row };
    };
    return {
      findMany,
      findFirst: async (query: Query) => (await findMany(query))[0] ?? null,
      findUnique: async (query: Query) => (await findMany(query))[0] ?? null,
      count: async (query: Query) => (await findMany(query)).length,
      create,
      upsert: async ({ where, create: data }: { where: Row; create: Row }) => {
        const existing = rows.find((row) => matches(row, where));
        return existing ? { ...existing } : create({ data });
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const found = rows.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const found = rows.find((row) => matches(row, where));
        assert.ok(found, "updated row exists");
        Object.assign(found, data);
        return { ...found };
      },
    };
  }
  const questDefaults = () => ({ progress: 0, baseline: null, completed_at: null, claimed_at: null });
  const bonusDefaults = () => ({ claimed_at: null, earned_at: new ClockDate(), streak: 1 });
  const prisma = {
    profile: model([profile]),
    dailyQuest: model(quests, questDefaults, ["profile_id", "day_key", "slot"]),
    questBonus: model(bonuses, bonusDefaults, ["profile_id", "kind", "period_key"]),
    questActivity: model(activity, () => ({}), ["profile_id", "kind", "ref"]),
    notification: model([]),
    buildRecommendation: model([]), blueprintPost: model([]), forumPostReward: model([]),
  };
  const hooks: { beforeQuestUpdate?: (input: { where: Row; data: Row }) => void } = {};
  const updateQuests = prisma.dailyQuest.updateMany;
  prisma.dailyQuest.updateMany = async (input) => {
    hooks.beforeQuestUpdate?.(input);
    return updateQuests(input);
  };
  type Delivery = { profileId: string; minecraftUuid: string; amount: number; source: string; reason: string };
  const attempts: Delivery[] = [];
  const paid: Delivery[] = [];
  const delivery = { capped: false, delivered: true };
  const deps: Record<string, unknown> = {
    "@/lib/prisma": { prisma },
    "@/lib/economyConfig": {
      getEconomyConfig: async () => cfg,
      deliverCoins: async (input: Delivery) => {
        attempts.push(input);
        if (delivery.capped) return { awarded: 0, delivered: false };
        paid.push(input);
        return { awarded: input.amount, delivered: delivery.delivered };
      },
      logCoinSpend: async () => { throw new Error("Unexpected coin spend"); },
    },
    "@/lib/minecraft": { chargeCoins: async () => { throw new Error("Unexpected charge"); } },
    "@/lib/subscription": { boostedCoinAmount },
    "@/lib/serverUptime": { countExcusedMissedDays: async () => 0, findExcusedDays: async () => new Set() },
    "@/lib/minecraftUuid": { minecraftUuidVariants },
    "@/lib/questCatalog": {
      ...catalog,
      kstDayKey: () => clock.day,
      kstWeekKey: () => catalog.weekKeyOfDay(clock.day),
      weekDayKeys: (key?: string) => catalog.weekDayKeys(key ?? catalog.weekKeyOfDay(clock.day)),
    },
    "@/lib/questActivity": {
      announceQuestRef: (id: string) => `announce:q:${id}`,
      announceBonusRef: (id: string) => `announce:b:${id}`,
      countQuestActivity: async (profileId: string, kind: string | string[], dayKey: string) =>
        prisma.questActivity.count({ where: { profile_id: profileId, kind: Array.isArray(kind) ? { in: kind } : kind, day_key: dayKey } }),
    },
  };
  const api = {} as typeof DailyQuest;
  runInNewContext(compiled, {
    exports: api,
    require: (id: string) => {
      if (id in deps) return deps[id];
      throw new Error(`Unexpected dependency: ${id}`);
    },
    console, Date: ClockDate,
  });
  function addQuest(overrides: Row = {}): Row {
    const row: Row = {
      id: `quest-${++sequence}`, profile_id: profile.id, day_key: clock.day, slot: 0,
      metric: "block_net", target: 10, coin: 100, ...questDefaults(), baseline: 0, ...overrides,
    };
    quests.push(row);
    return row;
  }
  function addBonus(overrides: Row = {}): Row {
    const row: Row = {
      id: `bonus-${++sequence}`, profile_id: profile.id, kind: "daily", period_key: clock.day,
      coin: 50, ...bonusDefaults(), ...overrides,
    };
    bonuses.push(row);
    return row;
  }
  const today = [
    addQuest(),
    addQuest({ slot: 1, metric: "visit", target: 1, baseline: null }),
    addQuest({ slot: 2, metric: "dashboard", target: 1, baseline: null }),
  ];
  function completeActivity() {
    profile.block_net_total = 10;
    for (const kind of ["visit", "dashboard"]) {
      activity.push({ profile_id: profile.id, kind, day_key: clock.day, ref: kind });
    }
  }
  return { api, cfg, profile, quests, bonuses, today, clock, attempts, paid, delivery, hooks, addQuest, addBonus, completeActivity };
}

test("활동 보고로 완료한 일퀘는 수령 요청 없이 즉시 지급한다", async () => {
  const h = harness();
  const events = await h.api.reportQuestActivity(h.profile.minecraft_uuid!, { blockNetTotal: 10 });
  assert.ok(h.today[0].completed_at);
  assert.ok(h.today[0].claimed_at);
  assert.equal(h.today[1].claimed_at, null);
  assert.equal(h.paid.length, 1);
  assert.equal(h.paid[0].amount, 100);
  assert.equal(h.paid[0].source, "quest_daily");
  assert.equal(h.paid[0].profileId, h.profile.id);
  assert.equal(h.paid[0].minecraftUuid, h.profile.minecraft_uuid);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "quest");
});

for (const entrypoint of ["web", "minecraft", "discord"] as const) {
  test(`${entrypoint} 조회에서 완료되면 같은 응답에 수령 완료를 표시한다`, async () => {
    const h = harness();
    h.profile.block_net_total = 10;
    const result = entrypoint === "web" ? await h.api.getQuestState(h.profile.id)
      : entrypoint === "minecraft" ? await h.api.getQuestStateByUuid(h.profile.minecraft_uuid!)
      : await h.api.getQuestStateByDiscordId(h.profile.discord_id);
    assert.ok(result);
    assert.equal(result.state.quests[0].completed, true);
    assert.equal(result.state.quests[0].claimed, true);
    assert.equal(result.state.quests[0].claimable, false);
    assert.equal(result.state.claimableCoin, 0);
    assert.equal(h.paid.length, 1);
  });
}

test("완주 때 일일·주간 상자와 구독 부스트까지 자동 지급한다", async () => {
  const h = harness();
  h.profile.subscription_until = new Date("2999-01-01T00:00:00Z");
  h.completeActivity();
  const { state } = await h.api.getQuestState(h.profile.id);
  assert.equal(state.quests.every((quest) => quest.claimed && !quest.claimable), true);
  assert.equal(state.bonuses.length, 2);
  assert.equal(state.bonuses.every((bonus) => bonus.claimed && !bonus.claimable), true);
  assert.equal(state.streak, 1);
  assert.equal(state.claimableCoin, 0);
  assert.equal(h.paid.length, 5);
  assert.equal(h.paid.reduce((sum, item) => sum + item.amount, 0), 750);
  assert.deepEqual(h.paid.map((item) => item.source).sort(), [
    "quest_daily", "quest_daily", "quest_daily", "quest_daily_bonus", "quest_weekly_bonus",
  ]);
});

test("동시 활동·조회·수동 수령과 후속 조회가 겹쳐도 각 보상은 한 번 지급한다", async () => {
  const h = harness();
  h.completeActivity();
  // Completed snapshots also exercise migration of previously unclaimed rewards.
  h.today.forEach((quest) => { quest.completed_at = new Date(); });
  await Promise.all([
    h.api.reportQuestActivity(h.profile.minecraft_uuid!, {}),
    h.api.getQuestState(h.profile.id),
    h.api.getQuestStateByUuid(h.profile.minecraft_uuid!),
    h.api.claimQuestRewards(h.profile.id),
  ]);
  await h.api.getQuestStateByDiscordId(h.profile.discord_id);
  await h.api.reportQuestActivity(h.profile.minecraft_uuid!, {});
  const repeated = await h.api.claimQuestRewards(h.profile.id);
  assert.equal(repeated.awarded, 0);
  assert.equal(h.bonuses.length, 2);
  assert.equal(h.profile.quest_streak, 1);
  assert.equal(h.paid.length, 5);
  assert.equal(new Set(h.paid.map((item) => item.reason)).size, 5);
  assert.equal([...h.today, ...h.bonuses].every((row) => row.claimed_at), true);
  assert.equal(h.paid.reduce((sum, item) => sum + item.amount, 0), 500);
});

test("동시 완료 갱신에서 진 요청도 최신 완료·수령 상태를 반환한다", async () => {
  const h = harness();
  h.profile.block_net_total = 10;
  let competingWrite = false;
  h.hooks.beforeQuestUpdate = ({ where, data }) => {
    if (where.id !== h.today[0].id || !data.completed_at) return;
    // Another request completes the row after this request read its snapshot.
    // Its guarded completion update therefore affects zero rows.
    Object.assign(h.today[0], { progress: 10, completed_at: new Date() });
    competingWrite = true;
    h.hooks.beforeQuestUpdate = undefined;
  };
  const { state } = await h.api.getQuestState(h.profile.id);
  assert.equal(competingWrite, true);
  assert.equal(state.quests[0].completed, true);
  assert.equal(state.quests[0].claimed, true);
  assert.equal(state.quests[0].claimable, false);
  assert.equal(h.paid.length, 1);
});

test("획득 한도로 보류한 보상은 잠금을 풀고 다음날 활동 때 자동 재시도한다", async () => {
  const h = harness();
  h.completeActivity();
  h.delivery.capped = true;
  const first = await h.api.getQuestState(h.profile.id);
  assert.equal(first.state.quests[0].completed, true);
  assert.equal(first.state.quests[0].claimed, false);
  assert.equal(first.state.quests[0].claimable, true);
  assert.equal(first.state.claimableCoin, 500);
  assert.equal(first.state.bonuses.length, 2);
  assert.equal(first.state.bonuses.every((bonus) => !bonus.claimed && bonus.claimable), true);
  assert.equal([...h.today, ...h.bonuses].every((row) => row.claimed_at === null), true);
  assert.equal(h.paid.length, 0);

  h.clock.day = catalog.shiftDayKey(h.clock.day, 1);
  h.delivery.capped = false;
  await h.api.reportQuestActivity(h.profile.minecraft_uuid!, {});
  assert.equal([...h.today, ...h.bonuses].every((row) => row.claimed_at), true);
  assert.equal(h.paid.length, 5);
  assert.equal(h.paid.reduce((sum, item) => sum + item.amount, 0), 500);
});

test("이전 날짜의 유효한 보상은 자동 수령하고 유예가 지난 보상은 지급하지 않는다", async () => {
  const h = harness();
  h.clock.day = "2026-11-02";
  const eligibleQuest = h.addQuest({ day_key: "2026-10-31", completed_at: new Date(), coin: 101 });
  const expiredQuest = h.addQuest({ day_key: "2026-10-30", completed_at: new Date(), coin: 102 });
  const eligibleDaily = h.addBonus({ period_key: "2026-10-31", earned_at: catalog.dayKeyStart("2026-10-31"), coin: 103 });
  const expiredDaily = h.addBonus({ period_key: "2026-10-30", earned_at: catalog.dayKeyStart("2026-10-30"), coin: 104 });
  // A weekly box can have been earned more than grace+1 days ago and still be valid.
  const eligibleWeekly = h.addBonus({ kind: "weekly", period_key: catalog.weekKeyOfDay("2026-10-26"), earned_at: catalog.dayKeyStart("2026-10-26"), coin: 105 });
  const expiredWeekly = h.addBonus({ kind: "weekly", period_key: catalog.weekKeyOfDay("2026-10-19"), earned_at: catalog.dayKeyStart("2026-10-25"), coin: 106 });
  await h.api.getQuestState(h.profile.id);
  assert.ok(eligibleQuest.claimed_at);
  assert.ok(eligibleDaily.claimed_at);
  assert.ok(eligibleWeekly.claimed_at);
  assert.equal(expiredQuest.claimed_at, null);
  assert.equal(expiredDaily.claimed_at, null);
  assert.equal(expiredWeekly.claimed_at, null);
  assert.deepEqual(h.paid.map((item) => item.amount).sort(), [101, 103, 105]);
});

test("서버가 오프라인이어도 원장에 적립한 보상은 수령 상태를 유지한다", async () => {
  const h = harness();
  h.delivery.delivered = false;
  h.profile.block_net_total = 10;
  const first = await h.api.getQuestState(h.profile.id);
  await h.api.reportQuestActivity(h.profile.minecraft_uuid!, {});
  assert.equal(first.state.quests[0].claimed, true);
  assert.ok(h.today[0].claimed_at);
  assert.equal(h.attempts.length, 1);
  assert.equal(h.paid.length, 1);
});

for (const reason of ["disabled", "not_linked"] as const) {
  test(`${reason} 계정에는 완료 보상을 자동 지급하지 않는다`, async () => {
    const h = harness();
    h.today[0].completed_at = new Date();
    const uuid = h.profile.minecraft_uuid!;
    if (reason === "disabled") h.cfg.questCoin = 0;
    else h.profile.minecraft_uuid = null;
    const { state } = await h.api.getQuestState(h.profile.id);
    const events = await h.api.reportQuestActivity(uuid, {});
    assert.equal(state.enabled, false);
    assert.equal(state.reason, reason);
    assert.equal(events.length, 0);
    assert.equal(h.attempts.length, 0);
    assert.equal(h.today[0].claimed_at, null);
  });
}
