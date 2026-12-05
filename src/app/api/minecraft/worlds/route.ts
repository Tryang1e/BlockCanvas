import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature } from "@/lib/minecraft";
import { resolveInvitedWorldIds } from "@/lib/worldInvites";
import { resolveMinecraftIdentity } from "@/lib/minecraftResolve";
import { canModerate } from "@/lib/roles";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

export const runtime = "nodejs";

// 인게임 /월드 명령용 — 플레이어가 입장 가능한 월드 목록(소유 + 초대, active + 폴더 존재).
// 플러그인(BlockCanvasLink)이 /월드 입력 시 HMAC 서명하여 호출하고, 응답을 클릭형 채팅 목록으로 보여준다.
//   POST { uuid } → { success, linked, dashboard_url, quota_state, worlds: [{ folder, name, role, status }] }
//   POST { uuid, target } → 위와 동일하되 target 닉네임 유저의 목록(+ target 필드). 관리자/스태프 전용(/월드 <닉네임>).
// 폴더명(mv_world = w_<해시>)은 인게임에서 역산할 수 없으므로 웹이 입장 가능한 목록을 내려준다.
// 입장 모델: 탐방은 자유(소유/초대 모두 가능), 빌드만 플러그인 access 로 제한.
//
// 비활성(archived) 월드: 서버에서 내려가 입장은 불가하지만 **목록에서 숨기지 않는다**. 쿼터 초과로 자동
// 비활성화되면 인게임에선 월드가 그냥 사라진 것처럼 보여 원인을 알 수 없기 때문이다(사장님 지적).
// status="archived" 로 내려보내 GUI 가 '비활성화' 표시 + 웹에서 정리 안내를 띄우고, 입장/정보 클릭은
// 플러그인이 막는다. 초대(멤버) 월드는 남의 사정이라 활성만 보낸다.
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { uuid, target } = JSON.parse(rawBody) ?? {};
    if (!uuid || typeof uuid !== "string") {
      return NextResponse.json({ success: false, error: "Missing uuid" }, { status: 400 });
    }

    const requester = await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } },
    });
    if (!requester) {
      // 웹 계정 미연동 — 인게임에서 /웹연동 안내를 띄울 수 있도록 success:false + linked:false
      return NextResponse.json({ success: false, linked: false });
    }

    // /월드 <닉네임> — 다른 유저의 월드 목록 조회. 권한은 요청자 role 의 canModerate(admin+manager) 로 검증(역할 SSOT).
    let profile = requester;
    let targetName: string | null = null;
    if (typeof target === "string" && target.trim()) {
      if (!canModerate(requester.role)) {
        // 영문 오타(/월드 tpp 등)도 이 경로로 오므로, 일반 유저가 봐도 상황을 알 수 있게 안내
        return NextResponse.json({ success: false, error: "닉네임 조회(/월드 <닉네임>)는 관리자 전용입니다. 내 목록은 /월드 로 확인하세요." });
      }
      const wanted = target.trim();
      const identity = await resolveMinecraftIdentity(wanted);
      const found = identity
        ? await prisma.profile.findUnique({ where: { minecraft_uuid: identity.uuid } })
        : null;
      if (!found) {
        return NextResponse.json({ success: false, error: `'${wanted}' 닉네임의 연동 계정을 찾을 수 없습니다.` });
      }
      profile = found;
      targetName = found.minecraft_nick || found.minecraft_username;
    }

    const [owned, invitedIds] = await Promise.all([
      prisma.minecraftWorld.findMany({
        where: { owner_id: profile.id, status: { in: ["active", "archived"] }, mv_world: { not: null } },
        select: { mv_world: true, name: true, status: true },
        orderBy: { last_active_at: "desc" },
      }),
      // uuid 또는 닉네임(초대 당시 미연동으로 uuid 가 빈 항목)으로 매칭 + uuid 자가치유 백필
      resolveInvitedWorldIds({
        profileId: profile.id,
        uuid: profile.minecraft_uuid,
        username: profile.minecraft_username,
        nickname: profile.minecraft_nick,
        activeOnly: true,
      }),
    ]);
    const invited = invitedIds.size
      ? await prisma.minecraftWorld.findMany({
          where: { id: { in: [...invitedIds] }, status: "active", mv_world: { not: null } },
          select: { mv_world: true, name: true },
        })
      : [];

    // 활성 → 비활성 순. 비활성을 뒤로 몰아 GUI 앞쪽 슬롯이 입장 가능한 월드로 채워지게 한다.
    const ownedActive = owned.filter((w) => w.status === "active");
    const ownedArchived = owned.filter((w) => w.status !== "active");
    const worlds = [
      ...ownedActive.map((w) => ({ folder: w.mv_world as string, name: w.name, role: "owner", status: "active" })),
      ...invited.map((w) => ({ folder: w.mv_world as string, name: w.name, role: "member", status: "active" })),
      ...ownedArchived.map((w) => ({ folder: w.mv_world as string, name: w.name, role: "owner", status: "archived" })),
    ].filter((w) => w.folder);

    return NextResponse.json({
      success: true,
      linked: true,
      dashboard_url: `https://${profile.creator_name}.craftopia.work/minecraft`,
      quota_state: profile.world_quota_state || "ok", // ok|warned|locked — 비활성화 사유 안내(GUI lore)
      archived_total: ownedArchived.length,
      ...(targetName ? { target: targetName } : {}),
      worlds,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
