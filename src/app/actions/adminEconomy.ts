"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { chargeCoins, syncSubscription } from "@/lib/minecraft";
import { logCoinAward } from "@/lib/economyConfig";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";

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
 * 구독 조정 — 즉시 해지(revoke) 또는 만료일 직접 설정(expiry).
 * 구독 혜택으로 승격된(role_granted_by_sub) creator 는 구독이 사라지면 user 로 강등(게이트만 닫힘, 데이터 보존).
 * 마크 연동 시 인게임 구독 권한도 동기화(best-effort).
 */
export async function setSubscriptionForUser(
  userId: string,
  mode: "revoke" | "expiry",
  expiryIso?: string | null,
  reason?: string | null,
) {
  try {
    const admin = await requireSuperAdmin();
    const t = await prisma.profile.findUnique({
      where: { id: userId },
      select: { id: true, creator_name: true, role: true, role_granted_by_sub: true, minecraft_uuid: true, subscription_until: true },
    });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };

    let until: Date | null;
    if (mode === "revoke") {
      until = null;
    } else {
      const d = expiryIso ? new Date(expiryIso) : null;
      if (!d || Number.isNaN(d.getTime())) return { error: "만료일이 올바르지 않습니다." };
      until = d;
    }

    const nowSubscribed = until != null && until.getTime() > Date.now();
    const demote = !nowSubscribed && !!t.role_granted_by_sub && (t.role || "").toLowerCase() === "creator";

    await prisma.profile.update({
      where: { id: t.id },
      data: { subscription_until: until, ...(demote ? { role: "user", role_granted_by_sub: false } : {}) },
    });
    try { await evaluateQuota(t.id); } catch { /* 쿼터 평가 실패 무시 */ }
    if (t.minecraft_uuid) {
      try { await syncSubscription(t.minecraft_uuid, nowSubscribed ? until : null); } catch { /* 인게임 동기화 실패 무시 */ }
    }

    await prisma.creatorLog
      .create({
        data: {
          creator_name: t.creator_name,
          action: mode === "revoke" ? "ADMIN_REVOKE_SUBSCRIPTION" : "ADMIN_SET_SUBSCRIPTION",
          target_id: until ? until.toISOString() : "",
          details:
            (mode === "revoke" ? "구독 즉시 해지" : `만료일 설정 ${until?.toISOString()}`) +
            (demote ? " · creator→user 강등" : "") +
            (reason ? ` · ${reason}` : ""),
        },
      })
      .catch(() => {});
    await prisma.notification
      .create({
        data: {
          recipient_id: t.id,
          sender_name: admin,
          category: "coin",
          title: mode === "revoke" ? "구독이 해지되었습니다" : "구독 기간이 조정되었습니다",
          body:
            mode === "revoke"
              ? `구독이 해지되었습니다.${reason ? `\n사유: ${reason}` : ""}`
              : `구독 만료일이 ${until?.toLocaleString("ko-KR")}(으)로 조정되었습니다.${reason ? `\n사유: ${reason}` : ""}`,
        },
      })
      .catch(() => {});
    await audit(admin, "SET_SUBSCRIPTION", t.id, `${t.creator_name} ${mode === "revoke" ? "해지" : until?.toISOString()}${demote ? " (강등)" : ""}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return { success: true, message: mode === "revoke" ? "구독을 해지했습니다." : "구독 만료일을 설정했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "서버 처리 중 문제가 발생했습니다." };
  }
}
