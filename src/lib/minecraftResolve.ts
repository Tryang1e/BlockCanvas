import { prisma } from "@/lib/prisma";
import { getAllPresence } from "@/lib/presence";
import { minecraftUuidVariants, sameMinecraftUuid } from "@/lib/minecraftUuid";

// 닉네임 → 마인크래프트 신원 해석 (월드 멤버 초대·스키매틱 공유 공용).

export type ResolvedMinecraftIdentity = {
  uuid: string;
  username: string | null;
  nickname: string | null;
};

/**
 * 계정명 또는 인게임 표시 닉(CMI nick) → 연동된 마인크래프트 신원.
 * 실제 계정명을 우선하고, 표시 닉은 정확히 한 계정에만 매칭될 때 사용한다.
 */
export async function resolveMinecraftIdentity(name: string): Promise<ResolvedMinecraftIdentity | null> {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  const profs = await prisma.profile.findMany({
    where: { minecraft_uuid: { not: null } },
    select: { minecraft_username: true, minecraft_nick: true, minecraft_uuid: true },
    orderBy: { last_seen_at: "desc" },
  });
  const toIdentity = (p: (typeof profs)[number]): ResolvedMinecraftIdentity | null =>
    p.minecraft_uuid
      ? { uuid: p.minecraft_uuid, username: p.minecraft_username, nickname: p.minecraft_nick }
      : null;

  // 서명된 현재 접속 정보의 실제 계정명은 가장 강한 이름 증거다.
  // CMI 표시 닉과 분리해 실제 계정명 일치가 있으면 그 UUID만 사용한다.
  const liveUsernameMatches = new Map<string, ResolvedMinecraftIdentity>();
  const liveNicknameMatches = new Map<string, ResolvedMinecraftIdentity>();
  for (const presence of Object.values(getAllPresence())) {
    if (!presence.online) continue;
    for (const player of presence.players) {
      const linked = profs.find((p) => sameMinecraftUuid(p.minecraft_uuid, player.uuid));
      if (!linked?.minecraft_uuid) continue;
      const liveIdentity: ResolvedMinecraftIdentity = {
        uuid: linked.minecraft_uuid,
        username: player.name.trim() || linked.minecraft_username,
        nickname: player.nick?.trim() || linked.minecraft_nick,
      };
      if (player.name.trim().toLowerCase() === n) liveUsernameMatches.set(linked.minecraft_uuid, liveIdentity);
      if ((player.nick || "").trim().toLowerCase() === n) liveNicknameMatches.set(linked.minecraft_uuid, liveIdentity);
    }
  }
  if (liveUsernameMatches.size > 1) return null;
  if (liveUsernameMatches.size === 1) return [...liveUsernameMatches.values()][0];

  // 오프라인 계정명 스냅샷은 중복/재사용 가능성을 고려해 유일할 때만 신뢰한다.
  const usernameMatches = profs.filter((p) => (p.minecraft_username || "").trim().toLowerCase() === n);
  if (usernameMatches.length > 1) return null;
  const usernameMatch = usernameMatches[0] ?? null;

  // 표시 닉도 현재 접속자/DB 각각 UUID가 하나일 때만 후보가 된다.
  if (liveNicknameMatches.size > 1) return null;
  const liveNicknameMatch = liveNicknameMatches.size === 1 ? [...liveNicknameMatches.values()][0] : null;
  if (usernameMatch && liveNicknameMatch && !sameMinecraftUuid(usernameMatch.minecraft_uuid, liveNicknameMatch.uuid)) {
    return null;
  }
  if (usernameMatch) return toIdentity(usernameMatch);
  if (liveNicknameMatch) return liveNicknameMatch;

  // CMI 는 같은 표시 닉을 허용할 수 있으므로 중복이면 임의의 계정에 권한을 주지 않는다.
  const nicknameMatches = profs.filter((p) => (p.minecraft_nick || "").trim().toLowerCase() === n);
  return nicknameMatches.length === 1 ? toIdentity(nicknameMatches[0]) : null;
}

/** 닉네임 → 마인크래프트 UUID 해석. 못 찾으면 null — 이름만 기록되고 추후 연동 시 매칭. */
export async function resolveMinecraftUuid(name: string): Promise<string | null> {
  return (await resolveMinecraftIdentity(name))?.uuid ?? null;
}

/** 플러그인 입력 UUID(대시 유무/대소문자 무관)로 연동 프로필을 찾는다. */
export async function resolveProfileByMinecraftUuid(uuid: string) {
  const variants = minecraftUuidVariants(uuid);
  if (variants.length === 0) return null;
  return prisma.profile.findFirst({ where: { minecraft_uuid: { in: variants } } });
}

/**
 * 닉네임 → 공유 대상 Profile(웹 가입 + 마크 연동된 유저).
 * 공유는 웹 대시보드에서 접근하므로 grantee 는 Profile(웹 계정)이 필수다.
 * 못 찾으면 null.
 */
export async function resolveGranteeProfile(name: string) {
  const uuid = await resolveMinecraftUuid(name);
  if (!uuid) return null;
  return prisma.profile.findFirst({
    where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } },
    select: { id: true, creator_name: true, minecraft_username: true, minecraft_nick: true, minecraft_uuid: true },
  });
}
