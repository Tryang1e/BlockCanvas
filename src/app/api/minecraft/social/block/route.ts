import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { applyBlock, displayNameOf, profileByMcUuid, propagate, resolveTargetProfile } from "@/lib/social";

export const runtime = "nodejs";

/**
 * 개인 차단/해제 — {@code /차단 <닉>}·{@code /차단해제 <닉>} 및 GUI 클릭이 호출한다.
 *
 * POST { uuid, action:"block"|"unblock", target_uuid?, target_name? }
 *  → 200 { success:true, blocked, target_uuid, target_name, friendship_removed }
 *  → 200 { success:false, reason }   거부(자기자신·미연동 대상·상한·차단 안 걸려있음)
 *  → 404 { success:false, linked:false }  행위자 미연동
 *
 * 성공 시 <b>양쪽</b>의 최신 대칭 집합을 전 서버에 팬아웃한다 — 상대가 다른 서버에 있어도 즉시 반영된다
 * (필터는 언제나 "보는 사람이 있는 서버"에서 그 사람의 집합으로 판정하므로 양쪽 다 최신이어야 한다).
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { uuid, action, target_uuid, target_name } = JSON.parse(rawBody) ?? {};
    if (!uuid || typeof uuid !== "string") {
      return NextResponse.json({ success: false, error: "Missing uuid" }, { status: 400 });
    }
    if (action !== "block" && action !== "unblock") {
      return NextResponse.json({ success: false, error: "Bad action" }, { status: 400 });
    }

    const actor = await profileByMcUuid(uuid);
    if (!actor) {
      return NextResponse.json({ success: false, linked: false, error: "Not linked" }, { status: 404 });
    }
    const target = await resolveTargetProfile({ uuid: target_uuid, name: target_name });
    if (!target) {
      return NextResponse.json({ success: false, reason: "target_not_linked" });
    }

    const result = await applyBlock(actor, target, action);
    if (!result.ok) {
      return NextResponse.json({ success: false, reason: result.reason });
    }

    // ⚠ 응답 전에 await — 플러그인이 응답을 받은 뒤 곧바로 채팅을 쳐도 이미 전 서버가 최신이도록.
    await propagate([actor.id, target.id]);

    return NextResponse.json({
      success: true,
      blocked: result.blocked,
      friendship_removed: result.friendshipRemoved,
      target_uuid: target.minecraft_uuid,
      target_name: displayNameOf(target),
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in social/block:", msg);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
