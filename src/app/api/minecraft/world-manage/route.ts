import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyInboundSignature, getMinecraftWorldInfo } from "@/lib/minecraft";
import { canModerate } from "@/lib/roles";
import {
  parseFlags,
  inviteMemberCore,
  kickMemberCore,
  setMemberPermCore,
  transferWorldCore,
  acceptTransferCore,
  cancelTransferCore,
  setGameruleCore,
  setSettingCore,
  setWorldBorderCore,
  setWorldBorderCenterCore,
  canManageSettings,
  backupCore,
  duplicateWorldCore,
  deleteCore,
  deactivateCore,
  createBasicCore,
  nextBasicWorldName,
  incomingTransfers,
  worldInfoSnapshot,
} from "@/lib/worldManage";
import { FLAT_PRESETS, CLASSIC_FLAT_SPEC, flatPreset, describeLayers, surfaceY } from "@/lib/flatPreset";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

export const runtime = "nodejs";

// 인게임 /월드 관리 명령(초대·추방·양도·수락·거절·설정·백업·삭제·비활성화·생성·정보) 통합 라우트.
//   POST { uuid, folder?, action, ... }  (HMAC)  → { success, ... } | { success:false, linked:false }
// 권한/소유권은 전부 여기서 판정(웹 SSOT). folder = 플레이어가 서 있는 월드(mv_world). 수락/거절은 worldId(수신함에서 전달).
// 실제 로직은 @/lib/worldManage 코어(웹 대시보드 액션과 동일)를 호출한다.
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const body = JSON.parse(rawBody) ?? {};
    const { uuid, folder, action, worldId } = body;
    if (!uuid || typeof uuid !== "string" || !action || typeof action !== "string") {
      return NextResponse.json({ success: false, error: "Missing uuid or action" }, { status: 400 });
    }

    const profile = await prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } } });
    if (!profile) {
      // 웹 계정 미연동 — 인게임에서 /웹연동 안내를 띄우도록 success:false + linked:false
      return NextResponse.json({ success: false, linked: false });
    }

    // ── folder 불필요 액션(현재 서 있는 월드와 무관) ────────────────────────────
    // 인게임 평지 지면 선택 GUI 가 열릴 때 목록을 받아간다 — 프리셋 정의는 웹(flatPreset.ts)이 단일 출처라
    // 프리셋을 추가·수정해도 플러그인 재배포 없이 인게임 메뉴가 따라온다.
    if (action === "flat-presets") {
      return NextResponse.json({
        success: true,
        presets: FLAT_PRESETS.map((p) => {
          const shown = p.spec ?? CLASSIC_FLAT_SPEC; // classic 은 spec=null(서버 기본) — 표시만 같은 층으로
          const top = surfaceY(shown); // 맨 위 블록의 y
          return {
            id: p.id,
            label: p.label,
            desc: p.desc,
            icon: p.icon,
            layers: describeLayers(shown),
            // 웹 편집기의 "지표 y=" 와 같은 값 = **서 있게 되는 높이**(맨 위 블록 +1). null = 공허(딛을 지면 없음).
            groundY: top === null ? null : top + 1,
          };
        }),
      });
    }
    if (action === "create") {
      const gen = body.generator === "wild" ? "wild" : "flat";
      const structures = !!body.structures; // 건축용이라 기본 OFF(인게임 생성 메뉴도 OFF 로 열린다)
      // 평지 지면 프리셋(인게임 GUI 선택). 모르는 id 는 조용히 기본 평지로 — 구 jar 호환.
      const preset = gen === "flat" && typeof body.preset === "string" ? flatPreset(body.preset) : null;
      const nick = profile.minecraft_username || profile.creator_name;
      const name = await nextBasicWorldName(profile.id, nick, gen);
      if (!name) return NextResponse.json({ success: false, error: "월드 이름 자동 생성에 실패했습니다. (보유 월드가 너무 많음)" });
      return NextResponse.json(await createBasicCore(profile, name, gen, null, structures, preset?.spec ?? null));
    }
    if (action === "transfer-inbox") {
      return NextResponse.json({ success: true, transfers: await incomingTransfers(profile) });
    }
    if (action === "transfer-accept") {
      if (!worldId || typeof worldId !== "string") return NextResponse.json({ success: false, error: "Missing worldId" }, { status: 400 });
      return NextResponse.json(await acceptTransferCore(profile, worldId));
    }
    if (action === "transfer-reject") {
      if (!worldId || typeof worldId !== "string") return NextResponse.json({ success: false, error: "Missing worldId" }, { status: 400 });
      return NextResponse.json(await cancelTransferCore(profile, worldId));
    }

    // ── folder(서 있는 월드) 기반 액션 ─────────────────────────────────────────
    if (!folder || typeof folder !== "string") {
      return NextResponse.json({ success: false, error: "Missing folder" }, { status: 400 });
    }
    const world = await prisma.minecraftWorld.findFirst({
      where: { mv_world: folder },
      include: { owner: { select: { creator_name: true, minecraft_username: true, minecraft_nick: true } } },
    });
    if (!world) {
      return NextResponse.json({ success: false, error: "이 명령은 개인 클라우드 월드 안에서만 사용할 수 있어요. (/월드 로 내 월드에 입장하세요)" });
    }

    switch (action) {
      case "invite":
        return NextResponse.json(await inviteMemberCore(profile, world.id, String(body.name ?? "")));
      case "kick":
        return NextResponse.json(await kickMemberCore(profile, world.id, String(body.name ?? "")));
      case "member-perm": // 인게임 유저 권한 GUI 토글 — 소유자 전용(코어가 검증), 웹 setMemberPermission 과 동일 코어
        return NextResponse.json(await setMemberPermCore(profile, world.id, String(body.name ?? ""), String(body.perm ?? ""), !!body.value));
      case "transfer":
        return NextResponse.json(await transferWorldCore(profile, world.id, String(body.name ?? "")));
      case "gamerule":
        return NextResponse.json(await setGameruleCore(profile, world.id, String(body.rule ?? ""), !!body.value));
      case "setting":
        return NextResponse.json(await setSettingCore(profile, world.id, String(body.key ?? ""), body.value));
      case "border":
        return NextResponse.json(await setWorldBorderCore(profile, world.id, body.size));
      case "border-center":
        return NextResponse.json(await setWorldBorderCenterCore(profile, world.id, { x: body.x, z: body.z }));
      case "border-center-player":
        return NextResponse.json(await setWorldBorderCenterCore(profile, world.id, { usePlayerLocation: true }));
      case "backup":
        return NextResponse.json(await backupCore(profile, world.id));
      case "duplicate":
        return NextResponse.json(await duplicateWorldCore(profile, world.id, String(body.name ?? "")));
      case "delete":
        return NextResponse.json(await deleteCore(profile, world.id));
      case "deactivate":
        return NextResponse.json(await deactivateCore(profile, world.id));
      case "info":
        return NextResponse.json(await worldInfoSnapshot(profile, world, canModerate(profile.role)));
      case "settings":
        return NextResponse.json(await settingsSnapshot(profile, world));
      default:
        return NextResponse.json({ success: false, error: "지원하지 않는 동작입니다." }, { status: 400 });
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

/** 설정 메뉴 렌더용 — 서버 라이브 값(게임룰/난이도/랜덤틱/시간/날씨/폭발방지)을 flags 캐시 위에 덮어 반환. canManageSettings 게이트(관리자는 남의 월드도 열린다 — 변경 코어와 같은 판정). */
async function settingsSnapshot(
  profile: { id: string; minecraft_uuid: string | null; role: string | null },
  world: { id: string; owner_id: string; trusted_players: string | null; mv_world: string | null; flags: string | null; name: string }
) {
  if (!canManageSettings(world, profile)) return { success: false as const, error: "설정 권한이 없습니다." };
  if (!world.mv_world) return { success: false as const, error: "아직 서버에 프로비저닝되지 않았습니다." };

  const info = await getMinecraftWorldInfo(world.mv_world);
  if (!info.success || !info.exists) {
    return { success: false as const, error: "서버에서 월드를 찾을 수 없습니다. (서버 연결/프로비저닝 확인)" };
  }
  const settings: Record<string, unknown> = { ...parseFlags(world.flags), ...(info.gamerules || {}) };
  if (info.difficulty !== undefined) settings.difficulty = info.difficulty;
  if (info.randomTickSpeed !== undefined) settings.randomTickSpeed = info.randomTickSpeed;
  if (info.time !== undefined) settings.time = info.time;
  if (info.weather !== undefined) settings.weather = info.weather;
  if (info.explosionBlocked !== undefined) settings.explosionBlocked = info.explosionBlocked;
  return { success: true as const, name: world.name, settings };
}
