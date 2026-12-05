import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../../src/lib/activityReward.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

type Row = { id: string; playtime_minutes_paid: number; playtime_minutes_total: number; subscription_until: null; lite_subscription_until: null };
type UpdateArgs = {
  where: { playtime_minutes_total?: { lt: number }; playtime_minutes_paid?: { lt: number } };
  data: { playtime_minutes_total?: number; playtime_minutes_paid?: number };
};

function harness(options: { paid?: number; total?: number; playtimeCoin?: number; failTotalUpdate?: boolean } = {}) {
  const { paid = 0, total = 0, playtimeCoin = 20, failTotalUpdate = false } = options;
  const row: Row = { id: "p1", playtime_minutes_paid: paid, playtime_minutes_total: total, subscription_until: null, lite_subscription_until: null };
  const calls: unknown[][] = [];
  const errors: unknown[][] = [];
  const dependencies: Record<string, object> = {
    "@/lib/prisma": {
      prisma: {
        profile: {
          findFirst: async () => ({ ...row }),
          updateMany: async ({ where, data }: UpdateArgs) => {
            calls.push(["updateMany", data]);
            let count = 0;
            if (data.playtime_minutes_total !== undefined) {
              if (failTotalUpdate) throw new Error("db down");
              if (row.playtime_minutes_total < where.playtime_minutes_total!.lt) {
                row.playtime_minutes_total = data.playtime_minutes_total;
                count = 1;
              }
            }
            if (data.playtime_minutes_paid !== undefined) {
              if (row.playtime_minutes_paid < where.playtime_minutes_paid!.lt) {
                row.playtime_minutes_paid = data.playtime_minutes_paid;
                count = 1;
              }
            }
            return { count };
          },
        },
        notification: { create: async () => ({}) },
      },
    },
    "@/lib/economyConfig": {
      getEconomyConfig: async () => ({ playtimeStep: 60, playtimeCoin, subscriberBoostPercent: 100 }),
      deliverCoins: async ({ amount }: { amount: number }) => {
        calls.push(["deliver", amount]);
        return { awarded: amount };
      },
    },
    "@/lib/subscription": { boostedCoinAmount: (base: number) => base },
    "@/lib/minecraftUuid": { minecraftUuidVariants: (u: string) => [u] },
  };
  const exported = {} as typeof import("../../src/lib/activityReward");
  const sandboxConsole = { error: (...args: unknown[]) => { errors.push(args); } };
  runInNewContext(compiled, {
    exports: exported,
    console: sandboxConsole,
    require: (id: string) => {
      const dep = dependencies[id];
      if (!dep) throw new Error(`unexpected require: ${id}`);
      return dep;
    },
  });
  return { report: (minutes: number) => exported.recordPlaytimeReward("uuid-1", minutes), row, calls, errors };
}

test("보고값이 크면 합계를 그 값으로 올린다", async () => {
  const h = harness({ total: 100, paid: 100 });
  await h.report(160);
  assert.equal(h.row.playtime_minutes_total, 160);
});

test("작은 보고는 합계를 낮추지 않는다(잠수 판정 1분 출렁임·연동 계정 변경)", async () => {
  const h = harness({ total: 160, paid: 120 });
  await h.report(159);
  assert.equal(h.row.playtime_minutes_total, 160);
  await h.report(30);
  assert.equal(h.row.playtime_minutes_total, 160);
});

test("접속 보상이 꺼져 있거나 보상할 몫이 없어도 합계는 오른다", async () => {
  const h = harness({ playtimeCoin: 0, total: 0, paid: 0 });
  await h.report(500);
  assert.equal(h.row.playtime_minutes_total, 500);
  assert.equal(h.row.playtime_minutes_paid, 0);
  assert.equal(h.calls.some((c) => c[0] === "deliver"), false);
});

test("합계 갱신이 실패해도 접속 코인 보상은 그대로 지급된다", async () => {
  const h = harness({ failTotalUpdate: true, paid: 0 });
  await h.report(60);
  assert.equal(h.errors.length, 1);
  assert.deepEqual(h.calls.filter((c) => c[0] === "deliver"), [["deliver", 20]]);
  assert.equal(h.row.playtime_minutes_paid, 60);
});

test("보상 워터마크는 기존대로 움직인다", async () => {
  const h = harness({ paid: 0 });
  await h.report(125);
  assert.equal(h.row.playtime_minutes_paid, 120);
  assert.deepEqual(h.calls.filter((c) => c[0] === "deliver"), [["deliver", 40]]);
});

test("0·음수·숫자 아님 보고는 아무것도 쓰지 않는다", async () => {
  const h = harness({ total: 10, paid: 10 });
  await h.report(0);
  await h.report(-5);
  await h.report(Number.NaN);
  assert.equal(h.calls.filter((c) => c[0] === "updateMany").length, 0);
  assert.equal(h.row.playtime_minutes_total, 10);
});
