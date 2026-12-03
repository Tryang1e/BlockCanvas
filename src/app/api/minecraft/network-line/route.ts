import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature, sendToServer } from "@/lib/minecraft";
import { activeMcServerIds, isKnownMcServerId } from "@/lib/mcServers";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/network-line
 * 발신 서버 플러그인(JoinQuitAnnounceListener 등)이 로컬에 이미 방송한 라인을
 * 나머지 서버에도 그대로 뿌려달라고 요청한다(입퇴장 네트워크 전체 방송).
 * body: { line, server_id?, kind?, uuid? } → 발신 서버 제외 전 서버의 /api/chat/line 으로 릴레이(fire-and-forget).
 *
 * kind/uuid 는 그대로 넘긴다 — 받는 서버가 `kind:"join-quit"` 라인에 채팅 끄기(/설정 chat)+개인 차단 필터를
 * 적용하는 근거다. 여기서 떨어뜨리면 같은 서버 입퇴장만 숨겨지고 타서버 입퇴장은 뚫리는 편도 우회가 된다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as { line?: unknown; server_id?: unknown; kind?: unknown; uuid?: unknown };
    const line = typeof body?.line === "string" ? body.line.replace(/[\r\n]/g, " ").slice(0, 300) : "";
    if (!line.trim()) return NextResponse.json({ error: "Bad Request: missing line." }, { status: 400 });
    const originServerId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";
    // 알려진 종류만 통과 — 모르는 kind 를 그대로 넘기면 받는 서버의 필터 분기가 예측 불가해진다.
    const kind = body?.kind === "join-quit" ? "join-quit" : undefined;
    const uuid = typeof body?.uuid === "string" && /^[0-9a-fA-F-]{32,36}$/.test(body.uuid) ? body.uuid : undefined;

    for (const id of activeMcServerIds()) {
      if (id === originServerId) continue;
      sendToServer(id, "/api/chat/line", { line, kind, uuid }, 4000).then((res) => {
        if (!res.success) console.warn(`[network-line] ${originServerId}→${id} 릴레이 실패(무시): ${res.status}`);
      });
    }
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in network-line:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
