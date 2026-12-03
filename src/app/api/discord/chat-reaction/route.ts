import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature, reactionFromDiscord } from "@/lib/minecraft";
import { DISCORD_API_SECRET } from "@/lib/discordApiSecret";
import { lookupRelayTarget, reactionLabel, shouldDeliverReaction } from "@/lib/chatBridge";
import { mcUuidByDiscordId } from "@/lib/social";

export const runtime = "nodejs";

/**
 * POST /api/discord/chat-reaction
 * 디스코드에서 <b>인게임 유저의 채팅 메시지</b>에 반응(이모지)을 남기면 그 유저에게 인게임 액션바로 알린다.
 * body: { message_id, user_id, username, emoji_char?, emoji_name?, emoji_key? }
 *
 * ── 대상 판정 ── 반응이 달린 메시지 id 로 `ChatRelayMessage`(우리가 릴레이한 인게임 채팅 ↔ 플레이어) 를 역추적한다.
 *   답장 가로채기와 완전히 같은 매핑을 쓰므로 새 저장소가 필요 없다. 매핑이 없으면(디코 유저끼리의 대화, 7일 지나
 *   정리된 옛 메시지) 아무 일도 하지 않는다 — 반응은 실시간 알림이라 뒤늦은 배달은 의미가 없다.
 * ── 배달 ── 공개 라인 없이 <b>대상 1인에게만</b>(액션바+pop+채팅 1줄). 최종 표시/차단/알림토글 판정은 플러그인.
 * ── 도배 방지 ── 같은 (메시지·반응자·이모지) 1회 + 대상별 쿨다운(`shouldDeliverReaction`). 반응 제거는 봇이 무시.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (
      !verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"), DISCORD_API_SECRET)
    ) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as {
      message_id?: unknown;
      user_id?: unknown;
      username?: unknown;
      emoji_char?: unknown;
      emoji_name?: unknown;
      emoji_key?: unknown;
    };
    const messageId = typeof body?.message_id === "string" ? body.message_id : "";
    const userId = typeof body?.user_id === "string" ? body.user_id : "";
    const usernameRaw = typeof body?.username === "string" ? body.username.trim() : "";
    const emojiChar = typeof body?.emoji_char === "string" ? body.emoji_char : "";
    const emojiName = typeof body?.emoji_name === "string" ? body.emoji_name : "";
    const emojiKey = (typeof body?.emoji_key === "string" && body.emoji_key) || emojiChar || emojiName;

    if (!messageId || !userId || (!emojiChar && !emojiName)) {
      return NextResponse.json({ error: "Bad Request: message_id, user_id and emoji required." }, { status: 400 });
    }

    // 이 반응이 달린 메시지가 우리가 릴레이한 인게임 채팅인가 — 아니면 조용히 종료(정상 경로).
    const target = await lookupRelayTarget(messageId);
    if (!target) return NextResponse.json({ success: true, routed: "none" });

    const from = (usernameRaw || "디스코드").slice(0, 40);
    // 반응한 디스코드 유저의 마크 UUID(연동된 경우) — 자기 채팅에 자기가 반응한 경우 제외 + 개인 차단 판정용.
    const senderUuid = (await mcUuidByDiscordId(userId)) || undefined;
    const norm = (u: string) => u.replace(/-/g, "").toLowerCase();
    if (senderUuid && norm(senderUuid) === norm(target.uuid)) {
      return NextResponse.json({ success: true, routed: "self" });
    }

    const gate = shouldDeliverReaction(messageId, userId, emojiKey, target.uuid);
    if (!gate.ok) return NextResponse.json({ success: true, routed: gate.reason });

    const label = reactionLabel(emojiChar || null, emojiName || null);
    const res = await reactionFromDiscord(target.uuid, from, label, senderUuid);
    return NextResponse.json({
      success: res.success,
      routed: "reaction",
      offline: res.online === false,
      delivered: res.delivered === true,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in discord/chat-reaction:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
