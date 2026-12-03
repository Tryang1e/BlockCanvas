// 기존 월드 백업 목록을 현재 보존 정책으로 정규화한다.
// 기본은 dry-run. --apply 는 웹 정지 후 실행: DB 스냅샷 → 목록 갱신 → 초과 파일 격리(복구 가능).
import { createClient } from "@libsql/client";
import { mkdir, stat, rename, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyBackupRetention,
  normalizeBackupKind,
} from "../src/lib/worldBackupRetention.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const database = path.join(root, "dev.db");
const auditDir = path.join(root, "backups");
const managedBackupRoot = path.resolve(
  root,
  "MC_SER",
  "Server",
  "plugins",
  "BlockCanvasLink",
  "backups",
);
const apply = process.argv.includes("--apply");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const db = createClient({ url: `file:${database}` });

function parseEntries(value) {
  let parsed = [];
  try {
    const candidate = JSON.parse(String(value || "[]"));
    if (Array.isArray(candidate)) parsed = candidate;
  } catch {
    throw new Error("invalid backups JSON");
  }
  return parsed
    .filter((entry) => entry && typeof entry === "object" && entry.path)
    .map((entry) => ({
      ...entry,
      path: String(entry.path),
      ts: Number(entry.ts) || 0,
      bytes: Number(entry.bytes) || 0,
      kind: normalizeBackupKind(entry.kind, String(entry.path)),
    }));
}

function latestRestorable(entries) {
  return entries.find((entry) => entry.kind === "current")
    ?? entries.find((entry) => entry.kind === "conversion-recovery")
    ?? entries.find((entry) => entry.kind === "legacy-original")
    ?? null;
}

async function isManagedBackupPath(filePath) {
  const relative = path.relative(await realpath(managedBackupRoot), await realpath(filePath));
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}

try {
  await mkdir(auditDir, { recursive: true });
  const rows = await db.execute(
    "SELECT id, name, mv_world, backups, backup_path, last_backup_at FROM MinecraftWorld WHERE backups IS NOT NULL",
  );
  const changes = [];
  for (const row of rows.rows) {
    const entries = parseEntries(row.backups);
    const retention = applyBackupRetention(entries);
    if (retention.removed.length === 0 && JSON.stringify(entries) === JSON.stringify(retention.keep)) continue;
    const restorable = latestRestorable(retention.keep);
    const latestCurrent = retention.keep.find((entry) => entry.kind === "current");
    changes.push({
      id: String(row.id),
      name: String(row.name),
      mvWorld: String(row.mv_world || ""),
      beforeCount: entries.length,
      afterCount: retention.keep.length,
      beforeBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
      afterBytes: retention.keep.reduce((sum, entry) => sum + entry.bytes, 0),
      keep: retention.keep,
      removed: retention.removed,
      backupPath: restorable?.path ?? null,
      lastBackupAt: latestCurrent ? new Date(latestCurrent.ts).toISOString() : null,
    });
  }

  const summary = {
    mode: apply ? "apply" : "dry-run",
    affectedWorlds: changes.length,
    beforeCount: changes.reduce((sum, change) => sum + change.beforeCount, 0),
    afterCount: changes.reduce((sum, change) => sum + change.afterCount, 0),
    removableBytes: changes.reduce((sum, change) => sum + change.beforeBytes - change.afterBytes, 0),
    worlds: changes.map((change) => ({
      id: change.id,
      name: change.name,
      mvWorld: change.mvWorld,
      beforeCount: change.beforeCount,
      afterCount: change.afterCount,
      removableBytes: change.beforeBytes - change.afterBytes,
      remove: change.removed.map((entry) => entry.path),
    })),
  };

  if (!apply) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const databaseBackup = path.join(auditDir, `pre-world-backup-retention-${stamp}.db`);
    await db.execute(`VACUUM INTO '${databaseBackup.replaceAll("'", "''").replaceAll("\\", "/")}'`);
    if (changes.length) {
      await db.batch(changes.map((change) => ({
        sql: "UPDATE MinecraftWorld SET backups = ?, backup_path = ?, last_backup_at = ? WHERE id = ?",
        args: [JSON.stringify(change.keep), change.backupPath, change.lastBackupAt, change.id],
      })), "write");
    }

    const quarantined = [];
    const quarantineRoot = path.join(auditDir,`world-backup-retention-quarantine-${stamp}`);
    const skipped = [];
    for (const change of changes) {
      for (const entry of change.removed) {
        for (const candidate of [entry.path, entry.logPath].filter(Boolean)) {
          try {
            if (!await isManagedBackupPath(candidate)) {
              skipped.push({ path: candidate, reason: "outside_managed_backup_root" });
              continue;
            }
            const info = await stat(candidate);
            const destination = path.join(quarantineRoot,change.id,path.basename(candidate));
            await mkdir(path.dirname(destination),{recursive:true});
            await rename(candidate,destination);
            quarantined.push({ path: candidate, quarantinedTo:destination, bytes: info.size });
          } catch (error) {
            skipped.push({ path: candidate, reason: error?.code || String(error) });
          }
        }
      }
    }

    const audit = { ...summary, databaseBackup, quarantined, skipped };
    const auditPath = path.join(auditDir, `world-backup-retention-${stamp}.json`);
    await writeFile(auditPath, JSON.stringify(audit, null, 2), "utf8");
    console.log(JSON.stringify({
      ...summary,
      databaseBackup,
      auditPath,
      quarantinedFiles: quarantined.length,
      quarantinedBytes: quarantined.reduce((sum, entry) => sum + entry.bytes, 0),
      skippedFiles: skipped.length,
      quarantineRoot,
    }, null, 2));
  }
} finally {
  db.close();
}
