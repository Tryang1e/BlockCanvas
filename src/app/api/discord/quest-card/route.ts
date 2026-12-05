import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature } from "@/lib/minecraft";
import { DISCORD_API_SECRET } from "@/lib/discordApiSecret";
import { getQuestStateByDiscordId, claimQuestRewards, rerollQuest, type QuestState } from "@/lib/dailyQuest";
import { inGameName } from "@/lib/minecraftNick";
import { renderQuestCardPng, type QuestCardData } from "@/lib/discordQuestCard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/discord/quest-card — 봇의 `/일퀘` 용 카드(PNG).
 * body: { discord_id, claim?: true, reroll?: <slot> }
 *   - claim=true 면 <b>먼저 수령</b>하고 갱신된 상태로 카드를 렌더한다(버튼 클릭 경로).
 *   - reroll=슬롯번호 면 <b>먼저 다시 뽑고</b> 갱신된 카드를 렌더한다(코인 차감·한도는 lib/dailyQuest 가 판정).
 *
 * 봇은 이미지와 함께 "받을 게 남았는지"를 알아야 버튼을 붙일 수 있는데, 본문은 PNG 라 실을 자리가 없다
 * → <b>응답 헤더</b>로 얹는다(왕복 1회로 끝난다).
 *   X-Quest-Claimable : 지금 받을 수 있는 코인(0 이면 버튼 숨김)
 *   X-Quest-Done      : "2/3" 오늘 완료 수
 *   X-Quest-Claimed   : claim/reroll 요청의 결과 메시지(URL 인코딩)
 *   X-Quest-Reroll    : "가격,남은횟수,다시뽑을수있는슬롯들" 예) "50,2,0|2" — 가격 0 이면 기능 꺼짐
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"), DISCORD_API_SECRET)) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }
    const { discord_id, claim, reroll } = JSON.parse(rawBody) ?? {};
    if (!discord_id) return NextResponse.json({ error: "Bad Request: Missing discord_id." }, { status: 400 });

    const profile = await prisma.profile.findFirst({
      where: { discord_id: String(discord_id) },
      select: { id: true, minecraft_nick: true, minecraft_username: true },
    });
    if (!profile) {
      return NextResponse.json(
        { error: "not_linked", message: "디스코드 계정이 연동되지 않았습니다. 웹 대시보드에서 먼저 연동해주세요." },
        { status: 404 },
      );
    }

    // 버튼 클릭 경로 — 수령을 먼저 끝내고 그 결과 상태로 카드를 그린다(이중 수령은 lib/dailyQuest 가 막는다).
    let claimMsg = "";
    if (claim === true) {
      const r = await claimQuestRewards(profile.id);
      claimMsg = r.message;
    }
    // 다시 뽑기 — ⚠ 대상은 언제나 서명된 discord_id 의 본인이다. 버튼의 custom_id 는 '어느 칸'만 전달한다.
    if (typeof reroll === "number" && Number.isInteger(reroll) && reroll >= 0 && reroll <= 2) {
      const r = await rerollQuest(profile.id, reroll);
      claimMsg = r.message;
    }

    const res = await getQuestStateByDiscordId(String(discord_id));
    const s = res?.state;
    if (!s?.enabled) {
      return NextResponse.json(
        {
          error: s?.reason ?? "disabled",
          message:
            s?.reason === "not_linked"
              ? "마인크래프트 계정 연동이 필요합니다. 인게임 /웹연동 또는 auth.craftopia.work 에서 연동해주세요."
              : "지금은 일일 퀘스트가 운영되지 않습니다.",
        },
        { status: 404 },
      );
    }

    const png = await renderQuestCardPng(toCardData(s, inGameName(profile)));
    const done = s.quests.filter((q) => q.completed).length;
    return new NextResponse(new Uint8Array(png), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Content-Disposition": 'inline; filename="quest-card.png"',
        "Cache-Control": "no-store",
        "X-Quest-Claimable": String(s.claimableCoin),
        "X-Quest-Done": `${done}/${s.quests.length}`,
        "X-Quest-Claimed": encodeURIComponent(claimMsg),
        // 아직 못 깬 칸만 다시 뽑을 수 있다(서버가 다시 판정하지만, 버튼을 헛되이 보여주지 않는다).
        "X-Quest-Reroll": [
          s.rerollCoin,
          s.rerollLeft,
          s.quests.filter((q) => !q.completed && !q.claimed).map((q) => q.slot).join("|"),
        ].join(","),
      },
    });
  } catch (error: unknown) {
    console.error("Error in discord quest-card:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

/** 자정까지 남은 시간을 사람 말로. 카드에 "언제 바뀌는지"가 없으면 오늘 안에 해야 한다는 압박이 안 생긴다. */
function resetHint(resetAtIso: string): string {
  const ms = new Date(resetAtIso).getTime() - Date.now();
  if (ms <= 0) return "곧 갱신";
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}시간 ${m}분 뒤 갱신` : `${m}분 뒤 갱신`;
}

function toCardData(s: QuestState, name: string): QuestCardData {
  return {
    name,
    streak: s.streak,
    rows: s.quests.map((q) => ({
      title: q.title,
      hint: q.hint,
      progress: q.progress,
      target: q.target,
      unit: q.unit,
      coin: q.coin,
      completed: q.completed,
      claimed: q.claimed,
      claimable: q.claimable,
    })),
    weekDays: s.weekDays.map((d) => s.weeklyDoneDays.includes(d)),
    weekDone: s.weeklyDoneDays.length,
    weekTarget: s.weeklyTargetDays,
    claimableCoin: s.claimableCoin,
    bonusLabels: s.bonuses.filter((b) => b.claimable).map((b) => (b.kind === "weekly" ? "주간 보너스" : "일일 보너스")),
    resetHint: resetHint(s.resetAtIso),
  };
}
