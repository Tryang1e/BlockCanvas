import { NextRequest, NextResponse } from "next/server";
import { notifyMinecraftPlayer, verifyInboundSignature } from "@/lib/minecraft";
import {
  applyFriendAction,
  displayNameOf,
  profileByMcUuid,
  propagate,
  resolveTargetProfile,
} from "@/lib/social";

export const runtime = "nodejs";

/**
 * 친구 요청/수락/거절/삭제 — {@code /친구 초대|수락|거절|삭제} 및 GUI 클릭이 호출한다.
 *
 * POST { uuid, action:"invite"|"accept"|"reject"|"remove", target_uuid?, target_name? }
 *  → 200 { success:true, status, target_uuid, target_name, mutual }
 *  → 200 { success:false, reason }   거부(자기자신·이미친구·차단·상한 등). ⚠ HTTP 오류로 내리지 않는다 —
 *     플러그인 콜백이 401/404 를 통신 실패와 섞어 "잠시 후 다시"로 오독하기 때문.
 *  → 404 { success:false, linked:false }  행위자 미연동
 *
 * 요청 알림은 대상이 어느 서버에 있든 도달한다(notifyMinecraftPlayer = 프레즌스 우선 + 나머지 폴백).
 * 오프라인이면 DB 의 pending 행만 남고, 다음 접속 시드 응답의 {@code pending_in_count} 로 안내된다.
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
    if (!["invite", "accept", "reject", "remove"].includes(action)) {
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

    const result = await applyFriendAction(actor, target, action);
    if (!result.ok) {
      return NextResponse.json({ success: false, reason: result.reason });
    }

    const targetName = displayNameOf(target);
    const actorName = displayNameOf(actor);

    // 친구 관계는 마크 캐시 대상이 아니지만(강제력 없는 표시 데이터), 차단과 달리 알림이 필요하다.
    if (result.status === "pending") {
      void notifyMinecraftPlayer(
        target.minecraft_uuid || "",
        `${actorName} 님이 친구 요청을 보냈어요. /친구 에서 수락할 수 있습니다.`
      );
    } else if (result.status === "accepted") {
      // invite+mutual(동시 상호신청)이든 accept 든, 알림을 받아야 하는 쪽은 언제나 상대(target)다.
      void notifyMinecraftPlayer(
        target.minecraft_uuid || "",
        result.mutual
          ? `${actorName} 님과 서로 친구 요청을 보내 바로 친구가 됐어요!`
          : `${actorName} 님이 친구 요청을 수락했어요.`
      );
    }

    // 차단이 아니어도 rev 를 올려 두면, 이후 리시드가 친구 변경까지 한 번에 반영한다(비용 무시 가능).
    void propagate([actor.id, target.id]);

    return NextResponse.json({
      success: true,
      status: result.status,
      mutual: result.mutual,
      target_uuid: target.minecraft_uuid,
      target_name: targetName,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in social/friend:", msg);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
