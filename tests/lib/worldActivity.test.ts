import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import ts from "typescript";

type Player = { uuid: string; world?: string | null };
type RecordWorldActivity = (serverId: "main" | "project", players: readonly Player[], now?: Date) => Promise<void>;
type QueryOperation = "findMany" | "updateMany";

const OWNER = "abcdef01-2345-6789-abcd-ef0123456789";
const MEMBER = "12345678-abcd-ef01-2345-6789abcdef01";
const GUEST = "fedcba98-7654-3210-fedc-ba9876543210";
const OLD = new Date("2026-09-28T09:00:00.000Z");
const NOW = new Date("2026-10-29T09:00:00.000Z");

// Load production logic with only its database replaced. No application Prisma
// singleton is imported, so these tests cannot open the real dev.db.
function loadRecordWorldActivity(prisma: unknown): RecordWorldActivity {
  const loaded = new Map<string, Record<string, unknown>>();
  function load(name: string): Record<string, unknown> {
    const cached = loaded.get(name);
    if (cached) return cached;
    const source = readFileSync(new URL(`../../src/lib/${name}.ts`, import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports: Record<string, unknown> = {};
    loaded.set(name, exports);
    runInNewContext(compiled, {
      exports,
      Date,
      console,
      require: (id: string) => {
        if (id === "@/lib/prisma") return { prisma };
        if (id === "@/lib/minecraftUuid") return load("minecraftUuid");
        throw new Error(`Unexpected world activity dependency: ${id}`);
      },
    });
    return exports;
  }
  return load("worldActivity").recordWorldActivity as RecordWorldActivity;
}

async function fixture(t: TestContext) {
  // Each adapter owns its own in-memory database. The minimal tables contain
  // the actual selected/updated columns; Prisma still builds every real query.
  const db = new PrismaClient({ adapter: new PrismaLibSql({ url: ":memory:" }) });
  t.after(() => db.$disconnect());
  await db.$executeRawUnsafe('CREATE TABLE "Profile" ("id" TEXT PRIMARY KEY, "minecraft_uuid" TEXT)');
  await db.$executeRawUnsafe(`CREATE TABLE "MinecraftWorld" (
    "id" TEXT PRIMARY KEY,
    "owner_id" TEXT NOT NULL,
    "mv_world" TEXT,
    "trusted_players" TEXT,
    "status" TEXT NOT NULL,
    "last_active_at" DATETIME,
    "updated_at" DATETIME NOT NULL
  )`);
  await db.$executeRaw`INSERT INTO "Profile" ("id", "minecraft_uuid") VALUES ('owner', ${OWNER.toUpperCase().replaceAll("-", "")})`;

  const queries: QueryOperation[] = [];
  let beforeQuery: ((operation: QueryOperation) => void | Promise<void>) | undefined;
  const observed = db.$extends({
    query: {
      minecraftWorld: {
        async findMany({ args, query }) {
          queries.push("findMany");
          await beforeQuery?.("findMany");
          return query(args);
        },
        async updateMany({ args, query }) {
          queries.push("updateMany");
          await beforeQuery?.("updateMany");
          return query(args);
        },
      },
    },
  });

  return {
    db,
    queries,
    record: loadRecordWorldActivity(observed),
    beforeQuery(callback: (operation: QueryOperation) => void | Promise<void>) { beforeQuery = callback; },
    async world(id: string, options: { status?: string; activeAt?: Date | null; trusted?: string | null; folder?: string | null } = {}) {
      const status = options.status ?? "active";
      const activeAt = options.activeAt === undefined ? OLD : options.activeAt;
      const folder = options.folder === undefined ? id : options.folder;
      const trusted = options.trusted ?? null;
      await db.$executeRaw`INSERT INTO "MinecraftWorld" ("id", "owner_id", "mv_world", "trusted_players", "status", "last_active_at", "updated_at") VALUES (${id}, 'owner', ${folder}, ${trusted}, ${status}, ${activeAt}, ${OLD})`;
    },
    async lastActiveAt(id: string) {
      const row = await db.minecraftWorld.findUniqueOrThrow({ where: { id }, select: { last_active_at: true } });
      return row.last_active_at?.toISOString() ?? null;
    },
  };
}

test("소유자가 실제 머무는 월드만 갱신하고 UUID 표기 차이와 중복을 처리한다", async (t) => {
  const h = await fixture(t);
  await h.world("visited", { folder: "w_actual_folder" });
  await h.world("other-owned");
  await h.world("display-name-only", { folder: "w_another_folder" });

  await h.record("main", [
    { uuid: OWNER, world: "w_actual_folder" },
    { uuid: OWNER.toUpperCase().replaceAll("-", ""), world: "w_actual_folder" },
    { uuid: GUEST, world: "other-owned" },
    { uuid: OWNER, world: "display-name-only" },
    { uuid: OWNER, world: null },
    { uuid: OWNER },
  ], NOW);

  assert.equal(await h.lastActiveAt("visited"), NOW.toISOString());
  assert.equal(await h.lastActiveAt("other-owned"), OLD.toISOString());
  assert.equal(await h.lastActiveAt("display-name-only"), OLD.toISOString());
  assert.equal(h.queries.filter((operation) => operation === "updateMany").length, 1);
});

test("초대 멤버의 UUID로 활동을 인정하며 이름만 같은 방문자는 인정하지 않는다", async (t) => {
  const h = await fixture(t);
  await h.world("member-world", {
    trusted: JSON.stringify([null, false, "invalid", { uuid: MEMBER.toUpperCase().replaceAll("-", ""), perms: { edit: false } }]),
  });
  await h.world("legacy-name-only", { trusted: JSON.stringify([{ name: "SamePlayerName" }]) });
  await h.world("different-member", { trusted: JSON.stringify([{ uuid: MEMBER, name: "Member" }]) });

  await h.record("main", [
    { uuid: MEMBER, world: "member-world" },
    { uuid: MEMBER, world: "legacy-name-only" },
    { uuid: GUEST, world: "different-member" },
  ], NOW);

  assert.equal(await h.lastActiveAt("member-world"), NOW.toISOString());
  assert.equal(await h.lastActiveAt("legacy-name-only"), OLD.toISOString());
  assert.equal(await h.lastActiveAt("different-member"), OLD.toISOString());
});

test("손상된 멤버 JSON은 방문자 권한을 주지 않고 소유자 활동도 막지 않는다", async (t) => {
  const h = await fixture(t);
  await h.world("owner-malformed", { trusted: "{broken" });
  await h.world("guest-malformed", { trusted: "{broken" });
  await h.world("object-not-array", { trusted: JSON.stringify({ uuid: GUEST }) });
  await h.world("invalid-uuid", { trusted: JSON.stringify([{ uuid: "not-a-uuid", name: "Broken" }]) });

  await h.record("main", [
    { uuid: OWNER, world: "owner-malformed" },
    { uuid: GUEST, world: "guest-malformed" },
    { uuid: GUEST, world: "object-not-array" },
    { uuid: "not-a-uuid", world: "invalid-uuid" },
    { uuid: "", world: "invalid-uuid" },
  ], NOW);

  assert.equal(await h.lastActiveAt("owner-malformed"), NOW.toISOString());
  for (const id of ["guest-malformed", "object-not-array", "invalid-uuid"]) {
    assert.equal(await h.lastActiveAt(id), OLD.toISOString());
  }
});

test("프로젝트 서버와 비활성·준비 중 월드는 활동으로 연장하지 않는다", async (t) => {
  const h = await fixture(t);
  await h.world("active");
  await h.world("archived", { status: "archived" });
  await h.world("provisioning", { status: "provisioning" });
  await h.world("no-folder", { folder: null });

  await h.record("project", [{ uuid: OWNER, world: "active" }], NOW);
  assert.equal(await h.lastActiveAt("active"), OLD.toISOString());
  assert.deepEqual(h.queries, []);
  await h.record("main", [
    { uuid: OWNER, world: "archived" },
    { uuid: OWNER, world: "provisioning" },
    { uuid: OWNER, world: "unknown-folder" },
  ], NOW);

  for (const id of ["active", "archived", "provisioning", "no-folder"]) {
    assert.equal(await h.lastActiveAt(id), OLD.toISOString());
  }
});

test("사용일이 없으면 채우고 계속 머물러도 5분마다 갱신하며 늦은 요청은 시간을 되돌리지 않는다", async (t) => {
  const h = await fixture(t);
  await h.world("staying", { activeAt: null });
  const players = [{ uuid: OWNER, world: "staying" }];
  await h.record("main", players, NOW);
  assert.equal(await h.lastActiveAt("staying"), NOW.toISOString());

  await h.record("main", players, new Date(NOW.getTime() + 299_999));
  assert.equal(await h.lastActiveAt("staying"), NOW.toISOString());
  assert.equal(h.queries.filter((operation) => operation === "updateMany").length, 1);

  const next = new Date(NOW.getTime() + 300_000);
  await h.record("main", players, next);
  assert.equal(await h.lastActiveAt("staying"), next.toISOString());
  await h.record("main", players, NOW);
  assert.equal(await h.lastActiveAt("staying"), next.toISOString());

  const continuing = new Date(NOW.getTime() + 600_000);
  await h.record("main", players, continuing);
  assert.equal(await h.lastActiveAt("staying"), continuing.toISOString());
});

test("일시적인 DB 쓰기 실패 뒤 다음 하트비트에서 즉시 재시도한다", async (t) => {
  const h = await fixture(t);
  await h.world("retry");
  let fail = true;
  h.beforeQuery((operation) => {
    if (operation === "updateMany" && fail) {
      fail = false;
      throw new Error("Transient database failure");
    }
  });
  const players = [{ uuid: OWNER, world: "retry" }];
  await assert.rejects(h.record("main", players, NOW), /Transient database failure/);
  assert.equal(await h.lastActiveAt("retry"), OLD.toISOString());
  await h.record("main", players, NOW);
  assert.equal(await h.lastActiveAt("retry"), NOW.toISOString());
});

test("조회 후 다른 요청이 갱신하거나 아카이브한 월드는 덮어쓰지 않는다", async (t) => {
  const h = await fixture(t);
  await h.world("newer-activity");
  await h.world("archived-during-query");
  const newer = new Date(NOW.getTime() + 60_000);
  h.beforeQuery(async (operation) => {
    if (operation !== "updateMany") return;
    await h.db.minecraftWorld.updateMany({ where: { id: "newer-activity" }, data: { last_active_at: newer } });
    await h.db.minecraftWorld.updateMany({ where: { id: "archived-during-query" }, data: { status: "archived" } });
  });

  await h.record("main", [
    { uuid: OWNER, world: "newer-activity" },
    { uuid: OWNER, world: "archived-during-query" },
  ], NOW);

  assert.equal(await h.lastActiveAt("newer-activity"), newer.toISOString());
  assert.equal(await h.lastActiveAt("archived-during-query"), OLD.toISOString());
  const archived = await h.db.minecraftWorld.findUniqueOrThrow({ where: { id: "archived-during-query" }, select: { status: true } });
  assert.equal(archived.status, "archived");
});
