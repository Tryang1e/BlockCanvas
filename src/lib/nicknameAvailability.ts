import { prisma } from "@/lib/prisma";
import { getAllPresence } from "@/lib/presence";
import { sameMinecraftUuid } from "@/lib/minecraftUuid";

/**
 * 상점 닉네임이 다른 계정과 헷갈리는지 — 코인을 빼기 전에 검사해 거부 사유를 돌려준다(겹치지 않으면 null).
 *
 * 인게임 적용(/api/cmi/nick → CMIUser.setNickName)은 CMI /nick 의 PreventRealNames·사용 중 검사를 건너뛴다.
 * 여기서 막지 않으면 이름으로 대상을 고르는 명령(/돈 보내기 <닉> 등)이 엉뚱한 계정을 집을 수 있다.
 *  1) 다른 계정이 이미 쓰는 표시 닉 — 웹 사본(minecraft_nick) + 지금 접속 중인 플레이어의 CMI 닉
 *  2) 다른 유저의 마인크래프트 계정명 — 웹 연동 계정(minecraft_username) + 지금 접속 중인 플레이어.
 *     자기 계정명은 비교 대상에서 빠져 있어 허용된다.
 * 비교 규칙은 이름 해석기(minecraftResolve)와 같다 — 앞뒤 공백 제거 + 대소문자 무시.
 * ⚠ 웹이 모르는 계정명(웹 연동도 안 했고 지금 접속도 안 한 플레이어)은 막지 못한다.
 */
export async function nicknameConflictReason(
  nick: string,
  self: { id: string; minecraft_uuid: string },
): Promise<string | null> {
  const key = nick.trim().toLowerCase();
  const same = (name: string | null | undefined) => (name ?? "").trim().toLowerCase() === key;

  const others = (await prisma.profile.findMany({
    where: { OR: [{ minecraft_nick: { not: null } }, { minecraft_username: { not: null } }] },
    select: { id: true, minecraft_username: true, minecraft_nick: true },
  })).filter((stored) => stored.id !== self.id);
  const liveOthers = Object.values(getAllPresence())
    .flatMap((server) => server.players)
    .filter((player) => !sameMinecraftUuid(player.uuid, self.minecraft_uuid));

  if (others.some((stored) => same(stored.minecraft_nick)) || liveOthers.some((player) => same(player.nick))) {
    return "이미 다른 계정이 사용 중인 닉네임이에요.";
  }
  if (others.some((stored) => same(stored.minecraft_username)) || liveOthers.some((player) => same(player.name))) {
    return "다른 유저의 마인크래프트 계정명과 같은 닉네임은 사용할 수 없어요.";
  }
  return null;
}
