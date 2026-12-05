import { prisma } from "@/lib/prisma";
import { getEconomyConfig, deliverCoins } from "@/lib/economyConfig";
import { boostedCoinAmount } from "@/lib/subscription";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

// 인게임 활동 보상 — 플러그인이 보고한 순설치 블록/누적접속을 웹에서 마일스톤 지급(config·원장 일원화).
// 파밍 방지: 블록은 순설치(설치−파괴) 누적이라 place→break 루프는 net 0. 접속은 단조증가 바닐라 통계라 조작 불가.
// 지급은 deliverCoins(미접속/오프라인이면 미전달로 남겨 접속 시 정산).
//
// 구독 부스트(2026-07-28): 구독(프리미엄 subscription_until · 라이트 lite_subscription_until) 활성 유저는
// 이 두 보상에 배율을 받는다(economyConfig.subscriberBoostPercent, 기본 +100%=2배). 두 티어 공통 혜택이다 —
// 라이트와 프리미엄의 차이는 '포트폴리오 해금'뿐. 부스트는 '역할'이 아니라 '결제 상태'에 붙어 만료와 동시에 사라진다
// (그래서 구독 없이 역할만 creator 인 계정 — 공식 파트너 등 — 은 대상이 아니다).
//
// ⚠ 진행도는 '마일스톤 횟수'가 아니라 **이미 보상한 분/개수(워터마크)** 로 저장한다(2026-07-31).
//   횟수(floor(누적/step))로 들고 있으면 그 숫자의 의미가 현재 step 에 종속돼, 어드민이 step 을 바꾸는 순간
//   과거 이력 전체가 재계산된다: step 을 줄이면 살아온 접속 전부가 새 단가로 소급 지급(2026-07-31 60→30분
//   변경으로 5분간 11,760 코인 발행), 늘리면 반대로 카운터가 앞서 있어 수십 시간 동안 조용히 보상이 멈춘다.
//   워터마크는 "여기까지 보상했다"는 절대량이라 step 이 바뀌어도 소급도 정지도 없고, 남은 자투리는 그대로 이월된다.

/** 순설치 블록 델타 보고 → 누적 갱신 + 마일스톤 지급. netDelta 는 음수(파괴 우세) 가능 → 누적은 0 하한. */
export async function recordBlockReward(uuid: string, netDelta: number): Promise<void> {
  if (!uuid || !Number.isFinite(netDelta) || netDelta === 0) return;
  const profile = await prisma.profile.findFirst({
    where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } },
    select: { id: true, block_net_total: true, block_units_paid: true, subscription_until: true, lite_subscription_until: true },
  });
  if (!profile) return; // 미연동 UUID 무시

  const cfg = await getEconomyConfig();
  const newTotal = Math.max(0, profile.block_net_total + Math.round(netDelta)); // 0 하한(파괴만 누적 방지)
  const updated = await prisma.profile.update({
    where: { id: profile.id },
    data: { block_net_total: newTotal },
    select: { block_units_paid: true },
  });

  // 보상 대상 = 아직 보상 안 한 블록(누적 − 워터마크)에서 step 으로 떨어지는 몫. 자투리는 워터마크에 남아 이월된다.
  const gained = Math.floor((newTotal - updated.block_units_paid) / cfg.blockStep);
  if (gained <= 0 || cfg.blockCoin <= 0) return;
  const newPaidUnits = updated.block_units_paid + gained * cfg.blockStep;
  const guard = await prisma.profile.updateMany({
    where: { id: profile.id, block_units_paid: { lt: newPaidUnits } }, // 동시 보고 이중지급 방지(먼저 올린 쪽만 지급)
    data: { block_units_paid: newPaidUnits },
  });
  if (guard.count === 0) return;

  const base = gained * cfg.blockCoin;
  if (base <= 0) return;
  // 구독자 부스트(기본 2배, 라이트·프리미엄 공통). 미구독이면 base 그대로.
  const bonus = boostedCoinAmount(base, profile.subscription_until, profile.lite_subscription_until, cfg.subscriberBoostPercent);
  const boosted = bonus > base;
  const { awarded } = await deliverCoins({
    profileId: profile.id,
    minecraftUuid: uuid,
    amount: bonus,
    source: "block_place",
    reason: `블록 순설치 ${newTotal}${boosted ? ` (구독 부스트 +${cfg.subscriberBoostPercent}%)` : ""}`,
  });
  if (awarded <= 0) return; // 일일 상한 등으로 실제 지급 0 → 알림 생략
  await prisma.notification
    .create({
      data: {
        recipient_id: profile.id,
        sender_name: "system",
        category: "coin",
        title: "블록 설치 보상",
        body: `블록을 누적 ${newTotal.toLocaleString()}개 설치해 ${awarded} 코인을 받았습니다.${boosted ? `\n구독 부스트 +${cfg.subscriberBoostPercent}% 가 적용됐어요.` : ""}`,
        meta: JSON.stringify({ coin: awarded }),
      },
    })
    .catch(() => {});
}

/**
 * 누적접속(분, 단조증가) 보고 → 마일스톤 지급. minutes 는 바닐라 PLAY_ONE_MINUTE 기반 누적치.
 * 레벨 자격용 합계(playtime_minutes_total)를 max 로 따라간다 — 보상 워터마크와 별개.
 */
export async function recordPlaytimeReward(uuid: string, minutes: number): Promise<void> {
  if (!uuid || !Number.isFinite(minutes) || minutes <= 0) return;
  const profile = await prisma.profile.findFirst({
    where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } },
    select: { id: true, playtime_minutes_paid: true, subscription_until: true, lite_subscription_until: true },
  });
  if (!profile) return;

  const total = Math.floor(minutes);
  try {
    await prisma.profile.updateMany({
      where: { id: profile.id, playtime_minutes_total: { lt: total } }, // max(저장값, 보고값) — 작은 보고는 낮추지 않음
      data: { playtime_minutes_total: total },
    });
  } catch (err) {
    console.error("[activity] playtime total update failed:", err); // 합계 실패가 접속 코인 보상을 막지 않게 계속 진행
  }

  const cfg = await getEconomyConfig();
  // 보상 대상 = 아직 보상 안 한 접속시간(누적분 − 워터마크)에서 step 으로 떨어지는 몫. 자투리는 다음 회차로 이월.
  const gained = Math.floor((total - profile.playtime_minutes_paid) / cfg.playtimeStep);
  if (gained <= 0 || cfg.playtimeCoin <= 0) return;
  const newPaidMinutes = profile.playtime_minutes_paid + gained * cfg.playtimeStep;
  const guard = await prisma.profile.updateMany({
    where: { id: profile.id, playtime_minutes_paid: { lt: newPaidMinutes } }, // 동시 보고 이중지급 방지
    data: { playtime_minutes_paid: newPaidMinutes },
  });
  if (guard.count === 0) return;

  const base = gained * cfg.playtimeCoin;
  if (base <= 0) return;
  // 구독자 부스트(기본 2배, 라이트·프리미엄 공통). 미구독이면 base 그대로.
  const bonus = boostedCoinAmount(base, profile.subscription_until, profile.lite_subscription_until, cfg.subscriberBoostPercent);
  const boosted = bonus > base;
  const { awarded } = await deliverCoins({
    profileId: profile.id,
    minecraftUuid: uuid,
    amount: bonus,
    source: "playtime",
    reason: `누적접속 ${Math.floor(minutes)}분${boosted ? ` (구독 부스트 +${cfg.subscriberBoostPercent}%)` : ""}`,
  });
  if (awarded <= 0) return; // 일일 상한 등으로 실제 지급 0 → 알림 생략
  await prisma.notification
    .create({
      data: {
        recipient_id: profile.id,
        sender_name: "system",
        category: "coin",
        title: "누적접속 보상",
        body: `누적 접속 ${Math.floor(minutes).toLocaleString()}분을 달성해 ${awarded} 코인을 받았습니다.${boosted ? `\n구독 부스트 +${cfg.subscriberBoostPercent}% 가 적용됐어요.` : ""}`,
        meta: JSON.stringify({ coin: awarded }),
      },
    })
    .catch(() => {});
}
