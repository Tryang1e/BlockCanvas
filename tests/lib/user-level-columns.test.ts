import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";

const { addUserLevelColumns } = await import("../../scripts/add-user-level-columns.mjs");

// 시드가 있는 테스트는 기존 스키마 테스트처럼 공유 인메모리 DB를 쓰고, 끝날 때 Profile 을 지워 항상 빈 DB에서 시작한다
// (libsql 은 트랜잭션에 새 연결을 열기 때문에 개인 인메모리 DB 에는 시드를 넣을 수 없다).
function freshClient() {
  return createClient({ url: "file::memory:?cache=shared" });
}

async function dispose(client: ReturnType<typeof createClient>) {
  await client.execute('DROP TABLE IF EXISTS "Profile"');
  client.close();
}

async function seedProfile(client: ReturnType<typeof createClient>) {
  await client.execute('CREATE TABLE "Profile" ("id" TEXT PRIMARY KEY, "playtime_minutes_paid" INTEGER NOT NULL DEFAULT 0)');
  await client.execute("INSERT INTO Profile VALUES ('a', 600), ('b', 0)");
}

async function readRow(client: ReturnType<typeof createClient>, id: string) {
  const result = await client.execute({ sql: 'SELECT "user_level", "playtime_minutes_total" FROM "Profile" WHERE id = ?', args: [id] });
  return { level: Number(result.rows[0].user_level), total: Number(result.rows[0].playtime_minutes_total) };
}

describe("user level columns upgrade", { concurrency: 1 }, () => {
  test("두 칸을 추가하고 접속 보상 워터마크로 합계를 채운다(재실행해도 같다)", async () => {
    const client = freshClient();
    try {
      await seedProfile(client);
      assert.deepEqual(await addUserLevelColumns(client), {
        added: ["Profile.user_level", "Profile.playtime_minutes_total"],
        backfilled: 1,
      });
      assert.deepEqual(await readRow(client, "a"), { level: 1, total: 600 });
      assert.deepEqual(await readRow(client, "b"), { level: 1, total: 0 });
      assert.deepEqual(await addUserLevelColumns(client), { added: [], backfilled: 0 });
    } finally {
      await dispose(client);
    }
  });

  test("이미 더 큰 합계는 덮어쓰지 않는다", async () => {
    const client = freshClient();
    try {
      await seedProfile(client);
      await addUserLevelColumns(client);
      await client.execute("UPDATE \"Profile\" SET \"playtime_minutes_total\" = 700 WHERE id = 'a'");
      assert.deepEqual(await addUserLevelColumns(client), { added: [], backfilled: 0 });
      assert.deepEqual(await readRow(client, "a"), { level: 1, total: 700 });
    } finally {
      await dispose(client);
    }
  });

  test("칼럼 정의는 Prisma Int @default 와 같다", async () => {
    const client = freshClient();
    try {
      await seedProfile(client);
      await addUserLevelColumns(client);
      const info = await client.execute('PRAGMA table_info("Profile")');
      const level = info.rows.find((row) => row.name === "user_level");
      const total = info.rows.find((row) => row.name === "playtime_minutes_total");
      assert.ok(level && total);
      assert.equal(String(level.type).toUpperCase(), "INTEGER");
      assert.equal(Number(level.notnull), 1);
      assert.equal(String(level.dflt_value), "1");
      assert.equal(String(total.type).toUpperCase(), "INTEGER");
      assert.equal(Number(total.notnull), 1);
      assert.equal(String(total.dflt_value), "0");
    } finally {
      await dispose(client);
    }
  });

  test("Profile 표가 없으면 아무것도 바꾸지 않고 실패한다", async () => {
    // 공유 캐시 DB 에는 다른 테스트의 Profile 이 있을 수 있으므로 개인 인메모리 DB 를 쓴다.
    const client = createClient({ url: "file::memory:" });
    try {
      await assert.rejects(addUserLevelColumns(client), /Profile table not found/);
    } finally {
      client.close();
    }
  });
});
