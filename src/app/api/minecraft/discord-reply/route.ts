import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature, broadcastLineToOtherServers } from "@/lib/minecraft";
import { resolveWebhookUrl } from "@/lib/webhookConfig";
import { postToDiscordWebhook } from "@/lib/discord";
import { playerHeadUrl, defangMentions, defangMarkdownLinks, recordRelayMessage } from "@/lib/chatBridge";
import { isKnownMcServerId } from "@/lib/mcServers";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/discord-reply
 * 인게임 유저가 /답장 으로 자신을 멘션한 디스코드 유저에게 되답장 → 브릿지 채널 웹훅으로 게시(@해당 유저 핑).
 * body: { uuid, name(플레이어 닉), target_discord_id, target_username?, message, server_id? }
 *
 * 웹훅은 스레드 답장(message_reference)을 못 만드므로, 대상 유저를 @멘션해 알림을 준다.
 * allowed_mentions 로 @everyone/역할은 막고 대상 유저 1명만 핑한다. 메시지 이름/아바타는 플레이어(머리+닉).
 * 멀티서버: 발신 서버는 로컬 브로드캐스트("[디코▶]")를 이미 띄웠으므로, 나머지 서버에 같은 라인을 릴레이한다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as {
      uuid?: unknown; name?: unknown; target_discord_id?: unknown; target_username?: unknown; message?: unknown; server_id?: unknown;
    };
    const uuid = typeof body?.uuid === "string" ? body.uuid.trim() : "";
    const nameRaw = typeof body?.name === "string" ? body.name.trim() : "";
    // 디스코드 스노플레이크(숫자)만 허용 — 멘션 구문 주입 방지.
    const targetId = (typeof body?.target_discord_id === "string" ? body.target_discord_id : "").replace(/[^0-9]/g, "");
    const targetUsername = typeof body?.target_username === "string" ? body.target_username.trim() : "";
    const messageRaw = typeof body?.message === "string" ? body.message : "";
    const originServerId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";
    if (!targetId || !messageRaw.trim()) {
      return NextResponse.json({ error: "Bad Request: target_discord_id and non-empty message required." }, { status: 400 });
    }

    // 타서버에도 "[디코▶] name → @디코유저: msg" 라인 릴레이(fire-and-forget) — 발신 서버는 이미 로컬 표시됨.
    broadcastLineToOtherServers(originServerId, {
      from: nameRaw || "플레이어",
      message: messageRaw.replace(/\r?\n/g, " ").slice(0, 500),
      ...(targetUsername ? { target_name: targetUsername } : {}),
      tag: "디코▶",
      // ⚠ 이 라인의 from 은 디스코드 유저가 아니라 <b>인게임 플레이어</b>다(/답장).
      //   sender_uuid 를 안 실으면 발신 서버에서는 차단이 걸리는데 타서버에서는 그대로 보이는
      //   편도 우회가 생긴다 — "타서버 릴레이 포함 양방향 숨김" 스펙이 깨지는 지점.
      ...(uuid ? { sender_uuid: uuid } : {}),
    });

    const url = await resolveWebhookUrl("chat");
    if (!url) return NextResponse.json({ success: true, relayed: false }); // 웹훅 미설정 → 조용히 스킵

    const username = defangMentions((nameRaw || "플레이어").slice(0, 80));
    // 대상 유저 멘션 + 본문(개행 제거, @everyone/@here 무력화, 길이 clamp).
    const text = defangMarkdownLinks(defangMentions(messageRaw.replace(/\r?\n/g, " "))).slice(0, 1800);
    const content = `<@${targetId}> ${text}`;

    const res = await postToDiscordWebhook(url, {
      username,
      ...(uuid ? { avatar_url: playerHeadUrl(uuid) } : {}),
      content,
      allowed_mentions: { parse: [], users: [targetId] }, // 대상 유저 1명만 핑, @everyone/역할 차단
    });

    // 이 답장 메시지도 플레이어↔메시지 매핑에 기록 — 디코 유저가 "이 답장"에 다시 답장하면
    //  chat-relay 가 역추적해 같은 플레이어에게 @멘션으로 돌려보낼 수 있다(대화 왕복 유지).
    if (res.messageId && uuid) await recordRelayMessage(res.messageId, uuid, username);

    return NextResponse.json({ success: true, relayed: res.ok });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in minecraft/discord-reply:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
