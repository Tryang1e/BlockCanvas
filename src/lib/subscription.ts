// BLOCKCANVAS 구독 — 코인 구매 / Patreon 공통 로직.
//  핵심: 구독 상태를 단일 만료일(Profile.subscription_until)로만 표현하고,
//  웹 구매든 Patreon 갱신이든 항상 extendSubscriptionUntil 로 "이어붙여" 연장한다.
//  → 소스가 달라도 기간이 합산된다(Patreon 1개월 + 웹 구매 1개월 = 2개월).
//
//  2티어(2026-07-28): 프리미엄(subscription_until, 기존 BLOCKCANVAS 구독)과
//  라이트(lite_subscription_until)는 서로 독립 클럭이다. 라이트는 프리미엄과 혜택이 같고(월드 14개·전송 2배·
//  코인 부스트·인게임 Creator) **클라우드 10GB**와 **포트폴리오 미해금** 두 가지만 다르다.
//  ⚠ 클라우드 용량은 '역할 기본 쿼터'(worldQuota) 하나로만 표현한다 — 구독에 별도 용량 보너스를 더하지 않는다.
//  (프리미엄=creator 20GB / 라이트=lite 10GB. 2026-08-03 상향: lite 3→5GB, creator 5→10GB. 2026-12-05 상향: lite 5→10GB, creator 10→20GB.)
//  라이트 이용 중 프리미엄을 구매하면 즉시 creator 로 승격되고, 라이트 잔여 기간은 클럭에 그대로 남아
//  프리미엄 만료 후 lite 로 폴백된다(환산·소멸 없음 — resolveSubGrantedRole 이 단일 판정).
//
//  ⚠ 두 클럭 '직렬화'(2026-08-15): 독립 클럭이라는 말은 두 날짜가 나란히 흘러간다는 뜻이기도 해서,
//  프리미엄에 가려진 라이트 기간이 써보지도 못한 채 소멸하는 문제가 있었다. 이제 라이트는 프리미엄 뒤에 줄을 선다 —
//  라이트 연장은 extendLiteUntil(기준선=max(지금, 라이트, 프리미엄)), 프리미엄 연장 시엔 deferLiteAfterPremium 으로
//  대기 중인 라이트를 같은 일수만큼 뒤로 민다. 즉 **선물·구매분은 상위 구독이 끝난 다음부터 적용된다.**
//  순수 함수만 — 서버 의존성 없음(클라이언트에서도 import 가능). DB 쓰기는 호출측(server action)에서.

const DAY_MS = 24 * 60 * 60 * 1000;

function envNum(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 1회 구매(또는 Patreon 1주기)당 연장되는 구독 일수. */
export const SUBSCRIPTION_DAYS = Math.round(envNum("SHOP_SUBSCRIPTION_DAYS", 30));
/** 구독권 가격(코인). */
export const SUBSCRIPTION_PRICE = envNum("SHOP_SUBSCRIPTION_PRICE", 100000);

/** 현재 구독 중인지(만료일이 미래인지). null/과거 = 미구독. */
export function isSubscribed(until: Date | null | undefined): boolean {
  return until != null && until.getTime() > Date.now();
}

/**
 * 구독을 days 만큼 연장한 새 만료일을 계산한다(소스 무관 누적의 핵심).
 *  - 이미 구독 중(미래 만료일)이면 그 만료일에서 이어붙인다(잔여 기간 보존 → 합산).
 *  - 미구독/만료면 지금부터 시작한다.
 * 웹 구매·Patreon 갱신 모두 이 함수로 연장하면 자연히 기간이 합쳐진다.
 */
export function extendSubscriptionUntil(current: Date | null | undefined, days: number): Date {
  const base = isSubscribed(current) ? (current as Date).getTime() : Date.now();
  return new Date(base + days * DAY_MS);
}

/**
 * 구독 만료일을 "적어도 지금+days" 로 끌어올린다(멱등 — 이미 그보다 미래면 그대로).
 *  - Patreon 활성 후원자 연결 시 사용: 재연결을 반복해도 기간이 누적되지 않는다(악용 방지).
 *  - extendSubscriptionUntil(누적/코인 구매)과 달리 더하지 않고 max 로 보장선만 올린다.
 *    → 코인 구매로 이미 더 먼 만료일이면 줄이지 않고, 코인 구매는 이 보장분 위에 별도 가산된다.
 */
export function subscriptionUntilAtLeast(current: Date | null | undefined, days: number): Date {
  const floor = Date.now() + days * DAY_MS;
  const cur = current != null ? current.getTime() : 0;
  return new Date(Math.max(cur, floor));
}

/**
 * 라이트 클럭 연장 — **프리미엄이 살아 있으면 그 뒤에 이어붙인다**(2026-08-15 두 클럭 직렬화).
 *  두 클럭은 각각 절대 만료일이라, 예전에는 프리미엄 기간 동안 라이트 날짜도 나란히 흘러가
 *  써보지도 못한 채 그만큼이 소멸했다(프리미엄이 라이트 혜택을 모두 포함하므로 완전히 가려진다).
 *  기준선을 max(지금, 라이트, 프리미엄)으로 잡아 "선물·구매분은 상위 구독이 끝난 다음부터 적용" 원칙을 만족시킨다.
 */
export function extendLiteUntil(
  liteUntil: Date | null | undefined,
  premiumUntil: Date | null | undefined,
  days: number
): Date {
  const base = Math.max(
    Date.now(),
    isSubscribed(liteUntil) ? (liteUntil as Date).getTime() : 0,
    isSubscribed(premiumUntil) ? (premiumUntil as Date).getTime() : 0
  );
  return new Date(base + days * DAY_MS);
}

/**
 * 프리미엄을 days 만큼 연장할 때, **그 뒤에 대기 중인 라이트 잔여를 같은 일수만큼 뒤로 민다**(잔여 보존).
 *  프리미엄이 30일 늘면 라이트가 시작되는 시점도 30일 뒤로 밀려야 라이트 잔여 일수가 그대로 유지된다.
 *  변경이 필요 없으면 null 을 돌려준다(호출측은 null 이면 라이트 컬럼을 아예 건드리지 않는다):
 *   - 라이트 잔여가 없음(미보유/만료)
 *   - 이미 프리미엄에 완전히 가려진 라이트(직렬화 도입 이전 데이터) — 소급해서 되살리지 않는다.
 */
export function deferLiteAfterPremium(
  liteUntil: Date | null | undefined,
  premiumUntil: Date | null | undefined,
  days: number
): Date | null {
  if (!isSubscribed(liteUntil)) return null;
  const premiumBase = isSubscribed(premiumUntil) ? (premiumUntil as Date).getTime() : Date.now();
  if ((liteUntil as Date).getTime() <= premiumBase) return null;
  return new Date((liteUntil as Date).getTime() + days * DAY_MS);
}

/**
 * 구독자 코인 부스트 적용 — 인게임 활동 보상(누적접속·블록설치) 전용.
 *  boostPercent 100 = +100%(2배). 미구독·부스트 0 이면 원금 그대로 반환한다.
 *  ⚠ 두 티어 공통 혜택이다(라이트=프리미엄, 차이는 포트폴리오뿐) — 두 클럭 중 하나라도 활성이면 적용.
 *    두 클럭이 동시에 활성이어도 배율은 1회만 적용한다(중복 가산 없음).
 */
export function boostedCoinAmount(
  base: number,
  fullUntil: Date | null | undefined,
  liteUntil: Date | null | undefined,
  boostPercent: number
): number {
  if (!isSubscribed(fullUntil) && !isSubscribed(liteUntil)) return base;
  const pct = Number.isFinite(boostPercent) && boostPercent > 0 ? boostPercent : 0;
  if (pct <= 0) return base;
  return Math.round(base * (1 + pct / 100));
}

/**
 * 두 구독 클럭 중 더 먼 만료일(둘 다 없으면 null).
 * 인게임 구독자 표식(blockcanvas.subscriber)처럼 '구독 여부'를 만료일 하나로 표현해야 하는 곳에서 쓴다 —
 * 티어별로 각각 노드를 두지 않고 "구독 중인 마지막 순간"까지 표식을 유지한다.
 */
export function latestSubscriptionUntil(
  a: Date | null | undefined,
  b: Date | null | undefined
): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

/**
 * 구독으로 부여된 역할(role_granted_by_sub=true)의 현재 "올바른" 역할을 두 클럭으로 판정한다.
 *  - 프리미엄(subscription_until) 활성 → creator (포트폴리오 포함 전체 혜택)
 *  - 프리미엄 만료 + 라이트(lite_subscription_until) 활성 → lite (용량 10GB로 축소, 포트폴리오 잠김)
 *  - 둘 다 만료 → null (user 강등 + 표식 해제 대상)
 * 만료 스윕(subscriptionLifecycle)·어드민 구독 조정(adminEconomy)이 공유하는 단일 판정.
 * ⚠ 원래 크리에이터(role_granted_by_sub=false)에는 절대 적용하지 말 것 — 호출측이 표식을 먼저 확인한다.
 */
export function resolveSubGrantedRole(
  fullUntil: Date | null | undefined,
  liteUntil: Date | null | undefined
): "creator" | "lite" | null {
  if (isSubscribed(fullUntil)) return "creator";
  if (isSubscribed(liteUntil)) return "lite";
  return null;
}

/** 남은 구독 일수(올림). 미구독 = 0. 표시용. */
export function subscriptionDaysLeft(until: Date | null | undefined): number {
  if (!isSubscribed(until)) return 0;
  return Math.ceil(((until as Date).getTime() - Date.now()) / DAY_MS);
}
