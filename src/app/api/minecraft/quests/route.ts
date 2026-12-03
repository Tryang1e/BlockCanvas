import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { prisma } from "@/lib/prisma";
import { recordBlockReward, recordPlaytimeReward } from "@/lib/activityReward";
import { claimQuestRewards, getQuestStateByUuid, type QuestState } from "@/lib/dailyQuest";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/quests — 인게임 /일퀘 GUI 의 조회·수령 창구(HMAC).
 * body: { uuid, action?: "state" | "claim", quest_id?, bonus_id?, block_net_delta?, playtime_minutes? }
 *  - state(기본): 진행도 재계산·완료 보상 자동 수령 후 오늘 퀘스트·연속·상자 스냅샷.
 *  - claim: 보류된 보상 수령 재시도. quest_id/bonus_id 를 주면 그 항목만, 없으면 전부.
 *
 * <b>미보고 활동 동봉</b>(2026-09-11): 플러그인은 GUI 를 열면서 아직 안 보낸 블록 델타·접속(분)을 같이 보낸다.
 * 여기서 활동 보고와 <b>같은 함수</b>(recordBlockReward·recordPlaytimeReward)로 먼저 정산한 뒤 상태를 만들기 때문에,
 * 방금 놓은 블록이 GUI 에 바로 보이면서도 왕복은 한 번이다(활동 보고 → 상태 조회 2왕복을 피한다).
 * ⚠ 델타는 플러그인이 drain(꺼내고 0으로) 해서 보낸 것이므로 여기서 반드시 정산해야 한다 — 그냥 표시용 신호로만
 *   쓰면 그 몫의 블록 코인이 영영 사라진다.
 *
 * 규칙(배정·진행도·연속·수령)은 전부 lib/dailyQuest 한 곳에 있고 웹 대시보드·디스코드 봇도 같은 함수를 쓴다.
 * 인게임 GUI 는 여기서 받은 JSON 을 그리기만 한다(플러그인에 규칙을 복제하지 않는다).
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }
    const body = JSON.parse(rawBody) ?? {};
    const uuid = typeof body.uuid === "string" ? body.uuid : null;
    if (!uuid) return NextResponse.json({ error: "Bad Request: missing uuid." }, { status: 400 });

    const action = body.action === "claim" ? "claim" : "state";

    // 아직 웹으로 안 넘어온 인게임 활동(플러그인이 GUI 를 열며 동봉) — 정기 보고와 같은 경로로 정산한다.
    // 워터마크 기반이라 정기 보고와 겹쳐도 이중지급이 되지 않는다(activityReward 참고).
    const blockDelta = typeof body.block_net_delta === "number" ? body.block_net_delta : null;
    const playtime = typeof body.playtime_minutes === "number" ? body.playtime_minutes : null;
    if (blockDelta !== null || playtime !== null) {
      try {
        if (blockDelta !== null) await recordBlockReward(uuid, blockDelta);
        if (playtime !== null) await recordPlaytimeReward(uuid, playtime);
      } catch (e) {
        // 정산이 실패해도 GUI 는 열어준다(진행도만 그만큼 뒤처진다 — 다음 정기 보고가 따라잡는다).
        console.error("Quest inline activity error:", e instanceof Error ? e.message : String(e));
      }
    }
    // baseline 되물림용 신호 — 누적값은 위 정산이 Profile 에 이미 반영했으므로 델타만 넘긴다.
    const signals = {
      blockNetDelta: blockDelta ?? undefined,
      playtimeMinutes: playtime ?? undefined,
    };

    if (action === "claim") {
      const profile = await prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } }, select: { id: true } });
      if (!profile) return NextResponse.json({ success: false, error: "웹 계정 연동이 필요합니다." }, { status: 404 });
      const only =
        typeof body.quest_id === "string"
          ? { questId: body.quest_id }
          : typeof body.bonus_id === "string"
            ? { bonusId: body.bonus_id }
            : undefined;
      const result = await claimQuestRewards(profile.id, only);
      // 수령 직후 상태를 함께 돌려줘 GUI 가 한 번의 왕복으로 다시 그릴 수 있게 한다.
      const after = await getQuestStateByUuid(uuid, signals);
      return NextResponse.json({ success: result.success, message: result.message, awarded: result.awarded, count: result.count, ...serialize(after?.state) });
    }

    const res = await getQuestStateByUuid(uuid, signals);
    if (!res) return NextResponse.json({ success: false, error: "웹 계정 연동이 필요합니다." }, { status: 404 });

    return NextResponse.json({ success: true, ...serialize(res.state) });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Quest API error:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

/** 인게임 GUI 가 쓰기 좋은 형태로 납작하게 — 블록 id 는 Bukkit Material 이름으로 바꿔 보낸다. */
function serialize(state: QuestState | undefined) {
  if (!state) return { enabled: false };
  return {
    enabled: state.enabled,
    reason: state.reason ?? null,
    day_key: state.dayKey,
    streak: state.streak,
    streak_best: state.streakBest,
    freeze_remaining: state.freezeRemaining,
    weekly_done: state.weeklyDoneDays.length,
    weekly_target: state.weeklyTargetDays,
    claimable_coin: state.claimableCoin,
    boost_percent: state.boostPercent,
    quests: state.quests.map((q) => ({
      id: q.id,
      slot: q.slot,
      metric: q.metric,
      material: null, // 2026-09-04 폐기 — 구 jar 가 이 키를 읽으므로 필드만 남긴다(null = 기본 아이콘)
      title: q.title,
      hint: q.hint,
      progress: q.progress,
      target: q.target,
      coin: q.coin,
      completed: q.completed,
      claimed: q.claimed,
      claimable: q.claimable,
    })),
    bonuses: state.bonuses.map((b) => ({
      id: b.id,
      kind: b.kind,
      label: b.label,
      coin: b.coin,
      streak: b.streak,
      claimed: b.claimed,
      claimable: b.claimable,
    })),
  };
}
