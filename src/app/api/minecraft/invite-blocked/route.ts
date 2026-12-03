import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { isInviteBlocked, profileByMcUuid } from "@/lib/social";

/**
 * POST /api/minecraft/invite-blocked
 * 마크 서버(BlockCanvasLink)가 인게임 /플롯 초대·추가 실행 전에 HMAC 서명해 호출한다.
 * 대상 닉네임이 "초대 받지 않기(block_invites)"를 켰는지 <b>또는 초대자와 개인 차단(/차단) 관계인지</b>
 * 판정해 { blocked } 로 응답한다. 차단이면 플러그인이 PlotSquared trust/add 를 실행하지 않고 거부한다.
 *
 * body: { name, uuid? } — uuid 는 초대하는 쪽의 마크 UUID. 없으면(구버전 플러그인) block_invites 만 판정한다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody);
    const { name, uuid } = body ?? {};
    if (!name || typeof name !== "string") {
      return NextResponse.json({ error: "Bad Request: missing name." }, { status: 400 });
    }

    // 초대자 uuid → Profile.id. 미연동이면 개인 차단은 판정하지 않는다(block_invites 만).
    const inviter = typeof uuid === "string" && uuid ? await profileByMcUuid(uuid) : null;
    const blocked = await isInviteBlocked({ inviterProfileId: inviter?.id ?? null, targetName: name });
    return NextResponse.json({ success: true, blocked });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in invite-blocked:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
