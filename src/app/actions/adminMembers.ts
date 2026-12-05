"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireStaff, requireSuperAdmin, assertCanActOn } from "@/lib/admin-auth";
import { isDiscordGuildMember, isGuildGateEnabled } from "@/lib/discordOAuth";
import { applyGuildMembership } from "@/lib/roleSync";
import { updateUserRoleAction } from "@/app/actions/admin";

// 어드민 회원 보안/계정 액션 — 세션 강제 만료(비제재) · 칭호 회수 · Discord 길드 멤버십 수동 재확인.
// staff 공용(조정성) — 단, 상위/동급 관리자 대상 조치는 assertCanActOn 이 차단.

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

/**
 * 세션 강제 만료(force-logout) — 제재 없이 token_version 을 올려 모든 활성 세션을 무효화한다.
 * 계정 탈취 대응·'모든 기기 로그아웃' 요청용(피해자를 정지시키지 않고 세션만 끊는다).
 */
export async function adminForceLogout(userId: string, reason?: string) {
  try {
    const admin = await requireStaff();
    const t = await prisma.profile.findUnique({ where: { id: userId }, select: { creator_name: true, role: true } });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };
    await assertCanActOn(t);
    await prisma.profile.update({ where: { id: userId }, data: { token_version: { increment: 1 } } });
    await prisma.notification
      .create({
        data: { recipient_id: userId, sender_name: admin, category: "system", title: "모든 기기에서 로그아웃되었습니다", body: `보안 조치로 모든 세션이 종료되었습니다. 다시 로그인해주세요.${reason ? `\n사유: ${reason}` : ""}` },
      })
      .catch(() => {});
    await audit(admin, "FORCE_LOGOUT", userId, `${t.creator_name}${reason ? ` · ${reason}` : ""}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return { success: true, message: "모든 세션을 무효화했습니다. (다음 요청부터 재로그인 필요)" };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

/**
 * 칭호 강제 회수 — 현재 적용 칭호 해제(+선택적으로 보유 해금(Purchase)도 무효화).
 * 🔒 해금 무효화(alsoVoidPurchase)는 유상 구매가치 소멸이라 최종 관리자 전용(정산·환불과 동급).
 *    칭호 해제 자체는 조정 업무라 스태프도 가능하다.
 */
export async function adminRevokeTitle(userId: string, alsoVoidPurchase: boolean, itemKey?: string | null, reason?: string) {
  try {
    const admin = alsoVoidPurchase ? await requireSuperAdmin() : await requireStaff();
    const t = await prisma.profile.findUnique({ where: { id: userId }, select: { creator_name: true, role: true, active_title: true } });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };
    await assertCanActOn(t);
    const revokedTitle = t.active_title;
    if (!revokedTitle && !itemKey) return { error: "적용 중인 칭호가 없습니다." };

    await prisma.profile.update({ where: { id: userId }, data: { active_title: null } });
    let voided = 0;
    if (alsoVoidPurchase) {
      const key = itemKey || revokedTitle;
      if (key) {
        const del = await prisma.purchase.deleteMany({ where: { profile_id: userId, item_key: key } });
        voided = del.count;
      }
    }
    await prisma.notification
      .create({
        data: { recipient_id: userId, sender_name: admin, category: "moderation", title: "칭호가 회수되었습니다", body: `적용 중이던 칭호가 관리자에 의해 해제되었습니다.${voided ? " 보유 해금도 무효화되었습니다." : ""}${reason ? `\n사유: ${reason}` : ""}` },
      })
      .catch(() => {});
    await audit(admin, "REVOKE_TITLE", userId, `${t.creator_name} · ${revokedTitle || itemKey || "-"}${voided ? " (해금 무효화)" : ""}${reason ? ` · ${reason}` : ""}`);
    revalidatePath(`/adminpage/users/${userId}`);
    return { success: true, message: `칭호를 해제했습니다.${voided ? " (보유 해금 무효화)" : ""}` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

/**
 * 일괄 역할 변경(super 전용) — 선택 회원들의 role 을 한 번에 변경.
 * 개별 대상마다 updateUserRoleAction(assertCanActOn·LP 동기화 포함)을 재사용해 안전성 불변식을 유지한다.
 */
export async function adminBulkUpdateRole(userIds: string[], role: string) {
  try {
    const admin = await requireSuperAdmin();
    const ids = [...new Set((Array.isArray(userIds) ? userIds : []).filter((x): x is string => typeof x === "string" && !!x))].slice(0, 200);
    if (ids.length === 0) return { error: "대상 회원을 선택해주세요." };
    if (!["user", "creator", "official", "manager", "admin"].includes(role)) return { error: "역할 값이 올바르지 않습니다." };

    let ok = 0;
    const errors: { id: string; error: string }[] = [];
    for (const id of ids) {
      const res = await updateUserRoleAction(id, role);
      if (res?.error) errors.push({ id, error: res.error });
      else ok++;
    }
    await audit(admin, "BULK_ROLE", null, `${ok}명 → ${role}${errors.length ? ` (실패 ${errors.length})` : ""}`);
    revalidatePath("/adminpage/members");
    return { success: true, ok, failed: errors.length, message: `${ok}명의 역할을 ${role} 로 변경했습니다.${errors.length ? ` (실패 ${errors.length}명 — 상위/동급 관리자 등)` : ""}` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

/** Discord 길드 멤버십 수동 재확인 — 봇 토큰으로 실시간 조회해 discord_in_guild 를 실제와 맞추고 건축권한 재평가. */
export async function adminRecheckGuildMembership(userId: string) {
  try {
    const admin = await requireStaff();
    if (!isGuildGateEnabled()) return { error: "디스코드 참여 확인 설정이 없어 상태를 확인할 수 없습니다. (DISCORD_GUILD_ID/BOT_TOKEN 미설정)" };
    const t = await prisma.profile.findUnique({ where: { id: userId }, select: { creator_name: true, discord_id: true, discord_in_guild: true } });
    if (!t) return { error: "대상 회원을 찾을 수 없습니다." };
    if (!t.discord_id) return { error: "Discord 미연동 회원입니다." };

    const inGuild = await isDiscordGuildMember(t.discord_id);
    const res = await applyGuildMembership(userId, inGuild);
    await audit(admin, "GUILD_RECHECK", userId, `${t.creator_name}: ${t.discord_in_guild ? "재적" : "이탈"} → ${inGuild ? "재적" : "이탈"}${res.changed ? " (보정됨)" : " (일치)"}`);
    revalidatePath(`/adminpage/users/${userId}`);
    revalidatePath("/adminpage/members");
    return { success: true, inGuild, changed: res.changed, message: `현재 상태: ${inGuild ? "디스코드 참여 중" : "디스코드 이탈"}${res.changed ? " — 플래그/권한을 보정했습니다." : " — 기록과 일치합니다."}` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "조회 실패(레이트리밋/네트워크)" };
  }
}
