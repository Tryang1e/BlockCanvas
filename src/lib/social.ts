import { prisma } from "@/lib/prisma";
import { resolveMinecraftIdentity } from "@/lib/minecraftResolve";
import { activeMcServerIds } from "@/lib/mcServers";
import { sendToServer } from "@/lib/minecraft";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";

/**
 * 인게임 친구·차단(/친구 · /차단)의 웹측 공용 코어 — 웹 DB 가 권위, 마크 서버는 판정용 캐시만 든다.
 *
 * <p>설계 요지
 * <ul>
 *   <li><b>Profile.id 쌍</b>으로 저장한다(minecraft_uuid 아님) — 닉변·재연동에도 관계가 유지되고 탈퇴 시 Cascade 로 정리된다.</li>
 *   <li>차단 <b>효과</b>는 방향이 없다(서로 안 보임). 그래서 마크로 내려보내는 건 언제나 <b>대칭 합집합</b>({@link mutedUuidsFor}) 하나뿐이다.
 *       DB 가 방향을 보존하는 이유는 오직 <b>해제 권한</b> — 내가 건 차단만 내가 푼다.</li>
 *   <li>변경마다 {@code Profile.social_rev} 를 +1 하고 그 값을 push 에 실어보낸다. 마크 캐시는 낮은 rev 를 무시해,
 *       접속 시드(수백 ms 왕복)와 실시간 push 가 경주해도 낡은 값이 최신 차단을 덮지 않는다.</li>
 * </ul>
 *
 * <p>⚠ 이 파일은 {@code lib/minecraft.ts} 를 단방향으로만 참조한다(순환 import 금지).
 * 디스코드 발신자 uuid 해석처럼 minecraft.ts 가 필요로 하는 값은 호출부가 인자로 넘긴다.
 */

/** 한 명분 push 페이로드 — muted 는 대칭 합집합(마크 UUID), rev 는 단조 증가 버전. */
export type SocialEntry = { uuid: string; muted: string[]; rev: number };

/** 친구·차단 각각의 상한. GUI 페이지(45칸)와 무관하게 DB 폭주를 막는 안전선. */
export const FRIEND_LIMIT = 100;
export const BLOCK_LIMIT = 100;

/** 거부 사유 — HTTP 오류가 아니라 200 + {success:false, reason} 으로 내린다(통신 실패와 구분). */
export type SocialReason =
  | "self"
  | "target_not_linked"
  | "already_friends"
  | "already_pending"
  | "blocked"
  | "not_friends"
  | "no_request"
  | "not_blocked"
  | "limit";

type MinimalProfile = {
  id: string;
  minecraft_uuid: string | null;
  minecraft_username: string | null;
  minecraft_nick: string | null;
  creator_name: string;
  block_invites: boolean;
};

const PROFILE_SELECT = {
  id: true,
  minecraft_uuid: true,
  minecraft_username: true,
  minecraft_nick: true,
  creator_name: true,
  block_invites: true,
} as const;

/** 표시용 이름 — 마크 닉 우선, 없으면 웹 크리에이터명. */
export function displayNameOf(p: MinimalProfile): string {
  return p.minecraft_nick || p.minecraft_username || p.creator_name;
}

// ──────────────────────────────────────────────────────────── 조회

/**
 * 디스코드 유저 id → 그 사람의 마크 UUID(미연동이면 null).
 * 디코↔마크 채팅 브릿지에서 "디스코드로 말한 사람"을 개인 차단 판정 대상으로 삼기 위한 역해석.
 * 연동하지 않은 디스코드 유저는 차단 대상이 될 수 없다(마크 신원이 없으므로) — 그 경우 무필터로 표시된다.
 */
export async function mcUuidByDiscordId(discordId: string): Promise<string | null> {
  if (!discordId) return null;
  const p = await prisma.profile.findFirst({
    where: { discord_id: discordId, minecraft_uuid: { not: null } },
    select: { minecraft_uuid: true },
  });
  return p?.minecraft_uuid ?? null;
}

/** 마크 UUID 로 Profile 조회(미연동이면 null). 플러그인 라우트의 유일한 행위자 해석 경로. */
export async function profileByMcUuid(uuid: string): Promise<MinimalProfile | null> {
  if (!uuid) return null;
  return prisma.profile.findFirst({ where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } }, select: PROFILE_SELECT });
}

/**
 * 초대/차단 대상 해석 — target_uuid(unique 조회)를 우선하고, 없을 때만 마크 닉으로 찾는다.
 * 닉 조회는 {@code minecraft_uuid != null} 로 좁힌 뒤 대소문자 무시 비교한다(SQLite 의 대소문자 비교 이슈 회피).
 * ⚠ 오프라인 대상은 플러그인이 UUID 를 모르므로 닉 경로를 탄다 — 인게임 참가자만 대상이라 후보 집합이 작다.
 */
export async function resolveTargetProfile(opts: {
  uuid?: string | null;
  name?: string | null;
}): Promise<MinimalProfile | null> {
  if (opts.uuid) {
    const byUuid = await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(opts.uuid) } },
      select: PROFILE_SELECT,
    });
    if (byUuid) return byUuid;
  }
  const name = (opts.name || "").trim().toLowerCase();
  if (!name) return null;
  const identity = await resolveMinecraftIdentity(name);
  if (!identity) return null;
  return prisma.profile.findUnique({ where: { minecraft_uuid: identity.uuid }, select: PROFILE_SELECT });
}

/**
 * 대칭 뮤트 집합 — (내가 차단한 사람) ∪ (나를 차단한 사람) 중 마크 연동된 UUID 만.
 * 마크 서버는 이 집합 하나로 채팅·귓속말·멘션·초대·/tp 를 전부 판정한다.
 */
export async function mutedUuidsFor(profileId: string): Promise<string[]> {
  const [made, received] = await Promise.all([
    prisma.playerBlock.findMany({
      where: { blocker_id: profileId, blocked: { minecraft_uuid: { not: null } } },
      select: { blocked: { select: { minecraft_uuid: true } } },
    }),
    prisma.playerBlock.findMany({
      where: { blocked_id: profileId, blocker: { minecraft_uuid: { not: null } } },
      select: { blocker: { select: { minecraft_uuid: true } } },
    }),
  ]);
  const set = new Set<string>();
  for (const b of made) if (b.blocked.minecraft_uuid) set.add(b.blocked.minecraft_uuid);
  for (const b of received) if (b.blocker.minecraft_uuid) set.add(b.blocker.minecraft_uuid);
  return [...set];
}

/** 두 프로필이 어느 방향으로든 차단 관계인가 — 귓속말 릴레이·초대 판정의 단일 진실. */
export async function isPairBlocked(aId: string, bId: string): Promise<boolean> {
  if (!aId || !bId || aId === bId) return false;
  const hit = await prisma.playerBlock.findFirst({
    where: {
      OR: [
        { blocker_id: aId, blocked_id: bId },
        { blocker_id: bId, blocked_id: aId },
      ],
    },
    select: { id: true },
  });
  return !!hit;
}

/**
 * 초대 차단 통합 판정 — 대상의 {@code block_invites}(전체 거부) 또는 <b>초대자↔대상 개인 차단</b>.
 * 플롯/월드 초대(웹 대시보드·인게임 GUI·인게임 명령) 세 경로가 전부 이 함수 하나를 쓴다.
 *
 * @param inviterProfileId 초대하는 쪽 Profile.id. null 이면 개인 차단은 판정하지 않는다(초대자 미상 경로 하위호환).
 */
export async function isInviteBlocked(opts: {
  inviterProfileId?: string | null;
  targetName: string;
}): Promise<boolean> {
  const targetProfile = await resolveTargetProfile({ name: opts.targetName });
  if (!targetProfile) return false;
  // ① 계정명과 인게임 닉 어느 쪽으로 입력해도 "초대 받지 않기"를 동일하게 적용한다.
  if (targetProfile.block_invites) return true;

  // ② 초대자와 대상이 개인 차단 관계인가.
  if (!opts.inviterProfileId) return false;
  return isPairBlocked(opts.inviterProfileId, targetProfile.id);
}

// ──────────────────────────────────────────────────────────── 스냅샷(시드 / GUI)

export type SocialPerson = { uuid: string; name: string; at?: string };

/**
 * 접속 시드(seed) 또는 GUI 전체(full) 스냅샷.
 * ⚠ {@code pending_in_count}(숫자)와 {@code pending_in}(배열)은 <b>키를 분리</b>한다 —
 *   같은 키가 scope 에 따라 타입이 바뀌면 플러그인 Gson 파싱이 터진다.
 */
export async function socialSnapshot(profileId: string, scope: "seed" | "full") {
  const [muted, rev, pendingInCount] = await Promise.all([
    mutedUuidsFor(profileId),
    prisma.profile.findUnique({ where: { id: profileId }, select: { social_rev: true } }),
    prisma.friendship.count({ where: { addressee_id: profileId, status: "pending" } }),
  ]);

  const base = {
    success: true as const,
    linked: true as const,
    muted,
    rev: rev?.social_rev ?? 0,
    pending_in_count: pendingInCount,
  };
  if (scope === "seed") return base;

  const [friendRows, incoming, outgoing, blocks] = await Promise.all([
    prisma.friendship.findMany({
      where: {
        status: "accepted",
        OR: [{ requester_id: profileId }, { addressee_id: profileId }],
      },
      select: {
        responded_at: true,
        requester: { select: PROFILE_SELECT },
        addressee: { select: PROFILE_SELECT },
      },
    }),
    prisma.friendship.findMany({
      where: { addressee_id: profileId, status: "pending" },
      select: { created_at: true, requester: { select: PROFILE_SELECT } },
      orderBy: { created_at: "desc" },
    }),
    prisma.friendship.findMany({
      where: { requester_id: profileId, status: "pending" },
      select: { created_at: true, addressee: { select: PROFILE_SELECT } },
      orderBy: { created_at: "desc" },
    }),
    // 내가 건 차단만 — 해제할 수 있는 것만 GUI 에 띄운다.
    //  "나를 차단한 사람"은 제3자 개인정보이자 보복 트리거라 절대 내려보내지 않는다(muted 합집합에만 익명으로 섞인다).
    prisma.playerBlock.findMany({
      where: { blocker_id: profileId },
      select: { created_at: true, blocked: { select: PROFILE_SELECT } },
      orderBy: { created_at: "desc" },
    }),
  ]);

  const person = (p: MinimalProfile, at?: Date | null): SocialPerson => ({
    uuid: p.minecraft_uuid || "",
    name: displayNameOf(p),
    ...(at ? { at: at.toISOString() } : {}),
  });

  return {
    ...base,
    friends: friendRows.map((f) => {
      const other = f.requester.id === profileId ? f.addressee : f.requester;
      return person(other, f.responded_at);
    }),
    pending_in: incoming.map((f) => person(f.requester, f.created_at)),
    pending_out: outgoing.map((f) => person(f.addressee, f.created_at)),
    blocks: blocks.map((b) => person(b.blocked, b.created_at)),
  };
}

// ──────────────────────────────────────────────────────────── 변경 + 전파

/**
 * 대상 프로필들의 {@code social_rev} 를 +1 하고 각자의 최신 대칭 집합을 만들어 반환한다.
 * 반환 엔트리는 그대로 {@link pushSocialToAllServers} 에 넘긴다.
 */
async function bumpAndBuildEntries(profileIds: string[]): Promise<SocialEntry[]> {
  const entries: SocialEntry[] = [];
  for (const id of profileIds) {
    const updated = await prisma.profile.update({
      where: { id },
      data: { social_rev: { increment: 1 } },
      select: { minecraft_uuid: true, social_rev: true },
    });
    if (!updated.minecraft_uuid) continue; // 미연동 — 마크에 내려보낼 대상이 아님
    entries.push({
      uuid: updated.minecraft_uuid,
      muted: await mutedUuidsFor(id),
      rev: updated.social_rev,
    });
  }
  return entries;
}

/**
 * 확정 집합을 <b>전 활성 서버</b>에 팬아웃한다(프레즌스 라우팅 금지 — 대상이 어느 서버에 있든,
 * 심지어 상대편만 접속 중이어도 양쪽 서버가 같은 판정을 하도록).
 * fire-and-forget + 실패 시 1회 재시도(2초 뒤). 그래도 놓치면 플러그인의 주기 리시드가 치유한다.
 */
export function pushSocialToAllServers(entries: SocialEntry[]): void {
  if (!entries.length) return;
  const payload = { entries };
  for (const id of activeMcServerIds()) {
    void sendToServer(id, "/api/social/update", payload, 4000).then((res) => {
      if (res.success) return;
      // 재시도 1회 — 서버 재시작/GC 스톨 같은 짧은 단절을 흡수한다.
      setTimeout(() => {
        void sendToServer(id, "/api/social/update", payload, 4000).then((retry) => {
          if (!retry.success) {
            console.warn(
              `[social-push] ${id} 전파 실패(재시도 포함) ${retry.status} — 해당 서버는 다음 주기 리시드까지 낡은 상태입니다.`
            );
          }
        });
      }, 2000);
    });
  }
}

/**
 * 친구 요청/수락/거절/삭제. 방향성 {@code @@unique} 때문에 동시 상호신청을 DB 가 막지 못하므로
 * <b>트랜잭션 안에서 양방향 선조회</b> 후 역방향 pending 이면 accepted 로 승격한다(mutual).
 */
export async function applyFriendAction(
  actor: MinimalProfile,
  target: MinimalProfile,
  action: "invite" | "accept" | "reject" | "remove"
): Promise<
  | { ok: true; status: "pending" | "accepted" | "removed" | "rejected"; mutual: boolean }
  | { ok: false; reason: SocialReason }
> {
  if (actor.id === target.id) return { ok: false, reason: "self" };

  if (action === "invite" && (await isPairBlocked(actor.id, target.id))) {
    return { ok: false, reason: "blocked" };
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.friendship.findFirst({
      where: {
        OR: [
          { requester_id: actor.id, addressee_id: target.id },
          { requester_id: target.id, addressee_id: actor.id },
        ],
      },
    });

    if (action === "invite") {
      if (existing?.status === "accepted") return { ok: false as const, reason: "already_friends" as const };
      if (existing?.status === "pending") {
        if (existing.requester_id === actor.id) return { ok: false as const, reason: "already_pending" as const };
        // 역방향 대기 중 → 즉시 성립(동시 상호신청).
        await tx.friendship.update({
          where: { id: existing.id },
          data: { status: "accepted", responded_at: new Date() },
        });
        return { ok: true as const, status: "accepted" as const, mutual: true };
      }
      const count = await tx.friendship.count({
        where: { status: "accepted", OR: [{ requester_id: actor.id }, { addressee_id: actor.id }] },
      });
      if (count >= FRIEND_LIMIT) return { ok: false as const, reason: "limit" as const };
      await tx.friendship.create({ data: { requester_id: actor.id, addressee_id: target.id } });
      return { ok: true as const, status: "pending" as const, mutual: false };
    }

    if (action === "accept" || action === "reject") {
      if (!existing || existing.status !== "pending" || existing.addressee_id !== actor.id) {
        return { ok: false as const, reason: "no_request" as const };
      }
      if (action === "reject") {
        await tx.friendship.delete({ where: { id: existing.id } });
        return { ok: true as const, status: "rejected" as const, mutual: false };
      }
      const count = await tx.friendship.count({
        where: { status: "accepted", OR: [{ requester_id: actor.id }, { addressee_id: actor.id }] },
      });
      if (count >= FRIEND_LIMIT) return { ok: false as const, reason: "limit" as const };
      await tx.friendship.update({
        where: { id: existing.id },
        data: { status: "accepted", responded_at: new Date() },
      });
      return { ok: true as const, status: "accepted" as const, mutual: false };
    }

    // remove — 수락된 친구 삭제. 내가 보낸 대기중 요청 취소도 같은 경로로 처리한다.
    if (!existing) return { ok: false as const, reason: "not_friends" as const };
    await tx.friendship.delete({ where: { id: existing.id } });
    return { ok: true as const, status: "removed" as const, mutual: false };
  });
}

/**
 * 차단/해제. 차단 시 <b>같은 트랜잭션에서</b> 기존 친구관계·대기중 요청을 함께 지운다 —
 * 친구 헤드 클릭이 곧 /msg 인데 차단하면 죽은 버튼이 되기 때문.
 */
export async function applyBlock(
  actor: MinimalProfile,
  target: MinimalProfile,
  action: "block" | "unblock"
): Promise<{ ok: true; blocked: boolean; friendshipRemoved: boolean } | { ok: false; reason: SocialReason }> {
  if (actor.id === target.id) return { ok: false, reason: "self" };

  if (action === "unblock") {
    const existing = await prisma.playerBlock.findUnique({
      where: { blocker_id_blocked_id: { blocker_id: actor.id, blocked_id: target.id } },
      select: { id: true },
    });
    // ⚠ "내가 안 걸었다"와 "상대가 나를 차단했다"를 응답으로 구분해주면 차단 사실 오라클이 된다.
    //   둘 다 not_blocked 하나로만 내리고, 문구도 중립적으로 쓴다.
    if (!existing) return { ok: false, reason: "not_blocked" };
    await prisma.playerBlock.delete({ where: { id: existing.id } });
    return { ok: true, blocked: false, friendshipRemoved: false };
  }

  const count = await prisma.playerBlock.count({ where: { blocker_id: actor.id } });
  const already = await prisma.playerBlock.findUnique({
    where: { blocker_id_blocked_id: { blocker_id: actor.id, blocked_id: target.id } },
    select: { id: true },
  });
  if (!already && count >= BLOCK_LIMIT) return { ok: false, reason: "limit" };

  return prisma.$transaction(async (tx) => {
    await tx.playerBlock.upsert({
      where: { blocker_id_blocked_id: { blocker_id: actor.id, blocked_id: target.id } },
      create: { blocker_id: actor.id, blocked_id: target.id },
      update: {},
    });
    const removed = await tx.friendship.deleteMany({
      where: {
        OR: [
          { requester_id: actor.id, addressee_id: target.id },
          { requester_id: target.id, addressee_id: actor.id },
        ],
      },
    });
    return { ok: true as const, blocked: true, friendshipRemoved: removed.count > 0 };
  });
}

/** 변경 후 양쪽(또는 지정된 프로필들)의 최신 집합을 전 서버에 전파한다. 라우트가 응답 직전에 호출. */
export async function propagate(profileIds: string[]): Promise<void> {
  const entries = await bumpAndBuildEntries(profileIds);
  pushSocialToAllServers(entries);
}

/** 주기 리시드 — 마크 서버가 "지금 접속 중인 UUID 목록"을 보내면 각자의 확정 집합을 돌려준다. */
export async function batchEntriesFor(uuids: string[]): Promise<SocialEntry[]> {
  if (!uuids.length) return [];
  const profiles = await prisma.profile.findMany({
    where: { minecraft_uuid: { in: uuids } },
    select: { id: true, minecraft_uuid: true, social_rev: true },
  });
  const out: SocialEntry[] = [];
  for (const p of profiles) {
    if (!p.minecraft_uuid) continue;
    out.push({ uuid: p.minecraft_uuid, muted: await mutedUuidsFor(p.id), rev: p.social_rev });
  }
  return out;
}
