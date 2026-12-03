/**
 * 일일 퀘스트(일퀘) 순수 코어 — KST 날짜 경계 · 퀘스트 풀 · 결정적 배정.
 *
 * 이 파일에는 prisma·node 전용 API 가 없다(순수 함수/데이터). 웹 서버 · 클라이언트 컴포넌트 ·
 * 인게임 GUI 용 API 라우트 · 디스코드 봇이 <b>같은 라벨과 같은 규칙</b>을 쓰게 하기 위해서다.
 *
 * ⭐ 배정은 '결정적'이다 — (프로필 id + 날짜)를 seed 로 한 PRNG 로 뽑으므로 자정에 도는 크론이 없다.
 *   유저가 그날 처음 퀘스트를 열람하는 순간 같은 결과가 나오고, 동시 열람이 경합해도 같은 행으로 수렴한다.
 *
 * ⚠ 목표치·보상은 배정 시점에 DailyQuest 행으로 <b>스냅샷</b>된다(lib/dailyQuest). 어드민이 경제 설정을
 *   바꿔도 '오늘 진행 중인 퀘스트'는 절대 재계산되지 않는다 — 이건 취향이 아니라 사고 예방이다.
 *   (2026-07-31: 활동 보상 step 을 60→30분으로 바꾸자 '마일스톤 횟수' 진행도가 통째로 재계산돼
 *    5분간 11,760 코인이 소급 발행된 적이 있다. 진행도는 언제나 '그때 확정된 절대량'으로 들고 있어야 한다.)
 */

export const KST_OFFSET_MS = 9 * 3600 * 1000; // KST=UTC+9 고정(서머타임 없음) — lib/forumPost·forumWeekly 와 동일 패턴
const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS;

// ────────────────────────────────────────────────────────────────
//  날짜 경계 (KST)
// ────────────────────────────────────────────────────────────────

/** 그 순간이 속한 KST 달력일 키 "YYYY-MM-DD". */
export function kstDayKey(nowMs = Date.now()): string {
  const kst = new Date(nowMs + KST_OFFSET_MS); // KST 벽시계를 UTC 필드로 읽기 위해 +9h 시프트
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 날짜 키의 KST 자정 00:00 에 해당하는 <b>절대 instant</b>. */
export function dayKeyStart(dayKey: string): Date {
  const [y, m, d] = dayKey.split("-").map((s) => parseInt(s, 10));
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1) - KST_OFFSET_MS);
}

/** 날짜 키의 끝(= 다음날 KST 자정, exclusive). 수령 마감 카운트다운에 쓴다. */
export function dayKeyEnd(dayKey: string): Date {
  return new Date(dayKeyStart(dayKey).getTime() + DAY_MS);
}

/** 날짜 키를 n일 이동("2026-09-01", -1 → "2026-08-31"). 월/연 경계·윤년은 Date 가 처리. */
export function shiftDayKey(dayKey: string, deltaDays: number): string {
  return kstDayKey(dayKeyStart(dayKey).getTime() + deltaDays * DAY_MS);
}

/** a − b (일). 같은 날이면 0, a 가 하루 뒤면 1. */
export function dayKeyDiff(a: string, b: string): number {
  return Math.round((dayKeyStart(a).getTime() - dayKeyStart(b).getTime()) / DAY_MS);
}

/** KST 기준 ISO-8601 주 키 "YYYY-Www". lib/forumWeekly.isoWeekKey 와 같은 규칙(월요일 시작). */
export function kstWeekKey(nowMs = Date.now()): string {
  const kstWall = new Date(nowMs + KST_OFFSET_MS);
  // 주의 목요일로 정규화(ISO 주의 연도는 그 주 목요일이 속한 연도).
  const d = new Date(Date.UTC(kstWall.getUTCFullYear(), kstWall.getUTCMonth(), kstWall.getUTCDate()));
  const dayNum = (d.getUTCDay() + 6) % 7; // 월=0 … 일=6
  d.setUTCDate(d.getUTCDate() - dayNum + 3);
  const isoYear = d.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4)); // 1월 4일은 항상 W01
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / WEEK_MS);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** 날짜 키가 속한 주 키. */
export function weekKeyOfDay(dayKey: string): string {
  return kstWeekKey(dayKeyStart(dayKey).getTime());
}

/** 주 키 "YYYY-Www" → 그 주 목요일 근처의 instant(주 내 임의 시점이면 충분). */
function weekAnchorMs(weekKey: string): number {
  const [ys, ws] = weekKey.split("-W");
  const isoYear = parseInt(ys, 10);
  const week = parseInt(ws, 10);
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  return firstThursday.getTime() + (week - 1) * WEEK_MS - KST_OFFSET_MS;
}

/** 그 주(월~일, KST)의 날짜 키 7개 — 주간 진행바 렌더용. */
export function weekDayKeys(weekKeyOrNowMs: string | number = Date.now()): string[] {
  const anchor = typeof weekKeyOrNowMs === "number" ? weekKeyOrNowMs : weekAnchorMs(weekKeyOrNowMs);
  const kst = new Date(anchor + KST_OFFSET_MS);
  const mondayOffset = (kst.getUTCDay() + 6) % 7;
  const mondayMs = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - mondayOffset) - KST_OFFSET_MS;
  return Array.from({ length: 7 }, (_, i) => kstDayKey(mondayMs + i * DAY_MS));
}

// ────────────────────────────────────────────────────────────────
//  결정적 PRNG — (프로필, 날짜) seed 로 매번 같은 퀘스트를 뽑는다
// ────────────────────────────────────────────────────────────────

/** FNV-1a 32bit. 문자열 seed → 정수. */
function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 — 작고 분포가 고른 결정적 PRNG. */
function rngFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rand() * arr.length) % arr.length];
}

// ────────────────────────────────────────────────────────────────
//  퀘스트 풀
// ────────────────────────────────────────────────────────────────

/**
 * 진행도 지표.
 *  - block_net · playtime : Profile 에 <b>누적값</b>이 이미 있다 → 그날 시작값(baseline)과의 차이로 '다시 계산'한다.
 *    (증분 누적이 아니라 재계산이라 보고가 중복돼도 진행도가 부풀지 않는다.)
 *  - recommend · reaction: 원장 테이블을 그날 범위로 <b>질의</b>해 센다(취소→재실행 파밍이 원천 차단).
 */
export type QuestMetric = "block_net" | "playtime" | "recommend" | "visit" | "community" | "dashboard";

/**
 * 구 metric 이름 → 현재 이름. DB 에 이미 배정된 행이 옛 이름을 들고 있어도 그대로 동작해야 한다.
 *
 * ⚠ `reaction`(전시관 반응 N개)은 <b>달성 불가능한 사람이 생겨서</b> 폐기했다 — 진행도를 '오늘 새로 생긴 반응'으로
 *   세는데, 이미 모든 글에 반응한 사람은 새 글이 올라오기 전까지 아무것도 못 한다(사장님 지적 2026-09-02).
 *   대신 `community`(반응·추천·게시 아무거나)로 넓혔다. 이미 배정된 reaction 행도 이 별칭으로 넓은 집계를 받으므로
 *   오늘 퀘스트가 막힌 사람이 바로 풀린다(집계가 넓어지기만 하므로 누구도 손해 보지 않는다).
 */
const METRIC_ALIAS: Record<string, QuestMetric> = { reaction: "community" };

/** DB 의 metric 문자열을 현재 지표로 정규화. 모르는 값이면 null. */
export function normalizeMetric(metric: string): QuestMetric | null {
  const m = (METRIC_ALIAS[metric] ?? metric) as QuestMetric;
  return m in QUEST_DEFS ? m : null;
}

/** 진행도를 어떻게 얻는가 — 엔진(lib/dailyQuest)이 분기하는 축. */
export type QuestSource = "baseline" | "delta" | "query";

export interface QuestDef {
  metric: QuestMetric;
  source: QuestSource;
  group: "build" | "explore" | "community";
  targets: readonly number[]; // 후보 목표치(seed 로 하나 선택 → 행에 스냅샷)
  coinWeight: number; // 기본 보상(questCoin)에 곱할 난이도 가중치
  unit: string; // 진행도 단위 표기("개" · "분" · "회")
  icon: string; // 웹/봇 카드용 이모지
}

export const QUEST_DEFS: Record<QuestMetric, QuestDef> = {
  block_net: { metric: "block_net", source: "baseline", group: "build", targets: [120, 200, 320], coinWeight: 1, unit: "개", icon: "🧱" },
  playtime: { metric: "playtime", source: "baseline", group: "build", targets: [30, 45, 60], coinWeight: 1, unit: "분", icon: "⏱️" },
  recommend: { metric: "recommend", source: "query", group: "explore", targets: [1], coinWeight: 0.6, unit: "곳", icon: "👍" },
  // /탐방 으로 남의 월드에 다녀오기. 추천과 달리 <b>보기만 해도</b> 된다(추천은 남의 것을 평가해야 한다).
  visit: { metric: "visit", source: "query", group: "explore", targets: [1, 2], coinWeight: 0.6, unit: "곳", icon: "🧭" },
  // 반응·추천·게시를 한 카운터로 합친다 — 어느 한 길이 막혀도(예: 반응할 글이 없음) 다른 길로 채울 수 있게.
  community: { metric: "community", source: "query", group: "community", targets: [2, 3], coinWeight: 0.6, unit: "회", icon: "💬" }, // 채팅·반응·추천·게시 합산
  // 웹 건축 대시보드 열어보기 — 사실상 '돌아오기' 넛지라 <b>보상도 가볍게</b> 준다(0.3). 쉬운 만큼 싸야 공정하다.
  dashboard: { metric: "dashboard", source: "query", group: "community", targets: [1], coinWeight: 0.3, unit: "번", icon: "📋" },
};

/**
 * ⚠ block_net 은 <b>손으로 놓은 블록만</b> 센다. WorldEdit(//set·//paste)·FAWE·Axiom 은
 *   BlockPlaceEvent 를 발생시키지 않기 때문이다(기존 '블록 설치 보상'도 처음부터 같은 성질이었다).
 *   목표치를 올릴 때는 이 사실을 기준으로 잡아야 한다 — 대량 편집으로는 절대 채워지지 않는다.
 */
export const HAND_PLACED_ONLY_METRICS: QuestMetric[] = ["block_net"];

/**
 * 슬롯 구성 — 0:건축 · 1:탐방 추천 · 2:커뮤니티. 매일 '몸 쓰는 것 + 남의 건축 보러 가는 것 + 사람 만나는 것' 한 개씩.
 *
 * ⚠⚠ 슬롯 1·2 를 <b>둘 다 추천으로 두면 안 된다</b>. 추천 퀘스트는 '오늘 추천 수'를 종류 무관으로 세므로
 *   추천 1건이 두 퀘스트를 동시에 완료시킨다(행동 한 번에 보상 두 번). 그래서 슬롯 2 는 community 로 고정한다.
 * ⚠ 2026-09-04 '오늘의 블록'(metric=material) 폐기 — 배정·정의·플러그인 재료 집계를 모두 걷어냈다.
 *   그날 이미 배정돼 있던 라이브 행 8개는 스크립트로 이 규칙에 맞게 옮겼다(전부 진행도 0·미완료라 손실 없음).
 */
export const QUEST_SLOTS = 3;

/**
 * 슬롯별 후보. 리롤도 <b>같은 슬롯 풀 안에서만</b> 다시 뽑으므로, 한 풀에 든 것들은 난이도가 비슷해야 한다
 * — 안 그러면 "쉬운 게 나올 때까지 리롤"이 최적 전략이 된다. dashboard 는 유일하게 쉬운데, 그만큼 보상(0.3)이 싸다.
 *
 * ⚠⚠ 한 날에 <b>진행도가 겹치는 두 지표</b>를 배정하면 안 된다 — 행동 한 번에 보상 두 번이 된다.
 *   recommend ⊂ community 관계라 슬롯1=recommend·슬롯2=community 조합은 추천 1건이 community 를 1 올리지만,
 *   community 목표가 2 이상이라 동시 완료는 되지 않는다(허용). visit·dashboard 는 겹치는 데가 없다.
 */
const SLOT_POOLS: readonly (readonly QuestMetric[])[] = [
  ["block_net", "playtime"], // 0 건축 — 몸 쓰는 것
  ["recommend", "visit"], //    1 탐방 — 남의 건축 보러 가기
  ["community", "dashboard"], // 2 커뮤니티 — 사람 만나기 / 돌아오기
];

/** 배정 결과(아직 DB 행이 아니다) — lib/dailyQuest 가 이걸 그대로 스냅샷해 저장한다. */
export interface QuestPlan {
  slot: number;
  metric: QuestMetric;
  target: number;
  coin: number;
}

/**
 * (프로필, 날짜) → 오늘의 퀘스트 3종. 같은 인자면 언제 몇 번을 불러도 같은 결과다(크론 불필요).
 * baseCoin 은 배정 시점의 questCoin — 여기서 곱해 행에 박아두므로 이후 설정 변경이 소급되지 않는다.
 */
export function planQuests(profileId: string, dayKey: string, baseCoin: number): QuestPlan[] {
  const rand = rngFrom(hashSeed(`${profileId}:${dayKey}`));
  const metrics: QuestMetric[] = SLOT_POOLS.map((pool) => pick(rand, pool));
  return metrics.map((metric, slot) => {
    const def = QUEST_DEFS[metric];
    return {
      slot,
      metric,
      target: pick(rand, def.targets),
      coin: Math.max(1, Math.round(baseCoin * def.coinWeight)),
    };
  });
}

/**
 * 리롤 — 그 슬롯을 <b>같은 풀 안에서</b> 다시 뽑는다. seq 는 그 사람의 그날 리롤 순번(0,1,2…)이라
 * 같은 순번이면 결과가 재현된다(결정적 유지 — 재시도해도 값이 흔들리지 않는다).
 *
 * ⭐ 후보에서 <b>지금 것과 똑같은 (지표, 목표치)를 뺀다</b>. 코인을 내고 눌렀는데 같은 게 나오면
 *   그건 버그로 보인다(실제로는 확률이지만 유저에게 설명할 방법이 없다). 돈을 받았으면 무조건 바뀌어야 한다.
 * ⚠ 슬롯 밖으로는 못 나간다 — 건축 퀘가 대시보드 열기로 바뀌면 그날 할 일이 통째로 사라진다.
 */
export function rerollPlan(
  profileId: string,
  dayKey: string,
  slot: number,
  seq: number,
  current: { metric: string; target: number },
  baseCoin: number,
): QuestPlan {
  const pool = SLOT_POOLS[slot] ?? SLOT_POOLS[0];
  const all = pool.flatMap((m) => QUEST_DEFS[m].targets.map((t) => ({ metric: m, target: t })));
  const others = all.filter((c) => !(c.metric === current.metric && c.target === current.target));
  const cands = others.length ? others : all; // 후보가 하나뿐인 풀이면 어쩔 수 없이 같은 것
  const chosen = pick(rngFrom(hashSeed(`${profileId}:${dayKey}:${slot}:r${seq}`)), cands);
  return {
    slot,
    metric: chosen.metric,
    target: chosen.target,
    coin: Math.max(1, Math.round(baseCoin * QUEST_DEFS[chosen.metric].coinWeight)),
  };
}

// ────────────────────────────────────────────────────────────────
//  연속(스트릭) 계산
// ────────────────────────────────────────────────────────────────

/** 연속 판정에 필요한 프로필 상태(전부 KST 날짜/ISO 주 키). */
export interface StreakState {
  lastDay: string | null; // 마지막으로 '하루 완주'한 날짜 키
  streak: number; // 그때까지의 연속 일수
  freezeWeek: string | null; // 유예를 소모한 주 키
  freezeUsed: number; // 그 주에 소모한 유예 횟수
}

export interface StreakOutcome {
  streak: number; // 이번 완주 후 연속 일수
  freezeSpent: number; // 이번에 소모한 유예 횟수(0 이면 유예 미사용)
}

/** 이번 주에 남은 유예 횟수. 주가 바뀌면 자동으로 다시 찬다(별도 충전 잡이 없다). */
export function freezeLeft(s: Pick<StreakState, "freezeWeek" | "freezeUsed">, weekKey: string, freezePerWeek: number): number {
  if (freezePerWeek <= 0) return 0;
  const used = s.freezeWeek === weekKey ? s.freezeUsed : 0;
  return Math.max(0, freezePerWeek - used);
}

/**
 * 완주한 날(dayKey) 기준으로 새 연속 일수를 계산한다. 순수 함수 — 저장은 호출부(lib/dailyQuest)가 한다.
 *
 * 규칙: 마지막 완주일과의 간격에서 '빠진 날'을 세고, 남은 유예로 전부 메울 수 있으면 연속을 이어 붙인다.
 *   어제 완주(간격 1) → 그냥 +1. 그제 완주(간격 2, 하루 빠짐) → 유예 1 소모하고 +1. 유예가 모자라면 1부터 다시.
 * 유예는 '몇 개를 썼는지'로 관리하므로 questFreezePerWeek 를 2 이상으로 올리면 이틀 결석도 메워진다.
 *
 * ⭐ excusedMissedDays = 그 사이에 <b>서버가 점검/장애로 죽어 있던 날 수</b>(lib/serverUptime 이 센다).
 *   이건 유저가 빠진 게 아니라 우리가 못 열어준 날이라, 유예를 쓰지 않고 그냥 빼준다.
 *   점검 때문에 연속이 끊기면 스트릭 시스템 자체가 신뢰를 잃는다 — 점검 이틀이 유예 한 장을 먹어서도 안 된다.
 */
export function computeStreak(s: StreakState, dayKey: string, freezePerWeek: number, excusedMissedDays = 0): StreakOutcome {
  if (!s.lastDay) return { streak: 1, freezeSpent: 0 };
  const gap = dayKeyDiff(dayKey, s.lastDay);
  if (gap <= 0) return { streak: Math.max(1, s.streak), freezeSpent: 0 }; // 같은 날 재진입(정상 경로에선 도달 안 함)
  if (gap === 1) return { streak: s.streak + 1, freezeSpent: 0 };

  // 점검일은 유예보다 '먼저' 차감한다 — 유예는 유저 사정을 봐주는 장치라 서버 사정에 쓰이면 안 된다.
  const missed = Math.max(0, gap - 1 - Math.max(0, excusedMissedDays));
  if (missed === 0) return { streak: s.streak + 1, freezeSpent: 0 };

  const available = freezeLeft(s, weekKeyOfDay(dayKey), freezePerWeek);
  if (missed <= available) return { streak: s.streak + 1, freezeSpent: missed };
  return { streak: 1, freezeSpent: 0 }; // 유예로도 못 메움 → 처음부터
}

// ────────────────────────────────────────────────────────────────
//  표시 문구 (웹 · 인게임 · 봇 공용)
// ────────────────────────────────────────────────────────────────

export interface QuestLike {
  metric: string;
  target: number;
}

/** 퀘스트 한 줄 제목 — "블록 200개 놓기" 처럼 목표까지 포함한다. */
export function questTitle(q: QuestLike): string {
  // ⚠ 반드시 별칭을 태운다. DB 에 이미 배정된 행은 옛 이름(reaction)을 들고 있어서, 원본 문자열로 분기하면
  //   default 로 떨어져 카드에 "알 수 없는 퀘스트"가 뜬다(2026-09-04 실제 발생 — 단위·아이콘만 별칭을 타고 있었다).
  switch (normalizeMetric(q.metric)) {
    case "block_net":
      return `블록 ${q.target.toLocaleString()}개 놓기`;
    case "playtime":
      return `${q.target}분 접속하기`;
    case "recommend":
      return `다른 사람 건축물 ${q.target}곳 추천하기`;
    case "visit":
      return `다른 사람 월드 ${q.target}곳 다녀오기`;
    case "community":
      return `채팅·반응 등 커뮤니티 활동 ${q.target}회`;
    case "dashboard":
      return "웹 건축 대시보드 열어보기";
    default:
      return "알 수 없는 퀘스트";
  }
}

/** 부연 설명 — 어디서 어떻게 채우는지. 인게임 lore·웹 카드 부제로 쓴다. */
export function questHint(q: QuestLike): string {
  switch (normalizeMetric(q.metric)) { // questTitle 과 같은 이유로 별칭을 태운다
    case "block_net":
      return "손으로 놓은 블록만 셉니다(월드에디트·Axiom 제외). 부순 만큼은 차감돼요.";
    case "playtime":
      return "오늘 서버에 머문 시간입니다.";
    case "recommend":
      return "플롯·월드 아무거나 좋아요. /추천 또는 /탐방 목록 우클릭.";
    case "visit":
      return "/탐방 으로 남의 월드에 들어가면 됩니다. 구경만 해도 인정!";
    case "community":
      // ⚠ 사장님 지적(2026-09-04): "무슨 기준인지 모르겠다". 카테고리 이름만 대지 말고 <b>할 일을 그대로</b> 적는다.
      //   채팅의 5분 규칙도 숨기지 않는다 — 도배해도 안 오르는 이유를 모르면 그게 더 답답하다.
      return "서버공간 채팅 · 전시관/자료공간 반응 · /추천 · 갤러리 업로드 (채팅은 5분에 1번)";
    case "dashboard":
      return "craftopia.work 내 건축 대시보드를 한 번 열면 끝.";
    default:
      return "";
  }
}

export function questIcon(metric: string): string {
  const m = normalizeMetric(metric);
  return m ? QUEST_DEFS[m].icon : "❓";
}

export function questUnit(metric: string): string {
  const m = normalizeMetric(metric);
  return m ? QUEST_DEFS[m].unit : "";
}
