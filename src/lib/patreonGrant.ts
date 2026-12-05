import { prisma } from "@/lib/prisma";
import {
  subscriptionUntilAtLeast,
  extendSubscriptionUntil,
  extendLiteUntil,
  deferLiteAfterPremium,
  subscriptionDaysLeft,
  latestSubscriptionUntil,
} from "@/lib/subscription";
import { getEconomyConfig } from "@/lib/economyConfig";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { syncSubscription } from "@/lib/minecraft";
import { pushWebRoleToLp } from "@/lib/roleSync";

/** 부여할 구독 티어 — "full"=프리미엄(BLOCKCANVAS 구독) / "lite"=라이트(혜택 동일·용량 10GB·포트폴리오 없음). patreonOAuth.patreonTierFromCents 로 판정. */
export type PatreonTier = "full" | "lite";

/**
 * Patreon 활성 후원자 → BLOCKCANVAS 구독 부여(코인 차감 없음).
 *  - **티어 구분(2026-07-28)**: 후원 금액으로 라이트($1.5 Lite 등)/프리미엄을 가른다(patreonTierFromCents).
 *    · full  → subscription_until 연장 + role=user/lite 면 creator 승격(포트폴리오 포함 전체 혜택).
 *    · lite → lite_subscription_until 연장 + role=user 면 lite 승격(프리미엄과 동일 혜택, 용량만 10GB·포트폴리오 없음).
 *    두 클럭은 독립이라 등급을 바꿔도 기존 잔여 기간이 사라지지 않는다(프리미엄 만료 후 라이트 잔여로 폴백).
 *  - 합산 정책(2026-07-20): Patreon 몫은 구독권(선물/상점구매)과 '합산'된다 — 단 실제 결제 1건당 1회만.
 *    · 가산 대상이면: extendSubscriptionUntil 로 기존 잔여 기간 위에 가산 → 소스·순서 무관 합산.
 *      (기존 max 방식은 구독권 잔여가 주기보다 길면 Patreon 몫이 0일로 흡수되는 구멍이 있었다 —
 *       2026-07-15 실사고: 27초 전에 들어온 관리자 선물 30일에 흡수돼 후원자 몫이 '27초'가 됐다.)
 *    · 아니면: "적어도 지금+기간" 보장선만 유지(누적 없음 — 재연결 스팸 악용 방지).
 *  - ⭐가산 게이트(2026-08-15 개정): **청구일(lastChargeDate)을 알면 그것이 1순위**다 — 저장된
 *    patreon_last_charge_date 보다 새 청구일일 때만 가산(웹훅 경로와 완전히 동일한 멱등 키).
 *    청구일을 못 얻은 경우에만 기존 주기 게이트(patreon_granted_at + subscriptionDays 경과)로 폴백한다.
 *    ⚠ 주기 게이트는 결제 간격이 28~30일로 흔들리면(2월·결제 며칠 뒤 클릭) 실제 결제를 조용히 삼킨다 —
 *      웹훅이 죽어 있던 기간엔 이 경로가 결제 반영의 유일한 통로였어서 그게 그대로 유실로 이어졌다.
 *    ⚠ 원래 크리에이터(role_granted_by_sub=false)는 건드리지 않는다(만료 스윕이 강등하면 안 됨).
 *  - 쿼터 재평가 + 인게임 동기화는 best-effort(실패해도 구독은 유효).
 * 후원이 끊기고 재연결이 없으면 만료일이 자연 만료되고 lifecycle 스윕이 승격분을 강등한다.
 */
export async function grantPatreonSubscription(
  profile: {
    id: string;
    creator_name: string;
    minecraft_uuid: string | null;
    role: string;
  },
  tier: PatreonTier,
  /** Patreon 이 알려준 마지막 '성공' 청구일(있으면 가산 게이트의 1순위 키). 못 얻었으면 null/생략 → 주기 게이트 폴백. */
  lastChargeDate?: Date | null
): Promise<{ until: Date; daysLeft: number; tier: PatreonTier }> {
  const cfg = await getEconomyConfig(); // 구독 기간(일)은 SiteSetting(어드민 편집) — 코인 구독과 동일 소스
  const role = (profile.role || "").toLowerCase();
  // 프리미엄은 user/lite 를 creator 로, 라이트는 user 만 lite 로 승격(라이트가 creator 를 끌어내리지 않게).
  const promoteTo = tier === "full"
    ? (role === "user" || role === "lite" ? "creator" : null)
    : (role === "user" ? "lite" : null);

  // 현재 만료일·마지막 가산 시각을 DB 에서 신선하게 읽는다(호출 측 프로필 스냅샷 staleness 방지).
  const cur = await prisma.profile.findUnique({
    where: { id: profile.id },
    select: {
      subscription_until: true,
      lite_subscription_until: true,
      patreon_granted_at: true,
      patreon_last_charge_date: true,
    },
  });
  const curUntil = tier === "full" ? cur?.subscription_until : cur?.lite_subscription_until;
  const cycleMs = cfg.subscriptionDays * 24 * 60 * 60 * 1000;
  // 가산 여부 — 청구일을 알면 웹훅과 동일한 멱등 키(새 청구일일 때만), 모르면 기존 주기 게이트로 폴백.
  const stack = lastChargeDate
    ? !cur?.patreon_last_charge_date || lastChargeDate.getTime() > cur.patreon_last_charge_date.getTime()
    : !cur?.patreon_granted_at || Date.now() - cur.patreon_granted_at.getTime() >= cycleMs;
  const until = stack
    ? tier === "full"
      ? extendSubscriptionUntil(cur?.subscription_until ?? null, cfg.subscriptionDays)
      : extendLiteUntil(cur?.lite_subscription_until ?? null, cur?.subscription_until ?? null, cfg.subscriptionDays)
    : subscriptionUntilAtLeast(curUntil ?? null, cfg.subscriptionDays);
  // 프리미엄을 가산했다면 그 뒤에 줄 서 있던 라이트 잔여도 같은 일수만큼 뒤로 민다(잔여 보존 — 두 클럭 직렬화).
  const liteShift =
    stack && tier === "full"
      ? deferLiteAfterPremium(cur?.lite_subscription_until ?? null, cur?.subscription_until ?? null, cfg.subscriptionDays)
      : null;

  await prisma.profile.update({
    where: { id: profile.id },
    data: {
      ...(tier === "full" ? { subscription_until: until } : { lite_subscription_until: until }),
      ...(liteShift ? { lite_subscription_until: liteShift } : {}),
      // 가산 시 마지막 가산 시각 + 청구일을 함께 스탬프한다. 청구일을 모르면 now 를 프록시로 쓴다 —
      // 이 연결 직후 도착하는 웹훅 결제 이벤트가 같은 결제를 다시 가산하지 않도록(이중가산 차단).
      ...(stack ? { patreon_granted_at: new Date(), patreon_last_charge_date: lastChargeDate ?? new Date() } : {}),
      ...(promoteTo ? { role: promoteTo, role_granted_by_sub: true } : {}),
    },
  });

  const tierLabel = tier === "full" ? "Patreon 후원" : "Patreon 라이트 후원";
  await prisma.creatorLog.create({
    data: {
      creator_name: profile.creator_name,
      action: "PATREON_SUBSCRIPTION",
      target_id: until.toISOString(),
      details: stack
        ? `${tierLabel} 구독 +${cfg.subscriptionDays}일(구독권과 합산${lastChargeDate ? `, 청구일 ${lastChargeDate.toISOString().slice(0, 10)}` : ""})`
        : `${tierLabel} 재연결 — 구독 보장(≥${cfg.subscriptionDays}일, ${lastChargeDate ? "새 결제 없음" : "주기 내 재가산 없음"})`,
    },
  }).catch(() => {});

  // 쿼터 재평가 — 용량 혜택으로 잠금/경고가 풀릴 수 있다(실패는 무시).
  try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
  // 인게임 동기화 — 구독자 표식(두 클럭 중 더 먼 만료일) + 승격 시 역할(LP creator). 두 티어 공통.
  if (profile.minecraft_uuid) {
    // 표식은 두 클럭 중 더 먼 만료일까지 — 라이트를 뒤로 밀었으면 밀린 값이 기준이다.
    const other = tier === "full" ? (liteShift ?? cur?.lite_subscription_until) : cur?.subscription_until;
    try { await syncSubscription(profile.minecraft_uuid, latestSubscriptionUntil(until, other)); } catch { /* 동기화 실패는 무시 */ }
    if (promoteTo) await pushWebRoleToLp(profile.minecraft_uuid, promoteTo);
  }

  return { until, daysLeft: subscriptionDaysLeft(until), tier };
}

/**
 * Patreon 웹훅 결제 이벤트 → 구독 자동 연장(월 결제 자동 갱신).
 *  - OAuth '연결/재연결'(grantPatreonSubscription)의 주기 게이트와 달리, 웹훅은 **실제 결제(last_charge_date)** 를
 *    멱등 키로 삼는다: 저장된 patreon_last_charge_date 보다 새 청구일일 때만 +주기 가산한다.
 *    → 결제 간격이 28~31일로 흔들려도(주기 게이트의 '월 걸림' 문제 없이) 매 결제마다 정확히 1회 연장된다.
 *    → Patreon 웹훅 재전송(동일 이벤트 중복 배달)은 청구일이 같아 자동 무시된다.
 *  - tier: 이벤트의 후원 금액으로 판정한 티어(full=프리미엄 / lite=라이트). 해당 클럭만 연장한다.
 *  - patreon_granted_at 도 now 로 올려 두어 직후의 수동 재연결이 이중가산되지 않게 한다(두 경로 동기화).
 *  - 승격 규칙은 OAuth 경로와 동일(full: user/lite→creator, lite: user→lite). 원래 크리에이터는 불변.
 *  - 처리하지 않은 경우(오래된/중복 청구일) applied=false 로 반환한다.
 */
export async function applyPatreonWebhookCharge(
  patreonUserId: string,
  lastChargeDate: Date,
  tier: PatreonTier
): Promise<{ applied: boolean; reason?: string }> {
  const profile = await prisma.profile.findUnique({
    where: { patreon_user_id: patreonUserId },
    select: {
      id: true,
      creator_name: true,
      minecraft_uuid: true,
      role: true,
      subscription_until: true,
      lite_subscription_until: true,
      patreon_last_charge_date: true,
    },
  });
  // 우리 사이트에 Patreon 을 연결한 적 없는 후원자 → 매핑 불가(연결 후 반영). 무시.
  if (!profile) return { applied: false, reason: "unlinked" };
  // 멱등: 이미 이 청구(또는 더 최근)를 처리했다면 재가산하지 않는다(웹훅 재전송·연결 직후 중복 방지).
  if (profile.patreon_last_charge_date && lastChargeDate.getTime() <= profile.patreon_last_charge_date.getTime()) {
    return { applied: false, reason: "duplicate" };
  }

  const cfg = await getEconomyConfig();
  // 라이트는 프리미엄 뒤에 줄을 세우고(extendLiteUntil), 프리미엄을 늘리면 대기 중인 라이트를 같은 일수만큼 민다.
  const until = tier === "full"
    ? extendSubscriptionUntil(profile.subscription_until ?? null, cfg.subscriptionDays)
    : extendLiteUntil(profile.lite_subscription_until ?? null, profile.subscription_until ?? null, cfg.subscriptionDays);
  const liteShift = tier === "full"
    ? deferLiteAfterPremium(profile.lite_subscription_until ?? null, profile.subscription_until ?? null, cfg.subscriptionDays)
    : null;
  const role = (profile.role || "").toLowerCase();
  const promoteTo = tier === "full"
    ? (role === "user" || role === "lite" ? "creator" : null)
    : (role === "user" ? "lite" : null);

  await prisma.profile.update({
    where: { id: profile.id },
    data: {
      ...(tier === "full" ? { subscription_until: until } : { lite_subscription_until: until }),
      ...(liteShift ? { lite_subscription_until: liteShift } : {}),
      patreon_granted_at: new Date(),
      patreon_last_charge_date: lastChargeDate,
      ...(promoteTo ? { role: promoteTo, role_granted_by_sub: true } : {}),
    },
  });

  await prisma.creatorLog.create({
    data: {
      creator_name: profile.creator_name,
      action: "PATREON_SUBSCRIPTION",
      target_id: until.toISOString(),
      details: `Patreon ${tier === "full" ? "" : "라이트 "}웹훅 결제 자동연장 +${cfg.subscriptionDays}일(청구일 ${lastChargeDate.toISOString().slice(0, 10)})`,
    },
  }).catch(() => {});

  try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
  if (profile.minecraft_uuid) {
    const other = tier === "full" ? (liteShift ?? profile.lite_subscription_until) : profile.subscription_until;
    try { await syncSubscription(profile.minecraft_uuid, latestSubscriptionUntil(until, other)); } catch { /* 동기화 실패는 무시 */ }
    if (promoteTo) await pushWebRoleToLp(profile.minecraft_uuid, promoteTo);
  }

  return { applied: true };
}
