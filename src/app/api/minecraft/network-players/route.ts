import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { getAllPresence } from "@/lib/presence";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/network-players
 * 각 서버 플러그인(NetworkPlayersService)이 60초 주기로 HMAC 서명 질의 —
 * 네트워크(전 서버) 접속자 목록을 돌려준다. 플러그인은 이걸로
 *  ① 채팅 @멘션 커스텀 자동완성(다른 서버 유저 닉 포함)
 *  ② /msg 대상 탭 자동완성
 * 을 구성한다. 데이터원은 프레즌스 하트비트(인메모리) — 최대 60초 지연은 허용 범위.
 * body: {} → { success, players: [{ uuid, name, nick?, server_id }] }
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const all = getAllPresence();
    const players: { uuid: string; name: string; nick?: string; server_id: string }[] = [];
    for (const [serverId, state] of Object.entries(all)) {
      if (!state.online) continue;
      for (const p of state.players) {
        players.push({ uuid: p.uuid, name: p.name, ...(p.nick ? { nick: p.nick } : {}), server_id: serverId });
      }
    }
    return NextResponse.json({ success: true, players });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in network-players:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
