"use server";

import { promises as fs } from "fs";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireStaff, requireSuperAdmin } from "@/lib/admin-auth";
import { backupCore, type WorldActor } from "@/lib/worldManage";
import { archiveWorld, unlinkAllBackups } from "@/lib/worldLifecycle";
import { importMinecraftWorld, deleteMinecraftWorld } from "@/lib/minecraft";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";

// 전역 월드 관리 콘솔 액션 — 소유자 게이트를 우회하는 관리자 대행(강제 백업/아카이브/복구/삭제 + 쿼터 재평가).
// 열람·백업·아카이브·복구·재평가 = staff. 영구 삭제 = super 전용(파괴적).

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

async function loadWorldWithOwner(worldId: string) {
  return prisma.minecraftWorld.findUnique({
    where: { id: worldId },
    include: {
      owner: {
        select: {
          id: true, role: true, minecraft_uuid: true, minecraft_username: true,
          creator_name: true, world_quota_state: true, subscription_until: true,
        },
      },
    },
  });
}

/** 관리자 대행 강제 백업 — 24h 제한·권한 게이트 무시(backupCore force). */
export async function adminBackupWorld(worldId: string) {
  try {
    const admin = await requireStaff();
    const world = await loadWorldWithOwner(worldId);
    if (!world) return { error: "월드를 찾을 수 없습니다." };
    const res = await backupCore(world.owner as WorldActor, worldId, { force: true });
    if (!res.success) return { error: res.error || "백업 실패" };
    await audit(admin, "ADMIN_WORLD_BACKUP", worldId, `${world.owner.creator_name}/${world.name} 강제 백업`);
    revalidatePath("/adminpage/worlds");
    return { success: true, message: `'${world.name}' 백업 완료.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "백업 실패" };
  }
}

/** 관리자 대행 아카이브(비활성화) — 백업 후 서버에서 내림. */
export async function adminArchiveWorld(worldId: string) {
  try {
    const admin = await requireStaff();
    const world = await loadWorldWithOwner(worldId);
    if (!world) return { error: "월드를 찾을 수 없습니다." };
    if (world.status !== "active") return { error: "활성 월드만 아카이브할 수 있습니다." };
    const ok = await archiveWorld(world);
    if (!ok) return { error: "아카이브 실패 (백업/서버 연결 확인)" };
    await prisma.notification
      .create({
        data: { recipient_id: world.owner_id, sender_name: admin, category: "moderation", title: "월드 보관 처리", body: `월드 '${world.name}' 이(가) 관리자에 의해 보관(비활성) 처리되었습니다.` },
      })
      .catch(() => {});
    await audit(admin, "ADMIN_WORLD_ARCHIVE", worldId, `${world.owner.creator_name}/${world.name}`);
    revalidatePath("/adminpage/worlds");
    return { success: true, message: `'${world.name}' 을(를) 보관 처리했습니다.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "아카이브 실패" };
  }
}

/** 관리자 대행 복구 — 보관 월드를 최신 백업으로 활성화(소유자 보유한도 검사는 관리자 재량으로 생략). */
export async function adminRestoreWorld(worldId: string) {
  try {
    const admin = await requireStaff();
    const world = await loadWorldWithOwner(worldId);
    if (!world) return { error: "월드를 찾을 수 없습니다." };
    if (world.status !== "archived") return { error: "보관된 월드만 복구할 수 있습니다." };
    if (!world.mv_world || !world.backup_path) return { error: "복구할 백업이 없습니다." };

    const res = await importMinecraftWorld(world.mv_world, world.backup_path, world.border);
    if (!res.success) return { error: res.error || "복구 실패 (서버 연결 확인)" };

    await prisma.minecraftWorld.update({
      where: { id: world.id },
      data: {
        status: "active",
        archived_at: null,
        last_active_at: new Date(),
        size_bytes: BigInt(res.sizeBytes ?? Number(world.size_bytes)),
        version: res.version ?? world.version,
      },
    });
    try { await evaluateQuota(world.owner_id); } catch { /* 평가 실패 무시 */ }
    await prisma.notification
      .create({
        data: { recipient_id: world.owner_id, sender_name: admin, category: "system", title: "월드 복구 완료", body: `월드 '${world.name}' 이(가) 관리자에 의해 복구되었습니다.` },
      })
      .catch(() => {});
    await audit(admin, "ADMIN_WORLD_RESTORE", worldId, `${world.owner.creator_name}/${world.name}`);
    revalidatePath("/adminpage/worlds");
    return { success: true, message: `'${world.name}' 을(를) 복구했습니다.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "복구 실패" };
  }
}

/** 관리자 영구 삭제(super 전용) — 서버 폴더 + 백업 zip + DB 레코드 제거. 사유 필수(소유자 통지). */
export async function adminDeleteWorld(worldId: string, reason: string) {
  try {
    const admin = await requireSuperAdmin();
    if (!reason || !reason.trim()) return { error: "삭제 사유를 입력해주세요(소유자에게 안내)." };
    const world = await loadWorldWithOwner(worldId);
    if (!world) return { error: "월드를 찾을 수 없습니다." };

    if (world.mv_world) await deleteMinecraftWorld(world.mv_world);
    await unlinkAllBackups(world.backups);
    if (world.backup_path) await fs.unlink(world.backup_path).catch(() => {});
    await prisma.minecraftWorld.delete({ where: { id: world.id } });
    try { await evaluateQuota(world.owner_id); } catch { /* 평가 실패 무시 */ }

    await prisma.notification
      .create({
        data: { recipient_id: world.owner_id, sender_name: admin, category: "moderation", title: "월드 삭제", body: `월드 '${world.name}' 이(가) 관리자에 의해 삭제되었습니다.\n사유: ${reason.trim()}` },
      })
      .catch(() => {});
    await audit(admin, "ADMIN_WORLD_DELETE", worldId, `${world.owner.creator_name}/${world.name} · ${reason.trim()}`);
    revalidatePath("/adminpage/worlds");
    return { success: true, message: `'${world.name}' 을(를) 영구 삭제했습니다.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "삭제 실패" };
  }
}

/** 탐방 공유 정지/해제 — 소유자 토글과 무관하게 목록에서 숨김/복원. */
export async function adminSetExploreSuspended(worldId: string, suspended: boolean) {
  try {
    const admin = await requireStaff();
    const world = await loadWorldWithOwner(worldId);
    if (!world) return { error: "월드를 찾을 수 없습니다." };
    await prisma.minecraftWorld.update({ where: { id: worldId }, data: { explore_suspended: suspended } });
    await audit(admin, suspended ? "ADMIN_EXPLORE_SUSPEND" : "ADMIN_EXPLORE_UNSUSPEND", worldId, `${world.owner.creator_name}/${world.name}`);
    revalidatePath("/adminpage/worlds");
    return { success: true, message: suspended ? "탐방 공유를 정지했습니다." : "탐방 공유 정지를 해제했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

/** 쿼터 재평가 — 잘못 잠긴(locked) 유저 복구·상태 동기화. 사용량이 쿼터 내면 자동으로 잠금 해제된다. */
export async function adminReevaluateQuota(ownerId: string) {
  try {
    const admin = await requireStaff();
    const owner = await prisma.profile.findUnique({ where: { id: ownerId }, select: { creator_name: true } });
    if (!owner) return { error: "대상 회원을 찾을 수 없습니다." };
    const res = await evaluateQuota(ownerId);
    await audit(admin, "ADMIN_QUOTA_REEVALUATE", ownerId, `${owner.creator_name} → ${res.state}`);
    revalidatePath("/adminpage/worlds");
    return { success: true, message: `재평가 완료: 상태 ${res.state}`, state: res.state };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "재평가 실패" };
  }
}
