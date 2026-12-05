import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { isKnownMcServerId } from "@/lib/mcServers";
import { isSwitchIntentFresh } from "@/lib/switchIntents";
import { wasRecentlyOnOtherServer } from "@/lib/presence";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/switch-check
 * 플러그인(JoinQuitAnnounceListener)이 접속/종료가 "서버 이동의 부산물"인지 질의한다 —
 * 이동이면 인게임 입퇴장 방송(> 닉 Online/Offline)을 건너뛴다.
 * body: { uuid, server_id?, type?: "join" | "quit" } → { success, switch }
 * 판정: ① 이동 신호(Connect 선통지) 유효  ② join 이면 직전 25초 내 다른 서버 접속자 명단
 *       (stop/크래시 폴백 등 신호 없는 이동 경로 커버 — 디스코드 억제와 동일 로직).
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as { uuid?: unknown; server_id?: unknown; type?: unknown };
    const uuid = typeof body?.uuid === "string" ? body.uuid.trim() : "";
    if (!uuid) return NextResponse.json({ error: "Bad Request: missing uuid." }, { status: 400 });
    const serverId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";
    const type = body?.type === "quit" ? "quit" : "join";

    const isSwitch =
      isSwitchIntentFresh(uuid) || (type === "join" && wasRecentlyOnOtherServer(uuid, serverId));
    return NextResponse.json({ success: true, switch: isSwitch });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in switch-check:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
