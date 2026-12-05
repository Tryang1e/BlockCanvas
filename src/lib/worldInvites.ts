import { prisma } from "@/lib/prisma";
import { setMinecraftWorldAccess } from "@/lib/minecraft";
import { resolveMinecraftUuid } from "@/lib/minecraftResolve";
import { matchInvite } from "@/lib/worldInviteMatch";
import { parseTrusted } from "@/lib/worldPerms";
import { findPlayerByUuid } from "@/lib/presence";
import { sameMinecraftUuid } from "@/lib/minecraftUuid";

// 초대 차단 판정은 lib/social 의 isInviteBlocked 하나로 통합됐다(개인 차단 PlayerBlock 까지 함께 판정).
//  기존 isInviteBlockedByName(name) 은 초대자 인자가 없어 개인 차단을 볼 수 없었다 —
//  세 호출부(월드 초대 공용코어·웹 플롯 trust·인게임 invite-blocked 라우트)가 전부 새 함수를 쓴다.

/**
 * trusted_players JSON 에서 사용자가 (uuid 로, 또는 uuid 가 빈 항목이면 닉네임으로) 매칭되는지 판정.
 * 닉네임으로 매칭됐고 uuid 를 알면 그 항목의 uuid 를 채운 갱신 JSON 을 backfilled 로 반환(자가치유).
 * 월드(항목에 perms 포함)·플롯({uuid,name}) 양쪽 형식 모두에서 동작 — 기존 필드는 보존한다.
 *
 * 배경: 과거 초대는 uuid 가 "" 인 이름 전용 항목을 저장할 수 있었다. 신규 초대는 UUID 확인 실패 시 거부하고,
 * 레거시 항목만 이름이 현재 정확히 한 UUID로 안전하게 해석될 때 자가치유한다.
 */
async function inviteAliases(uuid: string, username: string | null, nickname: string | null): Promise<string[]> {
  if (!uuid) return [];
  // DB 닉 동기화가 아직 안 끝난 첫 조회도 현재 하트비트의 UUID→이름 후보를 함께 검증한다.
  const live = uuid ? findPlayerByUuid(uuid)?.player : null;
  const candidates = [...new Set([username, nickname, live?.name, live?.nick].map((name) => (name || "").trim()).filter(Boolean))];
  const aliases: string[] = [];
  for (const candidate of candidates) {
    // 이름만 남은 레거시 권한은 그 이름이 현재 정확히 한 UUID로 해석될 때만 복구한다.
    // 중복 닉/재사용 계정명은 자동 권한 부여보다 거부가 우선이다.
    const resolved = await resolveMinecraftUuid(candidate);
    if (sameMinecraftUuid(resolved, uuid)) aliases.push(candidate);
  }
  return aliases;
}

/** UUID 자가치유 직후 인게임 편집 권한 목록도 함께 맞춘다. 실패해도 DB 복구와 /월드 목록은 유지한다. */
async function pushBackfilledWorldAccess(
  folder: string | null,
  ownerUuid: string | null,
  trustedJson: string
): Promise<void> {
  if (!folder) return;
  const editors = [ownerUuid, ...parseTrusted(trustedJson).filter((m) => m.uuid && m.perms.edit).map((m) => m.uuid)]
    .filter((uuid): uuid is string => !!uuid);
  await setMinecraftWorldAccess(folder, [...new Set(editors)], ownerUuid).catch(() => {});
}

/** 내가 초대된 월드 id 집합(uuid/닉네임 매칭 + 빈 uuid 자가치유). */
export async function resolveInvitedWorldIds(opts: {
  profileId: string;
  uuid: string | null;
  username: string | null;
  nickname?: string | null;
  activeOnly?: boolean;
}): Promise<Set<string>> {
  const uuid = opts.uuid || "";
  const aliases = await inviteAliases(uuid, opts.username, opts.nickname ?? null);
  if (!uuid && aliases.every((name) => !name)) return new Set();
  const candidates = await prisma.minecraftWorld.findMany({
    where: {
      owner_id: { not: opts.profileId },
      status: opts.activeOnly ? "active" : { not: "archived" },
      trusted_players: { not: null },
    },
    select: {
      id: true,
      mv_world: true,
      trusted_players: true,
      owner: { select: { minecraft_uuid: true } },
    },
  });
  const ids = new Set<string>();
  for (const w of candidates) {
    const { matched, backfilled } = matchInvite(w.trusted_players, uuid, aliases);
    if (!matched) continue;
    ids.add(w.id);
    if (backfilled) {
      try {
        await prisma.minecraftWorld.update({ where: { id: w.id }, data: { trusted_players: backfilled } });
        await pushBackfilledWorldAccess(w.mv_world, w.owner?.minecraft_uuid ?? null, backfilled);
      } catch {
        /* 백필 실패는 무시(다음 조회 때 재시도) */
      }
    }
  }
  return ids;
}

/**
 * 내가 trust(초대)된 플롯 id 집합(uuid/닉네임 매칭 + 빈 uuid 자가치유).
 * 플롯은 owner 가 syncMyPlots 하면 PlotSquared 의 실제 uuid 로도 보정되지만, sync 전/누락 시에도
 * 닉네임 매칭으로 즉시 노출되도록 한다(월드와 parity).
 */
export async function resolveInvitedPlotIds(opts: {
  profileId: string;
  uuid: string | null;
  username: string | null;
  nickname?: string | null;
}): Promise<Set<string>> {
  const uuid = opts.uuid || "";
  const aliases = await inviteAliases(uuid, opts.username, opts.nickname ?? null);
  if (!uuid && aliases.every((name) => !name)) return new Set();
  const candidates = await prisma.minecraftPlot.findMany({
    where: { owner_id: { not: opts.profileId }, trusted_players: { not: null } },
    select: { id: true, trusted_players: true },
  });
  const ids = new Set<string>();
  for (const p of candidates) {
    const { matched, backfilled } = matchInvite(p.trusted_players, uuid, aliases);
    if (!matched) continue;
    ids.add(p.id);
    if (backfilled) {
      try {
        await prisma.minecraftPlot.update({ where: { id: p.id }, data: { trusted_players: backfilled } });
      } catch {
        /* 백필 실패는 무시 */
      }
    }
  }
  return ids;
}
