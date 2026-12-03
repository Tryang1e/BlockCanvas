import { prisma } from "@/lib/prisma";
import { resolveSubGrantedRole } from "@/lib/subscription";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { pushWebRoleToLp, evaluateBuildAccess } from "@/lib/roleSync";

/**
 * 구독 만료 강등 스윕 — 구독 혜택으로 승격됐던 유저(role_granted_by_sub=true)의 역할을
 * 두 클럭(프리미엄 subscription_until · 라이트 lite_subscription_until)으로 재판정한다(resolveSubGrantedRole).
 *  - 프리미엄 활성 → creator 유지 / 프리미엄 만료·라이트 잔여 → lite 로 폴백 / 둘 다 만료 → user 강등 + 표식 해제.
 *  - 효과: 포트폴리오 게이트(creator 전용)·라이트 혜택(용량/속도)이 결제 상태 그대로 열리고 닫힌다.
 *    Project·포트폴리오 데이터는 삭제하지 않음 → 재구독 시 그대로 복원.
 *  - 원래 크리에이터(role_granted_by_sub=false)는 절대 건드리지 않는다.
 *  - 표식이 남았는데 역할이 구독 관리 대상(lite/creator)이 아니면(LP/Discord/어드민 경로로 유기적 승급)
 *    표식만 해제한다 — 만료 스윕이 상위 등급을 강등하는 사고 방지.
 *  - 복구 방향: 클럭이 활성인데 user 로 남은 계정(과거 외부 동기화로 잘못 강등된 잔재)은 올바른 구독 역할로
 *    재부여한다(결제한 혜택은 결제 상태를 따라간다).
 *  - 인게임 구독 권한(blockcanvas.subscriber)은 LuckPerms 임시노드라 만료 자동 회수(여기서 안 만짐).
 * 월드 스윕 라우트(/api/world/sweep)에서 주기 호출.
 */
export async function sweepExpiredSubscriptions(): Promise<{ subDemoted: number; subFallback: number; subRepaired: number }> {
  const now = new Date();
  let demoted = 0;
  let fallback = 0;
  let repaired = 0;

  // 1) 구독 승격 유저 재판정(강등·폴백). 대상 = 표식 있는 계정 전수(구독자 규모라 소량).
  const flagged = await prisma.profile.findMany({
    where: { role_granted_by_sub: true },
    select: { id: true, creator_name: true, role: true, minecraft_uuid: true, subscription_until: true, lite_subscription_until: true },
  });
  for (const p of flagged) {
    const cur = (p.role || "").toLowerCase();
    if (cur !== "lite" && cur !== "creator") {
      // 유기적 승급(official 등)에 표식이 남은 케이스 — 표식만 해제(역할 불변).
      await prisma.profile.update({ where: { id: p.id }, data: { role_granted_by_sub: false } }).catch(() => {});
      continue;
    }
    const desired = resolveSubGrantedRole(p.subscription_until, p.lite_subscription_until);
    const target = desired ?? "user";
    if (cur === target) continue;
    try {
      await prisma.profile.update({
        where: { id: p.id },
        data: { role: target, ...(desired == null ? { role_granted_by_sub: false } : {}) },
      });
      if (target === "user") demoted++;
      else fallback++; // creator→lite(프리미엄 만료·라이트 잔여) 또는 lite→creator(복구)
      await prisma.creatorLog.create({
        data: { creator_name: p.creator_name, action: "SUB_SWEEP", details: `구독 만료 재판정 ${cur} → ${target}` },
      }).catch(() => {});
      await evaluateQuota(p.id).catch(() => {}); // 역할 변경 = 쿼터 한도 변동(즉시 잠금/해제 반영)
      // 인게임 권한 회수/조정 — 구독이 끝났는데 LP 가 creator 로 남아 혜택이 계속되는 걸 막는다.
      //   user 로 강등: 3종 인증 상태에 따라 builder/default 재판정. lite↔creator 폴백: 둘 다 LP creator 라 변화 없음.
      if (target === "user") await evaluateBuildAccess(p.id).catch(() => {});
      else await pushWebRoleToLp(p.minecraft_uuid, target);
    } catch {
      /* 개별 실패는 무시(다음 스윕에서 재시도) */
    }
  }

  // 2) 복구 — 클럭 활성인데 user 인 계정(표식 없음)을 구독 역할로 재부여(+표식).
  const stranded = await prisma.profile.findMany({
    where: {
      role: "user",
      role_granted_by_sub: false,
      OR: [{ subscription_until: { gt: now } }, { lite_subscription_until: { gt: now } }],
    },
    select: { id: true, creator_name: true, subscription_until: true, lite_subscription_until: true },
  });
  for (const p of stranded) {
    const desired = resolveSubGrantedRole(p.subscription_until, p.lite_subscription_until);
    if (!desired) continue;
    try {
      await prisma.profile.update({
        where: { id: p.id },
        data: { role: desired, role_granted_by_sub: true },
      });
      repaired++;
      await prisma.creatorLog.create({
        data: { creator_name: p.creator_name, action: "SUB_SWEEP", details: `구독 활성 복구 user → ${desired}` },
      }).catch(() => {});
      await evaluateQuota(p.id).catch(() => {});
    } catch {
      /* 개별 실패는 무시(다음 스윕에서 재시도) */
    }
  }

  return { subDemoted: demoted, subFallback: fallback, subRepaired: repaired };
}
