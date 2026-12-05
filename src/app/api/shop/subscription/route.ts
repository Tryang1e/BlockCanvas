import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature } from "@/lib/minecraft";
import { subscribeForProfile, subscribeLiteForProfile } from "@/lib/shopPurchase";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

/**
 * POST /api/shop/subscription  (인게임 상점 GUI — BlockCanvasLink 가 HMAC 서명해 호출)
 * body: { uuid, tier? } → 연동 프로필 해석 후 구독 구매/연장(코인 차감·연장·승격·동기화·환불은 코어가 처리).
 *  - tier 생략/"full" = 프리미엄(기존 BLOCKCANVAS 구독), "lite" = 라이트 구독(혜택 동일 · 용량 10GB · 포트폴리오 없음).
 *  - ⚠ "light" 는 구 표기 별칭(2026-07-30 lite 로 개명). 구버전 jar 가 보내면 lite 로 받는다 —
 *    별칭이 없으면 else 로 떨어져 **라이트 구매가 프리미엄 결제로 둔갑**하므로 jar 전량 교체 전까지 제거 금지.
 * 웹 세션 상점(actions/shop.purchaseSubscription·purchaseLiteSubscription)과 동일 코어를 써 일관.
 * ⚠ 구독은 누적형 — purchaseItemForProfile(소유 차단)을 거치지 않는다.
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
    const tier = body?.tier === "lite" || body?.tier === "light" ? "lite" : "full";
    const profile = await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } },
      select: {
        id: true,
        creator_name: true,
        minecraft_uuid: true,
        role: true,
        subscription_until: true,
        lite_subscription_until: true,
        role_granted_by_sub: true,
      },
    });
    if (!profile) {
      return NextResponse.json({ success: false, error: "연동된 웹 계정을 찾을 수 없습니다. 먼저 /웹연동 해주세요." }, { status: 404 });
    }
    const r = tier === "lite" ? await subscribeLiteForProfile(profile) : await subscribeForProfile(profile);
    return NextResponse.json(r, { status: r.success ? 200 : 400 });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("Error in shop/subscription:", msg);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
