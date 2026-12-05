import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/project-access
 * 프로젝트 서버(BlockCanvasLink project 모드)의 ProjectGateListener 가 로그인 시 HMAC 서명해 질의한다.
 * body: { uuid } → { success, allowed } — ProjectServerMember(초대 화이트리스트) 등재 여부.
 * UUID 는 대시 유무 양쪽을 대조한다(플러그인은 대시 포함 canonical 을 보냄).
 * 플러그인 측은 fail-closed + 알려진 허용자 캐시로 웹 장애를 흡수한다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as { uuid?: unknown };
    const uuid = typeof body?.uuid === "string" ? body.uuid.trim() : "";
    if (!uuid) {
      return NextResponse.json({ error: "Bad Request: missing uuid." }, { status: 400 });
    }

    // 대시 유무 정규화 대조 — 등록은 canonical(대시 포함)로 하지만 방어적으로 양쪽 다 본다.
    const compact = uuid.replace(/-/g, "").toLowerCase();
    const canonical =
      compact.length === 32
        ? `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`
        : uuid.toLowerCase();

    const member = await prisma.projectServerMember.findFirst({
      where: { OR: [{ minecraft_uuid: canonical }, { minecraft_uuid: compact }, { minecraft_uuid: uuid }] },
      select: { id: true },
    });
    return NextResponse.json({ success: true, allowed: !!member });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in project-access:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
