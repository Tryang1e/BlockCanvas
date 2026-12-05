"use server";
import type { WorldDownloadVersion } from "@/lib/worldDownloadVersions";

import { promises as fs } from "fs";
import { prisma } from "@/lib/prisma";
import { sessionProfile, resolveViewProfile } from "@/lib/server-auth";
import { profileQuotaBytes, clampUserLevel } from "@/lib/worldQuota";
import { canModerate } from "@/lib/roles";
import { WORLD_ICON_KEYS } from "@/lib/worldIcons";
import { computeWorldKey, worldFolderFromKey } from "@/lib/worldNaming";
import { hasCapability, parseTrusted, permsFor } from "@/lib/worldPerms";
import { minecraftUuidVariants, sameMinecraftUuid } from "@/lib/minecraftUuid";
import { resolveMinecraftUuid } from "@/lib/minecraftResolve";
import { parseBackupList, recordBackup } from "@/lib/worldLifecycle";
import { evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { resolveInvitedWorldIds } from "@/lib/worldInvites";
import { playerSchematicsBytes } from "@/lib/schematics";
import type { FlatSpec } from "@/lib/flatPreset";
import { getMinecraftWorldInfo, importMinecraftWorld, deleteMinecraftWorld, teleportPlayerToWorld } from "@/lib/minecraft";
import { friendlyImportError } from "@/lib/worldImportErrors";
import { restoreImportRequestId } from "@/lib/worldImportRequest";
import { assertStagedSelection } from "@/lib/worldImportStaging";
import { validImportSelection, WORLD_UPLOAD_ID, type WorldImportSelection } from "@/lib/worldImportInspection";
import {
  parseFlags,
  validateWorldName,
  displayNameTaken,
  lockedResponse,
  unverifiedResponse,
  worldCountLimitError,
  logWorld,
  pushWorldAccess,
  ownerUuidOf,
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
  backupCore,
  duplicateWorldCore,
  exportWorldVersionCore,
  deleteCore,
  deactivateCore,
  createBasicCore,
} from "@/lib/worldManage";

// 인게임 개인 월드(클라우드)의 웹측 관리 액션 (MyIdea §2 / Builder's Refuge 스타일).
// 메타데이터는 DB, 실제 프로비저닝(Multiverse 생성)은 BlockCanvasLink 플러그인이 수행.
// 관리 로직 코어(초대/추방/양도/설정/백업/삭제/비활성화/생성)는 @/lib/worldManage 로 분리(웹 세션 + 인게임 HMAC 공유).

async function getAuthenticatedProfile() {
  const profile = await sessionProfile(); // 서명·만료·token_version 대조까지 (무효화 세션 거부)
  if (!profile) throw new Error("Unauthorized: Please log in first.");
  return profile;
}

/** 현재 사용자의 월드 목록 + 쿼터 사용량 조회. */
export async function getMyWorlds(viewAs?: string) {
  try {
    const { profile, readOnly } = await resolveViewProfile(viewAs);
    const ownerName = profile.minecraft_nick || profile.minecraft_username || profile.creator_name;
    const rows = await prisma.minecraftWorld.findMany({
      where: { owner_id: profile.id },
      orderBy: { created_at: "desc" },
    });

    // 양도 대기중 월드의 받는 사람 이름 일괄 조회(소유자 UI "양도 대기중 → {닉}" 표시용)
    const pendingIds = [...new Set(rows.filter((r) => r.pending_transfer_to).map((r) => r.pending_transfer_to as string))];
    const recipients = pendingIds.length
      ? await prisma.profile.findMany({ where: { id: { in: pendingIds } }, select: { id: true, creator_name: true, minecraft_username: true, minecraft_nick: true, minecraft_uuid: true } })
      : [];
    const recipientById = new Map(recipients.map((r) => [r.id, r]));

    const worlds = rows.map((w) => {
      const flags = parseFlags(w.flags);
      return {
        id: w.id,
        name: w.name,
        icon: w.icon,
        mvWorld: w.mv_world,
        source: w.source,
        ownerName,
        generator: w.generator,
        version: w.version,
        sizeBytes: Number(w.size_bytes),
        border: w.border,
        borderCenterX: typeof flags.borderCenterX === "number" && Number.isFinite(flags.borderCenterX) ? flags.borderCenterX : 0,
        borderCenterZ: typeof flags.borderCenterZ === "number" && Number.isFinite(flags.borderCenterZ) ? flags.borderCenterZ : 0,
        flags,
        trusted: parseTrusted(w.trusted_players),
        status: w.status,
        lastSaved: w.last_saved ? w.last_saved.toISOString() : null,
        lastBackupAt: w.last_backup_at ? w.last_backup_at.toISOString() : null,
        archivedAt: w.archived_at ? w.archived_at.toISOString() : null,
        createdAt: w.created_at.toISOString(),
        backups: parseBackupList(w.backups).filter((b) => b.kind !== "conversion-recovery").map((b) => ({
          ts: b.ts, bytes: b.bytes, kind: b.kind, format: b.format, sha256: b.sha256,
          targetVersion: b.targetVersion, sourceDataVersion: b.sourceDataVersion, warnings: b.warnings,
        })), // 경로·서버 로그 비노출
        pendingTransfer: w.pending_transfer_to ? (() => {
          const recipient = recipientById.get(w.pending_transfer_to);
          const name = recipient?.minecraft_nick || recipient?.minecraft_username || recipient?.creator_name || "?";
          return {
            name: w.pending_transfer_uuid && !sameMinecraftUuid(w.pending_transfer_uuid, recipient?.minecraft_uuid)
              ? `${name} (연동 계정 변경됨 — 재요청 필요)`
              : name,
          };
        })() : null,
        exploreShared: w.explore_shared,        // 탐방 공유 ON 여부(소유자 토글)
        exploreSuspended: w.explore_suspended,  // 관리자 정지 여부
      };
    });

    // 쿼터 사용량 = 모든 월드(활성+비활성) + 스키매틱 폴더(공동 풀). 비활성화로는 안 줄고 삭제해야 줄어든다(잠금이 의미를 갖도록).
    const worldBytes = worlds.reduce((s, w) => s + w.sizeBytes, 0);
    const schemBytes = profile.minecraft_uuid ? await playerSchematicsBytes(profile.minecraft_uuid) : 0;
    const usedBytes = worldBytes + schemBytes;
    const totalRaw = profileQuotaBytes(profile);

    // 대시보드 진입 시 쿼터 재평가(경고/잠금 enforcement) — 상태를 배너용으로 반환.
    // 읽기 전용(어드민 조회) 시엔 enforcement(자동 비활성화 등 부수효과)를 일으키지 않고 현재 상태만 표시.
    let quotaState = profile.world_quota_state;
    if (!readOnly) {
      try {
        quotaState = (await evaluateQuota(profile.id)).state;
      } catch { /* 평가 실패는 무시 */ }
    }

    return {
      success: true as const,
      worlds,
      quota: {
        usedBytes,
        totalBytes: Number.isFinite(totalRaw) ? totalRaw : null, // null = 무제한
        worldCount: worlds.length,
        worldBytes, // 분해 표시용(월드 / 스키매틱 공동 풀)
        schemBytes,
        level: (profile.role || "").toLowerCase() === "user" ? clampUserLevel(profile.user_level) : null, // 일반 사용자만
      },
      quotaState,
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 내가 초대(trusted)된 다른 사람의 월드 목록. */
export async function getInvitedWorlds(viewAs?: string) {
  try {
    const { profile } = await resolveViewProfile(viewAs);
    if (!profile.minecraft_uuid) return { success: true as const, worlds: [] };

    // uuid 또는 닉네임(초대 당시 미연동으로 uuid 가 빈 항목)으로 매칭 + uuid 자가치유 백필
    const ids = await resolveInvitedWorldIds({
      profileId: profile.id,
      uuid: profile.minecraft_uuid,
      username: profile.minecraft_username,
      nickname: profile.minecraft_nick,
    });
    if (ids.size === 0) return { success: true as const, worlds: [] };

    const rows = await prisma.minecraftWorld.findMany({
      where: { id: { in: [...ids] }, status: { not: "archived" } },
      include: { owner: { select: { creator_name: true, minecraft_username: true, minecraft_nick: true } } },
      orderBy: { created_at: "desc" },
    });

    const worlds = rows.map((w) => {
      const flags = parseFlags(w.flags);
      return {
        id: w.id,
        name: w.name,
        icon: w.icon,
        mvWorld: w.mv_world,
        source: w.source,
        ownerName: w.owner?.minecraft_nick || w.owner?.minecraft_username || w.owner?.creator_name || "?",
        generator: w.generator,
        version: w.version,
        sizeBytes: Number(w.size_bytes),
        border: w.border,
        borderCenterX: typeof flags.borderCenterX === "number" && Number.isFinite(flags.borderCenterX) ? flags.borderCenterX : 0,
        borderCenterZ: typeof flags.borderCenterZ === "number" && Number.isFinite(flags.borderCenterZ) ? flags.borderCenterZ : 0,
        flags,
        trusted: parseTrusted(w.trusted_players),
        myPerms: permsFor(w.trusted_players, profile.minecraft_uuid), // 내 권한(초대된 월드에서 보이는 기능 결정)
        status: w.status,
        createdAt: w.created_at.toISOString(),
      };
    });
    return { success: true as const, worlds };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 같은 (닉, 이름)이 이미 있으면 "이름 (2)", "이름 (3)" … 으로 자동 번호를 붙여 충돌 없는
 * 표시 이름 + world_key(해시) + 폴더를 찾는다. 이름이 달라지면 sha256 해시(폴더)도 자연히 고유해진다.
 * → 같은 맵을 여러 번 삽입할 수 있게 한다. 폴더(해시) 충돌은 보관 포함 전 상태로, 표시 이름 충돌은 활성 월드 기준으로 검사.
 * 한도(100) 초과 시 null (호출부에서 에러 처리).
 */
async function reserveUniqueWorld(
  profileId: string,
  nick: string,
  baseName: string
): Promise<{ name: string; worldKey: string; folder: string } | null> {
  for (let n = 1; n <= 100; n++) {
    const name = n === 1 ? baseName : `${baseName} (${n})`;
    const worldKey = computeWorldKey(nick, name);
    const folder = worldFolderFromKey(worldKey);
    const keyDup = await prisma.minecraftWorld.findFirst({ where: { owner_id: profileId, world_key: worldKey }, select: { id: true } });
    const nameDup = await prisma.minecraftWorld.findFirst({ where: { owner_id: profileId, name, status: { not: "archived" } }, select: { id: true } });
    if (!keyDup && !nameDup) return { name, worldKey, folder };
  }
  return null;
}

/**
 * 기본 월드 생성(평지/야생). 코어(createBasicCore)에 위임 — 인게임 생성과 동일 로직.
 * flat = 평지 층 구성(웹 전용 옵션). 인게임 생성은 이 인자를 안 넘기므로 자동으로 기본 평지가 된다.
 */
export async function createWorld(
  name: string,
  generator: string,
  icon?: string,
  generateStructures: boolean = false,
  flat?: FlatSpec | null
) {
  try {
    const profile = await getAuthenticatedProfile();
    const validIcon = icon && WORLD_ICON_KEYS.includes(icon) ? icon : null;
    return await createBasicCore(profile, name, generator, validIcon, generateStructures, flat ?? null);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 검사한 ZIP의 대상 하나를 명시적으로 확정한 뒤 호출한다. 고정된 선택을 서버에서 다시 검증한다.
 * 쿼터 예약·등록을 처리하며, 입력 파일의 보관과 정리는 confirm 라우트가 담당한다.
 */
export async function importWorld(
  name: string,
  icon: string | undefined,
  stagingPath: string,
  sizeBytes: number,
  opts?: { keepStaging?: boolean; importKey?: string; selection?: WorldImportSelection }
) {
  // 응답 유실은 서버 중단을 의미하지 않는다. 미확정 요청은 입력·예약을 남겨 같은 request_id로 확인한다.
  let pending = false;
  try {
    const profile = await getAuthenticatedProfile();
    const unverified = unverifiedResponse(profile); // 생성과 동일한 3종 인증 게이트(업로드도 '월드 보유' 경로)
    if (unverified) return unverified;
    const locked = lockedResponse(profile);
    if (locked) return locked;

    if (!opts?.importKey || !WORLD_UPLOAD_ID.test(opts.importKey) || !validImportSelection(opts.selection)) {
      return { success: false as const, error: friendlyImportError("import_selection_required") };
    }
    const candidate = await assertStagedSelection(profile.id, opts.importKey, stagingPath, opts.selection, { name, icon });
    sizeBytes = candidate.sizeBytes;

    // 멱등: 같은 importKey(=업로드 uploadId)로 이미 삽입된 월드가 있으면 재삽입하지 않고 그 결과를 반환한다.
    const existing = opts?.importKey
      ? await prisma.minecraftWorld.findFirst({ where: { import_key: opts.importKey, owner_id: profile.id } })
      : null;
    if (existing && existing.status !== "provisioning") {
      return { success: true as const, worldId: existing.id, name: existing.name };
    }
    // 예약 이름에는 자동 중복 접미사 "(2)" 등이 붙을 수 있다. 이미 검증해 저장한 이름은 재검증하지 않는다.
    const v = existing ? { ok: true as const, name: existing.name } : validateWorldName(name);
    if (!v.ok) return { success: false as const, error: v.error };
    const cleanName = v.name;
    const validIcon = icon && WORLD_ICON_KEYS.includes(icon) ? icon : null;
    const nick = profile.minecraft_username || profile.creator_name;

    const cap = existing ? null : await worldCountLimitError(profile);
    if (cap) return cap;

    // 같은 맵 재삽입 허용: 이름이 겹치면 "이름 (2)", "이름 (3)" … 으로 자동 번호 → 폴더 해시도 자연히 고유.
    const reserved = existing?.mv_world
      ? { name: existing.name, worldKey: existing.world_key, folder: existing.mv_world }
      : await reserveUniqueWorld(profile.id, nick, cleanName);
    if (!reserved) {
      return { success: false as const, error: "같은 이름의 월드가 너무 많습니다. 다른 이름을 사용해 주세요." };
    }
    const { name: finalName, worldKey, folder } = reserved;

    let world;
    try {
      world = existing ?? await prisma.minecraftWorld.create({
        data: {
          owner_id: profile.id,
          name: finalName,
          world_key: worldKey,
          mv_world: folder,
          source: "import",
          generator: "import",
          flags: JSON.stringify({ importSelection: opts.selection }),
          icon: validIcon,
          size_bytes: BigInt(Math.max(0, Math.floor(candidate.sizeBytes))),
          status: "provisioning",
          last_active_at: new Date(),
          import_key: opts?.importKey ?? null, // 멱등 키(청크 업로드 uploadId). 재시도 시 중복 삽입 차단.
          backup_path: stagingPath, // provisioning 동안만 입력 보관. 응답 유실 후 같은 요청 재개에 사용한다.
        },
      });
    } catch (e: unknown) {
      // import_key unique 충돌(P2002) — 직전 시도의 롤백/정리 삭제가 유실된 드문 DB 경합. 원자적으로 멱등 처리.
      if ((e as { code?: string })?.code === "P2002" && opts?.importKey) {
        const again = await prisma.minecraftWorld.findFirst({ where: { import_key: opts.importKey, owner_id: profile.id } });
        if (again && again.status !== "provisioning") {
          return { success: true as const, worldId: again.id, name: again.name };
        }
        pending = true;
        return { success: false as const, retryable: true, pending: true, error: friendlyImportError("import_in_progress") };
      }
      throw e;
    }

    pending = true;
    const inputPath = existing?.backup_path || stagingPath;
    const res = await importMinecraftWorld(folder, inputPath, 3000, undefined, undefined, world.id, opts.selection);

    if (!res.success) {
      if (res.pending || res.retryable || res.status >= 500) {
        return { success: false as const, retryable: true, pending: true, error: res.error || friendlyImportError("import_status_unknown") };
      }
      // 확정 실패의 서버 롤백은 import 트랜잭션이 담당한다. world_exists 등 남의 폴더는 절대 지우지 않는다.
      await prisma.minecraftWorld.delete({ where: { id: world.id } });
      pending = false;
      return { success: false as const, error: res.error || "서버에 월드를 삽입하지 못했습니다. (서버 연결/zip 확인)" };
    }
    // 압축 해제 후 실제 용량이 쿼터를 넘으면 등록 취소(롤백) — zip 사전검사를 통과해도 확정 차단. 공동 풀(월드+스키매틱) 기준.
    const total = profileQuotaBytes(profile);
    if (Number.isFinite(total)) {
      const agg = await prisma.minecraftWorld.aggregate({ where: { owner_id: profile.id }, _sum: { size_bytes: true } });
      const schemBytes = profile.minecraft_uuid ? await playerSchematicsBytes(profile.minecraft_uuid) : 0;
      const usedAll = Number(agg._sum.size_bytes ?? BigInt(0)) - Number(world.size_bytes)
        + (res.sizeBytes ?? Math.floor(sizeBytes)) + schemBytes;
      if (usedAll > total) {
        if (world.mv_world && !(await deleteMinecraftWorld(world.mv_world)).success) {
          return { success: false as const, retryable: true, pending: true, error: "용량 초과로 삽입을 취소하는 중입니다. 같은 파일로 다시 시도해 정리 결과를 확인해 주세요." };
        }
        if (res.legacyOriginalPath) await fs.unlink(res.legacyOriginalPath).catch(() => {});
        await prisma.minecraftWorld.delete({ where: { id: world.id } });
        pending = false;
        return { success: false as const, error: "압축 해제 후 용량이 클라우드 쿼터를 초과합니다. 월드가 등록되지 않았습니다." };
      }
    }
    await prisma.minecraftWorld.update({
      where: { id: world.id },
      data: {
        size_bytes: BigInt(res.sizeBytes ?? Math.floor(sizeBytes)),
        version: res.version ?? null,
        status: "active",
        backup_path: null,
        flags: JSON.stringify({ gamemode: "creative", importSelection: opts.selection, ...(res.compatibilityLimit ? { compatibilityLimit: res.compatibilityLimit } : {}) }),
      },
    });
    pending = false;
    if (res.legacyOriginalPath) {
      try {
        await recordBackup(world.id, res.legacyOriginalPath, res.legacyOriginalBytes ?? 0, {
          kind: "legacy-original",
          format: "minecraft-java-original",
          sha256: res.legacyOriginalSha256,
          sourceDataVersion: res.sourceDataVersion,
        });
      } catch (e) {
        // 실제 월드 삽입은 이미 성공했다. 메타데이터 기록 실패 때문에 업로드 전체를 실패로 돌려 중복 삽입시키지 않는다.
        console.error("[world-import] legacy original metadata 기록 실패", e);
      }
    }
    await pushWorldAccess(folder, profile.minecraft_uuid, null); // 소유자 빌드 권한 등록
    await logWorld(profile.creator_name, "WORLD_IMPORT", `월드 삽입: ${finalName}`);
    try { await evaluateQuota(profile.id); } catch { /* 평가 실패는 무시 */ }
    return { success: true as const, worldId: world.id, name: finalName, legacyOriginalAvailable: !!res.legacyOriginalPath };
  } catch (e: unknown) {
    if (pending) return { success: false as const, retryable: true, pending: true, error: friendlyImportError("import_status_unknown") };
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 서버에서 월드 실시간 정보(크기·게임룰·보더)를 가져와 반환한다.
 * 소유자 조회 시 DB 캐시(size_bytes/flags/border/status)에 반영한다. 초대(trusted)자는 읽기만.
 */
export async function getWorldLive(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };

    const isOwner = world.owner_id === profile.id;
    const isTrusted = !!profile.minecraft_uuid && parseTrusted(world.trusted_players).some((member) =>
      sameMinecraftUuid(member.uuid, profile.minecraft_uuid)
    );
    if (!isOwner && !isTrusted) return { success: false as const, error: "권한이 없습니다." };
    if (!world.mv_world) return { success: false as const, error: "아직 서버에 프로비저닝되지 않았습니다." };
    // 삽입/복제는 서버의 완료 영수증을 받아야 확정된다. 폴더 존재 조회로 진행 중 예약을 활성화하지 않는다.
    if (world.status === "provisioning" && world.import_key) {
      return { success: false as const, retryable: true, pending: true, error: friendlyImportError("import_in_progress") };
    }

    const info = await getMinecraftWorldInfo(world.mv_world);
    if (!info.success || !info.exists) {
      return { success: false as const, error: "서버에서 월드를 찾을 수 없습니다. (서버 연결/프로비저닝 확인)" };
    }
    // 기존 flags(gamemode 등 서버가 되읽지 못하는 값) 위에 라이브 값(게임룰/난이도/랜덤틱/폭발방지)을 덮어쓴다.
    const settings: Record<string, unknown> = { ...parseFlags(world.flags), ...(info.gamerules || {}) };
    if (info.difficulty !== undefined) settings.difficulty = info.difficulty;
    if (info.randomTickSpeed !== undefined) settings.randomTickSpeed = info.randomTickSpeed;
    if (info.time !== undefined) settings.time = info.time;
    if (info.weather !== undefined) settings.weather = info.weather;
    if (info.explosionBlocked !== undefined) settings.explosionBlocked = info.explosionBlocked;
    if (info.compatibilityLimit !== undefined) settings.compatibilityLimit = info.compatibilityLimit;
    const sizeBytes = info.sizeBytes ?? Number(world.size_bytes);
    const border = typeof info.border === "number" ? info.border : world.border;
    const cachedBorderCenterX = typeof settings.borderCenterX === "number" && Number.isFinite(settings.borderCenterX) ? settings.borderCenterX : 0;
    const cachedBorderCenterZ = typeof settings.borderCenterZ === "number" && Number.isFinite(settings.borderCenterZ) ? settings.borderCenterZ : 0;
    const borderCenterX = typeof info.borderCenterX === "number" && Number.isFinite(info.borderCenterX) ? info.borderCenterX : cachedBorderCenterX;
    const borderCenterZ = typeof info.borderCenterZ === "number" && Number.isFinite(info.borderCenterZ) ? info.borderCenterZ : cachedBorderCenterZ;
    settings.borderCenterX = borderCenterX;
    settings.borderCenterZ = borderCenterZ;
    const version = info.version ?? world.version;

    if (isOwner) {
      // 소유자 열람 = "사용" → last_active_at 갱신(30일 수명주기 리셋).
      await prisma.minecraftWorld.update({
        where: { id: world.id },
        data: {
          size_bytes: BigInt(sizeBytes),
          flags: JSON.stringify(settings),
          border,
          version,
          status: world.status === "provisioning" ? "active" : world.status,
          last_saved: new Date(),
          last_active_at: new Date(),
        },
      });
      try { await evaluateQuota(world.owner_id); } catch { /* 평가 실패는 무시 */ } // 크기 갱신 → 경고/잠금 반영
      try {
        await pushWorldAccess(
          world.mv_world,
          profile.minecraft_uuid,
          world.trusted_players,
          typeof settings.compatibilityLimit === "string" ? settings.compatibilityLimit : null
        );
      } catch { /* best-effort */ } // 빌드 권한 + 권장 다운로드 버전 재동기화
    }

    return { success: true as const, live: { loaded: !!info.loaded, sizeBytes, border, borderCenterX, borderCenterZ, gamerules: settings, version } };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드 게임룰 변경(소유자/위임 gamerule). 코어에 위임. */
export async function setWorldGamerule(worldId: string, rule: string, value: boolean) {
  try {
    const profile = await getAuthenticatedProfile();
    return await setGameruleCore(profile, worldId, rule, value);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 게임룰이 아닌 월드 설정 변경(난이도/랜덤틱/시간/폭발방지/보호오버라이드/게임모드). 코어에 위임. */
export async function setWorldSetting(worldId: string, key: string, value: string | number | boolean) {
  try {
    const profile = await getAuthenticatedProfile();
    return await setSettingCore(profile, worldId, key, value);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드 백업(소유자/위임 backup). 24h 1회 + 5개 큐. force=다운로드용. 코어에 위임. */
export async function backupWorld(worldId: string, opts?: { force?: boolean }) {
  try {
    const profile = await getAuthenticatedProfile();
    return await backupCore(profile, worldId, opts);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 소유한 월드의 현재 상태를 새 독립 월드로 복제한다. */
export async function duplicateWorld(worldId: string, name: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await duplicateWorldCore(profile, worldId, name);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드보더 지름 변경(소유자 전용). 인게임 명령과 같은 코어를 사용한다. */
export async function setWorldBorder(worldId: string, size: number) {
  try {
    const profile = await getAuthenticatedProfile();
    return await setWorldBorderCore(profile, worldId, size);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드보더 중심 좌표 변경(소유자 전용). */
export async function setWorldBorderCenter(worldId: string, x: number, z: number) {
  try {
    const profile = await getAuthenticatedProfile();
    return await setWorldBorderCenterCore(profile, worldId, { x, z });
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 접속 중인 본인 위치를 월드보더 중심으로 사용한다. 플레이어가 해당 개인 월드 안에 있어야 한다. */
export async function setWorldBorderCenterToPlayer(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await setWorldBorderCenterCore(profile, worldId, { usePlayerLocation: true });
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 26.2 월드의 1.21.11 호환 다운로드 복제본 생성. 원본 월드는 변경하지 않는다. */
export async function exportWorldVersion(worldId: string, targetVersion: WorldDownloadVersion = "1.21.11") {
  try {
    const profile = await getAuthenticatedProfile();
    return await exportWorldVersionCore(profile, worldId, targetVersion);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 장시간 변환 중 프록시가 Server Action 연결을 먼저 끊어도, 백그라운드에서 등록된 변환본을
 * 클라이언트가 짧은 요청으로 회수할 수 있게 한다. 서버 경로와 변환 로그 경로는 노출하지 않는다.
 */
export async function getConvertedWorldBackupSince(
  worldId: string,
  targetVersion: WorldDownloadVersion,
  afterTs: number,
) {
  try {
    const profile = await getAuthenticatedProfile();
    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (!hasCapability(world, profile, "download")) {
      return { success: false as const, error: "다운로드 권한이 없습니다." };
    }

    const safeAfterTs = Number.isFinite(afterTs) ? Math.max(0, Math.floor(afterTs)) : 0;
    const converted = parseBackupList(world.backups).find((backup) =>
      backup.kind === "converted"
      && backup.targetVersion === targetVersion
      && backup.ts > safeAfterTs
    );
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
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드 영구 삭제(소유자 전용). 코어에 위임. */
export async function deleteWorld(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await deleteCore(profile, worldId);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드 수동 비활성화(소유자 전용). 코어에 위임. */
export async function deactivateWorld(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await deactivateCore(profile, worldId);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드에 멤버 초대(소유자/위임 invite). 코어에 위임. withEdit=빌드(편집) 권한 동시 부여(웹 초대 UI 기본). */
export async function inviteWorldMember(worldId: string, playerName: string, withEdit?: boolean) {
  try {
    const profile = await getAuthenticatedProfile();
    return await inviteMemberCore(profile, worldId, playerName, { edit: !!withEdit });
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** "인게임 입장" — 접속 중인 내 캐릭터를 이 월드로 텔레포트(소유자/초대 멤버 전용). */
export async function teleportToWorld(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    if (!profile.minecraft_uuid) return { success: false as const, error: "마인크래프트 계정 연동이 필요합니다." };
    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    const isOwner = world.owner_id === profile.id;
    const isMember = parseTrusted(world.trusted_players).some((t) => sameMinecraftUuid(t.uuid, profile.minecraft_uuid));
    if (!isOwner && !isMember) return { success: false as const, error: "이 월드에 입장할 권한이 없습니다." };
    if (world.status !== "active" || !world.mv_world) return { success: false as const, error: "활성 월드만 입장할 수 있습니다." };

    const res = await teleportPlayerToWorld(profile.minecraft_uuid, world.mv_world, world.name);
    if (!res.success) {
      const friendly =
        res.status === 404
          ? "지금 서버에 접속해 있지 않아요. 마인크래프트에 접속한 뒤 다시 눌러주세요."
          : res.status === 410
          ? "서버에서 월드를 찾지 못했습니다. 월드 상태를 확인해 주세요."
          : res.status === 422
          ? "월드 데이터가 손상되어 서버가 열지 못했습니다. 백업 복구를 시도하거나 관리자에게 문의해 주세요. (자세한 사유는 인게임 채팅에 안내됩니다)"
          : "서버에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.";
      return { success: false as const, error: friendly };
    }
    return { success: true as const, message: `인게임에서 '${world.name}' 월드로 이동했습니다.` };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드 멤버 제외(소유자/위임 kick). 코어에 위임. */
export async function kickWorldMember(worldId: string, memberName: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await kickMemberCore(profile, worldId, memberName);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 초대받은 월드에서 본인이 스스로 나간다(원치 않은 초대 탈퇴). 소유자는 사용 불가(삭제/양도 사용). */
export async function leaveWorld(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    if (!profile.minecraft_uuid) return { success: false as const, error: "마인크래프트 계정 연동이 필요합니다." };

    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (world.owner_id === profile.id) return { success: false as const, error: "소유한 월드는 나갈 수 없습니다. (삭제 또는 양도를 사용하세요)" };

    const trusted = parseTrusted(world.trusted_players);
    const mine = new Set<string>();
    for (const member of trusted) {
      if (sameMinecraftUuid(member.uuid, profile.minecraft_uuid)) {
        mine.add(member.uuid || member.name);
        continue;
      }
      if (!member.uuid && member.name) {
        const resolved = await resolveMinecraftUuid(member.name);
        if (sameMinecraftUuid(resolved, profile.minecraft_uuid)) mine.add(member.name);
      }
    }
    const isMe = (member: { uuid: string; name: string }) => mine.has(member.uuid || member.name);
    if (!trusted.some(isMe)) return { success: false as const, error: "초대된 월드가 아닙니다." };

    const next = trusted.filter((t) => !isMe(t));
    await prisma.minecraftWorld.update({ where: { id: world.id }, data: { trusted_players: JSON.stringify(next) } });
    await pushWorldAccess(world.mv_world, await ownerUuidOf(world, profile), JSON.stringify(next)); // 소유자 기준 빌드권한 재동기화(내 권한 회수)
    await logWorld(profile.creator_name, "WORLD_LEAVE", `월드 나가기: ${world.name}`);
    return { success: true as const };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 초대 멤버의 권한(edit/gamerule/backup/download/invite/kick) on/off (소유자 전용). 인게임 GUI 와 공유하는 코어(setMemberPermCore)에 위임. */
export async function setMemberPermission(worldId: string, memberName: string, perm: string, value: boolean) {
  try {
    const profile = await getAuthenticatedProfile();
    return await setMemberPermCore(profile, worldId, memberName, perm, value);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 월드 소유권 양도 요청(소유자 전용). 받는 사람이 수락해야 완료(플롯 양도와 동일한 흐름). 코어에 위임. */
export async function transferWorld(worldId: string, recipientName: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await transferWorldCore(profile, worldId, recipientName);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 양도 수락(받는 사람 전용). 코어에 위임. */
export async function acceptWorldTransfer(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await acceptTransferCore(profile, worldId);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 양도 취소(소유자) 또는 거절(받는 사람). 코어에 위임. */
export async function cancelWorldTransfer(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    return await cancelTransferCore(profile, worldId);
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 나에게 양도 요청된 월드들(받는 사람용 — 수락/거절 UI). */
export async function getIncomingTransfers(viewAs?: string) {
  try {
    const { profile } = await resolveViewProfile(viewAs);
    if (!profile.minecraft_uuid) return [];
    const worlds = await prisma.minecraftWorld.findMany({
      where: {
        pending_transfer_to: profile.id,
        OR: [
          { pending_transfer_uuid: { in: minecraftUuidVariants(profile.minecraft_uuid) } },
          { pending_transfer_uuid: null },
        ],
      },
      select: { id: true, name: true, icon: true, version: true, size_bytes: true, owner: { select: { creator_name: true, minecraft_username: true, minecraft_nick: true } } },
    });
    return worlds.map((w) => ({
      id: w.id,
      name: w.name,
      icon: w.icon,
      version: w.version,
      sizeBytes: Number(w.size_bytes),
      fromName: w.owner?.minecraft_nick || w.owner?.minecraft_username || w.owner?.creator_name || "?",
    }));
  } catch {
    return [];
  }
}

/** 아카이브된 월드 복구(소유자 전용). 백업 zip 으로 서버에 재삽입 후 활성화. */
export async function restoreWorld(worldId: string) {
  try {
    const profile = await getAuthenticatedProfile();
    const locked = lockedResponse(profile);
    if (locked) return locked;
    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (world.status !== "archived") return { success: false as const, error: "보관된 월드만 복구할 수 있습니다." };
    if (!world.mv_world || !world.backup_path) return { success: false as const, error: "복구할 백업이 없습니다." };
    // 복구는 보관(비활성)→활성이라 보유 한도를 소비한다. 한도 초과면 먼저 정리해야 복구 가능(전체 한도 불변식 유지).
    const cap = await worldCountLimitError(profile);
    if (cap) return cap;

    const savedFlags = parseFlags(world.flags);
    const compatibilityLimit = typeof savedFlags.compatibilityLimit === "string" ? savedFlags.compatibilityLimit : undefined;
    const res = await importMinecraftWorld(world.mv_world, world.backup_path, world.border, compatibilityLimit, undefined,
      restoreImportRequestId(world.id, world.archived_at, world.backup_path));
    if (!res.success) return { success: false as const, error: res.error || "복구에 실패했습니다. (서버 연결 확인)" };

    await prisma.minecraftWorld.update({
      where: { id: world.id },
      data: {
        status: "active",
        archived_at: null,
        last_active_at: new Date(),
        size_bytes: BigInt(res.sizeBytes ?? Number(world.size_bytes)),
        version: res.version ?? world.version,
        flags: JSON.stringify({
          ...savedFlags,
          ...(res.compatibilityLimit ? { compatibilityLimit: res.compatibilityLimit } : {}),
        }),
      },
    });
    await logWorld(profile.creator_name, "WORLD_RESTORE", `월드 복구: ${world.name}`);
    return { success: true as const };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 월드 표시 이름 변경(소유자 전용). 해시(world_key)와 서버 폴더(mv_world)는 그대로 둔다
 * → 서버 폴더 이동/재생성/재프로비저닝 없이 표시 이름만 바뀐다. 표시명 중복만 차단.
 */
export async function renameWorld(worldId: string, newName: string) {
  try {
    const profile = await getAuthenticatedProfile();
    const locked = lockedResponse(profile);
    if (locked) return locked;
    const v = validateWorldName(newName);
    if (!v.ok) return { success: false as const, error: v.error };
    const cleanName = v.name;

    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (world.name === cleanName) return { success: true as const, name: cleanName };

    if (await displayNameTaken(profile.id, cleanName, worldId)) {
      return { success: false as const, error: "같은 이름의 월드가 이미 있습니다." };
    }
    await prisma.minecraftWorld.update({ where: { id: world.id }, data: { name: cleanName } });
    await logWorld(profile.creator_name, "WORLD_RENAME", `월드 이름 변경: ${world.name} → ${cleanName}`);
    return { success: true as const, name: cleanName };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 월드 아이콘 변경(소유자 전용). 프리셋 키(WORLD_ICON_KEYS)만 허용하고, null 이면 기본 아이콘으로.
 * 표시용 메타데이터라 서버 폴더/프로비저닝과 무관하다(rename 과 동일하게 키만 갱신).
 */
export async function setWorldIcon(worldId: string, icon: string | null) {
  try {
    const profile = await getAuthenticatedProfile();
    const locked = lockedResponse(profile);
    if (locked) return locked;
    const validIcon = icon && WORLD_ICON_KEYS.includes(icon) ? icon : null;

    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (world.icon === validIcon) return { success: true as const, icon: validIcon };

    await prisma.minecraftWorld.update({ where: { id: world.id }, data: { icon: validIcon } });
    await logWorld(profile.creator_name, "WORLD_ICON", `월드 아이콘 변경: ${world.name} → ${validIcon ?? "기본"}`);
    return { success: true as const, icon: validIcon };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 유저당 탐방 공유 가능 월드 수. */
const EXPLORE_SHARE_MAX = 9;

/**
 * 탐방 공유 토글(소유자 전용). 켤 때 유저당 최대 EXPLORE_SHARE_MAX 개로 제한.
 * 실제 /탐방 목록 노출 조건은 (explore_shared && !explore_suspended && status=active) — 별도 API 에서 필터.
 */
export async function setWorldExploreShare(worldId: string, shared: boolean) {
  try {
    const profile = await getAuthenticatedProfile();
    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world || world.owner_id !== profile.id) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (world.explore_shared === shared) return { success: true as const, shared };
    if (shared) {
      if (world.explore_suspended) return { success: false as const, error: "관리자가 이 월드의 탐방 공유를 정지했습니다." };
      const sharedCount = await prisma.minecraftWorld.count({ where: { owner_id: profile.id, explore_shared: true } });
      if (sharedCount >= EXPLORE_SHARE_MAX) {
        return { success: false as const, error: `탐방 공유는 최대 ${EXPLORE_SHARE_MAX}개까지 가능합니다.` };
      }
    }
    await prisma.minecraftWorld.update({ where: { id: world.id }, data: { explore_shared: shared } });
    await logWorld(profile.creator_name, "WORLD_EXPLORE_SHARE", `탐방 공유 ${shared ? "ON" : "OFF"}: ${world.name}`);
    return { success: true as const, shared };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 탐방 공유 정지/해제(관리자·스태프 전용 — canModerate). 소유자 토글과 무관하게 목록에서 숨긴다(어뷰징 차단).
 * 정지 시 explore_shared 도 함께 끄지 않고 그대로 둬, 정지 해제하면 소유자의 기존 공유 의사가 복원되게 한다.
 */
export async function setWorldExploreSuspended(worldId: string, suspended: boolean) {
  try {
    const profile = await getAuthenticatedProfile();
    if (!canModerate(profile.role)) return { success: false as const, error: "권한이 없습니다." };
    const world = await prisma.minecraftWorld.findUnique({ where: { id: worldId } });
    if (!world) return { success: false as const, error: "월드를 찾을 수 없습니다." };
    if (world.explore_suspended === suspended) return { success: true as const, suspended };
    await prisma.minecraftWorld.update({ where: { id: world.id }, data: { explore_suspended: suspended } });
    await logWorld(profile.creator_name, "WORLD_EXPLORE_SUSPEND", `탐방 공유 ${suspended ? "정지" : "정지해제"}: ${world.name} (owner ${world.owner_id})`);
    return { success: true as const, suspended };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e) };
  }
}
