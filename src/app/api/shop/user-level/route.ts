import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature } from "@/lib/minecraft";
import { purchaseUserLevelForProfile } from "@/lib/userLevelPurchase";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

/**
 * POST /api/shop/user-level  (인게임 상점 GUI — BlockCanvasLink 가 HMAC 서명해 호출)
 * body: { uuid, target_level } → 연동 프로필 해석 후 클라우드 레벨 한 단계 구매(자격·결제·환불은 코어가 처리).
 * 웹 세션 상점(actions/shop.purchaseUserLevel)과 동일 코어(purchaseUserLevelForProfile)를 써 일관.
 * target_level 은 화면이 보여 준 "다음 레벨" — 현재+1 이 아니면 결제 전에 거절된다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const body = JSON.parse(rawBody);
    const uuid = body?.uuid;
    if (!uuid || typeof uuid !== "string") {
      return NextResponse.json({ success: false, error: "Bad Request: missing uuid." }, { status: 400 });
    }
    const targetLevel = body?.target_level;
    if (typeof targetLevel !== "number" || !Number.isInteger(targetLevel)) {
      return NextResponse.json({ success: false, error: "Bad Request: target_level." }, { status: 400 });
    }
    const profile = await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } },
      select: {
        id: true,
        creator_name: true,
        role: true,
        minecraft_uuid: true,
        user_level: true,
        playtime_minutes_total: true,
        block_net_total: true,
      },
    });
    if (!profile) {
      return NextResponse.json({ success: false, error: "연동된 웹 계정을 찾을 수 없습니다. 먼저 /웹연동 해주세요." }, { status: 404 });
    }
    const r = await purchaseUserLevelForProfile(profile, targetLevel);
    return NextResponse.json(r, { status: r.success ? 200 : 400 });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("Error in shop/user-level:", msg);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
