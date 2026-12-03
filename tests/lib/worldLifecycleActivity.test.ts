import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(
  readFileSync(new URL("../../src/lib/worldLifecycle.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } },
).outputText;

type World = {
  id: string;
  mv_world: string;
  size_bytes: bigint;
  status: string;
  last_active_at: Date;
  backups: string | null;
  backup_path: string | null;
};
type Hooks = {
  afterCandidates?: (world: World) => void;
  afterBackup?: (world: World) => void;
  afterRecordBackup?: (world: World) => void;
  backupFails?: boolean;
  deleteFails?: boolean;
};

function harness(hooks: Hooks = {}) {
  const calls: string[] = [];
  const world: World = {
    id: "world", mv_world: "w_example", size_bytes: 0n, status: "active",
    last_active_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    backups: null, backup_path: null,
  };
  type InactiveWhere = { id?: string; status: { in: string[] }; last_active_at: { lt: Date } };
  const matchesInactive = (where: InactiveWhere) =>
    (!where.id || where.id === world.id) && where.status.in.includes(world.status) && world.last_active_at < where.last_active_at.lt;
  const model = {
    findMany: async ({ where }: { where: InactiveWhere | { status: string } }) => {
      if (typeof where.status === "string") return []; // 영구 삭제 대상 없음
      calls.push("candidates");
      const candidates = matchesInactive(where as InactiveWhere) ? [{ ...world }] : [];
      hooks.afterCandidates?.(world);
      return candidates;
    },
    findFirst: async ({ where }: { where: InactiveWhere }) => {
      calls.push("recheck");
      return matchesInactive(where) ? { id: world.id } : null;
    },
    findUnique: async () => ({ backups: world.backups, backup_path: world.backup_path }),
    updateMany: async ({ data }: { data: Pick<World, "backups" | "backup_path"> }) => {
      calls.push("record-backup");
      Object.assign(world, data);
      hooks.afterRecordBackup?.(world);
      return { count: 1 };
    },
    update: async ({ data }: { data: { status: string } }) => {
      calls.push("archive");
      Object.assign(world, data);
      return world;
    },
  };
  const deps: Record<string, unknown> = {
    fs: { promises: { unlink: async () => { throw new Error("Unexpected file deletion"); } } },
    "@/lib/prisma": { prisma: { minecraftWorld: model } },
    "@/lib/mcServerDir": { MC_SERVER_DIR: "isolated" },
    "@/lib/worldBackupTrash": { quarantineBackup: async () => { throw new Error("Unexpected backup removal"); } },
    "@/lib/worldBackupRetention": {
      normalizeBackupKind: () => "current",
      applyBackupRetention: (keep: unknown[]) => ({ keep }),
    },
    "@/lib/minecraft": {
      backupMinecraftWorld: async () => {
        calls.push("backup");
        hooks.afterBackup?.(world);
        return hooks.backupFails ? { success: false } : { success: true, backupPath: "saved.zip", zipBytes: 1 };
      },
      deleteMinecraftWorld: async () => {
        calls.push("server-delete");
        return { success: !hooks.deleteFails };
      },
    },
  };
  const lifecycle = {} as {
    archiveWorld: (world: World) => Promise<boolean>;
    sweepWorlds: () => Promise<{ archived: number; purged: number; errors: number }>;
  };
  runInNewContext(compiled, {
    exports: lifecycle,
    require: (id: string) => {
      if (id in deps) return deps[id];
      if (id === "node:path") return require(id);
      throw new Error(`Unexpected dependency: ${id}`);
    },
    console, Date,
  });
  return { lifecycle, world, calls };
}

test("자동 정리 후보 조회 뒤 사용일이 갱신되면 백업 전에 건너뛴다", async () => {
  const h = harness({ afterCandidates: (world) => { world.last_active_at = new Date(); } });
  assert.deepEqual({ ...await h.lifecycle.sweepWorlds() }, { archived: 0, purged: 0, errors: 0 });
  assert.deepEqual(h.calls, ["candidates", "recheck"]);
  assert.equal(h.world.status, "active");
});

for (const stage of ["afterBackup", "afterRecordBackup"] as const) {
  test(`자동 정리 ${stage} 중 사용일이 갱신되면 서버 삭제를 건너뛴다`, async () => {
    const h = harness({ [stage]: (world: World) => { world.last_active_at = new Date(); } });
    assert.deepEqual({ ...await h.lifecycle.sweepWorlds() }, { archived: 0, purged: 0, errors: 0 });
    assert.deepEqual(h.calls, ["candidates", "recheck", "backup", "record-backup", "recheck"]);
    assert.equal(h.world.status, "active");
    assert.equal(h.world.backup_path, "saved.zip");
  });
}

for (const stage of ["afterCandidates", "afterBackup"] as const) {
  test(`자동 정리 ${stage} 중 상태가 변경되면 서버 삭제를 건너뛴다`, async () => {
    const h = harness({ [stage]: (world: World) => { world.status = "archived"; } });
    assert.deepEqual({ ...await h.lifecycle.sweepWorlds() }, { archived: 0, purged: 0, errors: 0 });
    assert.equal(h.calls.includes("server-delete"), false);
    assert.equal(h.calls.includes("archive"), false);
  });
}

test("계속 미사용 상태인 월드는 백업과 서버 삭제 후 정상 아카이브한다", async () => {
  const h = harness();
  assert.deepEqual({ ...await h.lifecycle.sweepWorlds() }, { archived: 1, purged: 0, errors: 0 });
  assert.deepEqual(h.calls, ["candidates", "recheck", "backup", "record-backup", "recheck", "server-delete", "archive"]);
  assert.equal(h.world.status, "archived");
});

for (const failure of ["backupFails", "deleteFails"] as const) {
  test(`자동 정리 ${failure}는 건너뛰기와 구분해 오류로 집계한다`, async () => {
    const h = harness({ [failure]: true });
    assert.deepEqual({ ...await h.lifecycle.sweepWorlds() }, { archived: 0, purged: 0, errors: 1 });
    assert.equal(h.world.status, "active");
  });
}

test("수동 또는 용량 초과 비활성화는 최근 사용일과 무관하게 기존 동작을 유지한다", async () => {
  const h = harness();
  h.world.last_active_at = new Date();
  assert.equal(await h.lifecycle.archiveWorld(h.world), true);
  assert.deepEqual(h.calls, ["backup", "record-backup", "server-delete", "archive"]);
  assert.equal(h.world.status, "archived");
});
