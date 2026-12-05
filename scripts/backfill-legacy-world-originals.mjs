import { createClient } from "@libsql/client";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";

const apply = process.argv.includes("--apply");
const root = process.cwd();
const database = path.join(root, "dev.db");
const archiveDir = path.join(
  root,
  "backups",
  "pre-26.2-userdata-2026-09-28T02-33-22-137Z",
  "worlds-active",
);
const db = createClient({ url: `file:${database}` });

try {
  const archives = (await readdir(archiveDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^w_[a-z0-9]+\.zip$/i.test(entry.name));
  const rows = await db.execute(
    "SELECT id, mv_world, backups FROM MinecraftWorld WHERE mv_world IS NOT NULL",
  );
  const byWorld = new Map(rows.rows.map((row) => [String(row.mv_world), row]));
  const updates = [];

  for (const archive of archives) {
    const folder = archive.name.slice(0, -4);
    const row = byWorld.get(folder);
    if (!row) continue;
    const archivePath = path.join(archiveDir, archive.name);
    const info = await stat(archivePath);
    let backups = [];
    try {
      const parsed = JSON.parse(String(row.backups || "[]"));
      if (Array.isArray(parsed)) backups = parsed;
    } catch {
      throw new Error(`invalid backups JSON: ${folder}`);
    }
    if (backups.some((item) => item?.kind === "legacy-original" && item?.path === archivePath)) continue;
    backups = backups.filter((item) => item?.kind !== "legacy-original");
    backups.push({
      path: archivePath,
      ts: Math.trunc(info.mtimeMs),
      bytes: info.size,
      kind: "legacy-original",
      format: "minecraft-java-1.21.11",
      targetVersion: "1.21.11",
      sourceDataVersion: 4671,
      warnings: ["original_pre_26.2_snapshot; shared_player_data_excluded"],
    });
    backups.sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0));
    updates.push({ id: String(row.id), folder, backups: JSON.stringify(backups) });
  }

  if (!apply) {
    console.log(JSON.stringify({ mode: "dry-run", matched: updates.length, worlds: updates.map((u) => u.folder) }, null, 2));
  } else {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(root, "backups", `pre-legacy-original-backfill-${stamp}.db`);
    const escaped = backupPath.replaceAll("'", "''");
    await db.execute(`VACUUM INTO '${escaped}'`);
    if (updates.length) {
      await db.batch(
        updates.map((update) => ({
          sql: "UPDATE MinecraftWorld SET backups = ? WHERE id = ?",
          args: [update.backups, update.id],
        })),
        "write",
      );
    }
    console.log(JSON.stringify({ mode: "applied", updated: updates.length, databaseBackup: backupPath }, null, 2));
  }
} finally {
  db.close();
}
