"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { chargeCoins, syncSubscription } from "@/lib/minecraft";
import { logCoinAward } from "@/lib/economyConfig";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { resolveSubGrantedRole, latestSubscriptionUntil } from "@/lib/subscription";
import { pushWebRoleToLp, evaluateBuildAccess } from "@/lib/roleSync";

// 어드민 경제 통제 — 지급(adminGrants)의 반대편: 회수(clawback)와 구독 조정(해지/만료일 설정).
// 🔒 requireSuperAdmin — 무상 가치의 발행/회수는 최종 관리자 전용(C-2 대칭).
// 코인은 인게임(CMI)이 권위이므로 회수는 CMI 차감(chargeCoins) 성공 시에만 원장(direction=out)을 남긴다.

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

/** 코인 회수·차감(클로백) — CMI 잔액에서 차감 후 direction=out 원장 기록. 사유 필수(감사). */
export async function clawbackCoinsFromUser(userId: string, amount: number, reason: string) {
  try {
    const admin = await requireSuperAdmin();
    const amt = Math.floor(Number(amount));
    if (!Number.isFinite(amt) || amt <= 0) return { error: "회수할 코인 수량이 올바르지 않습니다." };
    if (amt > 1_000_000) return { error: "1회 회수 한도(1,000,000)를 초과했습니다." };
    if (!reason || !reason.trim()) return { error: "회수 사유를 입력해주세요(감사 기록)." };

    const t = await prisma.profile.findUnique({
      where: { id: userId },
      select: { id: true, creator_name: true, minecraft_uuid: true },
    });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };
    if (!t.minecraft_uuid) return { error: "마크 미연동 회원이라 코인을 회수할 수 없습니다." };

    const res = await chargeCoins(t.minecraft_uuid, amt);
    if (!res.success) {
      return { error: res.status === 402 ? "대상의 코인 잔액이 부족합니다(회수 취소)." : "회수 실패(서버 오프라인/경제 미연동)." };
    }

    await logCoinAward({
      profileId: t.id,
      minecraftUuid: t.minecraft_uuid,
      amount: amt,
      source: "admin_clawback",
      reason: reason.trim(),
      direction: "out",
    }).catch(() => {});
    await prisma.notification
      .create({
        data: {
          recipient_id: t.id,
          sender_name: admin,
          category: "coin",
          title: "코인이 회수되었습니다",
          body: `${amt.toLocaleString()} 코인이 회수되었습니다.\n사유: ${reason.trim()}`,
          meta: JSON.stringify({ coin: -amt }),
        },
      })
      .catch(() => {});
    await audit(admin, "CLAWBACK_COINS", t.id, `${t.creator_name} -${amt}코인 · ${reason.trim()}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return { success: true, message: `${amt.toLocaleString()} 코인을 회수했습니다.`, balance: res.balance ?? null };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "서버 처리 중 문제가 발생했습니다." };
  }
}

/**
 * 구독 조정 — 즉시 해지(revoke)·만료일 직접 설정(expiry)·기간 차감(deduct, 오지급 회수용).
 *  - tier: 조정 대상 클럭. "full"=프리미엄(subscription_until, 기본) / "lite"=라이트(lite_subscription_until).
 *  - deduct: 현재 만료일에서 N일을 빼서 잘못 부여된 기간만 정밀 회수한다(정당하게 쌓인 잔여 기간은 보존).
 *    남은 기간보다 크게 차감하면 즉시 만료와 동일하게 동작한다.
 * 구독 혜택으로 승격된(role_granted_by_sub) 계정은 조정 후 두 클럭으로 역할을 재판정한다(resolveSubGrantedRole):
 *  프리미엄 활성=creator / 라이트만 활성=lite / 둘 다 만료=user 강등(게이트만 닫힘, 데이터 보존).
 *  만료일 '연장' 부여 시 일반 user 도 해당 구독 역할로 승격된다(결제 혜택과 동일 규칙).
 * 마크 연동 시 인게임 구독 권한(프리미엄 클럭 기준)도 동기화(best-effort).
 * value: expiry 모드=만료일 ISO 문자열, deduct 모드=차감 일수(number).
 */
export async function setSubscriptionForUser(
  userId: string,
  mode: "revoke" | "expiry" | "deduct",
  value?: string | number | null,
  reason?: string | null,
  tier: "full" | "lite" = "full",
) {
  try {
    const admin = await requireSuperAdmin();
    const t = await prisma.profile.findUnique({
      where: { id: userId },
      select: { id: true, creator_name: true, role: true, role_granted_by_sub: true, minecraft_uuid: true, subscription_until: true, lite_subscription_until: true },
    });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };

    const tierLabel = tier === "lite" ? "라이트" : "프리미엄";
    const curUntil = tier === "lite" ? t.lite_subscription_until : t.subscription_until;

    let until: Date | null;
    let deductDays = 0;
    if (mode === "revoke") {
      until = null;
    } else if (mode === "deduct") {
      deductDays = Math.floor(Number(value));
      if (!Number.isFinite(deductDays) || deductDays <= 0) return { error: "차감할 일수가 올바르지 않습니다." };
      if (deductDays > 3650) return { error: "1회 차감 한도(3,650일)를 초과했습니다." };
      if (!curUntil || curUntil.getTime() <= Date.now()) return { error: `${tierLabel} 구독 중이 아니라서 차감할 기간이 없습니다.` };
      until = new Date(curUntil.getTime() - deductDays * 24 * 60 * 60 * 1000);
    } else {
      const d = typeof value === "string" && value ? new Date(value) : null;
      if (!d || Number.isNaN(d.getTime())) return { error: "만료일이 올바르지 않습니다." };
      until = d;
    }

    // 조정 후의 두 클럭 → 구독 승격 역할 재판정. 원래 크리에이터(role_granted_by_sub=false)는 role 불변,
    // 단 일반 user 에게 구독을 '부여'(활성 만료일 설정)한 경우는 해당 역할로 승격(+표식).
    const newFull = tier === "lite" ? t.subscription_until : until;
    const newLite = tier === "lite" ? until : t.lite_subscription_until;
    const desired = resolveSubGrantedRole(newFull, newLite);
    const curRole = (t.role || "").toLowerCase();
    let roleData: { role?: string; role_granted_by_sub?: boolean } = {};
    if (t.role_granted_by_sub) {
      if (curRole === "creator" || curRole === "lite") {
        const target = desired ?? "user";
        if (curRole !== target) roleData = { role: target, ...(desired == null ? { role_granted_by_sub: false } : {}) };
      } else {
        roleData = { role_granted_by_sub: false }; // 유기적 승급(official 등)에 표식만 남은 케이스 — 표식 해제
      }
    } else if (curRole === "user" && desired != null) {
      roleData = { role: desired, role_granted_by_sub: true }; // 어드민 부여 = 결제와 동일 혜택(승격+표식)
    }
    const demote = roleData.role === "user";

    await prisma.profile.update({
      where: { id: t.id },
      data: {
        ...(tier === "lite" ? { lite_subscription_until: until } : { subscription_until: until }),
        ...roleData,
      },
    });
    try { await evaluateQuota(t.id); } catch { /* 쿼터 평가 실패 무시 */ }
    if (t.minecraft_uuid) {
      // 구독자 표식 — 두 클럭 중 더 먼 만료일까지(둘 다 만료면 해제).
      const marker = latestSubscriptionUntil(newFull, newLite);
      const markerActive = marker != null && marker.getTime() > Date.now();
      try { await syncSubscription(t.minecraft_uuid, markerActive ? marker : null); } catch { /* 인게임 동기화 실패 무시 */ }
      // 인게임 역할도 조정 결과를 따라간다. user 로 강등된 경우엔 3종 인증 상태로 builder/default 를 재판정.
      if (roleData.role && roleData.role !== "user") await pushWebRoleToLp(t.minecraft_uuid, roleData.role);
    }
    if (demote) await evaluateBuildAccess(t.id).catch(() => {});

    const actionName =
      mode === "revoke" ? "ADMIN_REVOKE_SUBSCRIPTION" : mode === "deduct" ? "ADMIN_DEDUCT_SUBSCRIPTION" : "ADMIN_SET_SUBSCRIPTION";
    const roleNote = roleData.role ? ` · 역할 ${t.role} → ${roleData.role}` : "";
    const actionLabel =
      mode === "revoke" ? `${tierLabel} 즉시 해지` : mode === "deduct" ? `${tierLabel} 기간 차감 -${deductDays}일 → ${until?.toISOString()}` : `${tierLabel} 만료일 설정 ${until?.toISOString()}`;
    await prisma.creatorLog
      .create({
        data: {
          creator_name: t.creator_name,
          action: actionName,
          target_id: until ? until.toISOString() : "",
          details: actionLabel + roleNote + (reason ? ` · ${reason}` : ""),
        },
      })
      .catch(() => {});
    const nowSubscribed = until != null && until.getTime() > Date.now();
    await prisma.notification
      .create({
        data: {
          recipient_id: t.id,
          sender_name: admin,
          category: "coin",
          title: mode === "revoke" ? `${tierLabel} 구독이 해지되었습니다` : mode === "deduct" ? `${tierLabel} 구독 기간이 회수되었습니다` : `${tierLabel} 구독 기간이 조정되었습니다`,
          body:
            mode === "revoke"
              ? `${tierLabel} 구독이 해지되었습니다.${reason ? `\n사유: ${reason}` : ""}`
              : mode === "deduct"
                ? `${tierLabel} 구독 기간 ${deductDays}일이 회수되었습니다.${nowSubscribed ? `\n남은 만료일: ${until?.toLocaleString("ko-KR")}` : `\n${tierLabel} 구독이 만료 처리되었습니다.`}${reason ? `\n사유: ${reason}` : ""}`
                : `${tierLabel} 구독 만료일이 ${until?.toLocaleString("ko-KR")}(으)로 조정되었습니다.${reason ? `\n사유: ${reason}` : ""}`,
        },
      })
      .catch(() => {});
    await audit(admin, "SET_SUBSCRIPTION", t.id, `${t.creator_name} [${tierLabel}] ${mode === "revoke" ? "해지" : mode === "deduct" ? `-${deductDays}일` : until?.toISOString()}${demote ? " (강등)" : ""}${reason ? ` · ${reason}` : ""}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return {
      success: true,
      message:
        mode === "revoke" ? `${tierLabel} 구독을 해지했습니다.` : mode === "deduct" ? `${tierLabel} 구독 기간 ${deductDays}일을 회수했습니다.` : `${tierLabel} 구독 만료일을 설정했습니다.`,
    };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "서버 처리 중 문제가 발생했습니다." };
  }
}

/**
 * 클라우드 레벨(Lv.1~4) 직접 변경 — 환불·CS 처리용. 코인 차감 없이 레벨만 바꾼다(최종 관리자 전용).
 * 레벨을 낮추면 용량이 줄 수 있어 변경 직후 쿼터를 다시 평가한다(월드 자동 비활성화 가능).
 */
export async function setUserLevelForUser(userId: string, level: number, expectedLevel: number, reason?: string | null) {
  try {
    const admin = await requireSuperAdmin();
    if (!Number.isInteger(level) || level < 1 || level > 4) return { error: "레벨은 1~4 사이 정수여야 합니다." };

    const t = await prisma.profile.findUnique({
      where: { id: userId },
      select: { id: true, creator_name: true, user_level: true },
    });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };
    const old = t.user_level;
    const STALE = "화면이 오래됐어요. 새로고침한 뒤 다시 해 주세요.";
    if (old !== expectedLevel) return { error: STALE };
    if (old === level) return { error: `이미 Lv.${level} 입니다.` };

    // 화면이 본 레벨(expectedLevel)일 때만 쓴다 — 그 사이 레벨이 바뀌었으면 0건.
    const res = await prisma.profile.updateMany({ where: { id: t.id, user_level: expectedLevel }, data: { user_level: level } });
    if (res.count !== 1) return { error: STALE };
    try { await evaluateQuota(t.id); } catch { /* 쿼터 평가 실패 무시 */ }

    const note = reason && reason.trim() ? ` · ${reason.trim()}` : "";
    await prisma.creatorLog
      .create({
        data: {
          creator_name: t.creator_name,
          action: "ADMIN_SET_USER_LEVEL",
          target_id: String(level),
          details: `Lv.${old} → Lv.${level}${note}`,
        },
      })
      .catch(() => {});
    await audit(admin, "SET_USER_LEVEL", t.id, `${t.creator_name} Lv.${old} → Lv.${level}${note}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return { success: true, message: `Lv.${level}(으)로 바꿨습니다.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "서버 처리 중 문제가 발생했습니다." };
  }
}
