import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { recordBlockReward, recordPlaytimeReward } from "@/lib/activityReward";
import { reportQuestActivity } from "@/lib/dailyQuest";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/activity — 플러그인이 온라인 플레이어의 인게임 활동을 주기적으로 보고.
 * body: { uuid, block_net_delta?, playtime_minutes? }  (HMAC=MINECRAFT_API_SECRET, 서명=verifyInboundSignature)
 *  - block_net_delta: 지난 보고 이후 순설치(설치−파괴) 블록 델타 → 블록 마일스톤 지급.
 *  - playtime_minutes: 현재 누적 접속(분, 바닐라 통계) → 접속 마일스톤 지급.
 *  ⚠ 구 jar 는 block_material_delta 도 함께 보낸다 — 무시한다('오늘의 블록' 2026-09-04 폐기).
 * 실제 지급/설정/원장/미지급정산은 recordBlockReward·recordPlaytimeReward(= deliverCoins) 에서.
 *
 * 응답으로 일일 퀘스트에 필요한 두 가지를 돌려준다 — <b>새 엔드포인트도 새 스케줄러도 만들지 않기 위해</b>
 * 이미 5분마다 도는 이 왕복에 얹었다.
 *  - quest_materials: 플러그인이 세야 할 블록 목록. 지금은 항상 빈 배열이다(= 재료 집계 정지).
 *  - quest_events: 이번 보고로 방금 완료된 퀘스트/확정된 상자 → 플러그인이 인게임 토스트를 띄운다.
 *
 * <b>quick</b>(2026-09-11 실시간화): 플러그인이 블록 설치 직후 디바운스로 밀어 넣는 보고. 정기 보고와
 * 배관은 같고 원장 지표 재계산만 건너뛴다(QuestSignals.skipLedgerMetrics) — 그쪽은 블록으로 변하지 않는데
 * count 쿼리만 늘기 때문. 금액이 부풀 걱정은 없다: 블록 보상은 워터마크 조건부 갱신, 진행도는 누적값−baseline
 * 재계산, 완주는 completed_at=null 가드, 상자는 QuestBonus @@unique 라 보고 빈도와 지급액이 무관하다.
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

    const blockDelta = typeof body.block_net_delta === "number" ? body.block_net_delta : null;
    const playtime = typeof body.playtime_minutes === "number" ? body.playtime_minutes : null;
    const quick = body.quick === true;

    if (blockDelta !== null) {
      await recordBlockReward(uuid, blockDelta);
    }
    if (playtime !== null) {
      await recordPlaytimeReward(uuid, playtime);
    }

    // 일일 퀘스트 — 진행도 재계산 + 상자/연속 정산 + 완료 보상 자동 수령. 실패해도 활동 보고 자체는 성공으로 응답한다
    // (일퀘가 죽는다고 기존 코인 보상 배관까지 멈출 이유가 없다).
    let questEvents: unknown[] = [];
    try {
      // 경량 경로 — 진행도 갱신·자동 수령 후 이벤트만 받는다(화면용 상자·주간 집계 조회를 타지 않는다).
      questEvents = await reportQuestActivity(uuid, {
        blockNetDelta: blockDelta ?? undefined,
        playtimeMinutes: playtime ?? undefined,
        skipLedgerMetrics: quick,
      });

    } catch (e) {
      console.error("Quest progress error:", e instanceof Error ? e.message : String(e));
    }

    return NextResponse.json({
      success: true,
      // ⚠ 2026-09-04 '오늘의 블록' 폐기 — 그래도 빈 배열은 계속 내려보낸다. 구 jar 는 이 목록에 든 블록만 세므로
      //   빈 배열 = 재료 집계 정지다(플러그인을 안 고쳐도 조용히 꺼진다). 양쪽 jar 가 새것으로 바뀌면 이 줄도 지울 것.
      quest_materials: [],
      quest_events: questEvents,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Activity reward error:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
