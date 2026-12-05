import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../../src/app/api/shop/user-level/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const UUID = "11111111-2222-3333-4444-555555555555";

function harness(options: { signed?: boolean; profile?: object | null } = {}) {
  const purchases: unknown[][] = [];
  const errors: unknown[][] = [];
  const profile = options.profile === undefined ? { id: "p1", role: "user", user_level: 2 } : options.profile;
  const dependencies: Record<string, unknown> = {
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/prisma": { prisma: { profile: { findFirst: async () => profile } } },
    "@/lib/minecraft": { verifyInboundSignature: () => options.signed !== false },
    "@/lib/userLevelPurchase": {
      purchaseUserLevelForProfile: async (p: unknown, target: unknown) => {
        purchases.push([p, target]);
        return { success: true, message: "ok", level: 3, quotaBytes: 1, balance: null };
      },
    },
    "@/lib/minecraftUuid": { minecraftUuidVariants: (u: string) => [u] },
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
    post: (body: unknown) => exported.POST!(new Request("http://localhost/api/shop/user-level", { method: "POST", body: JSON.stringify(body) }) as never),
    purchases, errors,
  };
}

test("서명이 없거나 틀리면 401 이고 구매 코어를 부르지 않는다", async () => {
  const h = harness({ signed: false });
  assert.equal((await h.post({ uuid: UUID, target_level: 3 })).status, 401);
  assert.equal(h.purchases.length, 0);
});

test("target_level 이 숫자가 아니면(문자열 \"3\") 400", async () => {
  const h = harness();
  assert.equal((await h.post({ uuid: UUID, target_level: "3" })).status, 400);
  assert.equal((await h.post({ uuid: UUID, target_level: 2.5 })).status, 400);
  assert.equal((await h.post({ uuid: UUID })).status, 400);
  assert.equal(h.purchases.length, 0);
});

test("서명된 정상 요청은 숫자 3 그대로 구매 코어에 전달된다", async () => {
  const h = harness();
  const res = await h.post({ uuid: UUID, target_level: 3 });
  assert.equal(res.status, 200);
  assert.equal(h.purchases.length, 1);
  assert.equal(h.purchases[0][1], 3);
  assert.equal(typeof h.purchases[0][1], "number");
});

test("연동된 계정이 없으면 404", async () => {
  const h = harness({ profile: null });
  assert.equal((await h.post({ uuid: UUID, target_level: 3 })).status, 404);
  assert.equal(h.purchases.length, 0);
});
