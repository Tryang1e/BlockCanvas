import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature, mentionFromDiscord, broadcastFromDiscord, imageFromDiscord } from "@/lib/minecraft";
import { DISCORD_API_SECRET } from "@/lib/discordApiSecret";
import { lookupRelayTarget } from "@/lib/chatBridge";
import { mcUuidByDiscordId } from "@/lib/social";
import { recordChatActivity } from "@/lib/questActivity";

export const runtime = "nodejs";

/**
 * POST /api/discord/chat-relay
 * 봇이 브릿지 채널 메시지를 HMAC 서명으로 push → 인게임으로 전달한다.
 * body: { discord_id, username, content, reply_to_message_id?, reply_to_name?, image_urls?[] }
 *
 * ── 텍스트 라우팅(답장 가로채기, 중복 방지의 핵심) ──
 *  텍스트가 있으면 두 경로를 **상호 배타 분기**로 처리한다:
 *   - reply_to_message_id 가 우리가 올린 인게임 릴레이 메시지를 가리키면 → **멘션 분기**(그 플레이어에게 @멘션).
 *   - 그 외 답장(디코↔디코) → **브로드캐스트 + 원본작성자(reply_to_name) 를 "→ @이름" 으로 노출**.
 *   - 답장이 아니면 → 일반 브로드캐스트.
 *  멘션 분기가 "소비"하므로 일반 릴레이로 넘어가지 않는다 → 인게임 텍스트 출력은 정확히 1회.
 * ── 이미지 ── image_urls 가 있으면 텍스트와 별개로 "[이미지 업로드]" 클릭 링크 라인을 1회 브로드캐스트한다.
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
      discord_id?: unknown;
      username?: unknown;
      content?: unknown;
      reply_to_message_id?: unknown;
      reply_to_name?: unknown;
      image_urls?: unknown;
    };
    const discordId = typeof body?.discord_id === "string" ? body.discord_id : "";
    const usernameRaw = typeof body?.username === "string" ? body.username.trim() : "";
    const contentRaw = typeof body?.content === "string" ? body.content : "";
    const replyTo = typeof body?.reply_to_message_id === "string" ? body.reply_to_message_id : "";
    const replyToName = typeof body?.reply_to_name === "string" ? body.reply_to_name.trim().slice(0, 40) : "";
    // 이미지 URL — http(s) 만 허용(클릭 링크로 나가므로 스킴 검증). Discord CDN 서명 URL 이라 신뢰 가능.
    const imageUrls = Array.isArray(body?.image_urls)
      ? body.image_urls.filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u)).slice(0, 10)
      : [];

    const hasText = !!contentRaw.trim();
    if (!hasText && imageUrls.length === 0) {
      return NextResponse.json({ error: "Bad Request: text or image required." }, { status: 400 });
    }

    const from = (usernameRaw || "디스코드").slice(0, 40);
    // 개인 차단(/차단) 판정용 — 이 디스코드 유저가 마크 계정을 연동해 뒀다면 그 UUID.
    //  미연동이면 null → 인게임 라인이 무필터로 표시된다(마크 신원이 없으면 차단 대상이 될 수 없다).
    const senderUuid = (await mcUuidByDiscordId(discordId)) || undefined;

    // 커뮤니티 퀘스트용 활동 기록(5분에 1회, best-effort). uuid 를 우선 넘겨 인게임 채팅과 <b>같은 키</b>를 쓰게 한다
    //  — 한 사람이 5분 안에 인게임과 디코 양쪽에서 떠들어도 활동은 1회다(양쪽에서 세면 두 배가 된다).
    void recordChatActivity({ uuid: senderUuid, discordId });

    let routed = "none";
    let offline = false;

    // ── 텍스트 ──
    if (hasText) {
      const message = contentRaw.replace(/\r?\n/g, " ").slice(0, 500);
      let handled = false;

      // 답장 대상이 우리가 올린 인게임 메시지면 → 그 플레이어에게 멘션(일반 릴레이는 건너뜀).
      if (replyTo) {
        const target = await lookupRelayTarget(replyTo);
        if (target) {
          // discordId 를 함께 넘겨 인게임 /답장 이 이 디스코드 유저에게 되답장할 수 있게 한다.
          const res = await mentionFromDiscord(target.uuid, from, message, discordId || undefined, senderUuid);
          // 전달에 성공했을 때만 "소비". 전송 실패(플러그인 다운/재시작/타임아웃)면 아래 브로드캐스트로 폴백(조용한 유실 방지).
          if (res.success) {
            routed = "mention";
            offline = res.online === false;
            handled = true;
          }
        }
      }

      // 미처리 = (답장 아님) / (디코↔디코 답장) / (멘션 전달 실패 폴백). 디코↔디코 답장이면 원본작성자를 대상으로 노출.
      if (!handled) {
        await broadcastFromDiscord(from, message, {
          ...(replyTo && replyToName ? { tag: "디코", targetName: replyToName } : {}),
          ...(senderUuid ? { senderUuid } : {}),
        });
        routed = "broadcast";
      }
    }

    // ── 이미지 ── 텍스트와 별개로 "[이미지 업로드]" 클릭 링크 라인 1회(첨부 여러 장이면 첫 URL + 장수 표기).
    if (imageUrls.length > 0) {
      await imageFromDiscord(from, imageUrls[0], imageUrls.length, senderUuid);
      if (routed === "none") routed = "image";
    }

    return NextResponse.json({ success: true, routed, offline });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in discord/chat-relay:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
