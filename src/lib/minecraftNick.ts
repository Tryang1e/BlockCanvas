import { prisma } from "@/lib/prisma";
import type { PresencePlayer } from "@/lib/presence";
import { normalizeMinecraftUuid } from "@/lib/minecraftUuid";
import { refreshMinecraftIdentitySnapshots } from "@/lib/minecraftIdentitySnapshots";

/**
 * UUID를 기준으로 실제 계정명과 인게임 표시 닉(CMI nick) 사본 유지.
 *
 * 닉네임 변경권으로 바꾼 이름은 CMI 에만 적용되고 웹 DB 엔 남지 않았다(shopPurchase 는 감사 로그만 남긴다).
 * 그런데 프레즌스 하트비트가 <b>이미 60초마다 nick 을 실어 보내고 있어서</b>, 플러그인을 건드리지 않고도
 * 그 값을 Profile 에 복사해 둘 수 있다. 카드·표시용으로 "인게임에서 보이는 그 이름"을 쓰려면 이 사본이 필요하다.
 *
 * ⚠ 플러그인은 nick 이 IGN 과 <b>다를 때만</b> 보낸다 → 하트비트에 nick 이 없으면 "닉을 안 쓰는 상태"이므로
 *   저장된 값을 지워야 한다. 안 지우면 닉을 원래대로 되돌린 사람이 옛 닉으로 계속 표시된다.
 *
 * ⚠ 60초마다 접속자 수만큼 UPDATE 를 날릴 수는 없다 → 마지막으로 본 값을 메모리에 들고 <b>바뀐 사람만</b> 쓴다.
 *   웹 재시작 직후 1회는 전원 기록될 수 있으나(캐시가 비어 있어서) 그 뒤로는 조용하다.
 */

const g = globalThis as unknown as { __bcNickSeen?: Map<string, string> };

/** uuid → 마지막으로 반영한 "계정명\0닉". 메모리 캐시라 재시작 시 비워진다(무해). */
function seen(): Map<string, string> {
  if (!g.__bcNickSeen) g.__bcNickSeen = new Map();
  return g.__bcNickSeen;
}

function safeMinecraftUsername(value: string): string | null {
  const name = value.trim();
  return /^[A-Za-z0-9_]{3,16}$/.test(name) ? name : null;
}

function safeDisplayNick(value: string | undefined, username: string): string | null {
  if (!value) return null;
  const nick = value.trim();
  if (!nick || nick.toLowerCase() === username.toLowerCase()) return null;
  if (nick.length > 32 || /[\u0000-\u001f\u007f]/.test(nick)) return null;
  return nick;
}

/**
 * 서명된 하트비트의 UUID를 권위 키로 삼아 실제 계정명 + 표시 닉 사본을 맞춘다.
 * 이름으로 UUID를 역추정하지 않으며, DB 쓰기 성공 뒤에만 캐시해 실패 시 다음 하트비트에서 재시도한다.
 */
export async function syncMinecraftIdentitiesFromPresence(players: PresencePlayer[]): Promise<void> {
  if (!Array.isArray(players) || players.length === 0) return;
  const cache = seen();
  const profiles = await prisma.profile.findMany({
    where: { minecraft_uuid: { not: null } },
    select: { id: true, minecraft_uuid: true, minecraft_username: true, minecraft_nick: true },
  });
  const profileByUuid = new Map(
    profiles
      .filter((profile) => profile.minecraft_uuid)
      .map((profile) => [normalizeMinecraftUuid(profile.minecraft_uuid), profile] as const)
  );
  let firstError: unknown = null;

  for (const p of players) {
    if (!p?.uuid) continue;
    const normalizedUuid = normalizeMinecraftUuid(p.uuid);
    const profile = profileByUuid.get(normalizedUuid);
    if (!profile) continue;
    const username = safeMinecraftUsername(p.name);
    if (!username) continue; // 비정상 하트비트 값으로 DB 신원을 덮지 않는다.
    const nick = safeDisplayNick(p.nick, username);
    const key = `${username.toLowerCase()}\u0000${nick ?? ""}`;
    if (cache.get(normalizedUuid) === key) continue; // 안 바뀜 — 대부분 여기서 끝난다
    try {
      // 현재 실제 계정명을 다른 UUID의 오래된 스냅샷이 들고 있으면 제거한다.
      // 이름 재사용 시 두 UUID가 같은 계정명으로 검색되는 것을 막고, 권위 UUID는 절대 변경하지 않는다.
      const staleIds = profiles
        .filter(
          (candidate) =>
            candidate.id !== profile.id &&
            (candidate.minecraft_username || "").toLowerCase() === username.toLowerCase()
        )
        .map((candidate) => candidate.id);
      const identityChanged =
        (profile.minecraft_username || "").toLowerCase() !== username.toLowerCase() ||
        (profile.minecraft_nick ?? "") !== (nick ?? "");
      if (identityChanged || staleIds.length) {
        await prisma.$transaction([
          ...(staleIds.length
            ? [prisma.profile.updateMany({ where: { id: { in: staleIds } }, data: { minecraft_username: null } })]
            : []),
          prisma.profile.update({
            where: { id: profile.id },
            data: { minecraft_username: username, minecraft_nick: nick },
          }),
        ]);
      }
      // 프로세스 재시작 후 최초 하트비트에도 실행해, 과거 누락된 이름 사본을 자동 복구한다.
      await refreshMinecraftIdentitySnapshots({ uuid: profile.minecraft_uuid!, username, nickname: nick });
      // DB 반영에 성공한 뒤에만 캐시한다. 실패하면 다음 하트비트에서 반드시 재시도한다.
      cache.set(normalizedUuid, key);
    } catch (error: unknown) {
      cache.delete(normalizedUuid);
      firstError ??= error;
    }
  }
  // 다른 플레이어 동기화는 계속 진행하되, 하나라도 실패했다면 호출부가 운영 로그에 남길 수 있게 알린다.
  if (firstError) throw firstError;
}

/** 구 호출부 호환 별칭. */
export const syncNicksFromPresence = syncMinecraftIdentitiesFromPresence;

/** 표시용 이름 — 인게임에서 보이는 이름이 1순위. 웹 닉(display_name/creator_name)은 쓰지 않는다. */
export function inGameName(p: { minecraft_nick?: string | null; minecraft_username?: string | null }): string {
  return (p.minecraft_nick || p.minecraft_username || "").trim();
}
