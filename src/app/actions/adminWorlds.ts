"use server";

import { promises as fs } from "fs";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireStaff, requireSuperAdmin } from "@/lib/admin-auth";
import { backupCore, type WorldActor } from "@/lib/worldManage";
import { archiveWorld, unlinkAllBackups } from "@/lib/worldLifecycle";
import { importMinecraftWorld, deleteMinecraftWorld, cancelAuction } from "@/lib/minecraft";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { walkSchematics, deletePlayerSchematic } from "@/lib/schematics";
import { formatBytes } from "@/lib/worldQuota";
import { getThrottleStats } from "@/lib/uploadThrottle";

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

// ── 플롯 경매·양도 감독(#33) — 진행 중 경매 일람 + 강제 취소 + 양도 대기 감사 ──
export async function adminListPlotSupervision() {
  try {
    await requireStaff();
    const [auctions, transfers] = await Promise.all([
      prisma.minecraftPlot.findMany({
        where: { auction_price: { not: null } },
        orderBy: { updated_at: "desc" },
        take: 200,
        select: { id: true, plot_id: true, world: true, alias: true, auction_price: true, owner: { select: { id: true, creator_name: true } } },
      }),
      prisma.pendingTransfer.findMany({
        where: { status: "pending" },
        orderBy: { created_at: "desc" },
        take: 200,
        select: { id: true, plot_id: true, world: true, target_name: true, created_at: true, from: { select: { id: true, creator_name: true } } },
      }),
    ]);
    return {
      success: true as const,
      auctions: auctions.map((a) => ({ cacheId: a.id, plotId: a.plot_id, world: a.world, alias: a.alias, price: a.auction_price ?? 0, ownerId: a.owner.id, ownerName: a.owner.creator_name })),
      transfers: transfers.map((t) => ({ id: t.id, plotId: t.plot_id, world: t.world, target: t.target_name, fromId: t.from.id, fromName: t.from.creator_name, at: t.created_at.getTime() })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), auctions: [], transfers: [] };
  }
}

/** 경매 강제 취소 — 판매자 uuid 로 대행 취소(플러그인 /api/plot/auction/cancel) 후 웹 캐시 정리. */
export async function adminCancelPlotAuction(cacheId: string, reason?: string) {
  try {
    const admin = await requireStaff();
    const plot = await prisma.minecraftPlot.findUnique({
      where: { id: cacheId },
      select: { plot_id: true, world: true, auction_price: true, owner: { select: { id: true, creator_name: true, minecraft_uuid: true } } },
    });
    if (!plot) return { error: "플롯을 찾을 수 없습니다." };
    if (plot.auction_price == null) return { error: "경매 중이 아닌 플롯입니다." };
    if (!plot.owner.minecraft_uuid) return { error: "소유자 마크 미연동 — 인게임 취소 불가." };

    const res = await cancelAuction(plot.plot_id, plot.owner.minecraft_uuid, plot.world);
    if (!res.success) return { error: `인게임 경매 취소 실패(서버 오프라인/권한). status=${res.status}` };
    // 웹 캐시 정리(플러그인이 역동기화하지만 즉시 반영).
    await prisma.minecraftPlot.update({ where: { id: cacheId }, data: { auction_price: null } }).catch(() => {});
    await prisma.notification
      .create({ data: { recipient_id: plot.owner.id, sender_name: admin, category: "moderation", title: "플롯 경매 취소", body: `플롯 ${plot.plot_id} 경매가 관리자에 의해 취소되었습니다.${reason ? `\n사유: ${reason}` : ""}` } })
      .catch(() => {});
    await audit(admin, "PLOT_AUCTION_CANCEL", cacheId, `${plot.owner.creator_name}/${plot.plot_id} · ${reason || "관리자 취소"}`);
    revalidatePath("/adminpage/plots");
    return { success: true, message: "경매를 강제 취소했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "취소 실패" };
  }
}

// ── 스키매틱 클라우드 파일 감사(#37) — 저작권 위반 파일 테이크다운·용량 조사 ──
export async function adminListUserSchematics(userId: string) {
  try {
    await requireStaff();
    const p = await prisma.profile.findUnique({ where: { id: userId }, select: { minecraft_uuid: true } });
    if (!p) return { success: false as const, error: "회원을 찾을 수 없습니다.", files: [] };
    if (!p.minecraft_uuid) return { success: false as const, error: "마크 미연동 회원입니다.", files: [] };
    const files = await walkSchematics(p.minecraft_uuid);
    return {
      success: true as const,
      files: files.slice(0, 500).map((f) => ({ name: f.name, path: f.path, sizeLabel: formatBytes(f.bytes), bytes: f.bytes, mtime: f.mtime })),
      total: files.length,
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), files: [] };
  }
}

/** 스키매틱 파일 삭제(관리자 테이크다운) — 사유 필수(소유자 통지). 삭제 후 쿼터 재평가. */
export async function adminDeleteUserSchematic(userId: string, relPath: string, reason: string) {
  try {
    const admin = await requireStaff();
    if (!reason || !reason.trim()) return { error: "삭제 사유를 입력해주세요(소유자 안내)." };
    const p = await prisma.profile.findUnique({ where: { id: userId }, select: { minecraft_uuid: true, creator_name: true } });
    if (!p) return { error: "회원을 찾을 수 없습니다." };
    if (!p.minecraft_uuid) return { error: "마크 미연동 회원입니다." };
    const ok = await deletePlayerSchematic(p.minecraft_uuid, relPath);
    if (!ok) return { error: "파일을 찾을 수 없거나 삭제에 실패했습니다." };
    try { await evaluateQuota(userId); } catch { /* 평가 실패 무시 */ }
    await prisma.notification
      .create({ data: { recipient_id: userId, sender_name: admin, category: "moderation", title: "스키매틱 파일 삭제", body: `클라우드 스키매틱 '${relPath}' 이(가) 관리자에 의해 삭제되었습니다.\n사유: ${reason.trim()}` } })
      .catch(() => {});
    await audit(admin, "SCHEMATIC_DELETE", userId, `${p.creator_name}/${relPath} · ${reason.trim()}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return { success: true, message: "스키매틱 파일을 삭제했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "삭제 실패" };
  }
}

// ── 전송 스로틀 모니터(#40) — 활성 업로드/다운로드 세션·대역 현황(단일 프로세스 인메모리) ──
export async function adminGetTransferStats() {
  try {
    await requireSuperAdmin();
    const stats = getThrottleStats();
    // 활성 세션의 userKey(프로필 id)를 이름으로 해석.
    const ids = [
      ...(stats.upload.active?.users.map((u) => u.user) ?? []),
      ...(stats.download.active?.users.map((u) => u.user) ?? []),
    ];
    const profiles = ids.length
      ? await prisma.profile.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, creator_name: true } })
      : [];
    const nameById = new Map(profiles.map((p) => [p.id, p.creator_name]));
    const mapDir = (d: { configuredBps: number; active: { rateBps: number; tokens: number; activeSessions: number; anonSessions: number; users: { user: string; sessions: number; weight: number }[] } | null }) => ({
      configuredMbps: d.configuredBps > 0 ? +(d.configuredBps / 1048576).toFixed(1) : 0,
      active: d.active
        ? {
            rateMbps: +(d.active.rateBps / 1048576).toFixed(1),
            activeSessions: d.active.activeSessions,
            anonSessions: d.active.anonSessions,
            users: d.active.users.map((u) => ({ name: nameById.get(u.user) || u.user.slice(0, 8), sessions: u.sessions, weight: u.weight })).sort((a, b) => b.sessions - a.sessions),
          }
        : null,
    });
    return { success: true as const, upload: mapDir(stats.upload), download: mapDir(stats.download) };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), upload: null, download: null };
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
