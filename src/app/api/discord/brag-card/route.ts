import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature } from "@/lib/minecraft";
import { DISCORD_API_SECRET } from "@/lib/discordApiSecret";
import { isSubscribed, subscriptionDaysLeft } from "@/lib/subscription";
import { renderBragCardPng, fetchPlayerFace, BRAG_FACE_SIZE, type BragCardData } from "@/lib/discordBragCard";
import { getQuestStateByDiscordId } from "@/lib/dailyQuest";
import { inGameName } from "@/lib/minecraftNick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/discord/brag-card
 * 봇의 `/자랑` 용 — Discord 사용자의 성과 카드(PNG)를 렌더해 반환한다.
 *
 * `/내정보`(info-card)와 달리 <b>채널에 공개로 올라가는</b> 카드라, 싣는 값이 다르다:
 *   싣는다  — 연속 출석·최고 기록·이번 주 완주·누적 블록·누적 접속·받은 추천
 *   안 싣는다 — 보유 자산(코인·플롯·월드·블루프린트)과 계정 정보. 자랑거리는 '얼마나 쌓았나'지 '얼마나 가졌나'가 아니다
 * 본인이 직접 `/자랑` 을 쳐야만 생성되므로 공개는 사용자의 선택이다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"), DISCORD_API_SECRET)) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const { discord_id } = JSON.parse(rawBody) ?? {};
    if (!discord_id) return NextResponse.json({ error: "Bad Request: Missing discord_id." }, { status: 400 });

    const profile = await prisma.profile.findFirst({ where: { discord_id: String(discord_id) } });
    if (!profile) {
      return NextResponse.json(
        { error: "not_linked", message: "디스코드 계정이 연동되지 않았습니다. 웹 대시보드에서 먼저 연동해주세요." },
        { status: 404 },
      );
    }
    if (!profile.minecraft_uuid) {
      return NextResponse.json(
        { error: "no_minecraft", message: "마인크래프트 계정이 연동되지 않았습니다. 인게임 /웹연동 또는 auth.craftopia.work 에서 연동해주세요." },
        { status: 404 },
      );
    }

    const uuid = profile.minecraft_uuid;
    // 보유 자산(코인·플롯·월드·블루프린트)은 카드에 싣지 않으므로 조회도 하지 않는다
    // → CMI 왕복(getEconomyBalance)과 getMinecraftStatus 의 집계 쿼리가 통째로 빠진다.
    const [face, quest, bpReactions, forumReactions] = await Promise.all([
      fetchPlayerFace(uuid, BRAG_FACE_SIZE),
      // 일일 퀘스트 상태(연속·이번 주). 여는 것만으로 진행도가 최신화된다.
      getQuestStateByDiscordId(String(discord_id)).catch(() => null),
      // 내가 올린 글·작품이 받은 👍 총합 — 갤러리(블루프린트) + 디스코드 포럼(전시관·자료공간).
      //   둘 다 '고유 반응자 수' 비정규화 카운터라 합치면 그대로 총 반응 수가 된다.
      prisma.blueprintPost.aggregate({ _sum: { reaction_count: true }, where: { author_id: profile.id } }),
      prisma.forumReactionPost.aggregate({ _sum: { reaction_count: true }, where: { author_id: profile.id } }),
    ]);

    const fullActive = isSubscribed(profile.subscription_until);
    const liteActive = isSubscribed(profile.lite_subscription_until);
    const subTier = fullActive ? "full" : liteActive ? "lite" : null;
    const subDaysLeft = fullActive
      ? subscriptionDaysLeft(profile.subscription_until)
      : liteActive
        ? subscriptionDaysLeft(profile.lite_subscription_until)
        : 0;

    const qs = quest?.state;
    const weekDays = qs?.enabled
      ? qs.weekDays.map((d) => qs.weeklyDoneDays.includes(d))
      : [false, false, false, false, false, false, false];

    const data: BragCardData = {
      // 인게임에서 보이는 이름(닉변했으면 그 닉) — 웹 닉네임(display_name/creator_name)은 쓰지 않는다.
      name: inGameName(profile),
      role: profile.role || "user",
      subTier,
      subDaysLeft,
      streak: profile.quest_streak,
      streakBest: profile.quest_streak_best,
      weekDone: qs?.weeklyDoneDays.length ?? 0,
      weekTarget: qs?.weeklyTargetDays ?? 0,
      weekDays,
      blockTotal: profile.block_net_total,
      // ⚠ 누적 접속의 정확한 총량은 웹에 없다(플러그인이 바닐라 통계를 보고할 뿐 원본을 저장하지 않는다).
      //   보상 워터마크가 그 근사치다 — 마지막 보상 단위(playtimeStep) 미만만큼 실제보다 적게 나온다.
      playtimeMinutes: profile.playtime_minutes_paid,
      reactionsReceived: (bpReactions._sum.reaction_count ?? 0) + (forumReactions._sum.reaction_count ?? 0),
      daysSinceJoin: Math.max(0, Math.floor((Date.now() - profile.created_at.getTime()) / 86400000)),
    };

    const png = await renderBragCardPng(data, face);
    return new NextResponse(new Uint8Array(png), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Content-Disposition": 'inline; filename="brag-card.png"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in discord brag-card:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
