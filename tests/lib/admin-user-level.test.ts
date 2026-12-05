import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../../src/app/actions/adminEconomy.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const NOT_SUPER = "권한이 없습니다: 최종 관리자만 가능한 작업입니다.";

function harness(options: { notSuper?: boolean; updateCount?: number } = {}) {
  const calls: unknown[][] = [];
  const dependencies: Record<string, object> = {
    "next/cache": { revalidatePath: (path: string) => { calls.push(["revalidate", path]); } },
    "@/lib/admin-auth": {
      requireSuperAdmin: async () => {
        if (options.notSuper) throw new Error(NOT_SUPER);
        return "admin";
      },
    },
    "@/lib/prisma": {
      prisma: {
        profile: {
          findUnique: async () => ({ id: "u1", creator_name: "builder", user_level: 3 }),
          updateMany: async ({ where, data }: { where: { id: string; user_level: number }; data: { user_level: number } }) => {
            calls.push(["update", where.id, data.user_level, where.user_level]);
            return { count: options.updateCount ?? 1 };
          },
        },
        creatorLog: { create: async ({ data }: { data: { action: string; target_id: string } }) => { calls.push(["log", data.action, data.target_id]); } },
        auditLog: { create: async ({ data }: { data: { action: string } }) => { calls.push(["audit", data.action]); } },
      },
    },
    "@/lib/worldQuotaEnforcement": { evaluateQuota: async (id: string) => { calls.push(["quota", id]); } },
  };
  const exported = {} as typeof import("../../src/app/actions/adminEconomy");
  runInNewContext(compiled, { exports: exported, require: (id: string) => dependencies[id] ?? {}, Promise, Date, Error });
  return { set: (id: string, level: number, reason?: string | null, expected = 3) => exported.setUserLevelForUser(id, level, expected, reason), calls };
}

test("Lv.3 → Lv.1 로 낮추면 용량을 다시 평가하고 기록을 남긴다", async () => {
  const h = harness();
  assert.deepEqual(structuredClone(await h.set("u1", 1, "CS 환불")), { success: true, message: "Lv.1(으)로 바꿨습니다." });
  assert.deepEqual(structuredClone(h.calls), [["update", "u1", 1, 3], ["quota", "u1"], ["log", "ADMIN_SET_USER_LEVEL", "1"], ["audit", "SET_USER_LEVEL"], ["revalidate", "/adminpage/users/u1"]]);
});

test("1~4 정수가 아니면 아무것도 쓰지 않는다", async () => {
  for (const bad of [0, 5, 2.5]) {
    const h = harness();
    assert.deepEqual(structuredClone(await h.set("u1", bad)), { error: "레벨은 1~4 사이 정수여야 합니다." });
    assert.deepEqual(structuredClone(h.calls), []);
  }
});

test("같은 레벨·최종 관리자가 아님 → 쓰지 않는다", async () => {
  const same = harness();
  assert.deepEqual(structuredClone(await same.set("u1", 3)), { error: "이미 Lv.3 입니다." });
  assert.deepEqual(structuredClone(same.calls), []);
  const denied = harness({ notSuper: true });
  assert.deepEqual(structuredClone(await denied.set("u1", 1)), { error: NOT_SUPER });
  assert.deepEqual(structuredClone(denied.calls), []);
});

const STALE = "화면이 오래됐어요. 새로고침한 뒤 다시 해 주세요.";

test("화면이 오래됐으면(expectedLevel 불일치) 아무것도 쓰지 않는다", async () => {
  const h = harness();
  assert.deepEqual(structuredClone(await h.set("u1", 2, null, 1)), { error: STALE });
  assert.deepEqual(structuredClone(h.calls), []);
});

test("조건부 갱신이 0건이면(그 사이 레벨이 바뀜) 같은 거절 — 기록·재평가 없음", async () => {
  const h = harness({ updateCount: 0 });
  assert.deepEqual(structuredClone(await h.set("u1", 1)), { error: STALE });
  assert.deepEqual(structuredClone(h.calls), [["update", "u1", 1, 3]]);
});
