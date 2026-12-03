import { prisma } from "@/lib/prisma";
import { canonicalMinecraftUuid } from "@/lib/minecraftUuid";
import type { McServerId } from "@/lib/mcServers";

export type WorldPresencePlayer = { uuid: string; world?: string | null };

// 15초 하트비트마다 방문을 확인하되 같은 월드의 DB 쓰기는 5분에 한 번만 한다.
const ACTIVITY_INTERVAL_MS = 5 * 60 * 1000;

function trustedUuids(json: string | null): Set<string> {
  const uuids = new Set<string>();
  try {
    const members: unknown = JSON.parse(json || "[]");
    if (!Array.isArray(members)) return uuids;
    for (const member of members) {
      if (!member || typeof member !== "object" || typeof member.uuid !== "string") continue;
      const uuid = canonicalMinecraftUuid(member.uuid);
      if (uuid) uuids.add(uuid);
    }
  } catch { /* 손상된 초대 목록은 소유자의 사용 기록에 영향을 주지 않는다. */ }
  return uuids;
}

/**
 * 서명이 검증된 메인 서버 프레즌스를 월드 사용일에 반영한다.
 * 소유자/초대 멤버가 실제 머무는 활성 월드만 갱신한다. 탐방객이나 다른 서버의 동명 월드는 제외.
 * 성공 캐시를 두지 않아 DB 실패는 다음 하트비트에서 재시도하고, 계속 머무는 경우에도 갱신한다.
 */
export async function recordWorldActivity(
  serverId: McServerId,
  players: readonly WorldPresencePlayer[],
  now = new Date(),
): Promise<void> {
  if (serverId !== "main") return;
  const visitors = new Map<string, Set<string>>();
  for (const player of players) {
    const uuid = canonicalMinecraftUuid(player.uuid);
    const world = player.world?.trim();
    if (!uuid || !world) continue;
    const present = visitors.get(world) ?? new Set<string>();
    present.add(uuid);
    visitors.set(world, present);
  }
  if (!visitors.size) return;

  const stale = {
    OR: [
      { last_active_at: null },
      { last_active_at: { lte: new Date(now.getTime() - ACTIVITY_INTERVAL_MS) } },
    ],
  };
  const worlds = await prisma.minecraftWorld.findMany({
    where: { status: "active", mv_world: { in: [...visitors.keys()] }, ...stale },
    select: {
      id: true,
      mv_world: true,
      trusted_players: true,
      owner: { select: { minecraft_uuid: true } },
    },
  });
  const activeIds = worlds.filter((world) => {
    const present = visitors.get(world.mv_world!);
    if (!present) return false;
    const ownerUuid = canonicalMinecraftUuid(world.owner.minecraft_uuid);
    if (ownerUuid && present.has(ownerUuid)) return true;
    return [...trustedUuids(world.trusted_players)].some((uuid) => present.has(uuid));
  }).map((world) => world.id);
  if (!activeIds.length) return;

  // 조회 뒤 웹 열람/다른 하트비트가 갱신했거나 보관된 월드를 덮어쓰지 않는다.
  await prisma.minecraftWorld.updateMany({
    where: { id: { in: activeIds }, status: "active", ...stale },
    data: { last_active_at: now },
  });
}
