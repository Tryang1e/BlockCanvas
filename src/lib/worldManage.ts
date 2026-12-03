import { promises as fs } from "fs";
import { isWorldDownloadVersion, type WorldDownloadVersion } from "@/lib/worldDownloadVersions";
import type { Profile, MinecraftWorld } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canUseBuildDashboard, canModerate } from "@/lib/roles";
import { getMaxWorlds } from "@/lib/worldQuota";
import { parseTrusted, hasCapability, emptyPerms, permsFor, PERM_KEYS, type MemberPerms } from "@/lib/worldPerms";
import { recordBackup, archiveWorld as archiveWorldLifecycle, unlinkAllBackups, parseBackupList } from "@/lib/worldLifecycle";
import { evaluateQuota, getQuotaUsage } from "@/lib/worldQuotaEnforcement";
import { isInviteBlocked } from "@/lib/social";
import { resolveMinecraftIdentity } from "@/lib/minecraftResolve";
import { canonicalMinecraftUuid, minecraftUuidVariants, sameMinecraftUuid } from "@/lib/minecraftUuid";
import { computeWorldKey, worldFolderFromKey } from "@/lib/worldNaming";
import { validateFlatSpec, toGeneratorSettings, formatFlatCode, type FlatSpec } from "@/lib/flatPreset";
import { validateWorldBorder, validateWorldBorderCenter } from "@/lib/worldBorder";
import {sameWorldHeight,worldHeightError,type WorldHeight} from "@/lib/worldHeight";
import {registerHeightBackup} from "@/lib/worldHeightManagement";
import {
  createMinecraftWorld,
  setMinecraftWorldGamerule,
  setMinecraftWorldSetting,
  setMinecraftWorldBorderCenter,
  setMinecraftWorldAccess,
  backupMinecraftWorld,
  importMinecraftWorld,
  exportMinecraftWorldVersion,
  getMinecraftWorldHeight,
  deleteMinecraftWorld,
  notifyMinecraftPlayer,
} from "@/lib/minecraft";

// 개인 월드(클라우드) 관리의 **공유 코어** — 웹 세션(actions/worlds.ts)과 인게임 HMAC 라우트
// (/api/minecraft/world-manage)가 동일 로직을 쓰도록 profile 을 인자로 받는 순수 서버 함수로 분리.
// 권한 판정·DB 갱신·서버 프로비저닝 호출·빌드권한 동기화·로그를 한 곳에 둬 웹/인게임 동작이 갈리지 않게 한다.
// (이 모듈은 "use server" 가 아니다 — 일반 서버 유틸. 서버 액션은 worlds.ts 가 이걸 감싼다.)

// 코어가 참조하는 profile 필드(웹 sessionProfile 과 인게임 prisma.profile 조회 둘 다 Prisma Profile 이므로 그대로 받는다).
// discord_id/discord_in_guild/email/password 는 3종 인증 게이트(unverifiedResponse)용 — 옵셔널이 아니라
// 필수로 둬서 코어를 쓰는 모든 호출부가 반드시 select 하게 강제한다(누락 시 조용히 미인증 처리되는 사고 방지).
export type WorldActor = Pick<
  Profile,
  | "id" | "role" | "minecraft_uuid" | "minecraft_username" | "creator_name" | "world_quota_state"
  | "discord_id" | "discord_in_guild" | "email" | "password"
> & { minecraft_nick?: string | null };

// 웹 대시보드에서 토글 가능한 boolean 게임룰(플러그인 WORLD_GAMERULES 화이트리스트와 일치).
export const GAMERULE_KEYS = ["doMobSpawning", "doWeatherCycle", "doDaylightCycle", "doFireTick", "mobGriefing", "doTileDrops", "doTraderSpawning"];
export const DIFFICULTIES = ["peaceful", "easy", "normal", "hard"];
export const GAMEMODES = ["creative", "survival", "adventure", "spectator"];
// 월드 날씨 — 바닐라 /weather 3값. 고정은 doWeatherCycle 게임룰(시간↔doDaylightCycle 과 같은 짝).
export const WEATHERS = ["clear", "rain", "thunder"];

export const QUOTA_LOCKED_MSG = "클라우드 용량 초과로 잠겨 있습니다. 월드를 삭제해 용량을 확보하면 다시 사용할 수 있습니다. (지금은 다운로드/삭제만 가능)";

// ===== 공용 헬퍼(worlds.ts 와 공유 — 단일 출처) =====

export function parseFlags(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const p = JSON.parse(value);
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}

/** 월드 이름 검증(생성/삽입/이름변경 공용). */
export function validateWorldName(name: string): { ok: true; name: string } | { ok: false; error: string } {
  const cleanName = (name || "").trim();
  if (cleanName.length < 2 || cleanName.length > 32) return { ok: false, error: "월드 이름은 2~32자여야 합니다." };
  if (!/^[\w가-힣 -]+$/.test(cleanName)) return { ok: false, error: "월드 이름에 사용할 수 없는 문자가 있습니다." };
  return { ok: true, name: cleanName };
}

/** {닉}_{이름} 해시로 서버 폴더명/키를 만들고, 같은 키의 기존 월드(중복) 여부를 함께 반환. */
export async function reserveWorldKey(profileId: string, nick: string, name: string) {
  const worldKey = computeWorldKey(nick, name);
  const folder = worldFolderFromKey(worldKey);
  const dup = await prisma.minecraftWorld.findFirst({ where: { owner_id: profileId, world_key: worldKey } });
  return { worldKey, folder, dup };
}

/** 같은 소유자의 (보관 제외) 월드 중 동일 표시 이름이 있는지. */
export async function displayNameTaken(profileId: string, name: string, exceptId?: string) {
  const dup = await prisma.minecraftWorld.findFirst({
    where: { owner_id: profileId, name, status: { not: "archived" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
  });
  return !!dup;
}

export async function logWorld(creatorName: string, action: string, details: string) {
  try {
    await prisma.creatorLog.create({ data: { creator_name: creatorName, action, details } });
  } catch { /* 로그 실패는 무시 */ }
}

/**
 * 역할별 월드 총 보유 한도 검사(전체 한도 — 동시 보유 상한). builder 7 / lite·creator 14 / official+ 무제한.
 * 활성(비보관) 월드 수 기준. 새 월드를 보유하게 되는 모든 경로에서 호출해 "N개 초과 보유 불가" 불변식을 유지.
 */
export async function worldCountLimitError(profile: { id: string; role: string | null }) {
  const limit = getMaxWorlds(profile.role);
  if (!Number.isFinite(limit)) return null; // 무제한(official/staff)
  const activeCount = await prisma.minecraftWorld.count({ where: { owner_id: profile.id, status: { not: "archived" } } });
  if (activeCount >= limit) {
    return { success: false as const, error: `월드는 최대 ${limit}개까지 보유할 수 있습니다. 기존 월드를 삭제하거나 정리한 뒤 다시 시도해주세요.` };
  }
  return null;
}

/**
 * 월드 설정(게임룰·난이도·게임모드·랜덤틱·시간·날씨·보호 오버라이드) 변경 권한.
 * 소유자/위임 멤버(gamerule) + **관리자(admin·manager = 인게임 LP admin/manager 그룹 = OP)**.
 *
 * 관리자에게만 남의 월드를 여는 이유: 스태프가 유저 월드 안에서 문제(밤 고정·비·난이도 등)를 즉시
 * 손봐줘야 하는데, 소유권 게이트 때문에 인게임 /월드 설정 이 아예 열리지 않았다. 소유권 자체를
 * 흔드는 동작(삭제·양도·백업·멤버 관리)은 그대로 소유자 전용으로 둔다 — 여기서 넓히는 건 **설정뿐**이다.
 */
export function canManageSettings(
  world: { owner_id: string; trusted_players: string | null },
  profile: { id: string; minecraft_uuid: string | null; role?: string | null }
): boolean {
  return hasCapability(world, profile, "gamerule") || canModerate(profile.role);
}

/** 월드보더는 디스크 사용 범위를 크게 바꿀 수 있으므로 소유자와 관리자만 변경한다. */
export function canManageBorder(
  world: { owner_id: string },
  profile: { id: string; role?: string | null }
): boolean {
  return world.owner_id === profile.id || canModerate(profile.role);
}

/** 쿼터 잠금(locked) 상태면 차단 응답을 반환. 다운로드/삭제 외 기능에 가드로 사용. */
export function lockedResponse(profile: { world_quota_state: string }) {
  return profile.world_quota_state === "locked" ? { success: false as const, error: QUOTA_LOCKED_MSG } : null;
}

/**
 * 3종 인증(디스코드 길드 재적 + 마인크래프트 정품 + 웹 회원가입 이메일/비밀번호) 미완료면 차단 응답을 반환.
 *
 * 왜 필요한가: 개인 월드(w_) 안의 편집 권한은 LP 그룹이 아니라 소유자/초대자 목록(WorldAccessStore.canEdit)으로
 * 판정된다 → 월드를 하나라도 만들면 방문객(default)도 그 안에서는 건축할 수 있다. 즉 **월드 생성 자체가
 * 건축 권한 발급**이라, evaluateBuildAccess(LP builder) 게이트와 같은 기준을 여기서도 걸어야 한다.
 * 기준은 canUseBuildDashboard 단일 출처(유료/관리 등급은 소비자 3종 게이트 면제 — evaluateBuildAccess 와 동일 철학).
 *
 * 적용 범위: 새로 월드를 **보유하게 되는** 경로(생성/삽입/등록)만. 기존 월드의 다운로드·백업·삭제·양도는
 * 막지 않는다(인증이 깨졌을 때 자기 데이터에 갇히지 않도록 — 쿼터 잠금과 같은 철학).
 */
export function unverifiedResponse(profile: WorldActor) {
  if (canUseBuildDashboard(profile)) return null;
  return {
    success: false as const,
    error: !profile.minecraft_uuid
      ? "마인크래프트 계정 연동이 필요합니다. (https://auth.craftopia.work)"
      : "개인 월드 생성·업로드는 디스코드 · 마인크래프트 · 웹 회원가입(이메일/비밀번호) 3종 인증을 모두 완료해야 가능합니다. https://auth.craftopia.work 에서 남은 인증을 마쳐주세요. (디스코드 서버를 나간 경우에도 재입장 필요)",
  };
}

/** 월드 편집 권한(소유자 + 초대자 uuid)을 플러그인에 동기화(베스트에포트). 인게임 빌드 보호가 이걸 참조. */
export async function pushWorldAccess(
  mvWorld: string | null,
  ownerUuid: string | null,
  trustedJson: string | null,
  compatibilityLimit?: string | null
) {
  if (!mvWorld) return;
  const editors: string[] = [];
  if (ownerUuid) editors.push(ownerUuid);
  for (const t of parseTrusted(trustedJson)) if (t.uuid && t.perms.edit) editors.push(t.uuid); // 편집 권한 멤버만
  try {
    await setMinecraftWorldAccess(mvWorld, editors, ownerUuid, compatibilityLimit); // owner = 소유자 전용 동작(/setworldspawn) 게이트 기준
  } catch { /* best-effort */ }
}

/** 월드 소유자의 마크 uuid. 부반장(위임 멤버)이 invite/kick 할 때 소유자 기준으로 access 동기화하기 위함. */
export async function ownerUuidOf(world: { owner_id: string }, profile: { id: string; minecraft_uuid: string | null }): Promise<string | null> {
  if (world.owner_id === profile.id) return profile.minecraft_uuid;
  const o = await prisma.profile.findUnique({ where: { id: world.owner_id }, select: { minecraft_uuid: true } });
  return o?.minecraft_uuid ?? null;
}

// ===== 관리 코어(profile 인자) — worlds.ts 서버액션과 동일 로직 =====

/** 월드에 멤버 초대. trusted_players 에 {uuid,name} 추가. hasCapability(invite).
 *  opts.edit=true 면 빌드(편집) 권한을 함께 부여 — 웹 초대 UI 기본값. 미지정(인게임 등)은 기존과 동일하게 권한 0. */
export async function inviteMemberCore(profile: WorldActor, worldId: string, playerName: string, opts?: { edit?: boolean }) {
  const name = (playerName || "").trim();
  if (name.length < 2 || name.length > 16) return { success: false as const, error: "올바른 닉네임을 입력하세요." };

  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!hasCapability(world, profile, "invite")) return { success: false as const, error: "초대 권한이 없습니다." };

  const trusted = parseTrusted(world.trusted_players);
  const identity = await resolveMinecraftIdentity(name);
  if (!identity) {
    return { success: false as const, error: "대상을 UUID로 유일하게 확인할 수 없습니다. 정확한 마크 계정명을 입력하거나 대상이 접속한 뒤 다시 시도해주세요." };
  }
  const uuid = identity.uuid;
  const storedName = identity.nickname || identity.username || name;
  if (trusted.some((t) =>
    (t.name || "").toLowerCase() === storedName.toLowerCase() || sameMinecraftUuid(t.uuid, uuid)
  )) {
    return { success: false as const, error: "이미 초대된 멤버입니다." };
  }
  if (sameMinecraftUuid(uuid, profile.minecraft_uuid)) {
    return { success: false as const, error: "본인은 초대할 수 없습니다." };
  }
  // 대상의 "초대 받지 않기"(block_invites) + 초대자↔대상 개인 차단(PlayerBlock) 통합 판정.
  //  이 코어는 웹 대시보드와 인게임 /월드 GUI 가 함께 쓰므로, 여기 한 곳이 두 경로를 동시에 막는다.
  if (await isInviteBlocked({ inviterProfileId: profile.id, targetName: name })) {
    return { success: false as const, error: "해당 플레이어는 초대할 수 없습니다." };
  }

  // 기본 권한 없음(소유자가 개별 부여). opts.edit 지정 시 빌드 권한 동시 부여 — pushWorldAccess 가 즉시 반영.
  trusted.push({ uuid, name: storedName, perms: { ...emptyPerms(), edit: !!opts?.edit } });
  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { trusted_players: JSON.stringify(trusted) } });
  await pushWorldAccess(world.mv_world, await ownerUuidOf(world, profile), JSON.stringify(trusted));
  await logWorld(profile.creator_name, "WORLD_INVITE", `월드 초대: ${world.name} ← ${name}`);
  // 접속 중이면 인게임 채팅으로 즉시 통지(플롯 양도 통지와 대칭) — best-effort, 오프라인/서버다운 무시.
  if (uuid) {
    const inviter = profile.minecraft_nick || profile.minecraft_username || profile.creator_name || "누군가";
    try { await notifyMinecraftPlayer(uuid, `${inviter} 님이 '${world.name}' 월드에 나를 초대했어요. /월드 에서 입장할 수 있습니다.`); } catch { /* best-effort */ }
    // 웹 알림함에도 남긴다 — 오프라인 중 발생한 초대를 놓치지 않게(인게임 통지는 접속 중에만 도달).
    try {
      const recipient = await prisma.profile.findUnique({ where: { minecraft_uuid: uuid }, select: { id: true } });
      if (recipient) {
        await prisma.notification.create({
          data: {
            recipient_id: recipient.id,
            sender_name: "system",
            category: "minecraft",
            title: `'${world.name}' 월드에 초대되었습니다`,
            body: `${inviter} 님이 회원님을 '${world.name}' 월드에 초대했어요. 인게임 /월드 또는 건축 대시보드에서 입장할 수 있습니다.`,
          },
        });
      }
    } catch { /* best-effort */ }
  }
  return { success: true as const, trusted };
}

/** UUID(우선) 또는 유일한 이름으로 월드 멤버를 찾는다. 이름 충돌 시 임의 대상을 고르지 않는다. */
function trustedMemberIndex(trusted: ReturnType<typeof parseTrusted>, memberRef: string): number {
  const ref = (memberRef || "").trim();
  if (!ref) return -1;
  const uuidMatches = trusted
    .map((member, index) => ({ member, index }))
    .filter(({ member }) => sameMinecraftUuid(member.uuid, ref));
  if (uuidMatches.length === 1) return uuidMatches[0].index;

  const lower = ref.toLowerCase();
  const nameMatches = trusted
    .map((member, index) => ({ member, index }))
    .filter(({ member }) => member.name.trim().toLowerCase() === lower);
  return nameMatches.length === 1 ? nameMatches[0].index : -1;
}

/** 월드 멤버 제외. UUID 우선으로 trusted_players 에서 제거. hasCapability(kick). */
export async function kickMemberCore(profile: WorldActor, worldId: string, memberRef: string) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!hasCapability(world, profile, "kick")) return { success: false as const, error: "추방 권한이 없습니다." };

  const trusted = parseTrusted(world.trusted_players);
  const targetIndex = trustedMemberIndex(trusted, memberRef);
  if (targetIndex < 0) return { success: false as const, error: "해당 멤버를 UUID로 유일하게 확인할 수 없습니다." };
  const [removed] = trusted.splice(targetIndex, 1);
  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { trusted_players: JSON.stringify(trusted) } });
  await pushWorldAccess(world.mv_world, await ownerUuidOf(world, profile), JSON.stringify(trusted));
  await logWorld(profile.creator_name, "WORLD_KICK", `월드 제외: ${world.name} → ${removed.name} (${removed.uuid || "legacy-name-only"})`);
  return { success: true as const, trusted };
}

/**
 * 초대 멤버의 위임 권한(edit/gamerule/backup/download/invite/kick) on/off — 소유자 전용.
 * 웹 액션(setMemberPermission)과 인게임 GUI(/월드 정보 <번호> → 유저 권한 메뉴)가 공유하는 코어.
 * edit 변경 시 인게임 빌드 권한(pushWorldAccess)까지 즉시 재동기화.
 */
export async function setMemberPermCore(profile: WorldActor, worldId: string, memberRef: string, perm: string, value: boolean) {
  if (!PERM_KEYS.includes(perm as keyof MemberPerms)) return { success: false as const, error: "지원하지 않는 권한입니다." };
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };

  const trusted = parseTrusted(world.trusted_players);
  const targetIndex = trustedMemberIndex(trusted, memberRef);
  if (targetIndex < 0) return { success: false as const, error: "해당 멤버를 UUID로 유일하게 확인할 수 없습니다." };
  const member = trusted[targetIndex];
  member.perms[perm as keyof MemberPerms] = !!value;

  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { trusted_players: JSON.stringify(trusted) } });
  if (perm === "edit") {
    await pushWorldAccess(world.mv_world, profile.minecraft_uuid, JSON.stringify(trusted)); // 인게임 편집 권한 반영
  }
  await logWorld(profile.creator_name, "WORLD_PERM", `권한 변경: ${world.name} / ${member.name} (${member.uuid || "legacy-name-only"}) / ${perm}=${value}`);
  return { success: true as const, trusted, perms: member.perms };
}

/** 월드 소유권 양도 요청(소유자 전용). 받는 사람이 수락해야 완료(pending). */
export async function transferWorldCore(profile: WorldActor, worldId: string, recipientName: string) {
  const name = (recipientName || "").trim();
  if (name.length < 2 || name.length > 16) return { success: false as const, error: "올바른 닉네임을 입력하세요." };

  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (world.status !== "active") return { success: false as const, error: "활성 월드만 양도할 수 있습니다." };
  if (world.pending_transfer_to) return { success: false as const, error: "이미 양도 대기 중입니다." };
  if (profile.minecraft_username && profile.minecraft_username.toLowerCase() === name.toLowerCase())
    return { success: false as const, error: "본인에게는 양도할 수 없습니다." };

  const identity = await resolveMinecraftIdentity(name);
  const uuid = identity?.uuid ?? null;
  const recipient = uuid ? await prisma.profile.findUnique({ where: { minecraft_uuid: uuid } }) : null;
  if (!recipient) return { success: false as const, error: "받는 사람이 웹 계정을 연동하지 않았습니다. (양도받으려면 먼저 연동 필요)" };
  if (recipient.id === profile.id) return { success: false as const, error: "본인에게는 양도할 수 없습니다." };

  const requested = await prisma.minecraftWorld.updateMany({
    where: { id: world.id, owner_id: profile.id, status: "active", pending_transfer_to: null },
    data: {
      pending_transfer_to: recipient.id,
      pending_transfer_uuid: canonicalMinecraftUuid(recipient.minecraft_uuid) || recipient.minecraft_uuid,
      pending_transfer_at: new Date(),
    },
  });
  if (requested.count !== 1) {
    return { success: false as const, error: "양도 요청 상태가 변경되었습니다. 새로고침 후 다시 시도해주세요." };
  }
  await logWorld(profile.creator_name, "WORLD_TRANSFER_REQ", `양도 요청: ${world.name} → ${name}`);
  // 받는 사람이 접속 중이면 인게임으로 즉시 통지 — 놓치면 무기한 대기하는 요청이라 알림 가치가 크다.
  const sender = profile.minecraft_nick || profile.minecraft_username || profile.creator_name || "누군가";
  if (recipient.minecraft_uuid) {
    try { await notifyMinecraftPlayer(recipient.minecraft_uuid, `${sender} 님이 '${world.name}' 월드 양도를 요청했어요. /월드 수락 또는 웹 대시보드에서 수락하세요.`); } catch { /* best-effort */ }
  }
  // 웹 알림함 — 오프라인 수신자도 다음 웹 방문 때 확인 가능.
  try {
    await prisma.notification.create({
      data: {
        recipient_id: recipient.id,
        sender_name: "system",
        category: "minecraft",
        title: `'${world.name}' 월드 양도 요청`,
        body: `${sender} 님이 '${world.name}' 월드(용량 포함)의 소유권을 회원님에게 넘기려 합니다. 건축 대시보드 또는 인게임 /월드 수락 으로 수락·거절하세요.`,
      },
    });
  } catch { /* best-effort */ }
  return {
    success: true as const,
    recipientName: recipient.minecraft_nick || recipient.minecraft_username || recipient.creator_name || name,
  };
}

/** 양도 수락(받는 사람 전용). owner_id 이전 + 양쪽 쿼터 재평가 + 빌드권한 새 소유자 기준 동기화. */
export async function acceptTransferCore(profile: WorldActor, worldId: string) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world || world.pending_transfer_to !== profile.id) return { success: false as const, error: "양도 대기 중인 월드가 아닙니다." };
  if (!profile.minecraft_uuid || !sameMinecraftUuid(world.pending_transfer_uuid, profile.minecraft_uuid)) {
    return { success: false as const, error: "양도 요청 당시 마인크래프트 UUID와 현재 연동 계정이 다릅니다. 소유자에게 요청을 취소한 뒤 다시 보내달라고 해주세요." };
  }
  // 양도 수락도 '월드를 새로 보유하는' 경로 = 건축 권한 발급 → 생성과 같은 3종 인증 게이트를 건다.
  const unverified = unverifiedResponse(profile);
  if (unverified) return unverified;
  const cap = await worldCountLimitError(profile);
  if (cap) return cap;

  const prevOwnerId = world.owner_id;
  const accepted = await prisma.minecraftWorld.updateMany({
    where: {
      id: world.id,
      owner_id: prevOwnerId,
      pending_transfer_to: profile.id,
      pending_transfer_uuid: { in: minecraftUuidVariants(profile.minecraft_uuid) },
    },
    data: { owner_id: profile.id, pending_transfer_to: null, pending_transfer_uuid: null, pending_transfer_at: null },
  });
  if (accepted.count !== 1) {
    return { success: false as const, error: "양도 요청 상태가 변경되었습니다. 새로고침 후 다시 시도해주세요." };
  }
  try { await pushWorldAccess(world.mv_world, profile.minecraft_uuid, world.trusted_players || "[]"); } catch { /* 서버 미연결 무시 */ }
  try { await evaluateQuota(profile.id); } catch { /* */ }
  try { await evaluateQuota(prevOwnerId); } catch { /* */ }
  await logWorld(profile.creator_name, "WORLD_TRANSFER_ACCEPT", `양도 수락: ${world.name}`);
  return { success: true as const, name: world.name };
}

/** 양도 취소(소유자) 또는 거절(받는 사람). pending 해제. */
export async function cancelTransferCore(profile: WorldActor, worldId: string) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world || !world.pending_transfer_to) return { success: false as const, error: "양도 대기 중인 월드가 아닙니다." };
  const recipientCanCancel = world.pending_transfer_to === profile.id && (
    !world.pending_transfer_uuid || sameMinecraftUuid(world.pending_transfer_uuid, profile.minecraft_uuid)
  );
  if (world.owner_id !== profile.id && !recipientCanCancel)
    return { success: false as const, error: "권한이 없습니다." };

  const isOwner = world.owner_id === profile.id;
  await prisma.minecraftWorld.update({
    where: { id: world.id },
    data: { pending_transfer_to: null, pending_transfer_uuid: null, pending_transfer_at: null },
  });
  await logWorld(profile.creator_name, isOwner ? "WORLD_TRANSFER_CANCEL" : "WORLD_TRANSFER_REJECT", `양도 ${isOwner ? "취소" : "거절"}: ${world.name}`);
  return { success: true as const, name: world.name };
}

/** 월드 게임룰 변경. canManageSettings(소유자·위임 + 관리자). 서버 적용 후 DB flags 캐시 반영. */
export async function setGameruleCore(profile: WorldActor, worldId: string, rule: string, value: boolean) {
  const locked = lockedResponse(profile);
  if (locked) return locked;
  if (!GAMERULE_KEYS.includes(rule)) return { success: false as const, error: "지원하지 않는 게임룰입니다." };
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!canManageSettings(world, profile)) return { success: false as const, error: "게임룰 권한이 없습니다." };
  if (!world.mv_world) return { success: false as const, error: "아직 서버에 프로비저닝되지 않았습니다." };

  const res = await setMinecraftWorldGamerule(world.mv_world, rule, value);
  if (!res.success) return { success: false as const, error: res.error || "서버에 적용하지 못했습니다. (서버 연결 확인)" };
  // 서버 게임룰 스냅샷은 게임룰 7종만 담는다 — 기존 flags(난이도/게임모드/시간 등) 위에 병합해야
  // 캐시가 게임룰만 남는 유실이 없다(게임룰 토글 직후 시간/게임모드 표시 소실 방지).
  const flags: Record<string, unknown> = { ...parseFlags(world.flags), ...(res.gamerules ?? {}), [rule]: value };
  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { flags: JSON.stringify(flags) } });
  return { success: true as const, flags };
}

/** 게임룰이 아닌 월드 설정 변경. canManageSettings(소유자·위임 + 관리자). 난이도/랜덤틱/시간/날씨/폭발방지 + 보호 오버라이드/게임모드. */
export async function setSettingCore(profile: WorldActor, worldId: string, key: string, value: string | number | boolean) {
  const locked = lockedResponse(profile);
  if (locked) return locked;
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!canManageSettings(world, profile)) return { success: false as const, error: "게임룰/설정 권한이 없습니다." };
  if (!world.mv_world) return { success: false as const, error: "아직 서버에 프로비저닝되지 않았습니다." };

  let v: string | number | boolean = value;
  if (key === "difficulty") {
    if (typeof value !== "string" || !DIFFICULTIES.includes(value)) return { success: false as const, error: "잘못된 난이도입니다." };
  } else if (key === "gamemode") {
    if (typeof value !== "string" || !GAMEMODES.includes(value)) return { success: false as const, error: "잘못된 게임모드입니다." };
  } else if (key === "randomTickSpeed") {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 40) return { success: false as const, error: "랜덤 틱 속도는 0~40 사이여야 합니다." };
    v = n;
  } else if (key === "time") {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 23999) return { success: false as const, error: "시간은 0~23999 틱 사이여야 합니다." };
    v = n;
  } else if (key === "weather") {
    if (typeof value !== "string" || !WEATHERS.includes(value)) return { success: false as const, error: "잘못된 날씨입니다." };
  } else if (key === "explosionBlocked") {
    v = !!value;
  } else if (key === "allowItemDrop" || key === "allowRedstone" || key === "allowPhysics" || key === "trampleProtect" || key === "blockFriendlyMobs") {
    v = !!value;
  } else {
    return { success: false as const, error: "지원하지 않는 설정입니다." };
  }

  const res = await setMinecraftWorldSetting(world.mv_world, key, v);
  if (!res.success) return { success: false as const, error: res.error || "서버에 적용하지 못했습니다. (서버 연결 확인)" };

  const flags: Record<string, unknown> = { ...parseFlags(world.flags) };
  if (res.difficulty !== undefined) flags.difficulty = res.difficulty;
  if (res.randomTickSpeed !== undefined) flags.randomTickSpeed = res.randomTickSpeed;
  if (res.time !== undefined) flags.time = res.time;
  if (res.weather !== undefined) flags.weather = res.weather;
  if (res.explosionBlocked !== undefined) flags.explosionBlocked = res.explosionBlocked;
  if (res.gamemode !== undefined) flags.gamemode = res.gamemode;
  flags[key] = v;
  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { flags: JSON.stringify(flags) } });
  // removed: 동물·골렘 차단을 켤 때 서버가 즉시 정리한 개체 수(있을 때만) — 조용히 지우지 않고 알린다.
  return { success: true as const, flags, removed: res.removed };
}

/**
 * 개인 월드 보더 지름 변경. 서버에 먼저 적용한 뒤 DB 캐시를 갱신한다.
 * 초대 멤버의 gamerule 위임과 분리해 소유자(또는 관리자)만 변경할 수 있다.
 */
export async function setWorldBorderCore(profile: WorldActor, worldId: string, value: unknown) {
  const locked = lockedResponse(profile);
  if (locked) return locked;

  const checked = validateWorldBorder(value);
  if (!checked.ok) return { success: false as const, error: checked.error };

  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!canManageBorder(world, profile)) return { success: false as const, error: "월드보더 변경 권한이 없습니다." };
  if (!world.mv_world || world.status !== "active") {
    return { success: false as const, error: "활성 월드의 월드보더만 변경할 수 있습니다." };
  }

  const res = await setMinecraftWorldSetting(world.mv_world, "border", checked.size);
  if (!res.success) {
    return { success: false as const, error: res.error || "서버에 월드보더를 적용하지 못했습니다. (서버 연결 확인)" };
  }

  const applied = validateWorldBorder(res.border ?? checked.size);
  if (!applied.ok) return { success: false as const, error: "서버가 잘못된 월드보더 값을 반환했습니다." };

  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { border: applied.size } });
  await logWorld(profile.creator_name, "WORLD_BORDER_UPDATE", `월드보더 변경: ${world.name} (${world.border} → ${applied.size})`);
  return { success: true as const, border: applied.size };
}

type WorldBorderCenterTarget =
  | { x: unknown; z: unknown }
  | { usePlayerLocation: true };

function borderCenterApplyError(error?: string): string {
  if (error === "player_not_online") return "현재 위치를 사용하려면 마인크래프트 서버에 접속해 있어야 합니다.";
  if (error === "player_not_in_world") return "현재 위치를 사용하려면 변경할 개인 월드 안에 서 있어야 합니다.";
  if (error === "border_center_out_of_range") return "해당 좌표는 이 서버의 월드보더 중심 범위를 벗어납니다.";
  if (error === "invalid_border_center") return "월드보더 중심 좌표가 올바르지 않습니다.";
  if (error === "invalid_player_uuid") return "연동된 마인크래프트 계정 정보를 확인할 수 없습니다.";
  if (error === "world_not_found") return "서버에서 개인 월드를 찾을 수 없습니다.";
  return error || "서버에 월드보더 중심을 적용하지 못했습니다. (서버 연결 확인)";
}

/**
 * 개인 월드보더 중심 변경. 웹에서는 X/Z 직접 지정과 접속 중인 플레이어 현재 위치를 모두 지원하고,
 * 인게임 명령도 이 코어를 공유한다. 실제 적용값을 flags 캐시에 저장해 별도 DB 마이그레이션 없이 기존 월드와 호환한다.
 */
export async function setWorldBorderCenterCore(
  profile: WorldActor,
  worldId: string,
  target: WorldBorderCenterTarget
) {
  const locked = lockedResponse(profile);
  if (locked) return locked;

  const usePlayerLocation = "usePlayerLocation" in target && target.usePlayerLocation;
  const requested = "usePlayerLocation" in target ? null : validateWorldBorderCenter(target.x, target.z);
  if (requested && !requested.ok) return { success: false as const, error: requested.error };
  if (usePlayerLocation && !profile.minecraft_uuid) {
    return { success: false as const, error: "마인크래프트 계정 연동이 필요합니다." };
  }

  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!canManageBorder(world, profile)) return { success: false as const, error: "월드보더 변경 권한이 없습니다." };
  if (!world.mv_world || world.status !== "active") {
    return { success: false as const, error: "활성 월드의 월드보더 중심만 변경할 수 있습니다." };
  }

  const res = await setMinecraftWorldBorderCenter(
    world.mv_world,
    usePlayerLocation
      ? { playerUuid: profile.minecraft_uuid as string }
      : { x: requested!.x, z: requested!.z }
  );
  if (!res.success) return { success: false as const, error: borderCenterApplyError(res.error) };

  const applied = validateWorldBorderCenter(res.borderCenterX, res.borderCenterZ);
  if (!applied.ok) return { success: false as const, error: "서버가 잘못된 월드보더 중심 좌표를 반환했습니다." };

  const flags: Record<string, unknown> = { ...parseFlags(world.flags) };
  const previous = validateWorldBorderCenter(flags.borderCenterX ?? 0, flags.borderCenterZ ?? 0);
  flags.borderCenterX = applied.x;
  flags.borderCenterZ = applied.z;
  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { flags: JSON.stringify(flags) } });
  const before = previous.ok ? `${previous.x}, ${previous.z}` : "0, 0";
  await logWorld(
    profile.creator_name,
    "WORLD_BORDER_CENTER_UPDATE",
    `월드보더 중심 변경: ${world.name} (${before} → ${applied.x}, ${applied.z}${usePlayerLocation ? " · 플레이어 현재 위치" : ""})`
  );
  return { success: true as const, borderCenterX: applied.x, borderCenterZ: applied.z };
}

/** 월드 백업. hasCapability(backup) + 24h 1회 + 5개 큐. force=다운로드 경로(쿨다운·잠금 면제, 권한은 여전히 필요). */
export async function backupCore(profile: WorldActor, worldId: string, opts?: { force?: boolean }) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!opts?.force) {
    const locked = lockedResponse(profile);
    if (locked) return locked;
    if (!hasCapability(world, profile, "backup")) return { success: false as const, error: "백업 권한이 없습니다." };
  } else if (!hasCapability(world, profile, "backup") && !hasCapability(world, profile, "download")) {
    // force 는 쿨다운/잠금만 면제한다 — 권한 없는 유저가 타인 월드 백업을 돌려(5개 큐 회전) 기존 백업을
    // 밀어내는 것을 차단. 다운로드 권한자의 "지금 백업 후 다운로드"는 그대로 허용.
    return { success: false as const, error: "백업/다운로드 권한이 없습니다." };
  }
  if (!world.mv_world || world.status !== "active") return { success: false as const, error: "활성 월드만 백업할 수 있습니다." };

  if (!opts?.force && world.last_backup_at && Date.now() - world.last_backup_at.getTime() < 24 * 60 * 60 * 1000) {
    return { success: false as const, error: "백업은 24시간에 한 번만 가능합니다." };
  }

  const res = await backupMinecraftWorld(world.mv_world);
  if (!res.success || !res.backupPath) return { success: false as const, error: res.error || "백업에 실패했습니다. (서버 연결 확인)" };
  const list = await recordBackup(world.id, res.backupPath, res.zipBytes ?? 0, {
    kind: "current", format: res.format, sha256: res.sha256,
  });
  await prisma.minecraftWorld.update({ where: { id: world.id }, data: { last_backup_at: new Date() } });
  return {
    success: true as const,
    backupPath: res.backupPath,
    zipBytes: res.zipBytes ?? 0,
    backups: list.map((b) => ({
      ts: b.ts, bytes: b.bytes, kind: b.kind, format: b.format, sha256: b.sha256,
      targetVersion: b.targetVersion, sourceDataVersion: b.sourceDataVersion, warnings: b.warnings,
    })),
  };
}

/** 현재 월드의 독립 사본을 만든다. 멤버·공개 설정·백업 이력은 새 월드로 옮기지 않는다. */
export async function duplicateWorldCore(profile: WorldActor, worldId: string, name: string) {
  const unverified = unverifiedResponse(profile);
  if (unverified) return unverified;
  const locked = lockedResponse(profile);
  if (locked) return locked;
  const v = validateWorldName(name);
  if (!v.ok) return { success: false as const, error: v.error };

  const source = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!source || source.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!source.mv_world || (source.status !== "active" && source.status !== "archived")) {
    return { success: false as const, error: "활성 또는 보관된 월드만 복제할 수 있습니다." };
  }
  if (source.status === "archived" && !source.backup_path) {
    return { success: false as const, error: "복제할 백업이 없습니다." };
  }
  const nick = profile.minecraft_username || profile.creator_name;
  const expectedKey = computeWorldKey(nick, v.name);
  const duplicateKey = `duplicate:${source.id}:${expectedKey}`;
  const resume = await prisma.minecraftWorld.findFirst({
    where: { owner_id: profile.id, name: v.name, source: "duplicate", status: "provisioning", import_key: duplicateKey },
  });
  const cap = resume ? null : await worldCountLimitError(profile);
  if (cap) return cap;
  const { worldKey, folder, dup } = resume?.mv_world
    ? { worldKey: resume.world_key, folder: resume.mv_world, dup: false }
    : await reserveWorldKey(profile.id, nick, v.name);
  if (dup || (!resume && await displayNameTaken(profile.id, v.name))) {
    return { success: false as const, error: "같은 이름의 월드가 이미 있습니다. 다른 이름을 입력해 주세요." };
  }

  const quota = await getQuotaUsage(profile.id);
  if (!resume && quota.totalBytes !== null && quota.usedBytes + Number(source.size_bytes) > quota.totalBytes) {
    return { success: false as const, error: "복제본을 저장할 클라우드 용량이 부족합니다." };
  }

  // 활성 월드는 백업 제한/보존 목록을 건드리지 않고 새 스냅샷을 만든다.
  const snapshot = !resume && source.status === "active" ? await backupMinecraftWorld(source.mv_world) : null;
  if (snapshot && (!snapshot.success || !snapshot.backupPath)) {
    return { success: false as const, error: snapshot.error || "월드 스냅샷 생성에 실패했습니다." };
  }
  const zipPath = resume?.backup_path ?? snapshot?.backupPath ?? source.backup_path;
  if (!zipPath) return { success: false as const, error: "복제할 백업이 없습니다." };

  let createdId: string | null = null;
  let removeServerWorld = false;
  let pendingImport = !!resume;
  try {
    const flags = parseFlags(resume?.flags ?? source.flags);
    const compatibilityLimit = typeof flags.compatibilityLimit === "string" ? flags.compatibilityLimit : undefined;
    const center = validateWorldBorderCenter(flags.borderCenterX, flags.borderCenterZ);
    const duplicateSettings = {
      ...(typeof flags.gamemode === "string" && GAMEMODES.includes(flags.gamemode)
        ? { gamemode: flags.gamemode } : {}),
      ...(center.ok ? { centerX: center.x, centerZ: center.z } : {}),
    };
    const created = resume ?? await prisma.minecraftWorld.create({
      data: {
        owner_id: profile.id,
        name: v.name,
        world_key: worldKey,
        mv_world: folder,
        source: "duplicate",
        generator: source.generator,
        icon: source.icon,
        border: source.border,
        flags: source.flags,
        size_bytes: source.size_bytes, // 동시 복제 요청도 남은 용량을 계산할 수 있도록 예약
        status: "provisioning",
        import_key: duplicateKey,
        backup_path: zipPath,
        last_active_at: new Date(),
      },
    });
    createdId = created.id;
    const limit = getMaxWorlds(profile.role);
    if (!resume && Number.isFinite(limit)) {
      const count = await prisma.minecraftWorld.count({ where: { owner_id: profile.id, status: { not: "archived" } } });
      if (count > limit) throw new Error(`월드는 최대 ${limit}개까지 보유할 수 있습니다.`);
    }
    pendingImport = true;
    const imported = await importMinecraftWorld(folder, zipPath, resume?.border ?? source.border, compatibilityLimit, duplicateSettings, created.id);
    if (!imported.success && (imported.pending || imported.retryable || imported.status >= 500)) {
      return { success: false as const, retryable: true, pending: true, error: imported.error || "복제 결과를 확인 중입니다. 같은 이름으로 다시 시도해 주세요." };
    }
    pendingImport = false;
    removeServerWorld = imported.success;
    if (!imported.success) throw new Error(imported.error || "복제본을 서버에 생성하지 못했습니다.");

    // 압축 전 크기와 실제 압축 해제 크기가 다를 수 있다. 확정 크기로 다시 검사한다.
    const reservedBytes = Number(created.size_bytes ?? source.size_bytes);
    const actualBytes = imported.sizeBytes && imported.sizeBytes > 0 ? imported.sizeBytes : reservedBytes;
    const currentQuota = await getQuotaUsage(profile.id);
    if (currentQuota.totalBytes !== null && currentQuota.usedBytes - reservedBytes + actualBytes > currentQuota.totalBytes) {
      throw new Error("복제 후 용량이 클라우드 쿼터를 초과해 복제를 취소했습니다.");
    }

    // 게임모드와 보더는 플러그인이 첫 로드 설정 후 복원한다. 월드별 보호 설정은 즉시 저장한다.
    const settings: Array<[string, string | boolean]> = [];
    for (const key of ["explosionBlocked", "allowItemDrop", "allowRedstone", "allowPhysics", "trampleProtect", "blockFriendlyMobs"]) {
      if (typeof flags[key] === "boolean") settings.push([key, flags[key] as boolean]);
    }
    for (const [key, value] of settings) {
      const applied = await setMinecraftWorldSetting(folder, key, value);
      if (!applied.success) throw new Error(`복제본의 ${key} 설정을 적용하지 못했습니다: ${applied.error || "서버 오류"}`);
    }
    await prisma.minecraftWorld.update({
      where: { id: created.id },
      data: {
        status: "active",
        backup_path: null,
        size_bytes: BigInt(Math.max(0, Math.floor(actualBytes))),
        version: imported.version ?? source.version,
        flags: JSON.stringify({ ...flags, ...(imported.compatibilityLimit ? { compatibilityLimit: imported.compatibilityLimit } : {}) }),
      },
    });
    await pushWorldAccess(folder, profile.minecraft_uuid, null, imported.compatibilityLimit ?? compatibilityLimit);
    await logWorld(profile.creator_name, "WORLD_DUPLICATE", `월드 복제: ${source.name} → ${v.name}`);
    try { await evaluateQuota(profile.id); } catch { /* 다음 조회에서 재평가 */ }
    return { success: true as const, worldId: created.id, name: v.name };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (pendingImport) return { success: false as const, retryable: true, pending: true, error: "복제 결과를 확인 중입니다. 같은 이름으로 다시 시도해 주세요." };
    if (createdId) {
      const removed = !removeServerWorld || (await deleteMinecraftWorld(folder).catch(() => ({ success: false }))).success;
      if (removed) await prisma.minecraftWorld.delete({ where: { id: createdId } }).catch(() => {});
      else {
        pendingImport = true;
        return { success: false as const, retryable: true, pending: true, error: `${message} 서버 정리 결과를 확인 중입니다. 같은 이름으로 다시 시도해 주세요.` };
      }
    }
    return { success: false as const, error: message };
  } finally {
    if (!pendingImport && zipPath !== source.backup_path
      && !parseBackupList(source.backups).some((backup) => backup.path === zipPath)) {
      await fs.unlink(zipPath).catch(() => {});
    }
  }
}

/** 다운로드용 26.2→1.21.11 복제 변환. 성공한 입력 스냅샷은 임시 파일로 폐기한다. */
export async function exportWorldVersionCore(profile: WorldActor, worldId: string, targetVersion: WorldDownloadVersion,
  options:{sourceTs?:number;expectedHeight?:WorldHeight}={}) {
  if (!isWorldDownloadVersion(targetVersion)) return { success: false as const, error: "지원하지 않는 다운로드 버전입니다." };
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (!hasCapability(world, profile, "download")) return { success: false as const, error: "다운로드 권한이 없습니다." };
  if (!world.mv_world || !["active", "archived"].includes(world.status)) {
    return { success: false as const, error: "활성 또는 보관된 월드만 다운로드할 수 있습니다." };
  }

  // 26.2 player 저장소는 모든 dimension이 공유된다. 다른 유저의 인벤토리를 통째로 유출하지 않고
  // DB 소유권으로 확정한 월드 소유자 한 명의 데이터만 서버 변환기에 허용한다.
  const ownerUuid = await ownerUuidOf(world, profile);
  const legacyOriginalPath = parseBackupList(world.backups)
    .find((backup) => backup.kind === "legacy-original")?.path;
  const selectedSource=options.sourceTs===undefined?undefined:parseBackupList(world.backups).find(b=>b.ts===options.sourceTs);
  if(options.sourceTs!==undefined && !selectedSource)return {success:false as const,error:"해당 원본 백업을 찾을 수 없습니다."};
  const sourceBackupPath = selectedSource?.path ?? (world.status === "archived"
    ? (parseBackupList(world.backups).find(b => b.kind === "current")
      ?? parseBackupList(world.backups).find(b => b.kind === "conversion-recovery")
      ?? parseBackupList(world.backups).find(b => b.kind === "legacy-original"))?.path ?? world.backup_path ?? undefined
    : undefined);
  if (world.status === "archived" && !sourceBackupPath) return {success:false as const, error:"다운로드할 복구용 백업이 없습니다."};
  const heightCheck=await getMinecraftWorldHeight(world.mv_world,sourceBackupPath);
  if(!heightCheck.success)return heightCheck;
  await registerHeightBackup(world.id,world.mv_world,heightCheck.pendingBackupPath,heightCheck.pendingBackupBytes);
  if(options.expectedHeight&&!sameWorldHeight(heightCheck.height,options.expectedHeight))return {success:false as const,error:worldHeightError("height_changed_refresh_confirmation")};
  const res = await exportMinecraftWorldVersion(
    world.mv_world,
    targetVersion,
    ownerUuid ? [ownerUuid] : [],
    legacyOriginalPath,
    sourceBackupPath,
    options.expectedHeight??heightCheck.height,
  );
  const ts = Date.now();
  if (!res.success || !res.backupPath || !res.sourceBackupPath) {
    // 실패 시점의 원본만 숨겨진 비상 복구본으로 1개 보존한다. 일반 백업 5개와 24시간 주기를 건드리지 않는다.
    if (res.sourceBackupPath) {
      await recordBackup(world.id, res.sourceBackupPath, res.sourceBackupBytes ?? 0, {
        ts,
        kind: "conversion-recovery",
        format: "minecraft-current-portable",
        sha256: res.sourceBackupSha256,
      });
    }
    return { success: false as const, error: res.error || "구버전 변환에 실패했습니다." };
  }

  let sourceSnapshotDeleted = false;
  try {
    await fs.unlink(res.sourceBackupPath);
    sourceSnapshotDeleted = true;
  } catch { /* 파일 잠금/일시 오류면 아래에서 복구본 1개로 추적한다. */ }
  if (!sourceSnapshotDeleted) {
    await recordBackup(world.id, res.sourceBackupPath, res.sourceBackupBytes ?? 0, {
      ts,
      kind: "conversion-recovery",
      format: "minecraft-current-portable",
      sha256: res.sourceBackupSha256,
    });
  }

  const list = await recordBackup(world.id, res.backupPath, res.zipBytes ?? 0, {
    ts: ts + 1,
    kind: "converted",
    format: res.format,
    sha256: res.sha256,
    targetVersion,
    warnings: res.warnings,
    logPath: res.conversionLogPath,
  }, sourceSnapshotDeleted ? { dropKinds: ["conversion-recovery"] } : {});
  const converted = list.find((b) => b.path === res.backupPath);
  return {
    success: true as const,
    backup: converted ? {
      ts: converted.ts,
      bytes: converted.bytes,
      kind: converted.kind,
      format: converted.format,
      sha256: converted.sha256,
      targetVersion: converted.targetVersion,
      sourceDataVersion: converted.sourceDataVersion,
      warnings: converted.warnings,
    } : null,
    warnings: res.warnings ?? [],
  };
}

/** 월드 영구 삭제(소유자 전용). 서버 제거 + 백업 zip 삭제 + DB 레코드 삭제. */
export async function deleteCore(profile: WorldActor, worldId: string) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };

  if (world.mv_world) {
    const removed = await deleteMinecraftWorld(world.mv_world);
    if (!removed.success) return { success: false as const, retryable: true, error: "서버에서 월드를 삭제하지 못했습니다. 진행 중인 작업이 끝난 뒤 다시 시도해 주세요." };
  }
  await unlinkAllBackups(world.backups);
  if (world.backup_path) await fs.unlink(world.backup_path).catch(() => {});
  await prisma.minecraftWorld.delete({ where: { id: world.id } });
  await logWorld(profile.creator_name, "WORLD_DELETE", `월드 삭제: ${world.name}`);
  try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
  return { success: true as const, name: world.name };
}

/** 월드 수동 비활성화(소유자 전용). 백업 후 서버에서 내려 아카이브로. */
export async function deactivateCore(profile: WorldActor, worldId: string) {
  const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
  if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
  if (world.status !== "active") return { success: false as const, error: "활성 월드만 비활성화할 수 있습니다." };

  const ok = await archiveWorldLifecycle(world);
  if (!ok) return { success: false as const, error: "비활성화에 실패했습니다. (백업/서버 연결 확인)" };
  await logWorld(profile.creator_name, "WORLD_DEACTIVATE", `월드 비활성화: ${world.name}`);
  return { success: true as const, name: world.name };
}

/**
 * 기본 월드 생성(평지/야생). DB 레코드 + 서버 프로비저닝. 구조물은 건축용이라 기본 OFF.
 * flat = 평지 층 구성(웹 전용 옵션, null 이면 현행 기본 평지 그대로). 야생이면 무시된다.
 */
export async function createBasicCore(
  profile: WorldActor,
  name: string,
  generator: string,
  icon: string | null = null,
  generateStructures: boolean = false,
  flat: FlatSpec | null = null
) {
  const unverified = unverifiedResponse(profile); // 3종 인증 게이트(웹 대시보드·인게임 /월드 생성 공통)
  if (unverified) return unverified;
  const locked = lockedResponse(profile);
  if (locked) return locked;
  const v = validateWorldName(name);
  if (!v.ok) return { success: false as const, error: v.error };
  const cleanName = v.name;
  const gen = generator === "wild" ? "wild" : "flat";
  const nick = profile.minecraft_username || profile.creator_name;

  // 층 구성 검증은 여기서 끝낸다 — 서버는 잘못된 설정을 에러 없이 기본 평지로 바꿔버린다(flatPreset.ts 주석).
  const flatSpec = gen === "flat" ? flat : null;
  if (flatSpec) {
    const fv = validateFlatSpec(flatSpec);
    if (!fv.ok) return { success: false as const, error: fv.error };
  }

  const cap = await worldCountLimitError(profile);
  if (cap) return cap;

  const { worldKey, folder, dup } = await reserveWorldKey(profile.id, nick, cleanName);
  if (dup) {
    return {
      success: false as const,
      error: dup.status === "archived" ? "같은 이름의 보관된 월드가 있습니다. 복구하거나 다른 이름을 쓰세요." : "같은 이름의 월드가 이미 있습니다.",
    };
  }
  if (await displayNameTaken(profile.id, cleanName)) {
    return { success: false as const, error: "같은 이름의 월드가 이미 있습니다." };
  }

  const world = await prisma.minecraftWorld.create({
    data: {
      owner_id: profile.id,
      name: cleanName,
      world_key: worldKey,
      mv_world: folder,
      source: "basic",
      generator: gen,
      icon,
      status: "provisioning",
      last_active_at: new Date(),
    },
  });

  const provision = await createMinecraftWorld(folder, gen, 3000, generateStructures, flatSpec ? toGeneratorSettings(flatSpec) : null);
  // 층 구성이 적용되지 않았다면(서버가 조용히 기본 평지로 폴백 → 플러그인이 탐지해 월드를 지움)
  // 방금 만든 빈 레코드를 되돌린다 — 유저에겐 "요청한 대로 안 만들어졌다"가 성공으로 보이면 안 된다.
  if (!provision.success && /flat_settings_/.test(provision.error || "")) {
    await prisma.minecraftWorld.delete({ where: { id: world.id } }).catch(() => {});
    return { success: false as const, error: "층 구성이 서버에 적용되지 않아 생성을 취소했습니다. 프리셋으로 다시 시도해 주세요." };
  }
  if (provision.success) {
    await prisma.minecraftWorld.update({
      where: { id: world.id },
      // flags 초기값 = 게임모드 + 서버가 생성 시 적용한 건축용 기본값(평화 난이도·몹 스폰 끔·동물/골렘 차단).
      // flatLayers = 생성 시 쓴 층 구성(표시 전용 기록 — 생성 후에는 바꿀 수 없다).
      data: {
        size_bytes: BigInt(provision.sizeBytes ?? 0),
        version: provision.version ?? null,
        status: "active",
        flags: JSON.stringify({
          gamemode: "creative",
          ...(provision.flags || {}),
          ...(flatSpec ? { flatLayers: formatFlatCode(flatSpec) } : {}),
        }),
      },
    });
  }
  await pushWorldAccess(folder, profile.minecraft_uuid, null);

  await logWorld(
    profile.creator_name,
    "WORLD_CREATE",
    `월드 생성: ${cleanName} (${gen}, 구조물 ${generateStructures ? "ON" : "OFF"}${flatSpec ? `, 층 ${formatFlatCode(flatSpec)}` : ""})`
  );
  try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
  return { success: true as const, worldId: world.id, name: cleanName, provisioned: provision.success };
}

// ===== 인게임 전용 헬퍼 =====

/**
 * 인게임 /월드 생성 자동 이름 — 평지1, 야생1, 평지2, … 중 표시명·world_key 안 겹치는 첫 번호.
 * (인게임은 이름 입력 없이 생성 → 웹에서만 이름 변경.) 한도(100) 내에서 못 찾으면 null.
 */
export async function nextBasicWorldName(profileId: string, nick: string, generator: string): Promise<string | null> {
  const base = generator === "wild" ? "야생" : "평지";
  for (let n = 1; n <= 100; n++) {
    const name = `${base}${n}`;
    const worldKey = computeWorldKey(nick, name);
    const keyDup = await prisma.minecraftWorld.findFirst({ where: { owner_id: profileId, world_key: worldKey }, select: { id: true } });
    const nameDup = await prisma.minecraftWorld.findFirst({ where: { owner_id: profileId, name, status: { not: "archived" } }, select: { id: true } });
    if (!keyDup && !nameDup) return name;
  }
  return null;
}

/** 나에게 온 pending 양도 목록(인게임 /월드 수락·거절의 대상 선택용). */
export async function incomingTransfers(profile: WorldActor) {
  if (!profile.minecraft_uuid) return [];
  const worlds = await prisma.minecraftWorld.findMany({
    where: {
      pending_transfer_to: profile.id,
      OR: [
        { pending_transfer_uuid: { in: minecraftUuidVariants(profile.minecraft_uuid) } },
        { pending_transfer_uuid: null },
      ],
    },
    select: { id: true, name: true, size_bytes: true, version: true, owner: { select: { creator_name: true, minecraft_username: true, minecraft_nick: true } } },
    orderBy: { pending_transfer_at: "desc" },
  });
  return worlds.map((w) => ({
    worldId: w.id,
    name: w.name,
    sizeBytes: Number(w.size_bytes),
    version: w.version,
    fromName: w.owner?.minecraft_nick || w.owner?.minecraft_username || w.owner?.creator_name || "?",
  }));
}

/** 인게임 /월드 정보 메뉴용 스냅샷 — 뷰어 권한(소유자/초대멤버/관리자)에 따라 full/basic. */
export async function worldInfoSnapshot(
  viewer: { id: string; minecraft_uuid: string | null; role: string | null },
  world: MinecraftWorld & { owner?: { creator_name: string | null; minecraft_username: string | null; minecraft_nick?: string | null } | null },
  isAdmin: boolean
) {
  const isOwner = world.owner_id === viewer.id;
  const trusted = parseTrusted(world.trusted_players);
  const isTrusted = !!viewer.minecraft_uuid && trusted.some((t) => sameMinecraftUuid(t.uuid, viewer.minecraft_uuid));
  const full = isOwner || isTrusted || isAdmin;
  // 확인 메뉴 사전 게이트용 권한 플래그(서버가 실행 시 재검증). canBackup = 소유자 or backup 위임.
  const myPerms = permsFor(world.trusted_players, viewer.minecraft_uuid);
  const canBackup = isOwner || myPerms.backup;

  const backups = (() => {
    try {
      const arr = JSON.parse(world.backups || "[]");
      return Array.isArray(arr) ? arr.length : 0;
    } catch { return 0; }
  })();

  return {
    success: true as const,
    full,
    isOwner,
    canBackup,
    name: world.name,
    status: world.status,
    source: world.source,
    generator: world.generator,
    ownerName: world.owner?.minecraft_nick || world.owner?.minecraft_username || world.owner?.creator_name || "?",
    createdAt: world.created_at.toISOString(),
    sizeBytes: Number(world.size_bytes),
    version: world.version,
    // full 일 때만 상세(초대 목록·백업 시각) 노출 — 탐방 방문자에겐 기본 카드만.
    ...(full
      ? {
          // perms: 인게임 월드 관리 GUI 의 유저 권한 메뉴가 토글 초기 상태로 사용(소유자 화면).
          members: trusted.map((t) => ({ name: t.name, uuid: t.uuid || null, perms: t.perms })),
          lastBackupAt: world.last_backup_at ? world.last_backup_at.toISOString() : null,
          backupCount: backups,
          exploreShared: world.explore_shared, // 탐방 공유 토글 초기 상태
        }
      : {}),
  };
}
