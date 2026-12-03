import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature, plotCacheId } from "@/lib/minecraft";
import { resolveMinecraftIdentity } from "@/lib/minecraftResolve";
import { canonicalMinecraftUuid, minecraftUuidVariants } from "@/lib/minecraftUuid";

/**
 * POST /api/minecraft/sync  (역방향 동기화 webhook)
 *
 * 마인크래프트(BlockCanvasLink) 플러그인이 인게임 변경을 웹으로 push 한다:
 *  - 플롯 멤버/소유자 변경 → 해당 플롯 캐시 갱신
 *  - 소유권 양도 수락/거절(/플롯 수락·거절 또는 웹 대시보드) → PendingTransfer status 갱신
 *
 * Body: {
 *   plot_id: string, world?: string, owner_uuid?: string|null,
 *   alias?: string, members?: {uuid,name}[], trusted?: {uuid,name}[],
 *   transfer_resolved?: { accepted: boolean, target_uuid?: string }
 * }
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json(
        { error: "Unauthorized: Invalid signature or expired timestamp." },
        { status: 401 }
      );
    }

    const body = JSON.parse(rawBody);
    const { plot_id, world, owner_uuid, alias, members, trusted, x, z, auction_price, transfer_resolved, transfer_registered } = body ?? {};

    if (!plot_id || String(plot_id).length > 64) {
      return NextResponse.json({ error: "Bad Request: Missing plot_id." }, { status: 400 });
    }

    // 플롯 캐시 키는 (world, plotId) 복합 — 같은 plotId 가 여러 플롯월드에 있어도 충돌하지 않게.
    const w = typeof world === "string" && world && world.length <= 64 ? world : "world";
    const cacheId = plotCacheId(w, plot_id);

    // 1) 소유자 UUID → 웹 프로필 매핑
    const ownerProfile = owner_uuid
      ? await prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(String(owner_uuid)) } } })
      : null;

    // 2) 플롯 캐시 갱신 (id="<world>:<plotId>" 가 PK 이므로 소유자가 바뀌면 행이 자연스럽게 새 주인으로 이전됨)
    if (ownerProfile) {
      const data = {
        owner_id: ownerProfile.id,
        plot_id: String(plot_id),
        world: w,
        alias: typeof alias === "string" && alias ? alias : null,
        center_x: typeof x === "number" ? x : null,
        center_z: typeof z === "number" ? z : null,
        auction_price: typeof auction_price === "number" ? auction_price : null,
        members: JSON.stringify(Array.isArray(members) ? members : []),
        trusted_players: JSON.stringify(Array.isArray(trusted) ? trusted : []),
      };
      await prisma.minecraftPlot.upsert({
        where: { id: cacheId },
        update: data,
        create: { id: cacheId, ...data },
      });
    } else {
      // 소유자가 웹 유저가 아니거나 소유자 없음 → 캐시에서 제거
      await prisma.minecraftPlot.deleteMany({ where: { id: cacheId } });
    }

    // 2.5) 인게임 발 양도 등록 반영 — 플롯 정보 GUI 등 인게임에서 양도 대기가 등록되면 웹 PendingTransfer 로도
    //      기록해 양수인이 웹 알림함에서 수락/거절할 수 있게 한다. 같은 플롯의 기존 pending 을 정리 후 재생성하므로
    //      웹 발 양도(웹이 이미 행 생성)와도 중복 없이 단일 행으로 수렴한다(웹 신청 경로와 동일한 정리 규칙).
    if (transfer_registered && typeof transfer_registered === "object") {
      const fromUuid = typeof transfer_registered.from_uuid === "string" ? transfer_registered.from_uuid : null;
      const targetUuid = typeof transfer_registered.target_uuid === "string"
        ? canonicalMinecraftUuid(transfer_registered.target_uuid)
        : null;
      const targetName = typeof transfer_registered.target_name === "string"
        ? transfer_registered.target_name.trim().slice(0, 32)
        : "";
      const fromProfile = fromUuid
        ? await prisma.profile.findFirst({
            where: { minecraft_uuid: { in: minecraftUuidVariants(fromUuid) } },
            select: { id: true, minecraft_username: true, minecraft_nick: true, creator_name: true },
          })
        : null;
      const resolvedTarget = !targetUuid && targetName ? await resolveMinecraftIdentity(targetName) : null;
      const resolvedTargetUuid = targetUuid || canonicalMinecraftUuid(resolvedTarget?.uuid) || null;
      const targetProfile = resolvedTargetUuid
        ? await prisma.profile.findFirst({
            where: { minecraft_uuid: { in: minecraftUuidVariants(resolvedTargetUuid) } },
            select: { id: true, minecraft_username: true, minecraft_nick: true },
          })
        : null;
      const targetDisplayName = targetProfile?.minecraft_nick || targetProfile?.minecraft_username || targetName;
      if (fromProfile && targetDisplayName && resolvedTargetUuid) {
        await prisma.$transaction([
          prisma.pendingTransfer.deleteMany({ where: { plot_id: String(plot_id), world: w, status: "pending" } }),
          prisma.pendingTransfer.create({
            data: {
              plot_id: String(plot_id),
              world: w,
              from_id: fromProfile.id,
              target_name: targetDisplayName,
              target_uuid: resolvedTargetUuid,
              status: "pending",
            },
          }),
        ]);
        // 수신자 웹 알림함 — 미연동 유저면 조용히 생략(웹 신청 경로와 동일한 best-effort)
        try {
          if (targetProfile) {
            const sender = fromProfile.minecraft_nick || fromProfile.minecraft_username || fromProfile.creator_name || "누군가";
            await prisma.notification.create({
              data: {
                recipient_id: targetProfile.id,
                sender_name: "system",
                category: "minecraft",
                title: `플롯 ${plot_id} 양도 요청`,
                body: `${sender} 님이 플롯 ${plot_id}(${w})의 소유권을 회원님에게 넘기려 합니다. 건축 대시보드 또는 인게임 /플롯 수락 으로 수락·거절하세요.`,
              },
            });
          }
        } catch { /* best-effort */ }
      }
    }

    // 3) 양도 결과 반영 (/플롯 수락·거절 또는 웹 대시보드 수락·거절·만료) — world 한정으로 정확한 플롯의 양도만 갱신
    if (transfer_resolved && typeof transfer_resolved === "object") {
      // 신규 계약은 status 문자열, 구버전 호환으로 accepted 불리언도 허용
      const raw = String(
        transfer_resolved.status ?? (transfer_resolved.accepted ? "accepted" : "rejected")
      );
      const status = ["accepted", "rejected", "expired"].includes(raw) ? raw : "rejected";
      await prisma.pendingTransfer.updateMany({
        where: { plot_id, world: w, status: "pending" },
        data: { status },
      });
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in minecraft sync:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
