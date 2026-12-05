import { prisma } from "@/lib/prisma";
import { chargeCoins } from "@/lib/minecraft";
import { getEconomyConfig, logCoinSpend } from "@/lib/economyConfig";
import { beginCharge, markCharged, resolveIntent, refundIntent } from "@/lib/shopChargeGuard";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { isOfficialOrAbove } from "@/lib/roles";
import { clampUserLevel, levelQuotaBytes, profileQuotaBytes, roleQuotaBytes, userLevelQuotaLadder } from "@/lib/worldQuota";
import { gbLabel, missingRequirementsText, nextUserLevelStatus, type UserLevelConfig, type UserLevelSnapshot } from "@/lib/userLevel";

export type UserLevelProfile = { role: string; user_level: number; playtime_minutes_total: number; block_net_total: number };

/** 상점 스냅샷의 userLevel 블록. 웹 상점과 인게임 상점(api/shop/info)이 같은 값을 읽는다. */
export function buildUserLevelSnapshot(cfg: UserLevelConfig, p: UserLevelProfile): UserLevelSnapshot {
  const available = !isOfficialOrAbove(p.role);
  const level = clampUserLevel(p.user_level);
  const quotaBytes = levelQuotaBytes(level);
  const effective = profileQuotaBytes({ role: p.role, user_level: level });
  const next = available
    ? nextUserLevelStatus(cfg, { level, playtimeMinutes: p.playtime_minutes_total, blocks: p.block_net_total })
    : null;
  return {
    available,
    level,
    quotaBytes,
    effectiveQuotaBytes: Number.isFinite(effective) ? effective : null,
    subscriptionOverrides: roleQuotaBytes(p.role) > quotaBytes,
    levels: userLevelQuotaLadder(),
    next: next ? { ...next, quotaBytes: levelQuotaBytes(next.level) } : null,
  };
}

export type UserLevelBuyer = UserLevelProfile & { id: string; creator_name: string; minecraft_uuid: string | null };
export type UserLevelPurchaseResult =
  | { success: true; message: string; level: number; quotaBytes: number; balance: number | null }
  | { success: false; error: string };

/**
 * 클라우드 레벨 구매 코어 — 웹 액션(actions/shop.purchaseUserLevel)과 인게임 라우트(api/shop/user-level)가 공유.
 * 한 번에 한 단계(현재+1)만 산다. 1~5 단계는 결제 전 검사(쓰기 없음) → 결제 사가(차감 → 레벨 조건부 갱신,
 * 실패 시 환불) → 기록. 레벨 갱신은 where user_level=current 로 동시 구매를 막는다.
 */
export async function purchaseUserLevelForProfile(profile: UserLevelBuyer, targetLevel: number): Promise<UserLevelPurchaseResult> {
  if (!profile.minecraft_uuid) return { success: false, error: "먼저 마인크래프트 계정을 연동해주세요." };
  if (isOfficialOrAbove(profile.role)) {
    return { success: false, error: "이 계정은 이미 더 큰 클라우드 용량을 쓰고 있어 레벨을 살 수 없어요." };
  }
  const current = clampUserLevel(profile.user_level);
  if (current >= 4) return { success: false, error: "이미 최고 레벨(Lv.4)이에요." };
  // 결제 전에 거른다 — 더블클릭·오래된 화면이 두 단계를 연달아 사지 못하게.
  if (!Number.isInteger(targetLevel) || targetLevel !== current + 1) {
    return { success: false, error: "화면이 오래됐어요. 상점을 다시 열어 주세요." };
  }
  const cfg = await getEconomyConfig();
  const status = nextUserLevelStatus(cfg, { level: current, playtimeMinutes: profile.playtime_minutes_total, blocks: profile.block_net_total });
  if (!status) return { success: false, error: "이미 최고 레벨(Lv.4)이에요." };
  if (!status.eligible) return { success: false, error: `아직 조건이 모자라요 — ${missingRequirementsText(status)}` };

  const next = current + 1;
  const price = status.price;
  const minecraftUuid = profile.minecraft_uuid;
  let intentId: string | null = null;
  let balance: number | null = null;

  if (price > 0) {
    intentId = await beginCharge({ profileId: profile.id, minecraftUuid, amount: price, purpose: "shop_user_level" });
    const charge = await chargeCoins(minecraftUuid, price);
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
    balance = charge.balance ?? null;
  }

  let updated = false;
  try {
    const res = await prisma.profile.updateMany({ where: { id: profile.id, user_level: current }, data: { user_level: next } });
    updated = res.count === 1;
  } catch (e) {
    console.error("[shop] user level update failed:", e);
    updated = false;
  }
  if (!updated) {
    if (price > 0) {
      await refundIntent(intentId, { minecraftUuid, amount: price, reason: "레벨 해금 결제 실패 환불" });
      return { success: false, error: "구매 처리 중 오류가 발생했습니다. (코인 환불됨)" };
    }
    return { success: false, error: "다른 요청이 먼저 처리됐어요. 상점을 다시 열어 주세요." };
  }
  if (price > 0) await resolveIntent(intentId);

  const levelBytes = levelQuotaBytes(next);
  await prisma.creatorLog.create({
    data: {
      creator_name: profile.creator_name,
      action: "SHOP_USER_LEVEL",
      target_id: String(next),
      details: price > 0
        ? `-${price}코인 (Lv.${current} → Lv.${next}, 레벨 용량 ${gbLabel(levelBytes)})`
        : `무료 (Lv.${current} → Lv.${next}, 레벨 용량 ${gbLabel(levelBytes)})`,
    },
  }).catch(() => {});
  if (price > 0) {
    await logCoinSpend({ profileId: profile.id, minecraftUuid, amount: price, source: "shop_user_level", reason: `레벨 해금 Lv.${next}` });
  }
  try { await evaluateQuota(profile.id); } catch { /* 재평가 실패는 구매 결과에 영향 없음 */ }

  const effective = profileQuotaBytes({ role: profile.role, user_level: next });
  const message =
    roleQuotaBytes(profile.role) >= levelBytes
      ? `Lv.${next} 해금! 지금 용량(${gbLabel(effective)})은 그대로이고, 레벨 용량 ${gbLabel(levelBytes)}는 구독·역할이 바뀌어도 계속 남아요.`
      : `Lv.${next} 해금! 클라우드 용량이 ${gbLabel(levelBytes)}가 됐어요.`;
  return { success: true, message, level: next, quotaBytes: levelBytes, balance };
}
