import { prisma } from "@/lib/prisma";
import { getEconomyConfig, deliverCoins, logCoinSpend, type EconomyConfig } from "@/lib/economyConfig";
import { chargeCoins } from "@/lib/minecraft";
import { boostedCoinAmount } from "@/lib/subscription";
import { countExcusedMissedDays, findExcusedDays } from "@/lib/serverUptime";
import { announceBonusRef, announceQuestRef, countQuestActivity, rerollRef } from "@/lib/questActivity";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";
import {
  QUEST_DEFS,
  QUEST_SLOTS,
  computeStreak,
  dayKeyDiff,
  dayKeyEnd,
  dayKeyStart,
  freezeLeft,
  kstDayKey,
  kstWeekKey,
  planQuests,
  rerollPlan,
  questHint,
  questIcon,
  questTitle,
  questUnit,
  normalizeMetric,
  shiftDayKey,
  weekDayKeys,
  weekKeyOfDay,
  type QuestMetric,
} from "@/lib/questCatalog";

/**
 * 일일 퀘스트(일퀘) 엔진 — 배정 · 진행도 · 연속(스트릭) · 상자 확정 · 수령.
 *
 * 설계 요약
 *  ① <b>크론이 없다.</b> 그날 첫 열람(웹/인게임/봇) 또는 첫 활동 보고 때 오늘 3행을 게으르게 만든다.
 *     배정은 결정적(seed=profile+날짜)이라 어디서 먼저 열든 같은 3개가 나오고, 동시 접근은 @@unique 로 수렴한다.
 *  ② <b>진행도는 되도록 '재계산'한다.</b> 누적값(블록/접속)은 그날 시작값(baseline)과의 차이로, 추천/반응은
 *     원장 질의로 다시 센다. 보고가 중복돼도 진행도가 부풀지 않고, 취소→재실행 파밍도 원천 차단된다.
 *     '오늘의 블록'만은 누적 저장소가 없어 델타를 증분하는데, 순설치(설치−파괴)라 place→break 루프가 무의미하다.
 *  ③ <b>QuestBonus(daily) 행이 뮤텍스다.</b> 하루 완주 처리에서 이 행을 먼저 만들고(@@unique), 만들기에 성공한
 *     쪽만 연속(streak)을 올린다. 동시에 두 보고가 완주를 관측해도 상자·연속이 두 번 오르지 않는다.
 *     상자 금액이 0(비활성)이어도 이 행은 만든다 — '그날 완주했다'는 사실 자체가 주간 집계의 근거이기 때문.
 *  ④ <b>완료 보상은 자동 수령한다.</b> 활동 보고·상태 조회에서 퀘스트와 일일/주간 상자를 함께 지급한다.
 *     획득 한도로 보류된 보상은 questClaimGraceDays 안에 다음 갱신에서 재시도한다. 수동 수령도 같은 잠금을 쓴다.
 *
 * ⚠ 목표치·보상은 배정 시점 스냅샷이라 어드민 설정 변경이 진행 중인 퀘스트에 소급되지 않는다(questCatalog 주석 참고).
 * ⚠ 블록 지표는 손으로 놓은 것만 센다 — WorldEdit/Axiom 은 BlockPlaceEvent 를 안 띄운다(기존 블록 보상과 동일).
 */

// ────────────────────────────────────────────────────────────────
//  뷰 타입 (웹 대시보드 · 인게임 GUI · 디스코드 봇 공용)
// ────────────────────────────────────────────────────────────────

export interface QuestView {
  id: string;
  slot: number;
  metric: string;
  target: number;
  progress: number;
  coin: number; // 실제로 받게 될 금액(구독 부스트 반영 후)
  baseCoin: number; // 스냅샷 원금(부스트 전)
  completed: boolean;
  claimed: boolean;
  claimable: boolean;
  title: string;
  hint: string;
  icon: string;
  unit: string;
}

export interface BonusView {
  id: string;
  kind: "daily" | "weekly";
  periodKey: string;
  label: string;
  coin: number;
  baseCoin: number;
  streak: number;
  claimed: boolean;
  claimable: boolean;
}

export interface QuestState {
  enabled: boolean; // questCoin>0 이고 마크 연동된 계정
  reason?: "disabled" | "not_linked"; // enabled=false 인 이유
  dayKey: string;
  weekKey: string;
  resetAtIso: string; // 오늘이 끝나는(=퀘스트가 바뀌는) 시각
  quests: QuestView[];
  bonuses: BonusView[]; // 아직 안 받은 상자 + 오늘/이번 주 확정분
  streak: number;
  streakBest: number;
  freezeRemaining: number; // 이번 주 남은 연속 유예 횟수
  weeklyDoneDays: string[]; // 이번 주 완주한 날짜 키
  weeklyTargetDays: number; // 실제 적용되는 목표(점검일만큼 깎인 값)
  weeklyBaseTargetDays: number; // 원래 설정값 — 깎였을 때 "왜 줄었는지" 설명용
  excusedDays: string[]; // 이번 주 점검/장애일(연속·주간 목표에서 면제된 날)
  weekDays: string[]; // 이번 주 월~일 날짜 키 7개(진행바 렌더용)
  claimableCoin: number; // 지금 당장 받을 수 있는 코인 합계
  boostPercent: number; // 적용 중인 구독 부스트 %(0 = 없음)
  rerollCoin: number; // 1칸 다시 뽑기 가격(0 = 기능 꺼짐)
  rerollLeft: number; // 오늘 남은 다시 뽑기 횟수
}

/** 활동 보고가 관측한 '지금 값' — 있는 것만 넘기면 된다. */
export interface QuestSignals {
  blockNetTotal?: number; // 누적 순설치 블록(Profile.block_net_total 갱신 후 값)
  blockNetDelta?: number; // 이번 보고분 델타 — 그날 첫 보고에서 baseline 을 델타 이전으로 되돌리는 데 쓴다
  playtimeMinutes?: number; // 누적 접속(분, 바닐라 통계)
  /**
   * 원장 지표(추천·커뮤니티·월드방문·대시보드) 재계산을 건너뛴다 — <b>실시간 보고 전용</b>.
   *
   * 이 지표들은 인게임 블록 설치/파괴로는 절대 변하지 않는데, 재계산 한 번에 count 쿼리가 최대 4개 붙는다
   * (queryProgress 의 community). 실시간 보고는 정기 보고보다 수 배 잦으므로 이걸 매번 태우면
   * '실시간화'의 비용이 대부분 여기서 나온다. 건너뛰어도 정기 보고·GUI 열람·대시보드 조회가 어차피
   * 다시 세므로 진행도가 뒤처지지 않는다(그 경로들은 이 플래그를 켜지 않는다).
   */
  skipLedgerMetrics?: boolean;
}

/** 완주/상자 확정처럼 '방금 일어난 일' — 인게임 토스트·알림에 쓴다. */
export interface QuestEvent {
  type: "quest" | "daily" | "weekly";
  title: string;
  coin: number;
  streak?: number;
}

type ProfileRow = {
  id: string;
  minecraft_uuid: string | null;
  discord_id: string | null;
  block_net_total: number;
  subscription_until: Date | null;
  lite_subscription_until: Date | null;
  quest_streak: number;
  quest_streak_best: number;
  quest_last_day: string | null;
  quest_freeze_week: string | null;
  quest_freeze_used: number;
};

const PROFILE_SELECT = {
  id: true,
  minecraft_uuid: true,
  discord_id: true,
  block_net_total: true,
  subscription_until: true,
  lite_subscription_until: true,
  quest_streak: true,
  quest_streak_best: true,
  quest_last_day: true,
  quest_freeze_week: true,
  quest_freeze_used: true,
} as const;

// ────────────────────────────────────────────────────────────────
//  배정
// ────────────────────────────────────────────────────────────────

/**
 * 오늘 3행을 보장한다. 없으면 결정적 배정으로 만든다(경합은 upsert+@@unique 로 수렴).
 * baselineHint 는 누적형 지표의 '그날 시작값' — 활동 보고 경로에서 넘기면 그 보고분까지 오늘 몫으로 인정된다.
 */
async function ensureToday(
  profileId: string,
  dayKey: string,
  cfg: EconomyConfig,
  baselineHint: Partial<Record<QuestMetric, number>>,
) {
  const existing = await prisma.dailyQuest.findMany({
    where: { profile_id: profileId, day_key: dayKey },
    orderBy: { slot: "asc" },
  });
  if (existing.length >= QUEST_SLOTS) return existing;

  const have = new Set(existing.map((r) => r.slot));
  const plans = planQuests(profileId, dayKey, cfg.questCoin).filter((p) => !have.has(p.slot));
  for (const p of plans) {
    const isBaseline = QUEST_DEFS[p.metric].source === "baseline";
    await prisma.dailyQuest
      .upsert({
        where: { profile_id_day_key_slot: { profile_id: profileId, day_key: dayKey, slot: p.slot } },
        create: {
          profile_id: profileId,
          day_key: dayKey,
          slot: p.slot,
          metric: p.metric,
          target: p.target,
          coin: p.coin,
          baseline: isBaseline ? (baselineHint[p.metric] ?? null) : null,
        },
        update: {}, // 경합에서 진 쪽은 아무것도 덮어쓰지 않는다(먼저 만든 행이 정본)
      })
      .catch(() => {}); // upsert 경합의 unique 충돌은 정상 — 아래 재조회가 정본을 가져온다
  }
  return prisma.dailyQuest.findMany({
    where: { profile_id: profileId, day_key: dayKey },
    orderBy: { slot: "asc" },
  });
}

// ────────────────────────────────────────────────────────────────
//  진행도 재계산
// ────────────────────────────────────────────────────────────────

/** 추천/반응처럼 원장을 그날 범위로 세는 지표. 취소→재실행으로 부풀릴 수 없다. */
async function queryProgress(metric: QuestMetric, profile: ProfileRow, dayKey: string): Promise<number> {
  const gte = dayKeyStart(dayKey);
  const lt = dayKeyEnd(dayKey);
  // 남의 월드 방문 — 프레즌스가 남긴 원장(같은 월드 재방문은 unique 로 1회).
  if (metric === "visit") {
    return countQuestActivity(profile.id, "visit", dayKey);
  }
  // 웹 대시보드 열람 — 하루 1회짜리라 사실상 0/1 이다.
  if (metric === "dashboard") {
    return countQuestActivity(profile.id, "dashboard", dayKey);
  }
  if (metric === "recommend") {
    return prisma.buildRecommendation.count({ where: { voter_id: profile.id, created_at: { gte, lt } } });
  }
  if (metric === "community") {
    // 반응·추천·게시를 <b>한 카운터로 합친다</b>. 예전엔 반응만 셌는데, 이미 모든 글에 반응한 사람은
    // 새 글이 올라오기 전까지 달성 자체가 불가능했다(사장님 지적 2026-09-02) → 막히지 않게 길을 늘렸다.
    //  ⚠ 블루프린트 업로드는 ForumPostReward 에도 channel_id="blueprint" 로 들어간다 → 거기선 제외하고
    //    BlueprintPost 로 센다(이중집계 방지 + ForumPostReward 는 forumPostCoin=0 이면 아예 안 생기는 의존이 있다).
    //  ⚠ 채팅(2026-09-04 추가)은 <b>5분 버킷당 1회</b>만 쌓인다 — 도배로는 못 채운다(lib/questActivity.chatRef).
    //  ⚠⚠ 반응은 <b>반응 표를 직접 세지 않는다</b>. 그 표는 취소하면 행이 삭제되고 다시 달면 새로 생겨서,
    //     어제 단 반응을 껐다 켜기만 해도 '오늘 활동'이 된다(2026-09-02 실측). 대신 지워지지 않는
    //     QuestActivity 원장을 센다 — 재-반응은 @@unique 로 흡수돼 최초 day_key 가 보존된다(lib/questActivity).
    const [act, rec, bpPost, forumPost] = await Promise.all([
      countQuestActivity(profile.id, ["reaction", "chat"], dayKey),
      prisma.buildRecommendation.count({ where: { voter_id: profile.id, created_at: { gte, lt } } }),
      prisma.blueprintPost.count({ where: { author_id: profile.id, created_at: { gte, lt } } }),
      prisma.forumPostReward.count({
        where: { author_id: profile.id, channel_id: { not: "blueprint" }, created_at: { gte, lt } },
      }),
    ]);
    return act + rec + bpPost + forumPost;
  }
  return 0;
}

type QuestRow = Awaited<ReturnType<typeof ensureToday>>[number];

/**
 * 진행도를 갱신하고 새로 완료된 퀘스트를 돌려준다. 이미 완료된 행은 건드리지 않는다(쓰기 절약 + 되돌림 방지).
 * signals 가 비어 있어도(단순 열람) query 지표는 다시 세고, block_net 은 Profile 누적값으로 재계산한다.
 */
async function applyProgress(
  rows: QuestRow[],
  profile: ProfileRow,
  dayKey: string,
  signals: QuestSignals,
): Promise<{ rows: QuestRow[]; completed: QuestRow[] }> {
  const completed: QuestRow[] = [];
  const out: QuestRow[] = [];

  for (const row of rows) {
    if (row.completed_at) {
      out.push(row);
      continue;
    }
    // ⚠ 행에 박힌 metric 은 옛 이름일 수 있다(reaction → community) → 별칭을 태워 정규화한다.
    const metric = normalizeMetric(row.metric);
    if (!metric) {
      out.push(row); // 모르는 지표(구버전 잔재 등)는 건드리지 않고 그대로 둔다
      continue;
    }
    const def = QUEST_DEFS[metric];

    let progress = row.progress;
    let baseline = row.baseline;

    if (def.source === "baseline") {
      // 지금 관측된 누적값. block_net 은 Profile 에 있으니 열람만으로도 재계산되고,
      // playtime 은 플러그인 보고에만 실려 오므로 보고가 없으면 직전 값을 유지한다.
      const current =
        metric === "block_net"
          ? (signals.blockNetTotal ?? profile.block_net_total)
          : signals.playtimeMinutes;
      if (current != null && Number.isFinite(current)) {
        if (baseline == null) {
          // 그날 첫 관측 = 시작선. 활동 보고 경로라면 이번 보고분(델타)만큼 뒤로 물려 그 몫도 오늘로 인정한다.
          const back = metric === "block_net" ? Math.max(0, signals.blockNetDelta ?? 0) : 0;
          baseline = Math.max(0, Math.floor(current) - back);
        }
        progress = Math.max(0, Math.floor(current) - baseline);
      }
    } else if (signals.skipLedgerMetrics) {
      // 실시간 보고 경로 — 이 지표는 이번 신호로 변할 수 없다(QuestSignals.skipLedgerMetrics 주석 참고).
      out.push(row);
      continue;
    } else {
      progress = await queryProgress(metric, profile, dayKey);
    }


    const nowDone = progress >= row.target;
    if (progress === row.progress && baseline === row.baseline && !nowDone) {
      out.push(row);
      continue; // 바뀐 게 없으면 쓰기 생략
    }

    // completed_at 은 아직 null 인 행에만 찍는다 — 동시 보고가 겹쳐도 완료 이벤트는 한 번만 발생.
    const guard = await prisma.dailyQuest.updateMany({
      where: nowDone ? { id: row.id, completed_at: null } : { id: row.id },
      data: { progress, baseline, ...(nowDone ? { completed_at: new Date() } : {}) },
    });
    const updated = { ...row, progress, baseline, completed_at: nowDone && guard.count > 0 ? new Date() : row.completed_at };
    if (nowDone && guard.count > 0) completed.push(updated);
    out.push(updated);
  }
  return { rows: out, completed };
}

// ────────────────────────────────────────────────────────────────
//  연속(스트릭) · 상자 확정
// ────────────────────────────────────────────────────────────────

/** 이번 주에 남은 연속 유예 횟수(순수 계산은 questCatalog.freezeLeft). */
export function freezeRemaining(profile: Pick<ProfileRow, "quest_freeze_week" | "quest_freeze_used">, cfg: EconomyConfig, weekKey: string): number {
  return freezeLeft({ freezeWeek: profile.quest_freeze_week, freezeUsed: profile.quest_freeze_used }, weekKey, cfg.questFreezePerWeek);
}

/**
 * 그 주의 <b>실제</b> 주간 목표 일수 — 이미 지나간 점검일만큼 깎는다.
 *
 * 주 5일 완주가 조건인데 그 주에 이틀을 점검으로 닫아버리면 사실상 7일 중 5일이 아니라 5일 중 5일이 된다
 * (=사실상 불가능). 그래서 지나간 점검일 수만큼 목표를 낮춘다. 아직 오지 않은 날은 세지 않는다 —
 * 미래에 점검이 있을지 지금은 모르고, 관리자가 미리 찍어둔 날이 있으면 그건 자동으로 반영된다.
 */
async function weeklyTargetFor(
  weekKey: string,
  dayKey: string,
  cfg: EconomyConfig,
): Promise<{ target: number; base: number; excused: string[] }> {
  const base = cfg.questWeeklyTargetDays;
  const elapsed = weekDayKeys(weekKey).filter((d) => d <= dayKey);
  const excused = [...(await findExcusedDays(elapsed, cfg.questExcuseUptimeMinutes))].sort();
  return { target: Math.max(1, base - excused.length), base, excused };
}

/**
 * 연속 관련 필드를 저장하고, <b>호출부가 이미 들고 있는 profile 스냅샷도 같이 갱신</b>한다.
 *
 * ⚠ getQuestState 는 settleDay 보다 <b>먼저</b> 읽어둔 스냅샷으로 화면을 만든다. 여기서 되돌려 놓지 않으면
 *   "3번째 퀘스트를 끝낸 그 순간"의 카드가 어제 연속 일수를 그대로 보여준다(새로고침해야 맞는 값이 나옴).
 *   하필 가장 보람을 느껴야 할 순간이라 티가 크게 난다.
 */
async function persistStreak(profile: ProfileRow, dayKey: string, weekKey: string, streak: number, freezeSpent: number): Promise<void> {
  const nextBest = Math.max(profile.quest_streak_best, streak);
  const nextFreezeUsed = (profile.quest_freeze_week === weekKey ? profile.quest_freeze_used : 0) + freezeSpent;
  await prisma.profile
    .update({
      where: { id: profile.id },
      data: {
        quest_streak: streak,
        quest_streak_best: nextBest,
        quest_last_day: dayKey,
        ...(freezeSpent > 0 ? { quest_freeze_week: weekKey, quest_freeze_used: nextFreezeUsed } : {}),
      },
    })
    .catch(() => {}); // 실패해도 상자는 이미 확정됨 → 다음 읽기에서 settleDay 가 반쪽 상태를 보고 마저 채운다
  profile.quest_streak = streak;
  profile.quest_streak_best = nextBest;
  profile.quest_last_day = dayKey;
  if (freezeSpent > 0) {
    profile.quest_freeze_week = weekKey;
    profile.quest_freeze_used = nextFreezeUsed;
  }
}

/**
 * 하루 완주 처리 — 상자 확정 + 연속 갱신 + 주간 상자 판정. 여러 번 불려도 안전(멱등).
 * QuestBonus(daily) 를 먼저 만들고, <b>만들기에 성공한 호출만</b> 연속을 올린다(이 행이 뮤텍스).
 */
async function settleDay(profile: ProfileRow, dayKey: string, cfg: EconomyConfig): Promise<QuestEvent[]> {
  const events: QuestEvent[] = [];
  const weekKey = weekKeyOfDay(dayKey);

  // 이미 오늘을 확정했는지 <b>가장 먼저</b> 본다(@@unique 를 타는 조회 1회).
  //  ⚠ 예전엔 "이번 호출에서 새로 완료된 퀘스트가 있을 때만" 정산을 시도했는데, 그러면 create 가 일시적 DB 오류로
  //    실패한 순간 그날은 <b>영원히</b> 정산되지 않았다(다음 읽기부터는 새로 완료되는 퀘스트가 없으니 재시도 자체를 안 함)
  //    → 상자도 연속도 그대로 증발. 이제는 '완주 상태면 매번' 들어와서, 미확정이면 다시 시도한다(자가 치유).
  //  ⚠ 이 조회를 맨 앞에 두는 게 중요하다 — 완주 후에도 5분마다 계속 들어오는데, 아래 연속/점검일 계산까지
  //    매번 돌면 그게 그대로 상시 부하가 된다. 압도적 다수인 '이미 끝난' 경로는 여기서 조회 1회로 끝난다.
  const existing = await prisma.questBonus.findUnique({
    where: { profile_id_kind_period_key: { profile_id: profile.id, kind: "daily", period_key: dayKey } },
    select: { id: true },
  });
  if (existing && profile.quest_last_day === dayKey) return events; // 완전히 정산 끝

  // 서버가 점검/장애로 죽어 있던 날은 '빠진 날'로 세지 않는다 — 우리가 못 열어준 날이라 유저 책임이 아니다.
  const excusedMissed = await countExcusedMissedDays(profile.quest_last_day, dayKey, cfg.questExcuseUptimeMinutes);

  // 연속 계산은 순수 함수(questCatalog.computeStreak) — 유예 규칙이 미묘해 DB 없이 단위 테스트되게 분리했다.
  const { streak, freezeSpent } = computeStreak(
    {
      lastDay: profile.quest_last_day,
      streak: profile.quest_streak,
      freezeWeek: profile.quest_freeze_week,
      freezeUsed: profile.quest_freeze_used,
    },
    dayKey,
    cfg.questFreezePerWeek,
    excusedMissed,
  );

  // 일일 상자 금액 = 기본 + 연속 보너스(상한 있음). 확정 시점에 박아두므로 나중 설정 변경이 소급되지 않는다.
  const bonusPct = Math.min(cfg.questStreakBonusMaxPercent, Math.max(0, cfg.questStreakBonusPercent) * Math.max(0, streak - 1));
  const dailyCoin = Math.round(cfg.questDailyBonusCoin * (1 + bonusPct / 100));

  if (existing) {
    // 상자는 만들어졌는데 연속 갱신이 실패한 반쪽 상태 → 여기서 마저 채운다(멱등).
    await persistStreak(profile, dayKey, weekKey, streak, freezeSpent);
    // 주간 상자는 여기서 재시도하지 않는다 — 매 읽기마다 집계 질의를 한 번 더 쏘게 되기 때문.
    // 대신 다음에 완주하는 날 아래 주간 판정이 다시 돌아 자연히 복구된다(그 주에 한 번만 더 플레이하면 된다).
    // 그 주의 '마지막 자격일'에 하필 실패한 경우만 그 주 상자를 놓치는데, 이 잔여 위험은 감수한다.
    return events;
  }

  let created = false;
  try {
    await prisma.questBonus.create({
      data: { profile_id: profile.id, kind: "daily", period_key: dayKey, coin: dailyCoin, streak },
    });
    created = true;
  } catch {
    created = false; // 대개 unique 충돌(동시 완주 관측) — 진짜 오류여도 다음 읽기에서 위 조회가 재시도한다
  }
  if (!created) return events;

  await persistStreak(profile, dayKey, weekKey, streak, freezeSpent);

  if (dailyCoin > 0) events.push({ type: "daily", title: "일일 보너스 상자", coin: dailyCoin, streak });

  // 주간 상자 — 그 주에 확정된 daily 상자 수가 목표 일수에 닿으면 1회.
  if (cfg.questWeeklyBonusCoin > 0) {
    const days = weekDayKeys(weekKey);
    const { target } = await weeklyTargetFor(weekKey, dayKey, cfg);
    const done = await prisma.questBonus.count({
      where: { profile_id: profile.id, kind: "daily", period_key: { in: days } },
    });
    if (done >= target) {
      try {
        await prisma.questBonus.create({
          data: { profile_id: profile.id, kind: "weekly", period_key: weekKey, coin: cfg.questWeeklyBonusCoin, streak },
        });
        events.push({ type: "weekly", title: "주간 보너스 상자", coin: cfg.questWeeklyBonusCoin, streak });
      } catch {
        /* 이미 이번 주 상자를 받음 */
      }
    }
  }

  await prisma.notification
    .create({
      data: {
        recipient_id: profile.id,
        sender_name: "system",
        category: "coin",
        title: "오늘의 일일 퀘스트 완주",
        body:
          `오늘 퀘스트 3개를 모두 끝냈어요! 연속 ${streak}일째입니다.\n` +
          `퀘스트와 보너스 보상은 자동으로 수령됩니다. 대시보드나 인게임 /일퀘 에서 확인하세요.` +
          (cfg.questClaimGraceDays > 0 ? `\n획득 한도로 보류된 보상은 ${cfg.questClaimGraceDays}일의 수령 유예 기간 안에 다음 활동·조회 때 다시 시도합니다.` : `\n획득 한도로 보류된 보상은 오늘 자정 전까지 다음 활동·조회 때 다시 시도합니다.`),
        meta: JSON.stringify({ coin: dailyCoin, streak }),
      },
    })
    .catch(() => {});

  return events;
}

// ────────────────────────────────────────────────────────────────
//  상태 조회 (모든 표면의 단일 진입점)
// ────────────────────────────────────────────────────────────────

/** 미수령분이 아직 살아 있는지 — 상자/퀘스트의 기간이 끝나고 grace 일까지. */
function withinGrace(kind: "daily" | "weekly", periodKey: string, today: string, graceDays: number): boolean {
  const lastDay = kind === "weekly" ? weekDayKeys(periodKey)[6] : periodKey;
  return dayKeyDiff(today, lastDay) <= graceDays;
}

/**
 * 일퀘 상태 스냅샷 — 오늘 행 보장 + 진행도 재계산 + 완주 정산까지 한 번에 한다.
 * 웹 대시보드 · 인게임 /일퀘 · 디스코드 /일퀘 · 활동 보고가 전부 이 함수를 통한다(규칙이 한 곳에만 있게).
 */
/**
 * 진행도 갱신 코어 — 오늘 행 보장 + 재계산 + 완주 정산 + 보상 자동 수령.
 *
 * 5분마다 도는 활동 보고가 필요로 하는 건 '방금 일어난 일'뿐인데, 예전엔 그 경로에서도 상자 목록·주간 집계까지
 * 전부 만들어 놓고 버렸다(플레이어당 매번 QuestBonus 조회 2회 + 뷰 매핑). 그래서 코어와 뷰를 갈랐다.
 */
async function advanceQuests(
  profile: ProfileRow,
  cfg: EconomyConfig,
  dayKey: string,
  signals: QuestSignals,
): Promise<{ rows: QuestRow[]; events: QuestEvent[] }> {
  // 그날 첫 배정에 박을 시작선. 활동 보고 경로면 이번 보고분(델타)만큼 뒤로 물려, 보고 직전에 놓은 블록도
  // 오늘 몫으로 인정한다(보고 주기가 5분이라 안 그러면 접속 직후 5분치가 통째로 날아간다).
  const baselineHint: Partial<Record<QuestMetric, number>> = {
    block_net: Math.max(0, (signals.blockNetTotal ?? profile.block_net_total) - Math.max(0, signals.blockNetDelta ?? 0)),
  };
  if (signals.playtimeMinutes != null) baselineHint.playtime = Math.floor(signals.playtimeMinutes);

  const rows0 = await ensureToday(profile.id, dayKey, cfg, baselineHint);
  const { rows, completed } = await applyProgress(rows0, profile, dayKey, signals);

  const events: QuestEvent[] = completed.map((r) => ({
    type: "quest" as const,
    title: questTitle({ metric: r.metric, target: r.target }),
    coin: r.coin,
  }));

  // 완주 상태면 '매번' 정산을 시도한다(settleDay 가 이미 확정됐는지 스스로 확인하고 빠진다).
  // 이번 호출에서 새로 완료된 게 있을 때만 시도하면, 그 한 번이 실패했을 때 재시도할 기회가 영영 없다.
  if (rows.length >= QUEST_SLOTS && rows.every((r) => r.completed_at)) {
    events.push(...(await settleDay(profile, dayKey, cfg)));
  }

  // 새 완료뿐 아니라 유예 기간 안의 보류분도 재시도한다. 상자가 만들어진 뒤 실행해야
  // 마지막 퀘스트 보상과 일일·주간 보너스가 같은 갱신에서 모두 수령된다.
  try {
    await claimAvailableQuestRewards(profile, cfg, dayKey);
  } catch (error) {
    // 지급 원장이 이미 생겼을 수 있으므로 여기서 claimed_at 을 풀지 않는다.
    // 지급 오류가 진행도 표시나 인게임 완료 알림까지 막지 않게 한다.
    console.error("Quest automatic claim error:", error instanceof Error ? error.message : String(error));
  }

  // 자동 수령 전 스냅샷으로 '받기'를 다시 표시하지 않는다. 다른 요청이 잠금을 먼저
  // 가져간 경우도 있으므로 이번 호출의 지급 건수 대신 수령 전 행 상태로 재조회를 결정한다.
  // 완료 처리 경합에서 진 행은 completed_at 이 아직 비어 있어도 목표 진행도에 도달해 있다.
  const updatedRows = rows.some((r) => !r.claimed_at && (r.completed_at || r.progress >= r.target))
    ? await prisma.dailyQuest.findMany({
        where: { profile_id: profile.id, day_key: dayKey },
        orderBy: { slot: "asc" },
      })
    : rows;
  return { rows: updatedRows, events };
}

/**
 * 인게임에 아직 안 띄운 완료 사실 <b>1건</b>을 꺼낸다(꺼내는 순간 '띄웠다'고 도장을 찍는다).
 *
 * ⭐ 왜 '방금 완료된 것'을 그대로 쓰지 않는가 — <b>완료 판정이 어디서 먼저 나느냐가 매번 다르기 때문</b>이다.
 *   진행도는 웹 대시보드 열람·GUI 열기·디스코드 조회에서도 똑같이 재계산되는데, 그 경로들이 먼저 완료를
 *   찍어버리면 이벤트는 그 응답에 실려 버려지고(아무도 안 씀) 활동 보고는 '이미 완료된 행'만 보게 된다
 *   → 인게임 토스트가 영영 안 뜬다. 특히 '대시보드 열어보기' 퀘스트는 <b>정의상 웹에서만</b> 완료되므로
 *   구조적으로 한 번도 뜰 수 없었다(2026-09-12 실측). 그래서 "완료됐는데 아직 안 알린 것"을 원장으로 따로 센다.
 *
 * ⚠ 한 번에 하나만 내보낸다 — 플러그인 액션바는 한 줄이라 여러 개를 보내면 가장 큰 것만 남고 나머지는
 *   '띄웠다' 도장만 찍힌 채 사라진다. 남은 것은 다음 보고(최대 보고주기 1회분)에 순서대로 나간다.
 * ⚠ 오늘/이번 주 것만 본다 — 지난 날짜까지 긁으면 배포 직후 옛 완료가 무더기로 뜬다.
 */
async function drainAnnouncement(profile: ProfileRow, dayKey: string, weekKey: string): Promise<QuestEvent[]> {
  const [quests, bonuses] = await Promise.all([
    prisma.dailyQuest.findMany({
      where: { profile_id: profile.id, day_key: dayKey, completed_at: { not: null } },
      orderBy: { slot: "asc" },
    }),
    prisma.questBonus.findMany({
      where: {
        profile_id: profile.id,
        OR: [
          { kind: "daily", period_key: dayKey },
          { kind: "weekly", period_key: weekKey },
        ],
      },
    }),
  ]);

  // 큰 사건 먼저(주간 > 일일 > 퀘스트) — 플러그인의 우선순위와 같은 순서로 줄을 세운다.
  const queue: { ref: string; event: QuestEvent }[] = [
    ...bonuses
      .filter((b) => b.kind === "weekly")
      .map((b) => ({ ref: announceBonusRef(b.id), event: { type: "weekly" as const, title: "주간 보너스 상자", coin: b.coin, streak: b.streak } })),
    ...bonuses
      .filter((b) => b.kind === "daily")
      .map((b) => ({ ref: announceBonusRef(b.id), event: { type: "daily" as const, title: "일일 보너스 상자", coin: b.coin, streak: b.streak } })),
    ...quests.map((r) => ({
      ref: announceQuestRef(r.id),
      event: { type: "quest" as const, title: questTitle({ metric: r.metric, target: r.target }), coin: r.coin },
    })),
  ];
  if (!queue.length) return [];

  const announced = await prisma.questActivity.findMany({
    where: { profile_id: profile.id, kind: "announce", ref: { in: queue.map((q) => q.ref) } },
    select: { ref: true },
  });
  const seen = new Set(announced.map((a) => a.ref));
  const next = queue.find((q) => !seen.has(q.ref));
  if (!next) return [];

  // 도장을 먼저 찍고, 찍기에 성공한 쪽만 내보낸다(동시 보고가 겹쳐도 토스트는 한 번).
  try {
    await prisma.questActivity.create({ data: { profile_id: profile.id, kind: "announce", ref: next.ref, day_key: dayKey } });
  } catch {
    return []; // unique 충돌 = 다른 보고가 방금 가져갔다
  }
  return [next.event];
}

/**
 * 활동 보고 전용 경량 경로 — 진행도 갱신·자동 수령 후 아직 인게임에 안 띄운 완료 사실을 돌려준다(토스트용).
 * 화면용 상태가 필요하면 getQuestState 를 쓸 것.
 */
export async function reportQuestActivity(uuid: string, signals: QuestSignals): Promise<QuestEvent[]> {
  const cfg = await getEconomyConfig();
  if (cfg.questCoin <= 0) return [];
  const profile = await prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } }, select: PROFILE_SELECT });
  if (!profile?.minecraft_uuid) return [];
  const dayKey = kstDayKey();
  // 진행도 갱신이 먼저 — 이번 보고로 방금 완료된 것도 아래 대기열에 함께 잡히게 한다.
  // ⚠ 여기서 돌아오는 events 는 일부러 버린다. '이번 호출에서 완료된 것'만 담겨 있어서, 웹이 먼저
  //   완료를 찍은 경우를 놓친다 — 전달 판단은 drainAnnouncement 한 곳에서만 한다(이중 전달 방지).
  await advanceQuests(profile, cfg, dayKey, signals);
  return drainAnnouncement(profile, dayKey, kstWeekKey());
}


export async function getQuestState(profileId: string, signals: QuestSignals = {}): Promise<{ state: QuestState; events: QuestEvent[] }> {
  const profile = await prisma.profile.findUnique({ where: { id: profileId }, select: PROFILE_SELECT });
  return buildQuestState(profile, signals);
}

/** 프로필 행을 이미 들고 있을 때의 상태 조립(프로필 재조회를 막는다). */
async function buildQuestState(profile: ProfileRow | null, signals: QuestSignals): Promise<{ state: QuestState; events: QuestEvent[] }> {
  const cfg = await getEconomyConfig();
  const dayKey = kstDayKey();
  const weekKey = kstWeekKey();
  const empty = (reason: "disabled" | "not_linked"): QuestState => ({
    enabled: false,
    reason,
    dayKey,
    weekKey,
    resetAtIso: dayKeyEnd(dayKey).toISOString(),
    quests: [],
    bonuses: [],
    streak: profile?.quest_streak ?? 0,
    streakBest: profile?.quest_streak_best ?? 0,
    freezeRemaining: 0,
    weeklyDoneDays: [],
    weeklyTargetDays: cfg.questWeeklyTargetDays,
    weeklyBaseTargetDays: cfg.questWeeklyTargetDays,
    excusedDays: [],
    weekDays: weekDayKeys(),
    claimableCoin: 0,
    boostPercent: 0,
    rerollCoin: 0,
    rerollLeft: 0,
  });

  if (!profile) return { state: empty("not_linked"), events: [] };
  if (cfg.questCoin <= 0) return { state: empty("disabled"), events: [] };
  // 마크 미연동 계정은 코인을 받을 경로가 없다(CMI 계정 부재) → 유령 원장이 쌓이지 않게 배정 자체를 안 한다.
  if (!profile.minecraft_uuid) return { state: empty("not_linked"), events: [] };

  const { rows, events } = await advanceQuests(profile, cfg, dayKey, signals);

  // 구독 부스트 — 기존 접속·블록 보상과 같은 혜택을 일퀘에도 준다. 지급 시점에 계산하므로 스냅샷은 원금 그대로.
  const boostOf = (base: number) => boostedCoinAmount(base, profile.subscription_until, profile.lite_subscription_until, cfg.subscriberBoostPercent);
  const boostPercent = boostOf(1000) > 1000 ? cfg.subscriberBoostPercent : 0;

  const rerollUsed = cfg.questRerollCoin > 0 && cfg.questRerollDailyMax > 0
    ? await countQuestActivity(profile.id, "reroll", dayKey)
    : 0;

  const questViews: QuestView[] = rows.map((r) => {
    const claimable = !!r.completed_at && !r.claimed_at && withinGrace("daily", r.day_key, dayKey, cfg.questClaimGraceDays);
    return {
      id: r.id,
      slot: r.slot,
      metric: r.metric,
      target: r.target,
      progress: Math.min(r.progress, r.target),
      coin: boostOf(r.coin),
      baseCoin: r.coin,
      completed: !!r.completed_at,
      claimed: !!r.claimed_at,
      claimable,
      title: questTitle({ metric: r.metric, target: r.target }),
      hint: questHint({ metric: r.metric, target: r.target }),
      icon: questIcon(r.metric),
      unit: questUnit(r.metric),
    };
  });

  // 상자 — 미수령 전부(만료 전) + 오늘/이번 주 확정분(이미 받았어도 상태 표시용).
  const bonusRows = await prisma.questBonus.findMany({
    where: {
      profile_id: profile.id,
      OR: [{ claimed_at: null }, { kind: "daily", period_key: dayKey }, { kind: "weekly", period_key: weekKey }],
    },
    orderBy: [{ kind: "asc" }, { period_key: "desc" }],
    take: 40,
  });
  const bonuses: BonusView[] = bonusRows
    .filter((b) => b.coin > 0) // coin=0 은 '완주 표식'일 뿐 상자가 아니다(주간 집계용)
    .map((b) => {
      const kind = b.kind === "weekly" ? ("weekly" as const) : ("daily" as const);
      return {
        id: b.id,
        kind,
        periodKey: b.period_key,
        label: kind === "weekly" ? `주간 보너스 상자 (${b.period_key})` : `일일 보너스 상자 (${b.period_key})`,
        coin: boostOf(b.coin),
        baseCoin: b.coin,
        streak: b.streak,
        claimed: !!b.claimed_at,
        claimable: !b.claimed_at && withinGrace(kind, b.period_key, dayKey, cfg.questClaimGraceDays),
      };
    });

  const weekDays = weekDayKeys();
  const [doneRows, weekly] = await Promise.all([
    prisma.questBonus.findMany({
      where: { profile_id: profile.id, kind: "daily", period_key: { in: weekDays } },
      select: { period_key: true },
    }),
    // 화면에도 '실제' 목표를 보여준다 — 서버가 점검이라 목표가 깎였는데 원래 숫자를 띄우면
    // 유저는 이미 달성했는데도 못 채운 줄 안다.
    weeklyTargetFor(weekKey, dayKey, cfg),
  ]);

  const claimableCoin =
    questViews.filter((q) => q.claimable).reduce((s, q) => s + q.coin, 0) +
    bonuses.filter((b) => b.claimable).reduce((s, b) => s + b.coin, 0);

  return {
    state: {
      enabled: true,
      dayKey,
      weekKey,
      resetAtIso: dayKeyEnd(dayKey).toISOString(),
      quests: questViews,
      bonuses,
      streak: profile.quest_streak,
      streakBest: profile.quest_streak_best,
      freezeRemaining: freezeRemaining(profile, cfg, weekKey),
      weeklyDoneDays: doneRows.map((r) => r.period_key),
      weeklyTargetDays: weekly.target,
      weeklyBaseTargetDays: weekly.base,
      excusedDays: weekly.excused,
      weekDays,
      claimableCoin,
      boostPercent,
      // 리롤이 남았는지는 화면이 버튼을 그릴지 정하는 값일 뿐 — 진짜 판정은 rerollQuest 가 다시 한다.
      rerollCoin: cfg.questRerollCoin,
      rerollLeft: Math.max(0, cfg.questRerollDailyMax - rerollUsed),
    },
    events,
  };
}

/** 마크 UUID 로 상태 조회(인게임 GUI · 활동 보고 경로). 미연동이면 null. */
export async function getQuestStateByUuid(uuid: string, signals: QuestSignals = {}): Promise<{ state: QuestState; events: QuestEvent[] } | null> {
  const profile = await prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } }, select: PROFILE_SELECT });
  if (!profile) return null;
  return buildQuestState(profile, signals); // 프로필을 그대로 넘긴다 — id 로 한 번 더 조회하지 않게
}

/** 디스코드 id 로 상태 조회(봇 /일퀘). 미연동이면 null. */
export async function getQuestStateByDiscordId(discordId: string): Promise<{ state: QuestState; events: QuestEvent[] } | null> {
  const profile = await prisma.profile.findFirst({ where: { discord_id: discordId }, select: PROFILE_SELECT });
  if (!profile) return null;
  return buildQuestState(profile, {});
}

// ────────────────────────────────────────────────────────────────
//  수령
// ────────────────────────────────────────────────────────────────

export interface ClaimResult {
  success: boolean;
  awarded: number; // 실제 지급된 코인 합계
  count: number; // 수령한 항목 수
  message: string;
}

export interface RerollResult {
  success: boolean;
  message: string;
  spent?: number;
  left?: number; // 오늘 남은 리롤 횟수
}

/**
 * 일일 퀘스트 1칸 다시 뽑기 — 코인을 내고 그 슬롯만 새로 배정한다.
 *
 * 순서가 곧 안전장치다:
 *  ① <b>완료·수령한 칸은 거절</b> — ⚠⚠ 이걸 빼면 "깨고 → 받고 → 리롤해서 새 퀘스트 → 또 받고"가 무한 반복된다.
 *     리롤은 언제나 <b>아직 못 깬 것</b>에만 쓴다.
 *  ② <b>원장 행을 먼저 만든다</b>(QuestActivity kind=reroll, ref=reroll:날짜:순번).
 *     이 한 행이 <b>하루 한도 카운터이자 동시성 뮤텍스</b>다 — 두 탭이 동시에 눌러도 같은 순번은 unique 로 하나만 성공한다.
 *     (QuestBonus 행을 완주 정산의 뮤텍스로 쓴 것과 같은 수법.)
 *  ③ 그 다음에 결제. ⚠ 실패하면 ②의 행을 지운다 — 돈이 안 움직였는데 횟수만 깎이면 안 된다.
 *  ④ 마지막에 퀘스트 행 교체. `completed_at: null` 조건을 <b>UPDATE 에도 다시</b> 건다(①과 ④ 사이에 깼을 수 있다).
 *
 * ⚠ 진행도는 0 으로, baseline 은 null 로 되돌린다 — 새 퀘스트의 시작선은 '지금'이다.
 */
export async function rerollQuest(profileId: string, slot: number): Promise<RerollResult> {
  const cfg = await getEconomyConfig();
  if (cfg.questRerollCoin <= 0 || cfg.questRerollDailyMax <= 0) {
    return { success: false, message: "지금은 다시 뽑기를 쓸 수 없습니다." };
  }
  const profile = await prisma.profile.findUnique({ where: { id: profileId }, select: PROFILE_SELECT });
  if (!profile?.minecraft_uuid) return { success: false, message: "마인크래프트 계정 연동이 필요합니다." };

  const dayKey = kstDayKey();
  const row = await prisma.dailyQuest.findFirst({ where: { profile_id: profileId, day_key: dayKey, slot } });
  if (!row) return { success: false, message: "오늘 그 퀘스트가 없습니다." };
  // ① 이미 깬 것은 못 바꾼다(보상 재획득 차단).
  if (row.completed_at || row.claimed_at) return { success: false, message: "이미 완료한 퀘스트는 다시 뽑을 수 없습니다." };

  const used = await countQuestActivity(profileId, "reroll", dayKey);
  if (used >= cfg.questRerollDailyMax) {
    return { success: false, message: `오늘 다시 뽑기를 모두 썼습니다(하루 ${cfg.questRerollDailyMax}회).` };
  }

  // ② 원장 = 한도 + 뮤텍스. create 가 성공한 호출만 다음으로 간다.
  const ledger = await prisma.questActivity
    .create({ data: { profile_id: profileId, kind: "reroll", ref: rerollRef(dayKey, used), day_key: dayKey } })
    .catch(() => null);
  if (!ledger) return { success: false, message: "다시 뽑는 중입니다. 잠시 후 확인해주세요." };

  // ③ 결제. 실패하면 횟수를 돌려준다.
  const charge = await chargeCoins(profile.minecraft_uuid, cfg.questRerollCoin);
  if (!charge.success) {
    await prisma.questActivity.delete({ where: { id: ledger.id } }).catch(() => {});
    return {
      success: false,
      message: charge.status === 402 ? `코인이 부족합니다(${cfg.questRerollCoin} 필요).` : "결제에 실패했습니다. 서버 상태를 확인해주세요.",
    };
  }
  await logCoinSpend({
    profileId,
    minecraftUuid: profile.minecraft_uuid,
    amount: cfg.questRerollCoin,
    source: "quest_reroll",
    reason: `일일 퀘스트 다시 뽑기 — ${questTitle({ metric: row.metric, target: row.target })}`,
  });

  // ④ 교체. 여기서도 completed_at 을 다시 확인한다(③ 하는 사이에 깼을 수 있다).
  const next = rerollPlan(profileId, dayKey, slot, used, { metric: row.metric, target: row.target }, cfg.questCoin);
  await prisma.dailyQuest.updateMany({
    where: { id: row.id, completed_at: null },
    data: { metric: next.metric, target: next.target, coin: next.coin, progress: 0, baseline: null },
  });

  return { success: true, message: `${questTitle(next)} (으)로 바뀌었습니다.`, spent: cfg.questRerollCoin, left: cfg.questRerollDailyMax - used - 1 };
}

/**
 * 수령 가능한 것을 전부 받는다(퀘스트 + 상자). 자동 수령과 수동 재시도가 같은 처리 경로를 쓴다.
 * 각 항목은 claimed_at=null 조건부 갱신으로 먼저 잠근 뒤 지급하므로, 동시 활동 보고·조회·클릭에도 이중 지급이 없다.
 *
 * ⚠ 일일 획득 상한(dailyEarnCap)에 걸려 실제 지급이 0 이면 잠금을 되돌린다 — 이 경우 원장에도 아무것도
 *   기록되지 않으므로(deliverCoins) 되돌려도 이중 지급 위험이 없고, 유저는 한도가 풀린 뒤 다시 받을 수 있다.
 *   (자동 보상 쪽의 claim-first 트레이드오프와 반대 선택이다. 저긴 재파밍이 가능해 소멸이 안전한 방향이지만,
 *    여긴 유저가 이미 하루치 노동을 끝낸 1회성 보상이라 소멸이 곧 손해다.)
 */
export async function claimQuestRewards(profileId: string, only?: { questId?: string; bonusId?: string }): Promise<ClaimResult> {
  const cfg = await getEconomyConfig();
  const profile = await prisma.profile.findUnique({ where: { id: profileId }, select: PROFILE_SELECT });
  if (!profile || !profile.minecraft_uuid) return { success: false, awarded: 0, count: 0, message: "마인크래프트 계정 연동이 필요합니다." };

  return claimAvailableQuestRewards(profile, cfg, kstDayKey(), only);
}

/** 자동 수령에서는 이미 읽은 프로필·설정·날짜를 재사용한다. 진행도 갱신을 호출하지 않아 재귀하지 않는다. */
async function claimAvailableQuestRewards(
  profile: ProfileRow,
  cfg: EconomyConfig,
  today: string,
  only?: { questId?: string; bonusId?: string },
): Promise<ClaimResult> {
  const profileId = profile.id;
  // ⚠ 아래 두 경계는 <b>스캔 가드일 뿐</b>이고, 만료 판정의 권위는 오직 withinGrace 다.
  //   경계가 withinGrace 보다 조금이라도 좁으면 "화면엔 받기 버튼이 보이는데 눌러도 '받을 보상이 없습니다'"가 된다.
  //   실제로 주간 상자가 그랬다: 주 중반(예: 금요일)에 확정된 상자는 주말+유예까지 유효한데도,
  //   earned_at 기준 (유예+1)일 경계에 걸려 조용히 사라졌다. 주간 상자는 최대 6+유예 일 전에 확정될 수 있다.
  const questsFrom = shiftDayKey(today, -(cfg.questClaimGraceDays + 1)); // day_key 는 "YYYY-MM-DD" 라 문자열 비교로 충분
  const bonusFrom = dayKeyStart(shiftDayKey(today, -(cfg.questClaimGraceDays + 8)));

  const quests = only?.bonusId
    ? []
    : await prisma.dailyQuest.findMany({
        where: {
          profile_id: profileId,
          claimed_at: null,
          completed_at: { not: null },
          day_key: { gte: questsFrom },
          ...(only?.questId ? { id: only.questId } : {}),
        },
      });
  const bonuses = only?.questId
    ? []
    : await prisma.questBonus.findMany({
        where: {
          profile_id: profileId,
          claimed_at: null,
          coin: { gt: 0 },
          earned_at: { gte: bonusFrom },
          ...(only?.bonusId ? { id: only.bonusId } : {}),
        },
      });

  const boostOf = (base: number) => boostedCoinAmount(base, profile.subscription_until, profile.lite_subscription_until, cfg.subscriberBoostPercent);

  let awarded = 0;
  let count = 0;
  let capped = false;

  for (const q of quests) {
    if (!withinGrace("daily", q.day_key, today, cfg.questClaimGraceDays)) continue; // 만료분은 건너뜀
    const lock = await prisma.dailyQuest.updateMany({ where: { id: q.id, claimed_at: null }, data: { claimed_at: new Date() } });
    if (lock.count === 0) continue; // 다른 요청이 먼저 가져감
    const amount = boostOf(q.coin);
    const res = await deliverCoins({
      profileId,
      minecraftUuid: profile.minecraft_uuid,
      amount,
      source: "quest_daily",
      reason: `일일 퀘스트 — ${questTitle({ metric: q.metric, target: q.target })}`,
    });
    if (res.awarded <= 0) {
      await prisma.dailyQuest.updateMany({ where: { id: q.id }, data: { claimed_at: null } }).catch(() => {});
      capped = true;
      continue;
    }
    awarded += res.awarded;
    count++;
  }

  for (const b of bonuses) {
    const kind = b.kind === "weekly" ? ("weekly" as const) : ("daily" as const);
    if (!withinGrace(kind, b.period_key, today, cfg.questClaimGraceDays)) continue;
    const lock = await prisma.questBonus.updateMany({ where: { id: b.id, claimed_at: null }, data: { claimed_at: new Date() } });
    if (lock.count === 0) continue;
    const amount = boostOf(b.coin);
    const res = await deliverCoins({
      profileId,
      minecraftUuid: profile.minecraft_uuid,
      amount,
      source: kind === "weekly" ? "quest_weekly_bonus" : "quest_daily_bonus",
      reason: kind === "weekly" ? `주간 보너스 상자 (${b.period_key})` : `일일 보너스 상자 (${b.period_key}, 연속 ${b.streak}일)`,
    });
    if (res.awarded <= 0) {
      await prisma.questBonus.updateMany({ where: { id: b.id }, data: { claimed_at: null } }).catch(() => {});
      capped = true;
      continue;
    }
    awarded += res.awarded;
    count++;
  }

  if (count === 0) {
    return {
      success: false,
      awarded: 0,
      count: 0,
      message: capped ? "오늘 코인 획득 한도에 도달했습니다. 한도가 풀리면 수령 유예 기간 안에 다음 활동·조회 때 자동으로 다시 시도합니다." : "받을 수 있는 보상이 없습니다.",
    };
  }
  return {
    success: true,
    awarded,
    count,
    message: `${count}개 보상으로 ${awarded.toLocaleString()} 코인을 받았습니다.` + (capped ? " (일부는 획득 한도로 보류됐습니다)" : ""),
  };
}
