import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { prisma } from "@/lib/prisma";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

export const runtime = "nodejs";

// 인게임 설정 메뉴(/설정)의 "귓속말 차단" 토글 → 웹 Profile.block_whispers 기록(웹 권위 사본).
//   POST { uuid, blocked:boolean } → { success, blocked }
// 로컬 SettingsStore(서버별 yml)는 그대로 로컬 판정에 쓰이고, 이 웹 사본은
//  ① 크로스서버 귓속말 릴레이 판정(whisper-relay) ② 접속 시 각 서버 시드(role-sync 응답)에 쓰인다.
// (set-invite-block 과 동일 패턴.)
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
      // 웹 계정 미연동 — 로컬 토글은 그대로 동작하므로 조용히 실패(연동 후 다음 토글/접속에 동기화).
      return NextResponse.json({ success: false, linked: false, error: "Not linked" }, { status: 404 });
    }
    await prisma.profile.update({ where: { id: profile.id }, data: { block_whispers: blocked } });
    return NextResponse.json({ success: true, blocked });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
