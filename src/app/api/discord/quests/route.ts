import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { DISCORD_API_SECRET } from "@/lib/discordApiSecret";
import { getQuestStateByDiscordId } from "@/lib/dailyQuest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/discord/quests — 봇의 /일퀘 용. discord_id → 오늘 퀘스트·진행도·연속·상자 스냅샷(JSON).
 *
 * 공통 엔진이 진행도를 갱신하고 완료 보상을 자동 수령한 뒤 상태를 돌려준다.
 * 별도 수령 요청 없이 퀘스트·일일·주간 보너스가 인게임 계좌로 지급된다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"), DISCORD_API_SECRET)) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }
    const { discord_id } = JSON.parse(rawBody) ?? {};
    if (!discord_id) return NextResponse.json({ error: "Bad Request: Missing discord_id." }, { status: 400 });

    const res = await getQuestStateByDiscordId(String(discord_id));
    if (!res) {
      return NextResponse.json(
        { error: "not_linked", message: "디스코드 계정이 연동되지 않았습니다. 웹 대시보드에서 먼저 연동해주세요." },
        { status: 404 },
      );
    }
    const s = res.state;
    if (!s.enabled) {
      return NextResponse.json(
        {
          error: s.reason ?? "disabled",
          message:
            s.reason === "not_linked"
              ? "마인크래프트 계정 연동이 필요합니다. 인게임 /웹연동 또는 auth.craftopia.work 에서 연동해주세요."
              : "지금은 일일 퀘스트가 운영되지 않습니다.",
        },
        { status: 404 },
      );
    }

    return NextResponse.json({
      success: true,
      day_key: s.dayKey,
      reset_at: s.resetAtIso,
      streak: s.streak,
      streak_best: s.streakBest,
      freeze_remaining: s.freezeRemaining,
      weekly_done: s.weeklyDoneDays.length,
      weekly_target: s.weeklyTargetDays,
      claimable_coin: s.claimableCoin,
      quests: s.quests.map((q) => ({
        icon: q.icon,
        title: q.title,
        progress: q.progress,
        target: q.target,
        unit: q.unit,
        coin: q.coin,
        completed: q.completed,
        claimed: q.claimed,
        claimable: q.claimable,
      })),
      bonuses: s.bonuses
        .filter((b) => b.claimable)
        .map((b) => ({ label: b.label, coin: b.coin })),
    });
  } catch (error: unknown) {
    console.error("Discord quests error:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
