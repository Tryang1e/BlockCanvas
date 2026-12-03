import { promises as fs } from "fs";
import path from "node:path";
import {MC_SERVER_DIR} from "@/lib/mcServerDir";
import {quarantineBackup} from "@/lib/worldBackupTrash";
import { prisma } from "@/lib/prisma";
import { backupMinecraftWorld, deleteMinecraftWorld } from "@/lib/minecraft";
import type { MinecraftWorld } from "@prisma/client";
import {
  applyBackupRetention,
  normalizeBackupKind,
  type BackupEntry,
  type BackupKind,
} from "@/lib/worldBackupRetention";

export {
  MAX_BACKUPS,
  MAX_LEGACY_ORIGINALS,
  type BackupEntry,
  type BackupKind,
} from "@/lib/worldBackupRetention";

// 월드 수명주기(사용자 결정 2026-06-16): 사용 시 자동 갱신 + 수동 비활성화.
//  - 마지막 사용(last_active_at)으로부터 30일 미사용 → 자동 아카이브(백업 zip 보관 + 서버에서 제거, status=archived)
//  - 수동 "비활성화"(deactivateWorld) → 즉시 아카이브
//  - 아카이브된 지(archived_at) 90일 경과 → 영구 삭제(백업 zip + DB 레코드 삭제)
export const RENEW_DAYS = 30;
export const PURGE_DAYS = 90;

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 24 * 60 * 60 * 1000);
}

// ===== 백업 리스트(최신순) =====
// 일반/변환/실패 복구/삽입 원본 합계 최대 5개. 최신 복구 원본은 우선 보호한다.

export function parseBackupList(json: string | null | undefined): BackupEntry[] {
  if (!json) return [];
  try {
    const p = JSON.parse(json);
    return Array.isArray(p)
      ? p.map((raw: unknown): BackupEntry | null => {
          if (!raw || typeof raw !== "object") return null;
          const b = raw as Record<string, unknown>;
          const path = String(b.path ?? "");
          if (!path) return null;
          const kind: BackupKind = normalizeBackupKind(b.kind, path);
          return {
            path,
            ts: Number(b.ts) || 0,
            bytes: Number(b.bytes) || 0,
            kind,
            ...(typeof b.format === "string" ? { format: b.format } : {}),
            ...(typeof b.sha256 === "string" ? { sha256: b.sha256 } : {}),
            ...(typeof b.targetVersion === "string" ? { targetVersion: b.targetVersion } : {}),
            ...(typeof b.sourceDataVersion === "number" ? { sourceDataVersion: b.sourceDataVersion } : {}),
            ...(Array.isArray(b.warnings) ? { warnings: b.warnings.filter((v): v is string => typeof v === "string") } : {}),
            ...(typeof b.logPath === "string" ? { logPath: b.logPath } : {}),
          };
        }).filter((b): b is BackupEntry => b !== null)
      : [];
  } catch {
    return [];
  }
}

/** 합계 5개 제한. CAS 재시도로 동시 요청이 서로의 새 백업 목록을 덮어쓰지 못하게 한다. */
export async function recordBackup(
  worldId: string,
  newPath: string,
  bytes: number,
  meta: Partial<Omit<BackupEntry, "path" | "bytes">> = {},
  options: { dropKinds?: BackupKind[] } = {},
): Promise<BackupEntry[]> {
  for (let attempt = 0; attempt < 8; attempt++) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId }, select: { backups: true, backup_path: true } });
  if (!world) throw new Error("백업 대상 월드를 찾을 수 없습니다.");
  const dropKinds = new Set(options.dropKinds ?? []);
  const previous = parseBackupList(world?.backups);
  const list = previous.filter((b) => b.path !== newPath && !dropKinds.has(b.kind));
  const entry: BackupEntry = {
    path: newPath,
    ts: meta.kind === "legacy-original" ? (meta.ts ?? Date.now())
      : Math.max(meta.ts ?? Date.now(),...previous.map(b=>b.ts),0) + 1,
    bytes,
    kind: meta.kind ?? "current",
    ...(meta.format ? { format: meta.format } : {}),
    ...(meta.sha256 ? { sha256: meta.sha256 } : {}),
    ...(meta.targetVersion ? { targetVersion: meta.targetVersion } : {}),
    ...(meta.sourceDataVersion !== undefined ? { sourceDataVersion: meta.sourceDataVersion } : {}),
    ...(meta.warnings ? { warnings: meta.warnings } : {}),
    ...(meta.logPath ? { logPath: meta.logPath } : {}),
  };
  list.unshift(entry);
  const { keep } = applyBackupRetention(list);
  const keepPaths = new Set(keep.map((backup) => backup.path));
  const removed = previous.filter((backup) => !keepPaths.has(backup.path));
  const latestRestorable = keep.find((backup) => backup.kind === "current")
    ?? keep.find((backup) => backup.kind === "conversion-recovery")
    ?? keep.find((backup) => backup.kind === "legacy-original");

  // DB를 먼저 갱신한다. 파일부터 삭제하면 DB 갱신 실패 시 복구 목록이 사라진 파일을 가리킨다.
  const committed = await prisma.minecraftWorld.updateMany({
    where: { id: worldId, backups: world.backups },
    data: {
      backups: JSON.stringify(keep),
      backup_path: latestRestorable?.path ?? null,
    },
  });
  if (!committed.count) continue;
  for (const backup of removed) {
    try { await quarantineBackup(backup,path.join(MC_SERVER_DIR,"plugins","BlockCanvasLink","backups")); }
    catch (error) {console.warn("[world-backup-retention] 격리 보관 실패",error);}
  }
  return keep;
  }
  throw new Error("다른 백업 작업과 충돌했습니다. 잠시 후 다시 시도해 주세요.");
}

/** 월드의 모든 백업 zip 을 디스크에서 삭제(영구삭제/하드삭제 시). */
export async function unlinkAllBackups(json: string | null | undefined) {
  for (const b of parseBackupList(json)) {
    try { await fs.unlink(b.path); } catch { /* ignore */ }
    if (b.logPath) try { await fs.unlink(b.logPath); } catch { /* ignore */ }
  }
}

/** 만료된 활성 월드를 아카이브: 백업 zip 생성(리스트 기록) 후 서버에서 제거(파일은 zip 으로만 남음). */
export async function archiveWorld(world: Pick<MinecraftWorld, "id" | "mv_world" | "size_bytes">): Promise<boolean> {
  return await archiveWorldChecked(world) === "archived";
}

async function archiveWorldChecked(
  world: Pick<MinecraftWorld, "id" | "mv_world" | "size_bytes">,
  inactiveBefore?: Date,
): Promise<"archived" | "skipped" | "failed"> {
  // 자동 정리에서만 최신 활동을 다시 확인한다. 수동/용량 초과 비활성화는 미사용 기간과 무관하다.
  const stillInactive = async () => !inactiveBefore || !!await prisma.minecraftWorld.findFirst({
    where: {
      id: world.id,
      status: { in: ["active", "provisioning"] },
      last_active_at: { lt: inactiveBefore },
    },
    select: { id: true },
  });
  if (!await stillInactive()) return "skipped";

  if (world.mv_world) {
    // 1) 백업(복구 원본). 실패하면 데이터 보존을 위해 삭제하지 않고 다음 스윕으로 미룬다.
    const b = await backupMinecraftWorld(world.mv_world);
    if (!b.success || !b.backupPath) return "failed";
    await recordBackup(world.id, b.backupPath, b.zipBytes ?? 0, {
      kind: "current", format: b.format, sha256: b.sha256,
    }); // backups 리스트 + backup_path 갱신
    // 후보 조회/백업 도중 갱신된 사용일을 반영한다. 외부 삭제 호출까지 원자적으로 잠그지는 않는다.
    if (!await stillInactive()) return "skipped";
    // 2) 서버 제거가 확정된 뒤에만 아카이브한다. 진행 중 삽입/복원의 lease 또는 응답 유실을 존중한다.
    // 서버 폴더만 내리고 권장 다운로드 버전은 남긴다. 복구 시 백업 manifest와 함께 이중으로 복원된다.
    const removed = await deleteMinecraftWorld(world.mv_world, true);
    if (!removed.success) return "failed";
  }
  await prisma.minecraftWorld.update({
    where: { id: world.id },
    data: { status: "archived", archived_at: new Date() },
  });
  return "archived";
}

/** 아카이브가 만료된 월드를 영구 삭제: 모든 백업 zip + 서버 잔여 폴더 + DB 레코드 제거. */
export async function purgeWorld(world: Pick<MinecraftWorld, "id" | "mv_world" | "backup_path" | "backups">): Promise<void> {
  // 서버가 원본 ZIP을 사용 중일 수 있으므로 삭제 확인 전에 백업이나 DB를 먼저 지우지 않는다.
  if (world.mv_world) {
    const removed = await deleteMinecraftWorld(world.mv_world);
    if (!removed.success) throw new Error("서버 월드 삭제 결과를 확인하지 못해 백업과 기록을 보존했습니다.");
  }
  await unlinkAllBackups(world.backups);
  if (world.backup_path) {
    try { await fs.unlink(world.backup_path); } catch { /* 리스트에 없던 레거시 경로 대비 */ }
  }
  await prisma.minecraftWorld.delete({ where: { id: world.id } });
}

/**
 * 수명주기 스윕(스케줄러가 주기 호출). 30일 미사용 → 아카이브, 90일 미사용 → 영구 삭제.
 * 외부 MC 서버 호출이 섞여 있어 best-effort; 실패 건은 다음 스윕에서 재시도된다.
 */
export async function sweepWorlds(): Promise<{ archived: number; purged: number; errors: number }> {
  let archived = 0;
  let purged = 0;
  let errors = 0;

  // 1) 아카이브 대상: 활성 + 30일 미사용
  const inactiveBefore = daysAgo(RENEW_DAYS);
  const toArchive = await prisma.minecraftWorld.findMany({
    where: { status: { in: ["active", "provisioning"] }, last_active_at: { lt: inactiveBefore } },
    select: { id: true, mv_world: true, size_bytes: true },
  });
  for (const w of toArchive) {
    try {
      const result = await archiveWorldChecked(w, inactiveBefore);
      if (result === "archived") archived++;
      else if (result === "failed") errors++;
    } catch { errors++; }
  }

  // 2) 영구 삭제 대상: 아카이브된 지 90일 경과(아카이브 후 90일 보관 → 삭제)
  const toPurge = await prisma.minecraftWorld.findMany({
    where: { status: "archived", archived_at: { lt: daysAgo(PURGE_DAYS) } },
    select: { id: true, mv_world: true, backup_path: true, backups: true },
  });
  for (const w of toPurge) {
    try {
      await purgeWorld(w);
      purged++;
    } catch { errors++; }
  }

  return { archived, purged, errors };
}
