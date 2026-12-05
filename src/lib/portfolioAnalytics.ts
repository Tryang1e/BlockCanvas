import { prisma } from "@/lib/prisma";
import { kstDayKey, shiftDayKey, dayKeyStart } from "@/lib/questCatalog";

/**
 * 포트폴리오 방문 통계 — 기록(원장 1행)과 집계(대시보드 질의)를 한곳에 모은 코어.
 *
 * 설계 원칙 3가지:
 *  1. <b>추정하지 않는다.</b> 예전 "주간 조회수 추이"는 누적 조회수를 요일별로 임의 분배한 그래프였다.
 *     숫자는 있는데 뜻이 없어 아무도 읽을 수 없었다. 여기서는 기록된 것만 그린다 — 기록이 없는 날은 0 이다.
 *  2. <b>개인을 식별하지 않는다.</b> IP·UA·세션을 저장하지 않는다(모델 주석 참조). 그래서 '순 방문자'는
 *     제공하지 않는다 — 셀 수 없는 것을 세는 척하는 게 1번을 어기는 가장 흔한 방식이다.
 *  3. <b>과거를 바꾸지 않는다.</b> 작품을 지워도 그날의 합계는 그대로다.
 */

// ────────────────────────────────────────────────────────────────
//  유입 경로 버킷
// ────────────────────────────────────────────────────────────────

export type ViewSource = "direct" | "internal" | "discord" | "search" | "social" | "external";

export const SOURCE_LABELS: Record<ViewSource, string> = {
  direct: "직접 유입",
  internal: "사이트 내부",
  discord: "디스코드",
  search: "검색",
  social: "SNS·커뮤니티",
  external: "외부 링크",
};

export const SOURCE_HINTS: Record<ViewSource, string> = {
  direct: "주소 직접 입력·북마크·앱에서 바로 열기",
  internal: "탐방·갤러리 등 BlockCanvas 안에서 넘어옴",
  discord: "디스코드에 올린 링크를 타고 들어옴",
  search: "구글·네이버 등 검색 결과",
  social: "유튜브·X·인스타·카페 등",
  external: "그 밖의 외부 사이트",
};

// 호스트 판정표. 위에서부터 먼저 맞는 것이 이긴다 — cafe.naver.com 을 '검색'으로 접지 않으려면
// SNS·커뮤니티를 검색엔진보다 <b>먼저</b> 봐야 한다(naver.com 규칙이 통째로 삼킨다).
const SOCIAL_HOSTS = [
  "youtube.com", "youtu.be", "twitter.com", "x.com", "instagram.com", "facebook.com",
  "tiktok.com", "reddit.com", "threads.net", "pinterest.com", "t.me", "telegram.me",
  "band.us", "cafe.naver.com", "blog.naver.com", "post.naver.com", "tistory.com",
  "velog.io", "brunch.co.kr", "linkedin.com", "twitch.tv", "chzzk.naver.com",
];
const DISCORD_HOSTS = ["discord.com", "discordapp.com", "discord.gg"];
const SEARCH_HOSTS = [
  "google.com", "google.co.kr", "naver.com", "bing.com", "daum.net",
  "duckduckgo.com", "yandex.com", "baidu.com", "yahoo.com", "zum.com", "nate.com",
];

/** 우리 사이트인가. 서브도메인 포트폴리오({핸들}.craftopia.work)도 전부 '내부'다. */
function isInternalHost(host: string): boolean {
  if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")) return true;
  const base = (process.env.NEXT_PUBLIC_BASE_DOMAIN || "craftopia.work").toLowerCase();
  return host === base || host.endsWith("." + base);
}

function matches(host: string, list: string[]): boolean {
  return list.some((h) => host === h || host.endsWith("." + h));
}

/**
 * referrer 원문 → 버킷. 원문은 <b>저장하지 않는다</b>(최소수집 + 쿼리스트링에 검색어가 섞여 들어온다).
 *
 * ⚠ 이 값은 클라이언트가 보낸 document.referrer 다. 서버 액션 안에서 Referer 헤더를 읽으면 안 된다 —
 *   액션 POST 의 Referer 는 '그 액션을 호출한 우리 페이지'라서 모든 유입이 internal 로 찍힌다.
 *   신뢰할 수 없는 입력이므로 파싱 실패·초장문은 조용히 direct 로 접는다.
 */
export function bucketReferrer(referrer: string | null | undefined): ViewSource {
  const raw = (referrer || "").trim();
  if (!raw || raw.length > 2048) return "direct";
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "direct";
  }
  if (!host) return "direct";
  if (isInternalHost(host)) return "internal";
  if (matches(host, DISCORD_HOSTS)) return "discord";
  if (matches(host, SOCIAL_HOSTS)) return "social";
  if (matches(host, SEARCH_HOSTS)) return "search";
  return "external";
}

// ────────────────────────────────────────────────────────────────
//  기록
// ────────────────────────────────────────────────────────────────

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 그 순간의 KST 시(0~23). day_key 와 짝이라 둘을 합치면 KST 벽시계 시각이 복원된다. */
export function kstHour(nowMs = Date.now()): number {
  return new Date(nowMs + KST_OFFSET_MS).getUTCHours();
}

export async function recordPortfolioView(input: {
  creatorName: string;
  kind: "home" | "project";
  projectId?: string | null;
  referrer?: string | null;
}): Promise<void> {
  const now = Date.now();
  await prisma.portfolioView.create({
    data: {
      creator_name: input.creatorName.toLowerCase(),
      project_id: input.projectId || null,
      kind: input.kind,
      source: bucketReferrer(input.referrer),
      day_key: kstDayKey(now),
      kst_hour: kstHour(now),
    },
  });
}

// ────────────────────────────────────────────────────────────────
//  집계
// ────────────────────────────────────────────────────────────────

export const RANGE_OPTIONS = [7, 28, 90] as const;
export type RangeDays = (typeof RANGE_OPTIONS)[number];

/** ?range= 를 안전한 값으로 접는다. 임의 문자열·음수는 기본 28일. */
export function normalizeRange(value: unknown): RangeDays {
  const n = typeof value === "string" ? parseInt(value, 10) : typeof value === "number" ? value : NaN;
  return (RANGE_OPTIONS as readonly number[]).includes(n) ? (n as RangeDays) : 28;
}

export interface TrendPoint {
  day: string; // "YYYY-MM-DD"
  views: number;
  home: number;
  project: number;
  prev: number; // 직전 동일 기간의 같은 순번 날짜(비교용 고스트 라인)
}

export interface TopWork {
  id: string;
  title: string;
  views: number;
  prevViews: number;
  share: number; // 기간 내 작품 조회 중 점유율(0~1)
  isPublished: boolean;
  missing: boolean; // 삭제된 작품(원장엔 남고 목록에선 이름을 못 찾는 경우)
}

export interface PortfolioAnalytics {
  range: RangeDays;
  startDay: string;
  endDay: string;
  /** 집계를 처음 기록한 날. null 이면 아직 단 1건도 없다(배포 직후). */
  firstDay: string | null;
  trend: TrendPoint[];
  totals: {
    views: number;
    home: number;
    project: number;
    prevViews: number;
    /** 직전 동일 기간 대비 증감률(0.12 = +12%). 이전 기간이 0 이면 null — ∞ 를 숫자로 쓰지 않는다. */
    delta: number | null;
    dailyAvg: number;
    best: { day: string; views: number } | null;
  };
  realtime: {
    /** 지금 시각까지 48칸(오래된 것 → 최신). */
    hours: { label: string; hour: number; views: number; isNow: boolean }[];
    last48h: number;
    last24h: number;
    prev24h: number;
    top: { id: string; title: string; views: number }[];
  };
  sources: { key: ViewSource; label: string; hint: string; views: number; share: number }[];
  /** [요일 0=월 … 6=일][3시간 구간 0=00~03 … 7=21~24] */
  heatmap: number[][];
  heatmapPeak: number;
  topWorks: TopWork[];
  lifetime: { views: number; works: number; published: number };
}

const emptyHeatmap = () => Array.from({ length: 7 }, () => Array.from({ length: 8 }, () => 0));

/** day_key("YYYY-MM-DD") → 요일 인덱스(0=월 … 6=일). */
function dowIndex(dayKey: string): number {
  // dayKeyStart 는 그 날 KST 00:00 의 절대시각(UTC 로는 전날 15:00)이라, 그대로 getUTCDay 하면 하루 밀린다.
  const kstWall = new Date(dayKeyStart(dayKey).getTime() + KST_OFFSET_MS);
  return (kstWall.getUTCDay() + 6) % 7; // 일=0 인 JS 요일을 월=0 으로 회전
}

/** [SIZE:2x1] 같은 레이아웃 지시어를 뗀 표시용 제목. */
export function cleanProjectTitle(t: string | null | undefined): string {
  return (t || "").replace(/\[\s*SIZE\s*:\s*[1-3]\s*(?:[xX]\s*[1-3])?\s*\]/gi, "").trim() || "제목 없음";
}

function pct(now: number, before: number): number | null {
  if (before <= 0) return null;
  return (now - before) / before;
}

export async function getPortfolioAnalytics(
  creatorName: string,
  profileId: string,
  range: RangeDays,
): Promise<PortfolioAnalytics> {
  const handle = creatorName.toLowerCase();
  const nowMs = Date.now();
  const endDay = kstDayKey(nowMs);
  const startDay = shiftDayKey(endDay, -(range - 1));
  const prevStartDay = shiftDayKey(startDay, -range); // 직전 동일 길이 구간
  const prevEndDay = shiftDayKey(startDay, -1);

  const dayList: string[] = [];
  for (let i = range - 1; i >= 0; i--) dayList.push(shiftDayKey(endDay, -i));

  const since48h = new Date(nowMs - 48 * 60 * 60 * 1000);

  const [byDay, bySource, topNow, topPrev, byHour, first, projects, live] =
    await Promise.all([
      // 일자별 추이 — 현재+직전 구간을 한 번에 긁어 JS 에서 가른다(질의 1회로 두 구간 모두 해결).
      prisma.portfolioView.groupBy({
        by: ["day_key", "kind"],
        where: { creator_name: handle, day_key: { gte: prevStartDay, lte: endDay } },
        _count: { _all: true },
      }),
      prisma.portfolioView.groupBy({
        by: ["source"],
        where: { creator_name: handle, day_key: { gte: startDay, lte: endDay } },
        _count: { _all: true },
      }),
      prisma.portfolioView.groupBy({
        by: ["project_id"],
        where: { creator_name: handle, kind: "project", day_key: { gte: startDay, lte: endDay } },
        _count: { _all: true },
      }),
      prisma.portfolioView.groupBy({
        by: ["project_id"],
        where: { creator_name: handle, kind: "project", day_key: { gte: prevStartDay, lte: prevEndDay } },
        _count: { _all: true },
      }),
      // 시간대 — (날짜 × 시)로 접어서 받는다. 최대 range×24 행이라 원본 행 전송보다 훨씬 가볍다.
      // 시작일보다 2일 앞에서부터 받는 이유: 실시간 48시간 창이 기간 시작 이전으로 삐져나갈 수 있다(7일 창도 마찬가지).
      prisma.portfolioView.groupBy({
        by: ["day_key", "kst_hour"],
        where: { creator_name: handle, day_key: { gte: shiftDayKey(startDay, -2), lte: endDay } },
        _count: { _all: true },
      }),
      prisma.portfolioView.findFirst({
        where: { creator_name: handle },
        orderBy: { day_key: "asc" },
        select: { day_key: true },
      }),
      prisma.project.findMany({
        where: { creator_id: profileId },
        select: { id: true, title: true, is_published: true, view_count: true },
      }),
      // 실시간(48시간) 인기 작품 — 이것만 달력일이 아니라 created_at 기준이라 별도 질의.
      prisma.portfolioView.groupBy({
        by: ["project_id"],
        where: { creator_name: handle, kind: "project", created_at: { gte: since48h } },
        _count: { _all: true },
      }),
    ]);

  // ── 일자별 ──
  const dayHome = new Map<string, number>();
  const dayProject = new Map<string, number>();
  for (const row of byDay) {
    const target = row.kind === "home" ? dayHome : dayProject;
    target.set(row.day_key, (target.get(row.day_key) || 0) + row._count._all);
  }
  const dayTotal = (d: string) => (dayHome.get(d) || 0) + (dayProject.get(d) || 0);

  const trend: TrendPoint[] = dayList.map((day) => ({
    day,
    views: dayTotal(day),
    home: dayHome.get(day) || 0,
    project: dayProject.get(day) || 0,
    prev: dayTotal(shiftDayKey(day, -range)),
  }));

  const totalViews = trend.reduce((s, p) => s + p.views, 0);
  const totalHome = trend.reduce((s, p) => s + p.home, 0);
  const totalProject = trend.reduce((s, p) => s + p.project, 0);
  const prevViews = trend.reduce((s, p) => s + p.prev, 0);
  const best = trend.reduce<{ day: string; views: number } | null>(
    (acc, p) => (p.views > 0 && (!acc || p.views > acc.views) ? { day: p.day, views: p.views } : acc),
    null,
  );

  // ── 시간대(히트맵 + 실시간) ──
  const heatmap = emptyHeatmap();
  let heatmapPeak = 0;
  const hourCell = new Map<string, number>(); // "day|hour" → 조회수
  for (const row of byHour) {
    hourCell.set(row.day_key + "|" + row.kst_hour, row._count._all);
    if (row.day_key < startDay) continue; // 앞 2일은 48시간 창을 채우려고 더 받은 것 — 히트맵엔 넣지 않는다
    const d = dowIndex(row.day_key);
    const band = Math.min(7, Math.floor(row.kst_hour / 3));
    heatmap[d][band] += row._count._all;
    if (heatmap[d][band] > heatmapPeak) heatmapPeak = heatmap[d][band];
  }

  const hours: PortfolioAnalytics["realtime"]["hours"] = [];
  let last48h = 0;
  let last24h = 0;
  let prev24h = 0;
  for (let back = 47; back >= 0; back--) {
    const t = nowMs - back * 60 * 60 * 1000;
    const hour = kstHour(t);
    const views = hourCell.get(kstDayKey(t) + "|" + hour) || 0;
    hours.push({ label: String(hour).padStart(2, "0") + "시", hour, views, isNow: back === 0 });
    last48h += views;
    if (back < 24) last24h += views;
    else prev24h += views;
  }

  // ── 작품별 ──
  const metaOf = new Map(projects.map((p) => [p.id, p]));
  const prevByProject = new Map(topPrev.map((r) => [r.project_id || "", r._count._all]));
  const projectViewsInRange = topNow.reduce((s, r) => s + r._count._all, 0);
  const topWorks: TopWork[] = topNow
    .filter((r) => !!r.project_id)
    .map((r) => {
      const meta = metaOf.get(r.project_id as string);
      return {
        id: r.project_id as string,
        title: meta ? cleanProjectTitle(meta.title) : "삭제된 작품",
        views: r._count._all,
        prevViews: prevByProject.get(r.project_id as string) || 0,
        share: projectViewsInRange ? r._count._all / projectViewsInRange : 0,
        isPublished: meta?.is_published ?? false,
        missing: !meta,
      };
    })
    .sort((a, b) => b.views - a.views)
    .slice(0, 8);

  const liveTop = live
    .filter((r) => !!r.project_id)
    .sort((a, b) => b._count._all - a._count._all)
    .slice(0, 3)
    .map((r) => {
      const meta = metaOf.get(r.project_id as string);
      return {
        id: r.project_id as string,
        title: meta ? cleanProjectTitle(meta.title) : "삭제된 작품",
        views: r._count._all,
      };
    });

  // ── 유입 경로 ──
  const sourceTotal = bySource.reduce((s, r) => s + r._count._all, 0);
  const sources = (Object.keys(SOURCE_LABELS) as ViewSource[])
    .map((key) => {
      const views = bySource.find((r) => r.source === key)?._count._all || 0;
      return {
        key,
        label: SOURCE_LABELS[key],
        hint: SOURCE_HINTS[key],
        views,
        share: sourceTotal ? views / sourceTotal : 0,
      };
    })
    .filter((s) => s.views > 0)
    .sort((a, b) => b.views - a.views);

  return {
    range,
    startDay,
    endDay,
    firstDay: first?.day_key || null,
    trend,
    totals: {
      views: totalViews,
      home: totalHome,
      project: totalProject,
      prevViews,
      delta: pct(totalViews, prevViews),
      dailyAvg: Math.round(totalViews / range),
      best,
    },
    realtime: { hours, last48h, last24h, prev24h, top: liveTop },
    sources,
    heatmap,
    heatmapPeak,
    topWorks,
    lifetime: {
      views: projects.reduce((s, p) => s + p.view_count, 0),
      works: projects.length,
      published: projects.filter((p) => p.is_published).length,
    },
  };
}
