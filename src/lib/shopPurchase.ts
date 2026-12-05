import { prisma } from "@/lib/prisma";
import { refreshMinecraftIdentitySnapshots } from "@/lib/minecraftIdentitySnapshots";
import {
  chargeCoins,
  getEconomyBalance,
  getPlotClaimInfo,
  setMinecraftNickname,
  syncSubscription,
} from "@/lib/minecraft";
import { findShopItem, SHOP_ITEMS } from "@/lib/shop";
import { validateNickname, NICK_MIN_LEN, NICK_MAX_LEN } from "@/lib/nicknameFilter";
import { nicknameConflictReason } from "@/lib/nicknameAvailability";
import {
  isSubscribed,
  extendSubscriptionUntil,
  extendLiteUntil,
  deferLiteAfterPremium,
  subscriptionDaysLeft,
  latestSubscriptionUntil,
} from "@/lib/subscription";
import { isCreatorOrAbove } from "@/lib/roles";
import { pushWebRoleToLp } from "@/lib/roleSync";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { getWorldQuotaBytes, getMaxWorlds } from "@/lib/worldQuota";
import { getEconomyConfig, logCoinSpend } from "@/lib/economyConfig";
import { beginCharge, markCharged, resolveIntent, refundIntent } from "@/lib/shopChargeGuard";
import { normalizeMinecraftUuid } from "@/lib/minecraftUuid";

/**
 * 상점 구매 코어 — 웹 세션 액션(actions/shop)과 인게임 인바운드 라우트(api/shop/purchase)가 공유.
 * 소유확인 → 코인 차감(서버 CMI) → 구매 기록(실패 시 환불). profile 은 호출 측에서 인증/해석.
 * 품목별 효과(혜택 부여 등)는 구매 성공 후 호출 측에서 적용한다.
 */
export async function purchaseItemForProfile(
  profile: { id: string; creator_name: string; minecraft_uuid: string | null },
  itemKey: string
): Promise<{ success: boolean; message?: string; error?: string; balance?: number | null }> {
  if (!profile.minecraft_uuid) return { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." };
  const item = findShopItem(itemKey);
  if (!item) return { success: false, error: "존재하지 않는 상품입니다." };

  const already = await prisma.purchase.findUnique({
    where: { profile_id_item_key: { profile_id: profile.id, item_key: item.key } },
    select: { id: true },
  });
  if (already) return { success: false, error: "이미 보유한 상품입니다." };

  // 결제 사가 가드 — 차감~부여 사이 크래시 시 접속 정산으로 자동 환불(shopChargeGuard).
  const intentId = await beginCharge({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: item.price, purpose: `shop_item:${item.key}` });

  // 1) 코인 차감(서버 CMI). 실패 시 중단.
  const charge = await chargeCoins(profile.minecraft_uuid, item.price);
  if (!charge.success) {
    await resolveIntent(intentId);
    return {
      success: false,
      error:
        charge.status === 402 ? "코인이 부족합니다." :
        charge.status === 503 ? "경제 시스템이 비활성 상태입니다. (관리자 문의)" :
        "결제에 실패했습니다.",
    };
  }
  await markCharged(intentId);

  // 2) 소유 기록(실패 시 환불).
  try {
    await prisma.purchase.create({
      data: { profile_id: profile.id, item_key: item.key, kind: item.kind, price: item.price },
    });
  } catch {
    await refundIntent(intentId, { minecraftUuid: profile.minecraft_uuid, amount: item.price, reason: "구매 취소 환불" });
    return { success: false, error: "구매 처리 중 오류가 발생했습니다. (코인 환불됨)" };
  }
  await resolveIntent(intentId);

  await prisma.creatorLog.create({
    data: { creator_name: profile.creator_name, action: "SHOP_BUY", target_id: item.key, details: `-${item.price}코인` },
  }).catch(() => {});
  // 경제 원장 — 상점 구매(소각). 환불 구간을 지난 성공 시점에만 기록(유령 유출 방지).
  await logCoinSpend({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: item.price, source: "shop_item", reason: item.label });

  return { success: true, message: `'${item.label}'을(를) 구매했습니다.`, balance: charge.balance ?? null };
}

/** 인게임 상점 GUI / 웹 상점 화면이 공유하는 렌더 스냅샷 모양. */
export interface ShopSnapshot {
  items: { key: string; label: string; description: string; price: number }[];
  owned: string[];
  balance: number | null; // 코인 잔액(미연동/경제 미가동 시 null)
  linked: boolean; // 마크 연동 여부
  nick: { price: number; resetPrice: number; minLen: number; maxLen: number };
  subscription: {
    price: number;
    days: number;
    quotaBytes: number; // 프리미엄(creator) 역할의 클라우드 쿼터 총량 — 보너스 가산이 아니라 '역할 기본값' 그대로다
    worldLimit: number; // 프리미엄(creator) 월드 보유 한도
    coinBoostPercent: number; // 접속·블록 보상 추가 비율(100=2배). 0이면 부스트 비활성
    active: boolean;
    until: string | null; // ISO
    daysLeft: number;
  };
  // 라이트 구독 — 프리미엄과 혜택이 동일하고 포트폴리오만 빠진다. 클럭은 프리미엄과 독립.
  liteSubscription: {
    price: number;
    days: number; // 프리미엄과 공용(subscriptionDays)
    quotaBytes: number; // 라이트 역할의 클라우드 쿼터(표시용 — worldQuota 단일 소스)
    worldLimit: number; // 라이트 역할의 월드 보유 한도(프리미엄과 동일)
    coinBoostPercent: number; // 접속·블록 보상 추가 비율(프리미엄과 동일). 0이면 부스트 비활성
    active: boolean; // 라이트 클럭 활성 여부(프리미엄 이용 중이면 role 은 creator 지만 클럭은 배경에서 유지)
    until: string | null; // ISO
    daysLeft: number;
    eligible: boolean; // 구매 가능 여부 = 역할이 user/lite (creator 이상은 이미 상위 혜택 보유)
  };
  plotSlot: {
    price: number; // 다음 구매 가격(300×2^bonus). max 도달 시 0.
    bonus: number; // 현재까지 구매한 확장 수(=최대 플롯 한도 개인 보너스)
    max: number; // 1인당 최대 구매 개수(0=무제한)
    baseLimit: number | null; // 역할(LP 그룹) 기본 claim 한도. 미연동/오프라인 시 null. 0=무제한.
    limit: number | null; // 현재 최종 한도(base+bonus). 0=무제한.
    owned: number | null; // 현재 소유 플롯 수
  };
}

/**
 * 상점 렌더 스냅샷 — 웹 세션 화면(actions/shop.getMyShop)과 인게임 GUI(api/shop/info)가 공유.
 * 카탈로그·닉가격·구독 정책은 전부 단일 소스(lib/shop, lib/subscription)에서 읽어 진실원본 일치.
 */
export async function buildShopSnapshot(
  profile: { id: string; role: string; minecraft_uuid: string | null; subscription_until: Date | null; lite_subscription_until: Date | null; plot_slot_bonus: number }
): Promise<ShopSnapshot> {
  const owned = await prisma.purchase.findMany({
    where: { profile_id: profile.id },
    select: { item_key: true },
  });

  const cfg = await getEconomyConfig(); // 가격은 SiteSetting(어드민 편집) → 웹·인게임 GUI 공통

  // 잔액 + 플롯 claim 한도(base/limit/owned)는 인게임 서버 조회(best-effort). 미연동/오프라인이면 null.
  let balance: number | null = null;
  let claim: { base?: number; limit?: number; owned?: number } = {};
  if (profile.minecraft_uuid) {
    const b = await getEconomyBalance(profile.minecraft_uuid);
    balance = b.balance;
    const info = await getPlotClaimInfo(profile.minecraft_uuid, profile.plot_slot_bonus);
    if (info.success) claim = { base: info.base, limit: info.limit, owned: info.owned };
  }

  const slotBonus = Math.max(0, profile.plot_slot_bonus ?? 0);
  const atMax = cfg.plotSlotMax > 0 && slotBonus >= cfg.plotSlotMax;

  return {
    items: SHOP_ITEMS.map((i) => ({ key: i.key, label: i.label, description: i.description, price: i.price })),
    owned: owned.map((o) => o.item_key),
    balance,
    linked: !!profile.minecraft_uuid,
    nick: { price: cfg.nickPrice, resetPrice: cfg.nickResetPrice, minLen: NICK_MIN_LEN, maxLen: NICK_MAX_LEN },
    subscription: {
      price: cfg.subscriptionPrice,
      days: cfg.subscriptionDays,
      quotaBytes: getWorldQuotaBytes("creator"),
      worldLimit: getMaxWorlds("creator"),
      coinBoostPercent: cfg.subscriberBoostPercent,
      active: isSubscribed(profile.subscription_until),
      until: profile.subscription_until ? profile.subscription_until.toISOString() : null,
      daysLeft: subscriptionDaysLeft(profile.subscription_until),
    },
    liteSubscription: {
      price: cfg.liteSubscriptionPrice,
      days: cfg.subscriptionDays,
      quotaBytes: getWorldQuotaBytes("lite"),
      worldLimit: getMaxWorlds("lite"),
      coinBoostPercent: cfg.subscriberBoostPercent,
      active: isSubscribed(profile.lite_subscription_until),
      until: profile.lite_subscription_until ? profile.lite_subscription_until.toISOString() : null,
      daysLeft: subscriptionDaysLeft(profile.lite_subscription_until),
      eligible: !isCreatorOrAbove(profile.role), // user·lite 만 구매 가능(코어 subscribeLiteForProfile 과 동일 판정)
    },
    plotSlot: {
      price: atMax ? 0 : plotSlotPrice(slotBonus, cfg.plotSlotBase),
      bonus: slotBonus,
      max: cfg.plotSlotMax,
      baseLimit: claim.base ?? null,
      limit: claim.limit ?? null,
      owned: claim.owned ?? null,
    },
  };
}

/**
 * BLOCKCANVAS 구독(프리미엄) 구매/연장 코어 — 웹 세션 액션(actions/shop.purchaseSubscription)과
 * 인게임 인바운드 라우트(api/shop/subscription)가 공유. profile 은 호출 측에서 인증/해석.
 * ⚠ 구독은 누적형(소유 차단 없음) — purchaseItemForProfile 을 거치면 안 된다(전용 코어).
 * 코인 차감 → subscription_until 연장(+승격, 실패 시 환불) → 쿼터 재평가 → 인게임 동기화(best-effort).
 * 환불 try 는 charge→update 구간만 감싼다(이후 quota/sync 실패가 활성 구독을 환불시키지 않게).
 * 라이트 이용 중(role=lite) 구매 = 즉시 creator 승격. 라이트 잔여 클럭(lite_subscription_until)은
 * 그대로 남아 프리미엄 만료 후 스윕이 lite 로 폴백시킨다(잔여 소멸 없음).
 */
export async function subscribeForProfile(profile: {
  id: string;
  creator_name: string;
  minecraft_uuid: string | null;
  role: string;
  subscription_until: Date | null;
  lite_subscription_until: Date | null;
  role_granted_by_sub: boolean;
}): Promise<{ success: boolean; message?: string; error?: string; balance?: number | null; until?: string; daysLeft?: number }> {
  if (!profile.minecraft_uuid) return { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." };

  const cfg = await getEconomyConfig(); // 가격/기간은 SiteSetting(어드민 편집)

  // 결제 사가 가드 — 차감~부여 사이 크래시 시 접속 정산으로 자동 환불(shopChargeGuard).
  const intentId = await beginCharge({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: cfg.subscriptionPrice, purpose: "shop_subscription" });

  // 1) 코인 차감
  const charge = await chargeCoins(profile.minecraft_uuid, cfg.subscriptionPrice);
  if (!charge.success) {
    await resolveIntent(intentId);
    return {
      success: false,
      error:
        charge.status === 402 ? "코인이 부족합니다." :
        charge.status === 503 ? "경제 시스템이 비활성 상태입니다. (관리자 문의)" :
        "결제에 실패했습니다.",
    };
  }
  await markCharged(intentId);
  // 2) 구독 연장(누적) + 포트폴리오 혜택: role=user/lite 면 creator 로 승격(role_granted_by_sub 표식).
  //    lite→creator 는 상위 티어 전환 — 라이트 잔여는 소멸하지 않고 프리미엄 뒤로 밀린다(두 클럭 직렬화).
  const promote = ["user", "lite"].includes((profile.role || "").toLowerCase());
  const liteShift = deferLiteAfterPremium(profile.lite_subscription_until, profile.subscription_until, cfg.subscriptionDays);
  let until: Date;
  try {
    const updated = await prisma.profile.update({
      where: { id: profile.id },
      data: {
        subscription_until: extendSubscriptionUntil(profile.subscription_until, cfg.subscriptionDays),
        ...(liteShift ? { lite_subscription_until: liteShift } : {}),
        ...(promote ? { role: "creator", role_granted_by_sub: true } : {}),
      },
      select: { subscription_until: true },
    });
    until = updated.subscription_until as Date;
  } catch {
    await refundIntent(intentId, { minecraftUuid: profile.minecraft_uuid, amount: cfg.subscriptionPrice, reason: "구독 결제 실패 환불" });
    return { success: false, error: "구독 처리에 실패했습니다. (코인 환불됨)" };
  }
  await resolveIntent(intentId);
  // 3) 쿼터 재평가 — 용량 혜택으로 잠금/경고가 풀릴 수 있다(실패는 무시).
  try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
  // 4) 인게임 동기화 — 구독자 표식은 두 클럭 중 더 먼 만료일까지 유지. best-effort(실패해도 구독 유효).
  try { await syncSubscription(profile.minecraft_uuid, latestSubscriptionUntil(until, liteShift ?? profile.lite_subscription_until)); } catch { /* 동기화 실패는 무시 */ }
  // 5) 승격했으면 인게임 역할(LP creator)도 부여 — 광고한 '역할 변경(Creator)' 혜택의 실체.
  //    실패해도 다음 접속의 role-sync 자가치유(sub-granted-role 분기)가 다시 맞춘다.
  if (promote) await pushWebRoleToLp(profile.minecraft_uuid, "creator");

  await prisma.creatorLog.create({
    data: { creator_name: profile.creator_name, action: "SHOP_SUBSCRIPTION", target_id: until.toISOString(), details: `-${cfg.subscriptionPrice}코인 (+${cfg.subscriptionDays}일)` },
  }).catch(() => {});
  // 경제 원장 — 구독 결제(소각). 환불 구간을 지난 성공 시점에만 기록.
  await logCoinSpend({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: cfg.subscriptionPrice, source: "shop_subscription", reason: `구독 +${cfg.subscriptionDays}일` });

  return {
    success: true,
    message: `구독이 ${cfg.subscriptionDays}일 연장됐어요.`,
    balance: charge.balance ?? null,
    until: until.toISOString(),
    daysLeft: subscriptionDaysLeft(until),
  };
}

/**
 * 라이트 구독 구매/연장 코어 — 웹 세션 액션(actions/shop.purchaseLiteSubscription)과
 * 인게임 인바운드 라우트(api/shop/subscription, tier=lite)가 공유. profile 은 호출 측에서 인증/해석.
 * 혜택 = 프리미엄과 동일(월드 14개 · 전송 2배 · 코인 부스트 · 인게임 Creator 역할).
 *   차이는 둘뿐 — **클라우드 5GB**(프리미엄 10GB)와 **웹 포트폴리오 페이지 미해금**(role=lite 는 canManagePortfolio=false).
 * ⚠ 구매 자격 = user/lite 만. creator 이상은 이미 상위 혜택을 보유하므로 차단(스냅샷 eligible 과 동일 판정).
 * 코인 차감 → lite_subscription_until 연장(+user→lite 승격, 실패 시 환불) → 쿼터 재평가 → 인게임 동기화.
 */
export async function subscribeLiteForProfile(profile: {
  id: string;
  creator_name: string;
  minecraft_uuid: string | null;
  role: string;
  subscription_until: Date | null;
  lite_subscription_until: Date | null;
}): Promise<{ success: boolean; message?: string; error?: string; balance?: number | null; until?: string; daysLeft?: number }> {
  if (!profile.minecraft_uuid) return { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." };
  if (isCreatorOrAbove(profile.role)) {
    return { success: false, error: "라이트 구독은 일반 사용자 전용이에요. 현재 등급에 라이트 혜택(용량·속도)이 이미 모두 포함되어 있어요." };
  }

  const cfg = await getEconomyConfig(); // 가격/기간은 SiteSetting(어드민 편집)

  // 결제 사가 가드 — 차감~부여 사이 크래시 시 접속 정산으로 자동 환불(shopChargeGuard).
  const intentId = await beginCharge({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: cfg.liteSubscriptionPrice, purpose: "shop_lite_subscription" });

  // 1) 코인 차감
  const charge = await chargeCoins(profile.minecraft_uuid, cfg.liteSubscriptionPrice);
  if (!charge.success) {
    await resolveIntent(intentId);
    return {
      success: false,
      error:
        charge.status === 402 ? "코인이 부족합니다." :
        charge.status === 503 ? "경제 시스템이 비활성 상태입니다. (관리자 문의)" :
        "결제에 실패했습니다.",
    };
  }
  await markCharged(intentId);
  // 2) 라이트 클럭 연장(누적) + role=user 면 lite 로 승격(role_granted_by_sub 표식 — 만료 스윕이 회수).
  //    ⚠ 프리미엄이 살아 있으면 그 뒤에 이어붙인다(extendLiteUntil) — 상위 구독에 가려 라이트가 소멸하지 않게.
  const promote = (profile.role || "").toLowerCase() === "user";
  let until: Date;
  try {
    const updated = await prisma.profile.update({
      where: { id: profile.id },
      data: {
        lite_subscription_until: extendLiteUntil(profile.lite_subscription_until, profile.subscription_until, cfg.subscriptionDays),
        ...(promote ? { role: "lite", role_granted_by_sub: true } : {}),
      },
      select: { lite_subscription_until: true },
    });
    until = updated.lite_subscription_until as Date;
  } catch {
    await refundIntent(intentId, { minecraftUuid: profile.minecraft_uuid, amount: cfg.liteSubscriptionPrice, reason: "라이트 구독 결제 실패 환불" });
    return { success: false, error: "구독 처리에 실패했습니다. (코인 환불됨)" };
  }
  await resolveIntent(intentId);
  // 3) 쿼터 재평가 — 용량 상향(1GB→5GB)으로 잠금/경고가 풀릴 수 있다(실패는 무시).
  try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
  // 4) 인게임 동기화 — 구독자 표식(두 클럭 중 더 먼 만료일) + 역할(LP creator). 라이트도 인게임 혜택은 프리미엄과 동일.
  try { await syncSubscription(profile.minecraft_uuid, latestSubscriptionUntil(profile.subscription_until, until)); } catch { /* 동기화 실패는 무시 */ }
  if (promote) await pushWebRoleToLp(profile.minecraft_uuid, "lite");

  await prisma.creatorLog.create({
    data: { creator_name: profile.creator_name, action: "SHOP_LITE_SUBSCRIPTION", target_id: until.toISOString(), details: `-${cfg.liteSubscriptionPrice}코인 (+${cfg.subscriptionDays}일)` },
  }).catch(() => {});
  // 경제 원장 — 라이트 구독 결제(소각). 환불 구간을 지난 성공 시점에만 기록.
  await logCoinSpend({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: cfg.liteSubscriptionPrice, source: "shop_lite_subscription", reason: `라이트 구독 +${cfg.subscriptionDays}일` });

  return {
    success: true,
    message: `라이트 구독이 ${cfg.subscriptionDays}일 연장됐어요.`,
    balance: charge.balance ?? null,
    until: until.toISOString(),
    daysLeft: subscriptionDaysLeft(until),
  };
}

type NicknamePurchaseResult = { success: boolean; message?: string; error?: string; balance?: number | null; nick?: string | null };
const nicknamePurchaseState = globalThis as typeof globalThis & { __bcNicknamePurchases?: Set<string> };

/**
 * 닉네임 변경·초기화권 코어 — 웹 세션 액션과 인게임 상점 라우트가 공유하는 즉시 사용 상품.
 * 검증(길이/금지어 + 다른 계정의 닉·계정명과 겹침) → 코인 차감 → CMI 닉 적용(실패 시 환불) → 기록.
 */
export async function changeNicknameForProfile(
  profile: { id: string; creator_name: string; minecraft_uuid: string | null },
  newNick: string | null
): Promise<NicknamePurchaseResult> {
  if (!profile.minecraft_uuid) return { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." };

  // 변경과 초기화가 겹치면 서버별 적용 및 웹 사본 갱신 순서가 뒤집힐 수 있다.
  const pending = nicknamePurchaseState.__bcNicknamePurchases ??= new Set<string>();
  const key = normalizeMinecraftUuid(profile.minecraft_uuid) || profile.minecraft_uuid;
  if (pending.has(key)) return { success: false, error: "이전 닉네임 요청을 처리 중입니다." };
  // 두 계정이 같은 닉을 동시에 사면 둘 다 중복 검사를 통과한다 — 적용이 끝날 때까지 그 닉도 잡아 둔다(단일 인스턴스).
  const nickKey = typeof newNick === "string" ? `nick:${newNick.trim().toLowerCase()}` : null;
  if (nickKey && pending.has(nickKey)) return { success: false, error: "다른 계정이 같은 닉네임을 신청하는 중이에요. 잠시 후 다시 시도해주세요." };
  pending.add(key);
  if (nickKey) pending.add(nickKey);
  try {
    return await purchaseNickname({ ...profile, minecraft_uuid: profile.minecraft_uuid }, newNick);
  } finally {
    pending.delete(key);
    if (nickKey) pending.delete(nickKey);
  }
}

async function purchaseNickname(
  profile: { id: string; creator_name: string; minecraft_uuid: string },
  newNick: string | null,
): Promise<NicknamePurchaseResult> {
  const reset = newNick === null;
  let nick: string | null = null;
  if (!reset) {
    if (typeof newNick !== "string") return { success: false, error: "닉네임을 입력해주세요." };
    const v = validateNickname(newNick);
    if (!v.ok || !v.nick) return { success: false, error: v.reason || "사용할 수 없는 닉네임입니다." };
    nick = v.nick;
    // 다른 계정의 닉·계정명과 겹치면 차감 전에 거부(CMI /nick 의 사용 중 검사를 거치지 않는 적용 경로라서).
    const conflict = await nicknameConflictReason(nick, profile);
    if (conflict) return { success: false, error: conflict };
  }
  const cfg = await getEconomyConfig();
  const price = reset ? cfg.nickResetPrice : cfg.nickPrice;
  const source = reset ? "shop_nickname_reset" : "shop_nickname";
  const label = reset ? "닉네임 초기화" : "닉네임 변경";

  // 결제 사가 가드 — 차감~부여 사이 크래시 시 접속 정산으로 자동 환불(shopChargeGuard).
  const intentId = await beginCharge({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: price, purpose: source });

  // 1) 코인 차감
  const charge = await chargeCoins(profile.minecraft_uuid, price);
  if (!charge.success) {
    await resolveIntent(intentId);
    return {
      success: false,
      error:
        charge.status === 402 ? "코인이 부족합니다." :
        charge.status === 503 ? "경제 시스템이 비활성 상태입니다. (관리자 문의)" :
        "결제에 실패했습니다.",
    };
  }
  await markCharged(intentId);
  // 2) 닉 적용(실패 시 환불)
  const applied = await setMinecraftNickname(profile.minecraft_uuid, nick);
  if (!applied.success) {
    await refundIntent(intentId, { minecraftUuid: profile.minecraft_uuid, amount: price, reason: `${label} 실패 환불` });
    return {
      success: false,
      error: applied.status === 404
        ? "서버 접속 이력이 없어 적용할 수 없습니다. (코인 환불됨)"
        : reset && applied.status === 409
          ? "이미 마인크래프트 계정명을 사용 중입니다. (코인 환불됨)"
          : `${label}에 실패했습니다. (코인 환불됨)`,
    };
  }
  // 초대·검색이 새 닉을 즉시 해석하도록 웹 사본도 같은 요청에서 갱신한다.
  // DB 일시 실패는 프레즌스 하트비트가 다음 주기에 다시 맞추므로 적용된 닉을 되돌리거나 환불하지 않는다.
  const updatedIdentity = await prisma.profile.update({
    where: { id: profile.id },
    data: { minecraft_nick: nick },
    select: { minecraft_uuid: true, minecraft_username: true },
  }).catch(() => null);
  if (updatedIdentity?.minecraft_uuid && updatedIdentity.minecraft_username) {
    await refreshMinecraftIdentitySnapshots({
      uuid: updatedIdentity.minecraft_uuid,
      username: updatedIdentity.minecraft_username,
      nickname: nick,
    }).catch(() => {});
  }
  await resolveIntent(intentId);
  await prisma.creatorLog.create({
    data: { creator_name: profile.creator_name, action: reset ? "SHOP_NICK_RESET" : "SHOP_NICK_CHANGE", target_id: nick ?? updatedIdentity?.minecraft_username ?? profile.minecraft_uuid, details: `-${price}코인` },
  }).catch(() => {});
  // 경제 원장 — 닉네임 변경권(소각). 환불 구간을 지난 성공 시점에만 기록.
  await logCoinSpend({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: price, source, reason: nick ?? label });

  const message = reset ? "닉네임을 마인크래프트 계정명으로 되돌렸어요." : `닉네임을 '${nick}'(으)로 변경했어요.`;
  return { success: true, message, balance: charge.balance ?? null, nick };
}

/**
 * 플롯 확장 구매권 다음 구매 가격 = base × 2^(현재 보유 확장 수). 구매할수록 2배씩 증가(300→600→1200→2400…).
 * 지수는 오버플로/무의미 방지로 상한(30)에서 고정한다(2^30 이상은 잔액으로 도달 불가). base<=0 이면 0.
 */
export function plotSlotPrice(bonus: number, base: number): number {
  if (!Number.isFinite(base) || base <= 0) return 0;
  const exp = Math.min(Math.max(0, Math.floor(bonus)), 30);
  return Math.round(base * Math.pow(2, exp));
}

/**
 * 플롯 확장 구매권 코어 — 웹 세션 액션(actions/shop.purchasePlotSlot)과 인게임 인바운드 라우트(api/shop/plot-slot)가 공유.
 * ⚠ 누적형(소유 차단 없음) — purchaseItemForProfile 을 거치지 않는다. 구매 1회 = 최대 플롯 claim 한도 +1.
 * 한도 검사 → 코인 차감(CMI) → plot_slot_bonus +1(실패 시 환불) → 원장/로그. 실제 한도 강제는 플러그인이
 * claim 시 plot_slot_bonus 를 받아 base 한도에 가산한다(lib/minecraft.claimPlot·PlotApi.resolveClaimLimit).
 */
export async function purchasePlotSlotForProfile(profile: {
  id: string;
  creator_name: string;
  minecraft_uuid: string | null;
  plot_slot_bonus: number;
}): Promise<{ success: boolean; message?: string; error?: string; balance?: number | null; bonus?: number; nextPrice?: number }> {
  if (!profile.minecraft_uuid) return { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." };

  const cfg = await getEconomyConfig(); // 가격/상한은 SiteSetting(어드민 편집)
  const current = Math.max(0, profile.plot_slot_bonus ?? 0);
  if (cfg.plotSlotMax > 0 && current >= cfg.plotSlotMax) {
    return { success: false, error: "플롯 확장 한도에 도달했습니다." };
  }
  const price = plotSlotPrice(current, cfg.plotSlotBase);
  if (price <= 0) return { success: false, error: "현재 플롯 확장권을 판매하지 않습니다." };

  // 결제 사가 가드 — 차감~부여 사이 크래시 시 접속 정산으로 자동 환불(shopChargeGuard).
  const intentId = await beginCharge({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: price, purpose: "shop_plot_slot" });

  // 1) 코인 차감(서버 CMI). 실패 시 중단.
  const charge = await chargeCoins(profile.minecraft_uuid, price);
  if (!charge.success) {
    await resolveIntent(intentId);
    return {
      success: false,
      error:
        charge.status === 402 ? "코인이 부족합니다." :
        charge.status === 503 ? "경제 시스템이 비활성 상태입니다. (관리자 문의)" :
        "결제에 실패했습니다.",
    };
  }
  await markCharged(intentId);

  // 2) 보너스 +1(실패 시 환불). 조건부 증가(where plot_slot_bonus=current)로 동시구매 경합을 차단한다.
  const updatedBonus = current + 1;
  try {
    const res = await prisma.profile.updateMany({
      where: { id: profile.id, plot_slot_bonus: current },
      data: { plot_slot_bonus: { increment: 1 } },
    });
    if (res.count !== 1) throw new Error("concurrent-modify");
  } catch {
    await refundIntent(intentId, { minecraftUuid: profile.minecraft_uuid, amount: price, reason: "플롯 확장권 결제 실패 환불" });
    return { success: false, error: "구매 처리 중 오류가 발생했습니다. (코인 환불됨)" };
  }
  await resolveIntent(intentId);

  await prisma.creatorLog.create({
    data: { creator_name: profile.creator_name, action: "SHOP_PLOT_SLOT", target_id: String(updatedBonus), details: `-${price}코인 (플롯 한도 +1, 누적 ${updatedBonus})` },
  }).catch(() => {});
  // 경제 원장 — 플롯 확장권(소각). 환불 구간을 지난 성공 시점에만 기록.
  await logCoinSpend({ profileId: profile.id, minecraftUuid: profile.minecraft_uuid, amount: price, source: "shop_plot_slot", reason: `플롯 확장권 #${updatedBonus}` });

  const atMax = cfg.plotSlotMax > 0 && updatedBonus >= cfg.plotSlotMax;
  return {
    success: true,
    message: `플롯 확장권을 구매했어요. 최대 플롯 구매 한도가 +1 되었습니다.`,
    balance: charge.balance ?? null,
    bonus: updatedBonus,
    nextPrice: atMax ? 0 : plotSlotPrice(updatedBonus, cfg.plotSlotBase),
  };
}
