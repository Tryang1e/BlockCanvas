"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireStaff, requireSuperAdmin } from "@/lib/admin-auth";
import { PRIVACY_POLICY_VERSION } from "@/lib/privacy-policy";

// 어드민 컴플라이언스·감사 — 스태프 활동 집계 · 재동의 현황 · 파기 대장 · 로그인 신호 · DSAR/데이터 내보내기.

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

// ── 스태프 활동 책임성(감사 집계) ────────────────────────────────────
// 특권 행위(impersonate·코인지급/회수·강제로그아웃·제재·비번재설정)를 스태프별로 집계.
const SENSITIVE = [
  "IMPERSONATE", "GRANT_COINS_BULK", "GRANT_SUBSCRIPTION_BULK", "GRANT_PLOT_SLOT_BULK",
  "CLAWBACK_COINS", "SET_SUBSCRIPTION", "FORCE_LOGOUT", "REVOKE_TITLE", "BLUEPRINT_REFUND",
  "CHARGE_INTENT_REFUND", "RESET_2FA", "DELETE_USER", "UPDATE_ROLE", "ADMIN_WORLD_DELETE",
];

export async function adminStaffAuditSummary(days: number = 30) {
  try {
    await requireStaff();
    const since = new Date(Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000);
    const [byAdmin, sensitiveByAdmin, recentSensitive] = await Promise.all([
      prisma.auditLog.groupBy({ by: ["admin_name"], where: { created_at: { gte: since } }, _count: { _all: true } }),
      prisma.auditLog.groupBy({ by: ["admin_name", "action"], where: { created_at: { gte: since }, action: { in: SENSITIVE } }, _count: { _all: true } }),
      prisma.auditLog.findMany({ where: { created_at: { gte: since }, action: { in: SENSITIVE } }, orderBy: { created_at: "desc" }, take: 60 }),
    ]);
    const staff = byAdmin
      .map((a) => {
        const sens = sensitiveByAdmin.filter((s) => s.admin_name === a.admin_name);
        return {
          admin: a.admin_name,
          total: a._count._all,
          sensitive: sens.reduce((n, s) => n + s._count._all, 0),
          breakdown: sens.map((s) => ({ action: s.action, count: s._count._all })).sort((x, y) => y.count - x.count),
        };
      })
      .sort((x, y) => y.sensitive - x.sensitive || y.total - x.total);
    return {
      success: true as const,
      days,
      staff,
      recent: recentSensitive.map((r) => ({ id: r.id, admin: r.admin_name, action: r.action, details: r.details, at: r.created_at.getTime() })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), staff: [], recent: [], days };
  }
}

// ── 개인정보 처리방침 재동의 현황 ────────────────────────────────────
export async function adminConsentStatus() {
  try {
    await requireStaff();
    const [byVersion, staleList, totalMembers] = await Promise.all([
      prisma.profile.groupBy({ by: ["privacy_consent_version"], _count: { _all: true } }),
      prisma.profile.findMany({
        where: { OR: [{ privacy_consent_version: null }, { privacy_consent_version: { not: PRIVACY_POLICY_VERSION } }] },
        select: { id: true, creator_name: true, privacy_consent_version: true, last_seen_at: true },
        orderBy: { last_seen_at: "desc" },
        take: 100,
      }),
      prisma.profile.count(),
    ]);
    const current = byVersion.find((v) => v.privacy_consent_version === PRIVACY_POLICY_VERSION)?._count._all ?? 0;
    return {
      success: true as const,
      currentVersion: PRIVACY_POLICY_VERSION,
      total: totalMembers,
      consented: current,
      stale: totalMembers - current,
      byVersion: byVersion.map((v) => ({ version: v.privacy_consent_version || "(미동의)", count: v._count._all })).sort((a, b) => b.count - a.count),
      staleList: staleList.map((p) => ({ id: p.id, name: p.creator_name, version: p.privacy_consent_version || "(미동의)", lastSeen: p.last_seen_at ? p.last_seen_at.getTime() : null })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), byVersion: [], staleList: [], total: 0, consented: 0, stale: 0, currentVersion: PRIVACY_POLICY_VERSION };
  }
}

// ── 파기(retention) 스윕 실행 대장 ───────────────────────────────────
export async function adminListSweepRuns() {
  try {
    await requireStaff();
    const runs = await prisma.sweepRun.findMany({ orderBy: { finished_at: "desc" }, take: 100 });
    // 잡별 마지막 실행 요약
    const jobs = await prisma.sweepRun.groupBy({ by: ["job"], _max: { finished_at: true }, _count: { _all: true } });
    return {
      success: true as const,
      jobs: jobs.map((j) => ({ job: j.job, lastRun: j._max.finished_at ? j._max.finished_at.getTime() : 0, count: j._count._all })).sort((a, b) => b.lastRun - a.lastRun),
      runs: runs.map((r) => ({ id: r.id, job: r.job, ok: r.ok, summary: r.summary, startedAt: r.started_at.getTime(), finishedAt: r.finished_at.getTime() })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), jobs: [], runs: [] };
  }
}

// ── 의심 로그인 신호 ─────────────────────────────────────────────────
export async function adminLoginSignals() {
  try {
    await requireStaff();
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [byIp, byEmail, recent, fail24, total24] = await Promise.all([
      prisma.loginAttempt.groupBy({ by: ["ip"], where: { created_at: { gte: since }, success: false }, _count: { _all: true } }),
      prisma.loginAttempt.groupBy({ by: ["email"], where: { created_at: { gte: since }, success: false }, _count: { _all: true } }),
      prisma.loginAttempt.findMany({ orderBy: { created_at: "desc" }, take: 60 }),
      prisma.loginAttempt.count({ where: { created_at: { gte: since }, success: false } }),
      prisma.loginAttempt.count({ where: { created_at: { gte: since } } }),
    ]);
    return {
      success: true as const,
      fail24, total24,
      topIps: byIp.filter((r) => r.ip).map((r) => ({ ip: r.ip as string, fails: r._count._all })).sort((a, b) => b.fails - a.fails).slice(0, 15),
      topEmails: byEmail.filter((r) => r.email).map((r) => ({ email: r.email as string, fails: r._count._all })).sort((a, b) => b.fails - a.fails).slice(0, 15),
      recent: recent.map((r) => ({ id: r.id, email: r.email, ip: r.ip, success: r.success, reason: r.reason, at: r.created_at.getTime() })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), topIps: [], topEmails: [], recent: [], fail24: 0, total24: 0 };
  }
}

// ── DSAR(열람·정정·삭제 요청) 처리 대장 ──────────────────────────────
export async function adminListDsar() {
  try {
    await requireStaff();
    const rows = await prisma.dsarRequest.findMany({ orderBy: [{ status: "asc" }, { due_at: "asc" }], take: 200 });
    return {
      success: true as const,
      requests: rows.map((r) => ({
        id: r.id, email: r.email, type: r.type, detail: r.detail, status: r.status,
        resultNote: r.result_note, handledBy: r.handled_by, dueAt: r.due_at.getTime(),
        createdAt: r.created_at.getTime(), resolvedAt: r.resolved_at ? r.resolved_at.getTime() : null,
        overdue: r.status !== "done" && r.status !== "rejected" && r.due_at.getTime() < Date.now(),
      })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), requests: [] };
  }
}

/** DSAR 접수 — 법정 처리기한(접수 +10일)을 계산해 저장. */
export async function adminCreateDsar(input: { email: string; type: string; detail?: string }) {
  try {
    const admin = await requireStaff();
    const email = (input.email || "").trim();
    if (!email) return { error: "요청자 이메일을 입력해주세요." };
    if (!["access", "correct", "delete"].includes(input.type)) return { error: "요청 유형이 올바르지 않습니다." };
    const profile = await prisma.profile.findFirst({ where: { email }, select: { id: true } });
    const due = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const row = await prisma.dsarRequest.create({
      data: { email, type: input.type, detail: (input.detail || "").slice(0, 2000) || null, profile_id: profile?.id ?? null, due_at: due, handled_by: admin },
    });
    await audit(admin, "DSAR_CREATE", row.id, `${input.type} · ${email}`);
    revalidatePath("/adminpage/dsar");
    return { success: true, message: "요청을 접수했습니다. (처리기한 10일)" };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "접수 실패" };
  }
}

/** DSAR 상태/결과 갱신. */
export async function adminUpdateDsar(id: string, status: string, resultNote?: string) {
  try {
    const admin = await requireStaff();
    if (!["open", "processing", "done", "rejected"].includes(status)) return { error: "상태값이 올바르지 않습니다." };
    const done = status === "done" || status === "rejected";
    await prisma.dsarRequest.update({
      where: { id },
      data: { status, result_note: resultNote ? resultNote.slice(0, 2000) : undefined, handled_by: admin, resolved_at: done ? new Date() : null },
    });
    await audit(admin, "DSAR_UPDATE", id, `→ ${status}`);
    revalidatePath("/adminpage/dsar");
    return { success: true, message: "요청 상태를 갱신했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "갱신 실패" };
  }
}

/** 회원 데이터 내보내기(열람권 대응) — 여러 모델의 개인정보를 한 JSON 으로 집계 반환. super 전용. */
export async function adminExportUserData(userId: string) {
  try {
    const admin = await requireSuperAdmin();
    const p = await prisma.profile.findUnique({ where: { id: userId } });
    if (!p) return { error: "대상 회원을 찾을 수 없습니다." };
    const [coinAwards, worlds, plots, notifications, messages, purchases, modLogs] = await Promise.all([
      prisma.coinAward.findMany({ where: { profile_id: userId }, orderBy: { created_at: "desc" } }),
      prisma.minecraftWorld.findMany({ where: { owner_id: userId } }),
      prisma.minecraftPlot.findMany({ where: { owner_id: userId } }),
      prisma.notification.findMany({ where: { recipient_id: userId }, orderBy: { created_at: "desc" } }),
      prisma.contactMessage.findMany({ where: { email: p.email ?? "__none__" }, orderBy: { created_at: "desc" } }),
      prisma.purchase.findMany({ where: { profile_id: userId } }),
      prisma.moderationAction.findMany({ where: { target_id: userId }, orderBy: { created_at: "desc" } }),
    ]);
    // BigInt(월드 size_bytes) → 문자열, Date → ISO 로 안전 직렬화.
    const json = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        exportedBy: admin,
        profile: p,
        coinAwards, worlds, plots, notifications, contactMessages: messages, purchases, moderationActions: modLogs,
      },
      (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Date ? v.toISOString() : v),
      2,
    );
    await audit(admin, "DATA_EXPORT", userId, `${p.creator_name} 개인정보 내보내기`);
    return { success: true as const, filename: `bc-userdata-${p.creator_name}.json`, json };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "내보내기 실패" };
  }
}
