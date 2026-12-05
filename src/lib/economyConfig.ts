import { prisma } from "@/lib/prisma";
import { awardCoins } from "@/lib/minecraft";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";
import { USER_LEVEL_DEFAULTS, type UserLevelConfig } from "@/lib/userLevel";

/**
 * 경제 전역 설정 — 코인 보상 금액 + 상점 가격을 SiteSetting 으로 중앙 관리(어드민 UI 편집, 재배포 불필요).
 * getGalleryConfig 와 동일 패턴. 미설정/파싱 실패는 기본값(기존 env 값 유지) 폴백.
 *   - 보상 키 중 다운로드/이모지는 갤러리 기존 키(blueprint_*)를 재사용 → 한 곳에서 편집하면 갤러리·경제 모두 반영.
 *   - 상점 가격은 기존 env(SHOP_*)를 기본값으로 흡수 → SiteSetting 이 우선, 없으면 env, 없으면 하드코딩.
 */

const envNum = (key: string, fallback: number): number => {
  const raw = process.env[key];
  const n = raw != null && raw !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export interface EconomyConfig extends UserLevelConfig {
  // --- 코인 보상(획득) — 다운로드/반응은 2트랙: 기본(개당) + 보너스(N개 누적) ---
  downloadStep: number; // (기본) 블루프린트 고유 다운로드 N회마다 — 개당은 1
  downloadCoin: number;
  reactionStep: number; // (기본) 블루프린트/전시관 👍 N개마다 — 개당은 1
  reactionCoin: number;
  downloadBonusStep: number; // (보너스) 고유 다운로드 N회 누적마다 추가
  downloadBonusCoin: number;
  reactionBonusStep: number; // (보너스) 고유 반응 N개 누적마다 추가
  reactionBonusCoin: number;
  blockStep: number; // 순설치(설치−파괴) 블록 N개마다
  blockCoin: number;
  playtimeStep: number; // 누적 접속 N분마다
  playtimeCoin: number;
  // 프리미엄 구독자 코인 부스트(%) — 누적접속·블록설치 보상에만 적용되는 '추가' 비율.
  //   100 = +100%(=2배), 0 = 부스트 없음. 라이트 구독은 대상 아님(프리미엄 전용 혜택).
  subscriberBoostPercent: number;
  // --- 상점 가격(소비) ---
  subscriptionPrice: number;
  subscriptionDays: number; // 프리미엄·라이트 공용 1회 구매 기간(일)
  liteSubscriptionPrice: number; // 라이트 구독(프리미엄과 동일 혜택 · 클라우드 10GB · 포트폴리오 없음) 1회 가격
  nickPrice: number;
  nickResetPrice: number;
  plotSlotBase: number; // 플롯 확장 구매권 첫 구매 가격(코인). 다음 구매마다 2배(base×2^보유수).
  plotSlotMax: number; // 플롯 확장 구매권 1인당 최대 구매 개수. 0 = 무제한(2배 가격이 사실상 상한).
  // --- 코인 보상(온보딩) ---
  signupBonusCoin: number; // 3종 인증(디스코드+마크+웹가입) 최초 완료 시 1회 지급. 0 = 지급 안 함.
  forumWeeklyCoin: number; // 전시관 주간 최다 반응 게시물 1개 보상. 0 = 주간 보상 비활성.
  // --- 코인 보상(게시) — 전시관/블루프린트/자료공간 포럼에 새 글 작성 시 ---
  forumPostCoin: number; // 게시글 1건 작성 보상. 0 = 게시 보상 비활성.
  forumPostDailyMax: number; // 유저 1인당 하루(KST) 보상받는 게시글 수 상한(파밍 방지). 0 = 무제한.
  // --- 코인 보상(건축물 추천) — 인게임 /추천 · /탐방 우클릭 ---
  recommendCoin: number; // 추천 1건 성립 시 추천한 사람·추천받은 소유자에게 '각각' 지급. 0 = 추천 보상 비활성(추천 자체는 가능).
  recommendDailyMax: number; // 추천자 1인당 하루(KST) 추천 가능 횟수 — 월드/플롯 종류별로 각각 적용. 0 = 무제한.
  // --- 일일 퀘스트(일퀘) — lib/dailyQuest · lib/questCatalog ---
  questCoin: number; // 일일 퀘스트 1개 기본 보상(난이도 가중치가 곱해져 배정 시점에 행에 박힌다). 0 = 일퀘 전체 비활성.
  questDailyBonusCoin: number; // 하루 3개 완주 시 '일일 상자'. 0 = 일일 상자 없음.
  questWeeklyBonusCoin: number; // 그 주 목표 일수 달성 시 '주간 상자'. 0 = 주간 상자 없음.
  questWeeklyTargetDays: number; // 주간 상자 조건 — 그 주(월~일, KST)에 완주한 날 수. 1~7.
  questStreakBonusPercent: number; // 연속 1일당 '일일 상자' 추가 보상 %. 0 = 연속 보너스 없음.
  questStreakBonusMaxPercent: number; // 위 누적 보너스 상한 %(무한 증식 방지).
  questRerollCoin: number; // 일퀘 1칸 다시 뽑기 가격. 0 = 리롤 기능 끔.
  questRerollDailyMax: number; // 하루에 다시 뽑을 수 있는 횟수(사람당). 0 = 리롤 기능 끔.
  questClaimGraceDays: number; // 미수령 보상을 며칠 더 받을 수 있는지. 0 = 그날(그 주) 안에만.
  questFreezePerWeek: number; // 주당 자동 충전되는 연속 유예(스트릭 프리즈) 횟수. 0 = 유예 없음(하루 빠지면 즉시 0).
  // 그날 서버가 이만큼(분) 못 떠 있었으면 '점검/장애일'로 보고 연속·주간 목표에서 면제한다(1440=하루).
  // 근거는 60초 프레즌스 하트비트 누적(ServerUptimeDay). 0 = 자동 판정 끔(어드민이 직접 찍은 날만 면제).
  questExcuseUptimeMinutes: number;
  // --- 블루프린트 유료 판매 ---
  blueprintBuyerFeePercent: number; // 구매 수수료 %(구매자가 가격에 더해 지불, 소각). 0~100.
  blueprintSellerFeePercent: number; // 판매 수수료 %(판매자가 받는 금액에서 차감, 소각). 0~100.
  blueprintPriceMax: number; // 판매가 상한(코인). 과도한 가격/오버플로 방지.
  // --- 인플레이션 통제 ---
  dailyEarnCap: number; // 유저 1인당 최근 24시간 유입(보상) 상한. 0 = 무제한. 초과분은 지급 안 함(파밍 억제).
  // --- 기타 ---
  reportAutohide: number; // 갤러리 신고 자동숨김 임계(공유 유지)
}

export const ECONOMY_DEFAULTS: EconomyConfig = {
  downloadStep: 1, // (기본) 다운로드 1회당(2026-07-03 정책)
  downloadCoin: 5, // 5코인
  reactionStep: 1, // (기본) 반응 1개당
  reactionCoin: 10, // 10코인
  downloadBonusStep: 10, // (보너스) 다운로드 10회 누적마다
  downloadBonusCoin: 30, // +30코인
  reactionBonusStep: 10, // (보너스) 반응 10개 누적마다
  reactionBonusCoin: 100, // +100코인
  blockStep: 100,
  blockCoin: 10,
  playtimeStep: 60, // 60분(1시간)당
  playtimeCoin: 20, // 20코인 (누적접속 보상)
  subscriberBoostPercent: 100, // 프리미엄 구독자 접속·블록 보상 +100%(=2배)
  subscriptionPrice: envNum("SHOP_SUBSCRIPTION_PRICE", 100000),
  subscriptionDays: envNum("SHOP_SUBSCRIPTION_DAYS", 30),
  liteSubscriptionPrice: envNum("SHOP_LITE_SUBSCRIPTION_PRICE", 50000),
  nickPrice: envNum("SHOP_NICK_PRICE", 10000),
  nickResetPrice: 3000,
  plotSlotBase: envNum("SHOP_PLOT_SLOT_PRICE", 300),
  plotSlotMax: envNum("SHOP_PLOT_SLOT_MAX", 0), // 0 = 무제한
  signupBonusCoin: envNum("SIGNUP_BONUS_COIN", 1000),
  forumWeeklyCoin: 300, // 전시관 주간 최다 반응 게시물 보상(2026-07-03)
  forumPostCoin: 50, // 게시글 1건 작성 보상(전시관/블루프린트/자료공간)
  forumPostDailyMax: 3, // 하루 보상 게시글 상한(유저당) — 삭제 후 재게시 반복 파밍 억제
  recommendCoin: 30, // 건축물 추천 1건 = 추천한 사람 30 + 추천받은 사람 30
  recommendDailyMax: 1, // 월드 하루 1번 + 플롯 하루 1번(종류별 각각)
  // ⚠⚠ 2026-09-06 하향(사장님: "일일연속보너스 너무 큼 / 비율 줄여"). 절대액이 아니라 <b>비율</b>이 문제였다 —
  //   블록 320개(32) + 60분 접속(20) = 52코인짜리 플레이에 일퀘가 얹히면 520이 돼 <b>10배</b>가 됐다.
  //   기존 활동 보상(blockCoin 10/100개 · playtimeCoin 20/60분 · recommendCoin 30)이 통째로 무의미해진다.
  //   ⚠ 여기 값은 <b>배정 시점 스냅샷</b>이라 오늘 진행 중인 퀘스트·이미 확정된 상자에는 소급되지 않는다(내일 배정분부터).
  questCoin: 60, // 일퀘 1개 = 60코인(탐방·커뮤니티 퀘는 가중치 0.6 → 36, 대시보드 0.3 → 18)
  questDailyBonusCoin: 150, // 하루 3개 완주 상자
  questWeeklyBonusCoin: 700, // 주간 상자
  questWeeklyTargetDays: 5, // 주 5일 완주 시 주간 상자(7일 강제는 이탈 유발)
  questStreakBonusPercent: 3, // 연속 1일당 일일 상자 +3%
  questStreakBonusMaxPercent: 60, // 연속 보너스 상한 +60%(21일차에 도달 — 오래 한 사람 대우는 남기되 폭주는 막는다)
  questRerollCoin: 30, // 퀘스트 보상의 절반 — 보상을 낮췄으니 리롤 값도 같이 낮춘다(안 그러면 아무도 안 쓴다)
  questRerollDailyMax: 2, // 하루 2번까지(무제한이면 '쉬운 게 나올 때까지' 돌린다)
  questClaimGraceDays: 1, // 다음 날까지 수령 가능(0 = 당일만)
  questFreezePerWeek: 1, // 주 1회 자동 충전되는 연속 유예
  questExcuseUptimeMinutes: 720, // 하루 12시간 미만 가동 = 점검/장애일(연속·주간 목표에서 면제)
  blueprintBuyerFeePercent: 10,
  blueprintSellerFeePercent: 10,
  blueprintPriceMax: 10_000_000,
  dailyEarnCap: 0, // 기본 무제한
  reportAutohide: 3,
  ...USER_LEVEL_DEFAULTS,
};

// 필드 → SiteSetting 키. 다운로드/이모지/신고는 갤러리 기존 키 재사용(호환).
export const ECONOMY_KEYS: Record<keyof EconomyConfig, string> = {
  downloadStep: "blueprint_milestone_step",
  downloadCoin: "blueprint_milestone_coin",
  reactionStep: "blueprint_reaction_step",
  reactionCoin: "blueprint_reaction_coin",
  downloadBonusStep: "blueprint_download_bonus_step",
  downloadBonusCoin: "blueprint_download_bonus_coin",
  reactionBonusStep: "blueprint_reaction_bonus_step",
  reactionBonusCoin: "blueprint_reaction_bonus_coin",
  blockStep: "economy_block_step",
  blockCoin: "economy_block_coin",
  playtimeStep: "economy_playtime_step",
  playtimeCoin: "economy_playtime_coin",
  subscriberBoostPercent: "economy_subscriber_boost_percent",
  subscriptionPrice: "shop_subscription_price",
  subscriptionDays: "shop_subscription_days",
  liteSubscriptionPrice: "shop_lite_subscription_price",
  nickPrice: "shop_nick_price",
  nickResetPrice: "shop_nick_reset_price",
  plotSlotBase: "shop_plot_slot_price",
  plotSlotMax: "shop_plot_slot_max",
  userLevel2Price: "shop_user_level2_price",
  userLevel3Price: "shop_user_level3_price",
  userLevel4Price: "shop_user_level4_price",
  userLevel2PlaytimeHours: "user_level2_playtime_hours",
  userLevel3PlaytimeHours: "user_level3_playtime_hours",
  userLevel4PlaytimeHours: "user_level4_playtime_hours",
  userLevel2Blocks: "user_level2_blocks",
  userLevel3Blocks: "user_level3_blocks",
  userLevel4Blocks: "user_level4_blocks",
  signupBonusCoin: "signup_bonus_coin",
  forumWeeklyCoin: "forum_weekly_coin",
  forumPostCoin: "forum_post_coin",
  forumPostDailyMax: "forum_post_daily_max",
  recommendCoin: "economy_recommend_coin",
  recommendDailyMax: "economy_recommend_daily_max",
  questCoin: "quest_coin",
  questDailyBonusCoin: "quest_daily_bonus_coin",
  questWeeklyBonusCoin: "quest_weekly_bonus_coin",
  questWeeklyTargetDays: "quest_weekly_target_days",
  questStreakBonusPercent: "quest_streak_bonus_percent",
  questStreakBonusMaxPercent: "quest_streak_bonus_max_percent",
  questRerollCoin: "quest_reroll_coin",
  questRerollDailyMax: "quest_reroll_daily_max",
  questClaimGraceDays: "quest_claim_grace_days",
  questFreezePerWeek: "quest_freeze_per_week",
  questExcuseUptimeMinutes: "quest_excuse_uptime_minutes",
  blueprintBuyerFeePercent: "blueprint_buyer_fee_percent",
  blueprintSellerFeePercent: "blueprint_seller_fee_percent",
  blueprintPriceMax: "blueprint_price_max",
  dailyEarnCap: "economy_daily_earn_cap",
  reportAutohide: "blueprint_report_autohide",
};

// step/일수처럼 최소 1 이상이어야 하는 키(0 나눗셈/무한 방지).
const MIN_ONE: (keyof EconomyConfig)[] = ["downloadStep", "reactionStep", "downloadBonusStep", "reactionBonusStep", "blockStep", "playtimeStep", "subscriptionDays", "reportAutohide", "questWeeklyTargetDays", "nickResetPrice"];

// 상한이 있는 키 — 어드민 오타(주 30일 달성 같은 도달 불가 조건)로 기능이 조용히 죽는 것을 막는다.
const MAX_VALUE: Partial<Record<keyof EconomyConfig, number>> = {
  questWeeklyTargetDays: 7, // 한 주는 7일
  questRerollCoin: 100000, // 상한만 — 실제 가격은 어드민이 정한다
  questRerollDailyMax: 20, // 하루 20번을 넘기면 사실상 원하는 퀘스트를 고르는 것과 같다
  questClaimGraceDays: 30, // 수령 유예가 무한정 쌓이면 '오늘 받으러 오는' 동기가 사라진다
  questFreezePerWeek: 7,
  questExcuseUptimeMinutes: 1440, // 하루를 넘길 수 없다
};

// ── 설정 캐시 ────────────────────────────────────────────────────────────
// 이 설정은 '거의 안 바뀌는데 아주 자주 읽힌다'. 인게임 활동 보고 1회만 해도 recordBlockReward ·
// recordPlaytimeReward · deliverCoins · 일일 퀘스트가 각자 불러서 같은 SiteSetting 을 3~4번 조회했고,
// 그게 접속자 수 × 5분마다 반복됐다.
//
// 그래서 짧은 TTL 캐시를 둔다. 신선도는 두 겹으로 보장한다:
//   ① 쓰기 경로에서 invalidateEconomyConfig() 를 부른다 → 어드민이 저장하면 '즉시' 반영(단일 인스턴스 배포).
//   ② 그걸 어디선가 빠뜨려도 TTL 이 지나면 자동으로 다시 읽는다 → 최악 30초 지연에서 끝난다.
// globalThis 보관은 lib/presence 와 같은 이유 — 개발 HMR/모듈 재평가로 캐시가 쪼개지지 않게.
const TTL_MS = 30_000;
type ConfigCache = { value: EconomyConfig; at: number } | null;
const g = globalThis as unknown as { __bcEconomyCfg?: ConfigCache; __bcEconomyCfgInflight?: Promise<EconomyConfig> | null };

/** 설정 캐시를 버린다. <b>SiteSetting 을 쓰는 모든 경로에서 호출할 것</b>(어드민 저장 즉시 반영). */
export function invalidateEconomyConfig(): void {
  g.__bcEconomyCfg = null;
  g.__bcEconomyCfgInflight = null;
}

/**
 * 경제 설정값(SiteSetting). 누락/파싱 실패는 기본값으로 폴백.
 * 30초 캐시 + 동시 요청 합류(inflight) — 접속자가 한꺼번에 보고해도 DB 조회는 1회로 접힌다.
 */
export async function getEconomyConfig(): Promise<EconomyConfig> {
  const cached = g.__bcEconomyCfg;
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  // 이미 누군가 읽는 중이면 그 약속에 합류한다(같은 순간 N명이 보고해도 쿼리는 1번).
  const inflight = g.__bcEconomyCfgInflight;
  if (inflight) return inflight;

  const p = loadEconomyConfig()
    .then((v) => {
      g.__bcEconomyCfg = { value: v, at: Date.now() };
      g.__bcEconomyCfgInflight = null;
      return v;
    })
    .catch((e) => {
      g.__bcEconomyCfgInflight = null; // 실패는 캐시하지 않는다 — 다음 호출이 다시 시도한다
      throw e;
    });
  g.__bcEconomyCfgInflight = p;
  return p;
}

/** 실제 DB 조회 + 병합. 반환 객체는 여러 호출부가 공유하므로 freeze 해 오염을 막는다. */
async function loadEconomyConfig(): Promise<EconomyConfig> {
  const rows = await prisma.siteSetting.findMany({ where: { key: { in: Object.values(ECONOMY_KEYS) } } });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const out = {} as EconomyConfig;
  (Object.keys(ECONOMY_KEYS) as (keyof EconomyConfig)[]).forEach((k) => {
    const raw = map.get(ECONOMY_KEYS[k]);
    const n = raw != null ? parseInt(String(raw).replace(/[^0-9-]/g, ""), 10) : NaN;
    let v = Number.isFinite(n) && n >= 0 ? n : ECONOMY_DEFAULTS[k];
    if (MIN_ONE.includes(k)) v = Math.max(1, v);
    const max = MAX_VALUE[k];
    if (max != null) v = Math.min(max, v);
    out[k] = v;
  });
  return Object.freeze(out);
}

export type CoinDirection = "in" | "out" | "transfer";

/**
 * 코인 원장에 1행 기록(경제순환 분석용, delivered=true 기본). best-effort.
 * amount 는 항상 양수 크기이고, 방향(유입/유출/이체)은 direction 으로 구분한다.
 * 이미 성공 확인된 이동에 사용(관리자 지급=in, 상점 소각=out, 유저 이체=transfer).
 */
export async function logCoinAward(input: {
  profileId?: string | null;
  minecraftUuid?: string | null;
  amount: number;
  source: string;
  reason?: string | null;
  direction?: CoinDirection;
}): Promise<void> {
  const amt = Math.round(Math.abs(input.amount));
  if (!Number.isFinite(amt) || amt === 0) return;
  try {
    await prisma.coinAward.create({
      data: {
        profile_id: input.profileId ?? null,
        minecraft_uuid: input.minecraftUuid ?? null,
        amount: amt,
        source: input.source,
        direction: input.direction ?? "in",
        reason: (input.reason ?? "").slice(0, 200) || null,
      },
    });
  } catch (e) {
    // best-effort 이지만 감사(coin-spend) 경로의 조용한 누락을 관측할 수 있게 로그는 남긴다.
    console.error("logCoinAward failed:", e instanceof Error ? e.message : String(e));
  }
}

/**
 * 코인 소비(유출/이체) 원장 기록 — 코인은 이미 인게임/CMI 에서 차감·이동된 뒤 호출한다(CMI 재입금 없음).
 *  - transfer=false(기본): 소각/상점 결제 = 통화량 감소(direction=out).
 *  - transfer=true: 유저 간 이체 = 순통화량 불변(direction=transfer, 회전량으로만 집계).
 */
export async function logCoinSpend(input: {
  profileId?: string | null;
  minecraftUuid?: string | null;
  amount: number;
  source: string;
  reason?: string | null;
  transfer?: boolean;
}): Promise<void> {
  await logCoinAward({ ...input, direction: input.transfer ? "transfer" : "out" });
}

/**
 * 코인 지급 + 원장 기록 + 미지급 정산 대비. 자동 보상(다운로드/이모지/블록/접속)에 사용.
 *  1) 원장 1행을 delivered=false 로 먼저 생성. 2) CMI 입금 시도. 3) 성공 시 delivered=true 로 갱신.
 * 실패(서버 오프라인/미접속 유저=CMI 계정 없음) 시 원장은 미전달로 남고, 유저가 서버에 접속할 때
 * flushPendingCoins 가 몰아서 정산한다. → "서버 안 들어온 인증 유저"도 접속하는 순간 코인이 안전하게 지급됨.
 */
/**
 * CMI 계정 선생성용 플레이어 이름을 찾는다(지급 요청에 동봉).
 *
 * CMI 는 서버에 한 번이라도 접속한 사람만 사용자 DB 에 넣는다 — 웹에서 3종 인증만 마치고 아직 접속하지 않은
 * 유저는 CMI 계정이 없어 입금이 전부 409 로 거절됐다(가입 보너스가 원장에만 쌓인 채 무한 대기).
 * 이름을 같이 보내면 플러그인이 그 UUID 의 CMI 계정을 만들어 입금한다 → 접속 없이도 지급이 완결된다.
 *
 * 못 찾으면 null — 플러그인은 기존 동작(계정 없으면 거절)으로 되돌아가고 원장은 delivered=false 로 남아
 * 다음 스윕/접속에 재시도된다. 즉 이 조회 실패는 지급을 잃지 않는다.
 */
async function resolveMinecraftName(minecraftUuid: string): Promise<string | null> {
  try {
    const p = await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(minecraftUuid) } },
      select: { minecraft_username: true },
    });
    return p?.minecraft_username ?? null;
  } catch {
    return null;
  }
}

export async function deliverCoins(input: {
  profileId?: string | null;
  minecraftUuid: string | null;
  amount: number;
  source: string;
  reason?: string | null;
}): Promise<{ delivered: boolean; awarded: number }> {
  // awarded = 실제 지급(원장 기록)된 코인. 상한(dailyEarnCap) 으로 깎이거나 0 이 될 수 있어 호출부가 이 값으로
  // 알림/표시를 해야 한다(마일스톤 금액이 아니라). delivered = CMI 실제 입금 여부(오프라인이면 false → 접속 시 정산).
  let amt = Math.round(input.amount);
  if (!Number.isFinite(amt) || amt <= 0) return { delivered: false, awarded: 0 };

  // 인플레이션 통제 — 유저 1인당 최근 24h 유입 상한(0=무제한). 초과분은 지급/기록하지 않는다(파밍 억제).
  //  상한 면제 소스: admin_grant(관리자 수동 지급) + forum_weekly(주간 우수작 편집 보상) — 정상 보상 여력을 잠식하지 않게.
  //  ⚠ forum_weekly 는 스윕이 주 claim 후 1회만 지급(멱등)하므로, 상한에 걸려 0 지급되면 그 주 상금이 영구 소멸한다 → 면제.
  const CAP_EXEMPT_SOURCES = ["admin_grant", "forum_weekly"];
  try {
    const cfg = await getEconomyConfig();
    if (cfg.dailyEarnCap > 0 && input.minecraftUuid && !CAP_EXEMPT_SOURCES.includes(input.source)) {
      const since = new Date(Date.now() - 24 * 3600 * 1000);
      const agg = await prisma.coinAward.aggregate({
        _sum: { amount: true },
        where: {
          minecraft_uuid: input.minecraftUuid,
          direction: "in",
          source: { notIn: CAP_EXEMPT_SOURCES },
          created_at: { gte: since },
        },
      });
      const remaining = cfg.dailyEarnCap - (agg._sum.amount ?? 0);
      if (remaining <= 0) return { delivered: false, awarded: 0 }; // 상한 도달 — 지급/기록 없음(초과분 미지급)
      if (amt > remaining) amt = remaining; // 남은 한도까지만 지급(초과분 미지급)
    }
  } catch {
    /* 상한 조회 실패는 무시(정상 지급으로 진행) */
  }

  let ledgerId: string | null = null;
  try {
    const row = await prisma.coinAward.create({
      data: {
        profile_id: input.profileId ?? null,
        minecraft_uuid: input.minecraftUuid ?? null,
        amount: amt,
        source: input.source,
        reason: (input.reason ?? "").slice(0, 200) || null,
        delivered: false,
      },
      select: { id: true },
    });
    ledgerId = row.id;
  } catch {
    /* 원장 실패는 무시 */
  }
  // 원장 생성 실패(DB blip 등) → 멱등키/추적 행 없이 CMI 지급하지 않는다. 키 없이 지급하면 응답 유실 시 재시도도
  // 추적도 안 돼(untracked) 이중지급/유령 크레딧 위험 → 이 경우 지급을 건너뛴다(awarded=0, 호출부 알림 생략).
  if (!ledgerId) return { delivered: false, awarded: 0 };
  if (!input.minecraftUuid) return { delivered: false, awarded: amt }; // 미연동 → 정산 불가(원장만 남김, 금액은 기록됨)
  // 멱등키 = 이 원장 행 id. 지급 응답이 유실돼 flushPendingCoins 가 같은 행을 재시도해도(같은 id) 플러그인이 이중 입금을 차단.
  const playerName = await resolveMinecraftName(input.minecraftUuid); // 미접속 유저면 플러그인이 CMI 계정을 만들어 입금
  const r = await awardCoins(input.minecraftUuid, amt, input.reason ?? input.source, ledgerId, playerName);
  if (r.success && ledgerId) {
    await prisma.coinAward.update({ where: { id: ledgerId }, data: { delivered: true } }).catch(() => {});
  }
  return { delivered: r.success, awarded: amt };
}

/**
 * 미지급(delivered=false) 코인 정산 — 그 UUID 앞으로 밀린 보상을 합산해 한 번에 지급하고 delivered=true 로 표시.
 * 서버 접속(role-sync) 시 호출 → 미접속/오프라인 동안 쌓인 보상을 접속 순간 안전하게 정산한다. best-effort.
 */
export async function flushPendingCoins(minecraftUuid: string): Promise<void> {
  if (!minecraftUuid) return;
  const pending = await prisma.coinAward.findMany({
    where: { minecraft_uuid: minecraftUuid, delivered: false },
    select: { id: true, amount: true, reason: true },
    orderBy: { created_at: "asc" }, // 오래된 미지급부터 정산
    take: 100, // 로그인 시 순차 HTTP 정산량 상한 — 과다 누적돼도 여러 번 접속으로 분할 정산(접속 경로 폭주/증폭 방지)
  });
  if (pending.length === 0) return;
  // 이름은 유저당 1회만 조회한다 — 미접속 유저의 CMI 계정 선생성에 필요(건별로 조회할 이유가 없다).
  const playerName = await resolveMinecraftName(minecraftUuid);
  // 건별 정산 — 각 행을 그 행 id 를 멱등키로 지급한다.
  //  ⚠ 합산 1회 지급을 쓰면 원 지급 시도와 키가 달라져 멱등이 깨진다: 원 지급이 실제 입금됐는데 응답만 유실된 경우,
  //     같은 행 id 로 재시도해야 플러그인이 중복 입금을 걸러낸다(이중 발행 방지).
  for (const row of pending) {
    if (row.amount <= 0) {
      await prisma.coinAward.update({ where: { id: row.id }, data: { delivered: true } }).catch(() => {}); // 0 이하 행은 지급 대상 아님 — 정리만
      continue;
    }
    const r = await awardCoins(minecraftUuid, row.amount, row.reason ?? "미지급 코인 정산", row.id, playerName);
    if (r.success) {
      await prisma.coinAward.update({ where: { id: row.id }, data: { delivered: true } }).catch(() => {});
    }
    // 실패(서버 오프라인 등)면 delivered=false 유지 → 다음 접속에 재시도.
  }
}
