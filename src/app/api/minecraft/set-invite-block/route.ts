import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { prisma } from "@/lib/prisma";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

export const runtime = "nodejs";

// 인게임 설정 메뉴(/설정)의 "초대 차단" 토글 → 웹 Profile.block_invites 기록.
//   POST { uuid, blocked:boolean } → { success, blocked }
// 판정은 닉네임 기준(isInviteBlockedByName)이라 웹·인게임 양쪽에서 동일하게 적용된다(웹 setInviteBlock 과 동일 컬럼).
// 웹 대시보드의 "초대 차단" 스위치(actions/minecraft.setInviteBlock)와 같은 값을 쓰므로 양방향 동기화된다.
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { uuid, blocked } = JSON.parse(rawBody) ?? {};
    if (!uuid || typeof uuid !== "string" || typeof blocked !== "boolean") {
      return NextResponse.json({ success: false, error: "Missing uuid/blocked" }, { status: 400 });
    }
    const profile = await prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } } });
    if (!profile) {
      // 웹 계정 미연동 — 인게임에서 연동 안내를 띄울 수 있도록 success:false + linked:false
      return NextResponse.json({ success: false, linked: false, error: "Not linked" }, { status: 404 });
    }
    await prisma.profile.update({ where: { id: profile.id }, data: { block_invites: blocked } });
    return NextResponse.json({ success: true, blocked });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
