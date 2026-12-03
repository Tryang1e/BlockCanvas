import { prisma } from "@/lib/prisma";
import { kstDayKey } from "@/lib/questCatalog";
import { minecraftUuidVariants, normalizeMinecraftUuid } from "@/lib/minecraftUuid";

/**
 * 일일 퀘스트 '활동 원장' — 취소해도 지워지지 않는 참여 기록.
 *
 * 왜 필요한가: 반응은 취소하면 원장 행(ForumReaction/BlueprintReaction)이 **삭제**되고 다시 달면 **새로 생긴다**.
 * 그래서 그 표의 created_at 으로 "오늘 활동"을 세면 <b>어제 단 반응을 껐다 켜기만 해도 오늘 활동이 된다</b>
 * (2026-09-02 실측: 어제 반응 3개 토글 → 오늘 3으로 집계). 코인 지급 쪽은 고수위 워터마크가 막고 있었지만,
 * 퀘스트 진행도는 그 보호를 못 받고 있었다.
 *
 * 여기 원장은 `@@unique(profile, kind, ref)` 라 재-반응이 충돌로 흡수되고 **최초 day_key 가 보존된다**.
 *
 * ⚠ 추천·게시는 이미 append-only(대상당 영구 1행)라 이 원장을 거치지 않는다 — 토글 가능한 지표만 여기 기록한다.
 * ⚠ 코인 지급 경로에 손대지 않는다. 호출부에서 best-effort 로 부르고, 실패해도 반응 처리·지급은 그대로 간다.
 */

export type QuestActivityKind = "reaction" | "chat" | "visit" | "dashboard" | "reroll" | "announce";

/** 대상 식별자 — 표가 달라도 충돌하지 않게 접두를 붙인다. */
export const forumRef = (messageId: string) => `forum:${messageId}`;
export const blueprintRef = (postId: string) => `bp:${postId}`;

/**
 * 채팅 활동의 '대상'은 <b>시간 구간</b>이다 — 5분 버킷 번호.
 *
 * ⭐ 이 한 줄이 채팅 파밍 방어의 전부다. `@@unique(profile, kind, ref)` 가 같은 버킷의 두 번째 채팅을
 *   충돌로 흡수하므로, 도배를 해도 5분에 1회만 쌓인다. 세는 로직도 상한 계산도 따로 필요 없다.
 * ⚠ 버킷은 epoch 기준이지만 KST 자정(UTC+9=32,400,000ms)이 5분의 배수라 <b>날짜 경계와 정확히 맞물린다</b>
 *   — 자정을 걸치는 버킷이 없으므로 어제 채팅이 오늘로 새지 않는다.
 */
export const CHAT_BUCKET_MS = 5 * 60 * 1000;
export const chatRef = (bucket: number) => `chat:${bucket}`;

/** 방문한 월드 폴더(mv_world). 같은 월드를 하루에 몇 번 오가도 unique 로 1회. */
export const visitRef = (worldFolder: string) => `visit:${worldFolder}`;
/** 대시보드 열람은 하루 1회가 전부라 날짜 자체가 대상이다. */
export const dashboardRef = (dayKey: string) => `dash:${dayKey}`;
/** 리롤 순번 — 이 행이 <b>하루 한도 카운터이자 동시성 뮤텍스</b>다(같은 순번은 unique 로 하나만 성공). */
export const rerollRef = (dayKey: string, seq: number) => `reroll:${dayKey}:${seq}`;

/**
 * "이 완료 사실을 인게임에 이미 띄웠다"는 도장 — 퀘스트 행 / 상자 행 하나당 하나.
 *
 * ⭐ 이 행이 <b>알림 전달 뮤텍스</b>이기도 하다. 만들기에 성공한 호출만 이벤트를 내보내므로,
 *   활동 보고가 동시에 두 번 들어와도 같은 토스트가 두 번 뜨지 않는다(reroll 원장과 같은 수법).
 */
export const announceQuestRef = (questId: string) => `announce:q:${questId}`;
export const announceBonusRef = (bonusId: string) => `announce:b:${bonusId}`;


/**
 * 활동 1건 기록(멱등). 이미 있으면 아무것도 하지 않는다 — 그게 파밍 차단의 핵심이다.
 * profileId 가 없으면(미연동 반응자) 조용히 건너뛴다.
 */
export async function recordQuestActivity(profileId: string | null | undefined, kind: QuestActivityKind, ref: string): Promise<void> {
  if (!profileId || !ref) return;
  await prisma.questActivity
    .create({ data: { profile_id: profileId, kind, ref, day_key: kstDayKey() } })
    .catch(() => {}); // unique 충돌 = 이미 기록된 활동(정상). 그 밖의 실패도 반응 처리를 막지 않는다.
}

/** 그날 이 사람의 활동 수(커뮤니티 퀘스트 진행도). 종류를 배열로 주면 합산한다(쿼리 1회). */
export async function countQuestActivity(
  profileId: string,
  kind: QuestActivityKind | QuestActivityKind[],
  dayKey: string,
): Promise<number> {
  const where = Array.isArray(kind) ? { kind: { in: kind } } : { kind };
  return prisma.questActivity.count({ where: { profile_id: profileId, day_key: dayKey, ...where } });
}

// ────────────────────────────────────────────────────────────────
//  채팅 — 인게임/디스코드 양방향
// ────────────────────────────────────────────────────────────────

/**
 * 이번 버킷을 이미 기록했는지 기억한다 — <b>채팅은 초당 여러 번 들어오는 뜨거운 경로</b>라
 * 메시지마다 프로필을 조회하면 안 된다. 같은 버킷의 두 번째 메시지부터는 쿼리 0회로 즉시 반환한다.
 * 단일 인스턴스 전제(lib/chatBridge 의 반응 중복 방지와 같은 방식). 재시작하면 초기화되지만,
 * ⭐ 그래도 <b>결과는 틀리지 않는다</b> — DB 의 unique 가 최종 방어선이고 이건 그 앞의 캐시일 뿐이다.
 */
const g = globalThis as unknown as { __bcChatBucketSeen?: Map<string, number> };
const chatBucketSeen: Map<string, number> = (g.__bcChatBucketSeen ??= new Map());

function bucketAlreadySeen(key: string, bucket: number): boolean {
  if (chatBucketSeen.get(key) === bucket) return true;
  if (chatBucketSeen.size > 500) {
    for (const [k, b] of chatBucketSeen) if (b < bucket - 1) chatBucketSeen.delete(k);
  }
  chatBucketSeen.set(key, bucket);
  return false;
}

/**
 * 대시보드 열람 기록(best-effort, 하루 1회). 페이지 렌더를 절대 막지 않는다.
 * ⚠ 퀘스트 카드가 그 대시보드 위에 있으므로, 열자마자 진행도가 1이 되어 카드에 바로 반영된다(의도).
 */
export async function recordDashboardVisit(profileId: string | null | undefined): Promise<void> {
  await recordQuestActivity(profileId, "dashboard", dashboardRef(kstDayKey()));
}

/**
 * 채팅 1건을 커뮤니티 활동으로 기록(best-effort). 인게임(uuid)·디스코드(discordId) 어느 쪽이든 받는다.
 *
 * ⚠ 채팅 릴레이 자체를 절대 막지 않는다 — 실패해도 조용히 넘어간다.
 * ⚠ 릴레이 성공 여부와 무관하게 <b>먼저</b> 부를 것. 디스코드 웹훅이 꺼져 있거나 실패하면 릴레이는 못 하지만
 *   그 사람이 채팅을 한 사실은 그대로다(ChatRelayMessage 를 세지 않는 이유이기도 하다 — 그 행은
 *   웹훅이 성공해야만 생겨서, 웹훅이 죽으면 퀘스트가 조용히 안 채워진다).
 */
export async function recordChatActivity(by: { uuid?: string | null; discordId?: string | null }): Promise<void> {
  const uuid = by.uuid?.trim() || "";
  const discordId = by.discordId?.trim() || "";
  if (!uuid && !discordId) return;

  const bucket = Math.floor(Date.now() / CHAT_BUCKET_MS);
  if (bucketAlreadySeen(uuid || `d:${discordId}`, bucket)) return; // 같은 5분 안의 추가 채팅 — 쿼리 없이 끝

  try {
    const profile = await prisma.profile.findFirst({
      where: uuid ? { minecraft_uuid: { in: minecraftUuidVariants(uuid) } } : { discord_id: discordId },
      select: { id: true },
    });
    await recordQuestActivity(profile?.id, "chat", chatRef(bucket));
  } catch {
    /* 미연동이거나 조회 실패 — 채팅은 이미 정상 처리됐다. */
  }
}

// ────────────────────────────────────────────────────────────────
//  월드 방문 — 프레즌스 하트비트에서 파생
// ────────────────────────────────────────────────────────────────

/**
 * 마지막으로 본 월드(uuid → 폴더). <b>월드가 바뀐 사람만</b> DB 를 건드리기 위한 것.
 * 프레즌스는 15초마다 전원분이 오므로, 이게 없으면 접속자 수 × 4회/분의 조회가 발생한다.
 * ⚠ 재시작하면 비어서 그 순간 남의 월드에 서 있던 사람이 전부 '방문'으로 잡힌다 — 실제로 방문 중이므로 맞는 결과다.
 */
const gv = globalThis as unknown as { __bcVisitSeen?: Map<string, string> };
const visitSeen: Map<string, string> = (gv.__bcVisitSeen ??= new Map());

/**
 * 프레즌스가 실어 온 '지금 있는 월드'로 방문을 기록한다(best-effort).
 *
 * ⭐ 새 엔드포인트를 만들지 않았다 — 이미 15초마다 오는 하트비트에 월드 이름 한 필드만 얹었다.
 *   그래서 /탐방 뿐 아니라 초대·/tp 로 갔어도 똑같이 인정된다("남의 건축을 보러 갔다"는 사실은 같으니까).
 * ⚠ 개인 월드(w_ 접두)만 센다. 스폰·플롯월드는 남의 건축이 아니다.
 * ⚠ 자기 월드는 제외 — 자기 집에 있는 걸 방문이라고 할 수는 없다.
 */
export async function recordWorldVisits(players: { uuid: string; world?: string | null }[]): Promise<void> {
  const changed: { uuid: string; world: string }[] = [];
  for (const p of players) {
    const w = (p.world || "").trim();
    if (!p.uuid || !w) continue;
    if (visitSeen.get(p.uuid) === w) continue; // 계속 같은 월드에 있음 — 조회 없이 끝
    visitSeen.set(p.uuid, w);
    if (w.startsWith("w_")) changed.push({ uuid: p.uuid, world: w });
  }
  if (visitSeen.size > 1000) visitSeen.clear(); // 상한(다음 하트비트에 자연 복구)
  if (!changed.length) return;

  try {
    // 한 번에 두 방 — 월드 소유자와 방문자 프로필(개별 조회 N회를 피한다).
    const [worlds, profiles] = await Promise.all([
      prisma.minecraftWorld.findMany({
        where: { mv_world: { in: [...new Set(changed.map((c) => c.world))] } },
        select: { mv_world: true, owner_id: true },
      }),
      prisma.profile.findMany({
        where: { minecraft_uuid: { in: [...new Set(changed.flatMap((c) => minecraftUuidVariants(c.uuid)))] } },
        select: { id: true, minecraft_uuid: true },
      }),
    ]);
    const ownerOf = new Map(worlds.map((w) => [w.mv_world as string, w.owner_id]));
    const idOf = new Map(profiles.map((p) => [normalizeMinecraftUuid(p.minecraft_uuid), p.id]));

    for (const c of changed) {
      const visitorId = idOf.get(normalizeMinecraftUuid(c.uuid));
      const ownerId = ownerOf.get(c.world);
      if (!visitorId || !ownerId) continue; // 미연동이거나 웹에 등록되지 않은 월드
      if (visitorId === ownerId) continue; // 자기 월드
      await recordQuestActivity(visitorId, "visit", visitRef(c.world));
    }
  } catch {
    /* 프레즌스는 best-effort 신호다 — 여기서 실패해도 하트비트 처리는 그대로 간다. */
  }
}
