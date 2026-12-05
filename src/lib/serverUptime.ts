import { prisma } from "@/lib/prisma";
import { kstDayKey, dayKeyDiff, shiftDayKey } from "@/lib/questCatalog";

/**
 * 서버 가동 기록 — "그날 유저가 접속해서 퀘스트를 깰 수 있었는가"를 판정한다.
 *
 * 일일 퀘스트의 연속(streak)은 <b>우리가 서버를 내린 날</b>까지 '빠진 날'로 세면 안 된다. 점검 한 번에
 * 30일 연속이 날아가면 그 유저는 돌아오지 않는다 — 스트릭 시스템의 존재 이유가 무너진다.
 *
 * 근거는 이미 60초마다 오는 프레즌스 하트비트다(새 스케줄러 없음). 판정 우선순위:
 *   ① 관리자가 excused 를 찍었으면 그 값이 최우선(예정 점검을 미리 표시하거나, 오판을 되돌릴 때)
 *   ② 행이 있으면 heartbeats < 기준(기본 720분=12시간) → 면제
 *   ③ 행이 아예 없는데 그 앞뒤로 기록이 있으면 → 웹까지 죽어 있던 날이므로 면제
 *   ④ 기록이 시작되기 전(기능 배포 이전) 날짜는 면제하지 않는다 — 과거를 소급해서 연속을 만들어주지 않기 위해
 */

/** 하루 종일 정상 가동 시 기대되는 하트비트 수(60초 주기 → 분). 표시·비율 계산용. */
export const HEARTBEATS_PER_DAY = 1440;

/** 연속 판정에서 거슬러 올라가는 최대 일수. 이보다 오래 비웠으면 점검 여부를 따지지 않고 연속을 리셋한다. */
export const MAX_EXCUSE_LOOKBACK_DAYS = 30;

/**
 * 하트비트 1회 기록(그날 카운터 +1). 프레즌스 라우트에서 best-effort 로 부른다.
 * 실패해도 무시한다 — 이 기록이 없으면 그 날이 '면제'로 기울 뿐, 유저에게 불리해지지 않는다.
 */
export async function recordHeartbeat(nowMs = Date.now()): Promise<void> {
  const day_key = kstDayKey(nowMs);
  await prisma.serverUptimeDay
    .upsert({ where: { day_key }, create: { day_key, heartbeats: 1 }, update: { heartbeats: { increment: 1 } } })
    .catch(() => {});
}

/** 기록이 시작된 첫 날(없으면 null). 그 이전 날짜는 "몰라서 면제"가 되지 않도록 하는 하한선. */
async function earliestRecordedDay(): Promise<string | null> {
  const row = await prisma.serverUptimeDay.findFirst({ orderBy: { day_key: "asc" }, select: { day_key: true } });
  return row?.day_key ?? null;
}

/**
 * 주어진 날짜들 중 '면제일'(점검·장애로 플레이 불가)을 가려낸다.
 * uptimeMinutes 는 자동 판정 기준(0 이면 자동 판정 없이 관리자 지정만 인정).
 */
export async function findExcusedDays(dayKeys: string[], uptimeMinutes: number, nowMs = Date.now()): Promise<Set<string>> {
  const out = new Set<string>();
  if (dayKeys.length === 0) return out;

  const rows = await prisma.serverUptimeDay.findMany({
    where: { day_key: { in: dayKeys } },
    select: { day_key: true, heartbeats: true, excused: true },
  });
  const byDay = new Map(rows.map((r) => [r.day_key, r]));

  // ⚠ 하루는 <b>끝나봐야</b> 판정할 수 있다. 오늘은 아직 하트비트를 쌓는 중이라(아침 9시면 540분뿐)
  //   자동 판정에 넣으면 오전 내내 '점검일'로 잡혔다가 저녁에 풀린다 — 주간 목표가 하루 종일 출렁인다.
  //   그래서 오늘·미래 날짜는 <b>관리자가 명시적으로 찍은 것만</b> 인정한다(예정 점검 등록은 그대로 동작).
  const today = kstDayKey(nowMs);

  // 기록이 하나도 없는 날이 섞여 있을 때만 하한선을 조회한다(대개는 필요 없다).
  let floor: string | null | undefined;
  for (const d of dayKeys) {
    const row = byDay.get(d);
    if (row?.excused != null) {
      if (row.excused) out.add(d); // 관리자 지정이 자동 판정을 이긴다(양방향 · 오늘/미래에도 유효)
      continue;
    }
    if (d >= today) continue; // 아직 안 끝난 날은 자동 판정하지 않는다
    if (uptimeMinutes <= 0) continue; // 자동 판정 끔 — 관리자 지정만 인정
    if (row) {
      if (row.heartbeats < uptimeMinutes) out.add(d);
      continue;
    }
    // 행이 없다 = 그날 하트비트가 0. 기록이 이미 시작된 뒤라면 '웹까지 죽어 있던 날'이므로 면제한다.
    if (floor === undefined) floor = await earliestRecordedDay();
    if (floor && d >= floor) out.add(d);
  }
  return out;
}

/**
 * 연속 판정용 — lastDay 다음날부터 dayKey 전날까지(=빠진 날들) 중 면제일 수.
 * lastDay 가 없거나 간격이 너무 크면(=오래 비움) 0 을 돌려줘 정상적으로 연속이 끊기게 한다.
 */
export async function countExcusedMissedDays(lastDay: string | null, dayKey: string, uptimeMinutes: number): Promise<number> {
  if (!lastDay) return 0;
  const gap = dayKeyDiff(dayKey, lastDay);
  if (gap <= 1) return 0; // 빠진 날이 없다
  if (gap - 1 > MAX_EXCUSE_LOOKBACK_DAYS) return 0; // 너무 오래 비움 — 점검을 따질 구간이 아니다
  const missed: string[] = [];
  for (let i = 1; i < gap; i++) missed.push(shiftDayKey(lastDay, i));
  return (await findExcusedDays(missed, uptimeMinutes)).size;
}

/** 어드민 표시용 한 줄. */
export interface UptimeDayView {
  dayKey: string;
  heartbeats: number;
  uptimePercent: number; // 0~100 (하트비트/1440)
  excused: boolean; // 최종 판정(관리자 지정 포함)
  manual: boolean | null; // 관리자가 직접 지정한 값(null = 자동 판정)
  note: string | null;
}

/** 최근 N일 가동 기록(오늘 포함, 최신순). 어드민 '점검일' 패널용. */
export async function recentUptimeDays(days: number, uptimeMinutes: number): Promise<UptimeDayView[]> {
  const n = Math.min(60, Math.max(1, Math.floor(days) || 14));
  const today = kstDayKey();
  const keys = Array.from({ length: n }, (_, i) => shiftDayKey(today, -i));
  const rows = await prisma.serverUptimeDay.findMany({
    where: { day_key: { in: keys } },
    select: { day_key: true, heartbeats: true, excused: true, note: true },
  });
  const byDay = new Map(rows.map((r) => [r.day_key, r]));
  const excused = await findExcusedDays(keys, uptimeMinutes);
  return keys.map((dayKey) => {
    const r = byDay.get(dayKey);
    const hb = r?.heartbeats ?? 0;
    return {
      dayKey,
      heartbeats: hb,
      uptimePercent: Math.min(100, Math.round((hb / HEARTBEATS_PER_DAY) * 100)),
      excused: excused.has(dayKey),
      manual: r?.excused ?? null,
      note: r?.note ?? null,
    };
  });
}

/**
 * 관리자가 특정 날짜를 점검일로 지정/해제한다. excused=null 이면 자동 판정으로 되돌린다.
 * 아직 하트비트 기록이 없는 <b>미래 날짜</b>도 미리 찍어둘 수 있다(예정된 점검).
 */
export async function setDayExcused(dayKey: string, excused: boolean | null, note?: string | null): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) throw new Error("날짜 형식이 올바르지 않습니다(YYYY-MM-DD).");
  await prisma.serverUptimeDay.upsert({
    where: { day_key: dayKey },
    create: { day_key: dayKey, heartbeats: 0, excused, note: note ?? null },
    update: { excused, note: note ?? null },
  });
}
