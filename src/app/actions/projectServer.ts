"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireStaff } from "@/lib/admin-auth";
import { notifyMinecraftPlayer, sendToServer } from "@/lib/minecraft";
import { canonicalMinecraftUuid, minecraftUuidVariants, normalizeMinecraftUuid } from "@/lib/minecraftUuid";
import { findPlayerServer } from "@/lib/presence";
import { activeMcServerIds } from "@/lib/mcServers";
import { resolveMinecraftIdentity } from "@/lib/minecraftResolve";

// 프로젝트 서버(제2 백엔드) 초대/추방 관리 — 어드민/스태프 전용.
//  등재된 minecraft_uuid 만 프로젝트 서버 로그인 가능(플러그인 ProjectGateListener 가
//  /api/minecraft/project-access 로 질의, fail-closed+허용자 캐시). 초대는 웹 계정(닉네임)
//  또는 마크 UUID 로 등록한다. 추방 시 현재 프로젝트 서버 접속 중이면 메인으로 돌려보낸다.

const ADMIN_PATH = "/adminpage/project-server";

async function audit(adminName: string, action: string, targetId: string, details: string) {
  await prisma.auditLog
    .create({ data: { admin_name: adminName, action, target_id: targetId, details } })
    .catch(() => {});
}

export interface ProjectMemberRow {
  id: string;
  minecraftUuid: string;
  minecraftUsername: string | null;
  creatorName: string | null; // 연동된 웹 계정(있으면)
  invitedBy: string | null;
  note: string | null;
  createdAt: string;
  onlineServer: string | null; // 현재 접속 서버 id(프레즌스, 없으면 null)
}

/** 초대 목록 + 연동 계정/현재 접속 서버 병합 조회. */
export async function listProjectMembers(): Promise<{ members: ProjectMemberRow[]; projectConfigured: boolean }> {
  await requireStaff();
  const rows = await prisma.projectServerMember.findMany({ orderBy: { created_at: "desc" } });
  const uuids = rows.map((r) => r.minecraft_uuid);
  const profiles = uuids.length
    ? await prisma.profile.findMany({
        where: { minecraft_uuid: { in: [...new Set(uuids.flatMap(minecraftUuidVariants))] } },
        select: { minecraft_uuid: true, creator_name: true, minecraft_username: true, minecraft_nick: true },
      })
    : [];
  const byUuid = new Map(profiles.map((p) => [normalizeMinecraftUuid(p.minecraft_uuid), p]));
  return {
    projectConfigured: activeMcServerIds().includes("project"),
    members: rows.map((r) => {
      const p = byUuid.get(normalizeMinecraftUuid(r.minecraft_uuid));
      return {
        id: r.id,
        minecraftUuid: r.minecraft_uuid,
        minecraftUsername: p?.minecraft_nick ?? p?.minecraft_username ?? r.minecraft_username ?? null,
        creatorName: p?.creator_name ?? null,
        invitedBy: r.invited_by,
        note: r.note,
        createdAt: r.created_at.toISOString(),
        onlineServer: findPlayerServer(r.minecraft_uuid),
      };
    }),
  };
}

/**
 * 초대 등록 — query 는 웹 닉네임(creator_name) / 마크 계정명(minecraft_username) / 마크 UUID 중 하나.
 * 웹 계정으로 찾은 경우 마크 연동(minecraft_uuid)이 없으면 거부(게이트가 UUID 기준이라 등록 불가).
 */
export async function addProjectMember(
  query: string,
  note?: string
): Promise<{ ok: boolean; error?: string; name?: string }> {
  const adminName = await requireStaff();
  const q = (query || "").trim();
  if (!q) return { ok: false, error: "닉네임 또는 마크 UUID 를 입력하세요." };

  let uuid: string | null = canonicalMinecraftUuid(q);
  let username: string | null = null;

  if (!uuid) {
    const identity = await resolveMinecraftIdentity(q);
    const fallbackProfiles = identity ? [] : await prisma.profile.findMany({
      where: { OR: [{ creator_name: q }, { display_name: q }] },
      select: { creator_name: true, minecraft_uuid: true, minecraft_username: true, minecraft_nick: true },
      take: 2,
    });
    if (!identity && fallbackProfiles.length > 1) {
      return { ok: false, error: `'${q}' 표시 이름이 여러 회원과 겹칩니다. 마크 계정명 또는 UUID를 입력하세요.` };
    }
    const profile = identity
      ? await prisma.profile.findUnique({
          where: { minecraft_uuid: identity.uuid },
          select: { creator_name: true, minecraft_uuid: true, minecraft_username: true, minecraft_nick: true },
        })
      : fallbackProfiles[0] ?? null;
    if (!profile) return { ok: false, error: `'${q}' 에 해당하는 회원/계정을 찾지 못했습니다.` };
    if (!profile.minecraft_uuid) {
      return { ok: false, error: `'${profile.creator_name}' 은 마크 계정이 연동되지 않아 등록할 수 없습니다.` };
    }
    uuid = canonicalMinecraftUuid(profile.minecraft_uuid) ?? profile.minecraft_uuid;
    username = profile.minecraft_nick ?? profile.minecraft_username ?? profile.creator_name;
  }

  const existing = await prisma.projectServerMember.findUnique({ where: { minecraft_uuid: uuid } });
  if (existing) return { ok: false, error: "이미 초대된 유저입니다." };

  await prisma.projectServerMember.create({
    data: {
      minecraft_uuid: uuid,
      minecraft_username: username,
      invited_by: adminName,
      note: (note || "").trim() || null,
    },
  });
  await audit(adminName, "project_server_invite", uuid, `프로젝트 서버 초대 (${username ?? uuid})`);

  // 인게임 안내(best-effort) — 접속 중이면 초대 사실 + 이동 명령 안내.
  notifyMinecraftPlayer(uuid, "프로젝트 서버에 초대되었습니다! /프로젝트 명령으로 이동할 수 있어요.").catch(() => {});

  revalidatePath(ADMIN_PATH);
  return { ok: true, name: username ?? uuid };
}

/** 초대 해제(추방) — 게이트에서 즉시 제외 + 현재 프로젝트 서버 접속 중이면 메인으로 송환. */
export async function removeProjectMember(id: string): Promise<{ ok: boolean; error?: string }> {
  const adminName = await requireStaff();
  const row = await prisma.projectServerMember.findUnique({ where: { id } });
  if (!row) return { ok: false, error: "이미 삭제된 항목입니다." };

  await prisma.projectServerMember.delete({ where: { id } });
  await audit(adminName, "project_server_kick", row.minecraft_uuid, `프로젝트 서버 초대 해제 (${row.minecraft_username ?? row.minecraft_uuid})`);

  // 지금 프로젝트 서버에 있으면 메인으로 돌려보낸다(best-effort — 실패해도 재접속 시 게이트가 막는다).
  if (findPlayerServer(row.minecraft_uuid) === "project") {
    sendToServer("project", "/api/player/send-server", { uuid: row.minecraft_uuid, server: "main" }, 4000).catch(() => {});
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

/** (관리) 초대된 유저를 프로젝트 서버로 강제 이동 — 웹판 콘솔 강제이동. 메인 접속 중이어야 한다. */
export async function sendMemberToProject(id: string): Promise<{ ok: boolean; error?: string }> {
  await requireStaff();
  const row = await prisma.projectServerMember.findUnique({ where: { id } });
  if (!row) return { ok: false, error: "초대 목록에 없는 유저입니다." };
  const at = findPlayerServer(row.minecraft_uuid);
  if (at === "project") return { ok: false, error: "이미 프로젝트 서버에 있습니다." };
  if (at !== "main") return { ok: false, error: "현재 메인 서버에 접속해 있지 않습니다." };
  const res = await sendToServer("main", "/api/player/send-server", { uuid: row.minecraft_uuid, server: "project" }, 4000);
  if (!res.success) return { ok: false, error: "이동 요청 실패 — 프록시/플러그인 상태를 확인하세요." };
  return { ok: true };
}
