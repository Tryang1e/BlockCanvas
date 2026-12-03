import { prisma } from "@/lib/prisma";
import { minecraftUuidVariants, sameMinecraftUuid } from "@/lib/minecraftUuid";

type StoredMember = Record<string, unknown> & { uuid?: unknown; name?: unknown };

/**
 * UUID가 붙은 현재 상태 JSON의 표시 이름만 갱신한다.
 * 이름만 같은 레코드는 절대 건드리지 않아 닉 재사용에 따른 권한 오염을 막는다.
 */
function rewriteMemberNames(value: string | null, uuid: string, displayName: string): string | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return null;
    let changed = false;
    const next = parsed.map((raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const member = raw as StoredMember;
      if (typeof member.uuid !== "string" || !sameMinecraftUuid(member.uuid, uuid)) return raw;
      if (member.name === displayName) return raw;
      changed = true;
      return { ...member, name: displayName };
    });
    return changed ? JSON.stringify(next) : null;
  } catch {
    return null;
  }
}

/**
 * 현재 상태 테이블에 저장된 이름 사본을 UUID 기준으로 재조정한다.
 * 감사 로그·채팅처럼 과거 시점의 이름을 보존해야 하는 이력 테이블은 의도적으로 제외한다.
 */
export async function refreshMinecraftIdentitySnapshots(opts: {
  uuid: string;
  username: string;
  nickname: string | null;
}): Promise<void> {
  const variants = minecraftUuidVariants(opts.uuid);
  if (variants.length === 0) return;
  const displayName = opts.nickname || opts.username;
  const containsUuid = variants.map((uuid) => ({ trusted_players: { contains: uuid } }));

  const [worlds, plots] = await Promise.all([
    prisma.minecraftWorld.findMany({
      where: { trusted_players: { not: null }, OR: containsUuid },
      select: { id: true, trusted_players: true },
    }),
    prisma.minecraftPlot.findMany({
      where: {
        OR: [
          ...variants.map((uuid) => ({ trusted_players: { contains: uuid } })),
          ...variants.map((uuid) => ({ members: { contains: uuid } })),
        ],
      },
      select: { id: true, trusted_players: true, members: true },
    }),
  ]);

  for (const world of worlds) {
    const trusted = rewriteMemberNames(world.trusted_players, opts.uuid, displayName);
    if (!trusted) continue;
    const result = await prisma.minecraftWorld.updateMany({
      where: { id: world.id, trusted_players: world.trusted_players },
      data: { trusted_players: trusted },
    });
    if (result.count !== 1) throw new Error(`World identity snapshot changed concurrently: ${world.id}`);
  }

  for (const plot of plots) {
    const trusted = rewriteMemberNames(plot.trusted_players, opts.uuid, displayName);
    const members = rewriteMemberNames(plot.members, opts.uuid, displayName);
    if (!trusted && !members) continue;
    const result = await prisma.minecraftPlot.updateMany({
      where: { id: plot.id, trusted_players: plot.trusted_players, members: plot.members },
      data: {
        ...(trusted ? { trusted_players: trusted } : {}),
        ...(members ? { members } : {}),
      },
    });
    if (result.count !== 1) throw new Error(`Plot identity snapshot changed concurrently: ${plot.id}`);
  }

  await Promise.all([
    prisma.pendingTransfer.updateMany({
      where: { target_uuid: { in: variants }, status: "pending" },
      data: { target_name: displayName },
    }),
    prisma.projectServerMember.updateMany({
      where: { minecraft_uuid: { in: variants } },
      data: { minecraft_username: displayName },
    }),
  ]);
}
