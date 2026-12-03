import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature, relayChatToOtherServers } from "@/lib/minecraft";
import { resolveWebhookUrl } from "@/lib/webhookConfig";
import { postToDiscordWebhook } from "@/lib/discord";
import { playerHeadUrl, recordRelayMessage, defangMentions, defangMarkdownLinks } from "@/lib/chatBridge";
import { recordChatActivity } from "@/lib/questActivity";
import { isKnownMcServerId, MC_SERVER_LABELS } from "@/lib/mcServers";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/chat
 * 마크 서버(ChatRelayListener)가 인게임 채팅을 HMAC 서명으로 push →
 *  ① 다른 마크 서버로 릴레이(채팅 공유 — 수신 서버가 [메인]/[프로젝트] 라인 브로드캐스트 + @멘션 감지)
 *  ② 디스코드 채팅 웹훅으로 릴레이.
 * body: { uuid, name(현재 CMI 닉), role?, message, server_id? }
 *  - server_id 미포함(구버전 플러그인) = main 으로 간주.
 *  - relay_only=true(/답장 등 브로드캐스트 발신) 이면 디스코드 게시는 생략하고 서버 간 릴레이만 한다.
 *
 * 표시 이름 = name(닉변 자동 반영), 아바타 = 플레이어 머리(UUID 기반).
 * 게시된 디스코드 메시지 id ↔ uuid 를 저장해 "디스코드 답장 → 인게임 @멘션" 역추적에 쓴다(Phase 4).
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as {
      uuid?: unknown; name?: unknown; role?: unknown; group?: unknown; message?: unknown; server_id?: unknown; relay_only?: unknown;
    };
    const uuid = typeof body?.uuid === "string" ? body.uuid.trim() : "";
    const nameRaw = typeof body?.name === "string" ? body.name.trim() : "";
    const roleRaw = typeof body?.role === "string" ? body.role.trim() : ""; // LuckPerms 접두(관리자/크리에이터…), 없을 수 있음
    const groupRaw = typeof body?.group === "string" ? body.group.trim() : ""; // LP 그룹명 — 수신 서버가 그룹별 채팅 포맷 선택에 사용
    const messageRaw = typeof body?.message === "string" ? body.message : "";
    const originServerId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";
    const relayOnly = body?.relay_only === true;
    if (!uuid || !messageRaw.trim()) {
      return NextResponse.json({ error: "Bad Request: uuid and non-empty message required." }, { status: 400 });
    }

    // 커뮤니티 퀘스트용 활동 기록(5분에 1회, best-effort). 릴레이보다 <b>먼저</b> 부른다 —
    //  아래 어느 릴레이가 실패하거나 웹훅이 꺼져 있어도 '이 사람이 채팅했다'는 사실은 그대로이기 때문.
    void recordChatActivity({ uuid });

    // ── ① 서버 간 채팅 릴레이(fire-and-forget) — 디스코드 웹훅 설정 여부와 무관하게 항상 수행.
    //    수신 서버가 원문(색코드 없는 평문) 그대로 라벨 라인으로 뿌리고 멘션 감지를 돌린다.
    relayChatToOtherServers(originServerId, {
      uuid,
      name: nameRaw || "플레이어",
      ...(roleRaw ? { role: roleRaw } : {}),
      ...(groupRaw ? { group: groupRaw } : {}),
      message: messageRaw,
      server_label: MC_SERVER_LABELS[originServerId],
    });

    if (relayOnly) return NextResponse.json({ success: true, relayed: true, discord: false });

    // ── ② 디스코드 웹훅 릴레이.
    const url = await resolveWebhookUrl("chat");
    if (!url) return NextResponse.json({ success: true, relayed: false }); // 웹훅 미설정 → 조용히 스킵

    // 디스코드 웹훅 username 은 1~80자. 마크 닉으로 override(닉변 자동 반영), 빈 값이면 폴백.
    //  인게임 채팅 표기("• 관리자 삼각 : msg")에 맞춰 역할 접두가 오면 "관리자 삼각" 으로 붙인다.
    //  (답장/멘션·접속퇴장 경로는 닉만 쓴다 — 이름이 길어지지 않게.)
    // 이름에 들어간 @everyone/@here 도 무력화(닉이 "@everyone" 이어도 핑 못 하게).
    const display = roleRaw ? `${roleRaw} ${nameRaw || "플레이어"}` : nameRaw || "플레이어";
    const username = defangMentions(display).slice(0, 80);
    // 개행 제거 + @everyone/@here 무력화(제로폭 공백) + 길이 clamp(웹훅 content 상한 2000).
    //  핑은 allowed_mentions:{parse:[]} 로 이미 차단되지만, 텍스트도 방어적으로 무력화한다(이중 방어).
    const content = defangMarkdownLinks(defangMentions(messageRaw.replace(/\r?\n/g, " "))).slice(0, 1900);

    const res = await postToDiscordWebhook(url, {
      username,
      avatar_url: playerHeadUrl(uuid),
      content,
      allowed_mentions: { parse: [] },
    });
    if (!res.ok) return NextResponse.json({ success: true, relayed: false });

    if (res.messageId) await recordRelayMessage(res.messageId, uuid, username);
    return NextResponse.json({ success: true, relayed: true, messageId: res.messageId ?? null });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in minecraft/chat:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
