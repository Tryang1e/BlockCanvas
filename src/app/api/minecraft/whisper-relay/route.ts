import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature, deliverCrossServerWhisper } from "@/lib/minecraft";
import { prisma } from "@/lib/prisma";
import { findPlayerByName, findPlayerByUuid } from "@/lib/presence";
import { isPairBlocked } from "@/lib/social";
import { isKnownMcServerId, MC_SERVER_LABELS } from "@/lib/mcServers";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/whisper-relay
 * 크로스서버 귓속말 — 발신 서버 플러그인(WhisperService)이 "로컬에 없는 대상"에게 보낸
 * /msg 를 HMAC 서명으로 중계 요청한다.
 * body: { from_uuid, from_name, target?, target_uuid?, message, server_id? }
 *  - target: 계정명 또는 CMI 닉(프레즌스 하트비트의 name/nick 과 대소문자 무관 대조)
 *  - target_uuid: /r(답장) 경로 — 닉변과 무관하게 UUID 로 대상 지정(target 보다 우선)
 * 응답: { success, delivered, reason?, target_uuid?, target_name?, target_server_label? }
 *  reason: offline(전 서버에 없음) | blocked(수신 거부) | same-server(발신 서버에 있음 — 로컬로 처리)
 *  | unreachable(대상 서버 전달 실패)
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as {
      from_uuid?: unknown; from_name?: unknown; target?: unknown; target_uuid?: unknown; message?: unknown; server_id?: unknown;
    };
    const fromUuid = typeof body?.from_uuid === "string" ? body.from_uuid.trim() : "";
    const fromName = typeof body?.from_name === "string" ? body.from_name.trim() : "";
    const target = typeof body?.target === "string" ? body.target.trim() : "";
    const targetUuid = typeof body?.target_uuid === "string" ? body.target_uuid.trim() : "";
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    const originServerId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";
    if (!fromUuid || (!target && !targetUuid) || !message) {
      return NextResponse.json({ error: "Bad Request: from_uuid/target(or target_uuid)/message required." }, { status: 400 });
    }

    // 대상 해석 — UUID(답장) 우선, 아니면 전 서버 프레즌스에서 계정명/닉으로 탐색.
    const found = targetUuid ? findPlayerByUuid(targetUuid) : findPlayerByName(target);
    if (!found) {
      return NextResponse.json({ success: true, delivered: false, reason: "offline" });
    }
    if (found.serverId === originServerId) {
      // 발신 서버에 있는 대상 — 로컬 경로가 처리해야 함(하트비트 지연 등 경계 케이스). 플러그인이 로컬 재시도.
      return NextResponse.json({ success: true, delivered: false, reason: "same-server" });
    }

    // 수신 거부 판정(웹 권위 사본) — 두 가지를 함께 본다:
    //  ① 대상이 "귓속말 받지 않기"를 켰는가(block_whispers)
    //  ② 발신자와 대상이 개인 차단(/차단) 관계인가 — ⚠ 마크 서버 캐시가 아니라 DB 직조회다.
    //     수신 서버의 시드가 실패했거나 push 가 유실된 상태에서도 크로스서버 귓속말은 절대 새지 않게 한다.
    //  두 경우 모두 같은 reason("blocked")으로 내린다 — 구분해서 알려주면 "쟤가 날 차단했구나"를
    //  확정할 수 있는 오라클이 되어 보복을 유발한다(로컬 경로도 같은 문구를 쓴다).
    const [targetProfile, fromProfile] = await Promise.all([
      prisma.profile.findFirst({
        where: { minecraft_uuid: { in: minecraftUuidVariants(found.player.uuid) } },
        select: { id: true, block_whispers: true },
      }),
      prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(fromUuid) } }, select: { id: true } }),
    ]);
    const socialBlocked =
      !!targetProfile && !!fromProfile && (await isPairBlocked(fromProfile.id, targetProfile.id));
    if (targetProfile?.block_whispers || socialBlocked) {
      return NextResponse.json({
        success: true,
        delivered: false,
        reason: "blocked",
        target_uuid: found.player.uuid,
        target_name: found.player.nick || found.player.name,
      });
    }

    const res = await deliverCrossServerWhisper(found.serverId, {
      target_uuid: found.player.uuid,
      from_uuid: fromUuid,
      from_name: fromName || "플레이어",
      from_server_label: MC_SERVER_LABELS[originServerId],
      message,
    });
    if (!res.delivered) {
      return NextResponse.json({
        success: true,
        delivered: false,
        reason: res.blocked ? "blocked" : "unreachable",
        ...(res.blocked ? { target_name: found.player.nick || found.player.name } : {}),
      });
    }
    return NextResponse.json({
      success: true,
      delivered: true,
      target_uuid: found.player.uuid,
      target_name: found.player.nick || found.player.name,
      target_server_label: MC_SERVER_LABELS[found.serverId],
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in whisper-relay:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
