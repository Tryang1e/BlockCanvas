"use server";

import { sessionProfile } from "@/lib/server-auth";
import {
  purchaseItemForProfile,
  buildShopSnapshot,
  subscribeForProfile,
  subscribeLiteForProfile,
  changeNicknameForProfile,
  purchasePlotSlotForProfile,
} from "@/lib/shopPurchase";
import { purchaseUserLevelForProfile } from "@/lib/userLevelPurchase";

async function authedProfile() {
  return sessionProfile(); // 서명·만료·token_version 대조까지 (무효화 세션 거부)
}

/** 상점 데이터 — 일반 카탈로그 + 특별 상품(닉변권·구독) + 코인 잔액 + 마크 연동 여부.
 *  렌더 스냅샷은 인게임 GUI(api/shop/info)와 공유하는 buildShopSnapshot 으로 구성(진실원본 일치). */
export async function getMyShop() {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const snapshot = await buildShopSnapshot(profile);
    return { success: true as const, ...snapshot };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 일반 카탈로그 구매(웹 세션) — 공용 코어(purchaseItemForProfile)에 위임. 인게임 /상점구매와 동일 로직. */
export async function purchaseItem(itemKey: string) {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const r = await purchaseItemForProfile(profile, itemKey);
    return r.success
      ? { success: true as const, message: r.message, balance: r.balance ?? null }
      : { success: false as const, error: r.error };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 닉네임 변경·초기화권 — 인게임 상점과 같은 로직으로 적용한다. null은 초기화 요청.
 * (검증 → 코인 차감 → CMI 닉 적용 → 실패 시 환불은 코어가 처리)
 */
export async function changeNicknameAction(newNick: string | null) {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const r = await changeNicknameForProfile(profile, newNick);
    return r.success
      ? { success: true as const, message: r.message, balance: r.balance ?? null, nick: r.nick }
      : { success: false as const, error: r.error };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 플롯 확장 구매권 — 공용 코어(purchasePlotSlotForProfile)에 위임. 인게임 상점 GUI와 동일 로직.
 * ⚠ 누적형(소유 차단 없음) — 구매마다 최대 플롯 claim 한도 +1, 가격은 2배씩 증가.
 */
export async function purchasePlotSlot() {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const r = await purchasePlotSlotForProfile(profile);
    return r.success
      ? { success: true as const, message: r.message, balance: r.balance ?? null, bonus: r.bonus, nextPrice: r.nextPrice }
      : { success: false as const, error: r.error };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 클라우드 레벨 구매(Lv.1~4, 한 번에 한 단계) — 공용 코어(purchaseUserLevelForProfile)에 위임. 인게임 상점과 동일 로직.
 * targetLevel 은 화면이 보여 준 "다음 레벨"이며, 현재+1 이 아니면 결제 전에 거절된다.
 */
export async function purchaseUserLevel(targetLevel: number) {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const r = await purchaseUserLevelForProfile(profile, targetLevel);
    return r.success
      ? { success: true as const, message: r.message, balance: r.balance, level: r.level }
      : { success: false as const, error: r.error };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * BLOCKCANVAS 구독권(프리미엄) — 공용 코어(subscribeForProfile)에 위임. 인게임 상점 GUI와 동일 로직.
 * (코인 차감 → subscription_until 연장 + 승격 → 쿼터 재평가 → 인게임 동기화는 코어가 처리)
 */
export async function purchaseSubscription() {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const r = await subscribeForProfile(profile);
    return r.success
      ? { success: true as const, message: r.message, balance: r.balance ?? null, until: r.until, daysLeft: r.daysLeft }
      : { success: false as const, error: r.error };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 라이트 구독권 — 공용 코어(subscribeLiteForProfile)에 위임. 인게임 상점 GUI(tier=lite)와 동일 로직.
 * 혜택 = 프리미엄과 동일(월드 14개·전송 2배·코인 부스트·인게임 Creator), 단 클라우드 10GB(프리미엄 20GB) + 포트폴리오 없음.
 * user/lite 만 구매 가능.
 */
export async function purchaseLiteSubscription() {
  try {
    const profile = await authedProfile();
    if (!profile) return { success: false as const, error: "로그인이 필요합니다." };
    const r = await subscribeLiteForProfile(profile);
    return r.success
      ? { success: true as const, message: r.message, balance: r.balance ?? null, until: r.until, daysLeft: r.daysLeft }
      : { success: false as const, error: r.error };
  } catch (e) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}
