import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { resolveWebhookUrl } from "@/lib/webhookConfig";
import { postToDiscordWebhook } from "@/lib/discord";
import { playerHeadUrl, defangMentions } from "@/lib/chatBridge";
import { isKnownMcServerId } from "@/lib/mcServers";
import { wasRecentlyOnOtherServer } from "@/lib/presence";
import { markSwitchIntent, isSwitchIntentFresh } from "@/lib/switchIntents";

export const runtime = "nodejs";

// ── 서버 이동 도배 억제(멀티서버) ────────────────────────────────────
// 플러그인이 프록시 이동(Connect)을 보내기 직전 switch-intent 를 선통지한다(lib/switchIntents 공유 —
// 인게임 입퇴장 방송 게이트 switch-check 라우트와 같은 저장소). 창 내의 입/퇴장 이벤트는 "서버 이동"이므로
// 디스코드에 올리지 않는다. 진짜 접속/퇴장은 intent 가 없으므로 즉시 게시된다(지연 없음).

/**
 * POST /api/minecraft/system-event
 * 마크 서버가 접속/퇴장 + 서버 열림/닫힘 + 이동 신호를 HMAC 서명으로 push.
 * body:
 *   { type: "join" | "leave", uuid, name, server_id? } — 유저 접속/퇴장(이동 intent 있으면 억제, 아니면 즉시 게시)
 *   { type: "switch-intent", uuid }                    — 프록시 이동 선통지(12초 억제 창)
 *   { type: "server-online" | "server-offline" }       — 서버 열림/닫힘("서버" 시스템 이름으로 표시)
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as { type?: unknown; uuid?: unknown; name?: unknown; server_id?: unknown };
    const type = typeof body?.type === "string" ? body.type : "";
    const serverId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";

    // ── 이동 신호: 억제 창만 기록하고 끝(디스코드 게시 없음).
    if (type === "switch-intent") {
      const uuid = typeof body?.uuid === "string" ? body.uuid.trim() : "";
      if (uuid) markSwitchIntent(uuid);
      return NextResponse.json({ success: true });
    }

    const url = await resolveWebhookUrl("chat");
    if (!url) return NextResponse.json({ success: true, relayed: false }); // 웹훅 미설정 → 조용히 스킵

    // 시스템 알림은 웹훅 기본 신원(봇)으로 게시하고, 임베드의 색 테두리로 상태를 구분한다
    //  (초록=접속·서버열림 / 빨강=퇴장·서버닫힘). 채팅 릴레이만 플레이어 신원(머리+닉)을 쓴다.
    const GREEN = 0x57f287;
    const RED = 0xed4245;
    let payload: Record<string, unknown> | null = null;

    if (type === "join" || type === "leave") {
      const uuid = typeof body?.uuid === "string" ? body.uuid.trim() : "";
      const name = defangMentions((typeof body?.name === "string" ? body.name.trim() : "") || "플레이어").slice(0, 80);

      // 서버 이동 억제 ① — intent 창(우리 발 Connect 선통지) 내의 입/퇴장은 이동의 부산물이므로 게시하지 않는다.
      if (uuid && isSwitchIntentFresh(uuid)) {
        return NextResponse.json({ success: true, relayed: false, suppressed: "server-switch" });
      }

      // 서버 이동 억제 ② — intent 없는 이동 경로(프로젝트 stop/크래시 → Velocity try 폴백으로 메인 유입,
      // velocity /server 수동 이동 등): 직전 25초 내 "다른 서버" 접속자 명단에 있던 유저의 입장은 이동으로 판정.
      if (type === "join" && uuid && wasRecentlyOnOtherServer(uuid, serverId)) {
        return NextResponse.json({ success: true, relayed: false, suppressed: "server-switch-presence" });
      }

      const joined = type === "join";
      payload = {
        embeds: [
          {
            author: {
              name: `${name} 님이 ${joined ? "서버에 접속했어요" : "서버에서 나갔어요"}`,
              ...(uuid ? { icon_url: playerHeadUrl(uuid) } : {}), // 플레이어 머리 = 작은 아이콘
            },
            color: joined ? GREEN : RED,
            timestamp: new Date().toISOString(),
          },
        ],
        allowed_mentions: { parse: [] },
      };
    } else if (type === "server-online" || type === "server-offline") {
      const online = type === "server-online";
      payload = {
        embeds: [
          {
            title: online ? "서버가 열렸어요" : "서버가 닫혔어요",
            description: online ? "지금 접속할 수 있어요." : "서버가 종료되었어요.",
            color: online ? GREEN : RED,
            timestamp: new Date().toISOString(),
          },
        ],
        allowed_mentions: { parse: [] },
      };
    } else {
      return NextResponse.json({ error: "Bad Request: unknown type." }, { status: 400 });
    }

    const res = await postToDiscordWebhook(url, payload);
    return NextResponse.json({ success: true, relayed: res.ok });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in minecraft/system-event:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
