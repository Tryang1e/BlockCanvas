"use server";

import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { sessionProfile } from "@/lib/server-auth";
import { logWorld } from "@/lib/worldManage";
import { mapTilesEnabled } from "@/lib/map-tiles/server";

// 개인 월드 지도의 링크 공유(소유자 전용). 링크(/map/s/{token})를 받은 사람은 로그인 없이 그 월드의 웹 지도를
// 둘러보기만 한다(지도 말고는 아무것도 열리지 않는다). 링크가 열리는 조건은 src/lib/native-map/catalog.ts
// getSharedMapWorld: 활성 월드·같은 폴더의 다른 활성 월드 없음·탐방 정지 아님·링크를 만든 소유자가 아직 소유자.

type ShareState = { success: true; token: string | null } | { success: false; error: string };

const notFound = (): ShareState => ({ success: false, error: "월드를 찾을 수 없습니다." });
const failed = (): ShareState => ({ success: false, error: "링크 공유를 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요." });

/** 로그인한 사람이 소유한 월드만(다른 사람의 월드는 있는지도 알려 주지 않는다). */
async function ownWorld(worldId: unknown) {
  if (typeof worldId !== "string" || !worldId) return null;
  const profile = await sessionProfile();
  if (!profile) return null;
  const world = await prisma.minecraftWorld.findUnique({
    where: { id: worldId },
    select: { id: true, owner_id: true, name: true, status: true, mv_world: true, explore_suspended: true },
  });
  return world && world.owner_id === profile.id ? { profile, world } : null;
}

/** 지금 켜져 있는 링크(꺼져 있으면 null). 예전 소유자가 만든 링크는 지금 소유자의 것이 아니라 꺼진 것으로 본다. */
export async function getWorldMapShare(worldId: string): Promise<ShareState> {
  try {
    const owned = await ownWorld(worldId);
    if (!owned) return notFound();
    const share = await prisma.worldMapShare.findUnique({ where: { world_id: owned.world.id } });
    return { success: true, token: share && share.owner_id === owned.profile.id ? share.token : null };
  } catch (error) {
    console.error("[worldMapShare] 링크 조회 실패:", error);
    return failed();
  }
}

/**
 * 링크 공유를 켠다(이미 켜져 있으면 그 링크를 그대로 돌려준다). `renew` 면 새 링크로 바꾼다 — 옛 링크는 그때부터 안 열린다.
 * 활성 월드(폴더가 있는)만, 관리자가 탐방 공유를 정지하지 않은 월드만, 웹 지도(BLOCKCANVAS_MAP_TILES)가 켜져 있을 때만.
 */
export async function shareWorldMap(worldId: string, renew = false): Promise<ShareState> {
  try {
    const owned = await ownWorld(worldId);
    if (!owned) return notFound();
    const { profile, world } = owned;
    if (!mapTilesEnabled()) return { success: false, error: "지금은 웹 지도가 꺼져 있어 링크를 만들 수 없습니다." };
    if (world.status !== "active" || !world.mv_world) return { success: false, error: "활성 월드만 지도 링크를 공유할 수 있습니다." };
    if (world.explore_suspended) return { success: false, error: "관리자가 이 월드의 공유를 정지해 링크를 만들 수 없습니다." };
    const existing = await prisma.worldMapShare.findUnique({ where: { world_id: world.id } });
    const mine = !!existing && existing.owner_id === profile.id;
    if (mine && renew !== true) return { success: true, token: existing.token };
    // 24바이트 무작위 → base64url 32자(src/lib/map-tiles/share.ts isMapShareToken).
    const token = randomBytes(24).toString("base64url");
    await prisma.worldMapShare.upsert({
      where: { world_id: world.id },
      create: { world_id: world.id, owner_id: profile.id, token },
      update: { owner_id: profile.id, token, created_at: new Date() },
    });
    await logWorld(profile.creator_name, "WORLD_MAP_SHARE", `${mine ? "지도 링크 새로 만듦" : "지도 링크 공유 켬"}: ${world.name}`);
    return { success: true, token };
  } catch (error) {
    console.error("[worldMapShare] 링크 공유 실패:", error);
    return failed();
  }
}

/** 링크 공유를 끈다(이미 꺼져 있으면 아무것도 하지 않는다). 월드 상태와 상관없이 언제든 끌 수 있다. */
export async function unshareWorldMap(worldId: string): Promise<ShareState> {
  try {
    const owned = await ownWorld(worldId);
    if (!owned) return notFound();
    const { count } = await prisma.worldMapShare.deleteMany({ where: { world_id: owned.world.id } });
    if (count) await logWorld(owned.profile.creator_name, "WORLD_MAP_SHARE", `지도 링크 공유 끔: ${owned.world.name}`);
    return { success: true, token: null };
  } catch (error) {
    console.error("[worldMapShare] 링크 공유 끄기 실패:", error);
    return failed();
  }
}
