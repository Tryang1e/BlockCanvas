import { prisma } from "@/lib/prisma";
import { deliverCoins, getEconomyConfig } from "@/lib/economyConfig";
import { canUseBuildDashboard } from "@/lib/roles";
import { getNativeForumRewardIds } from "@/lib/forumReaction";

/**
 * 포럼 게시(포스트 작성) 보상 — 전시관/블루프린트/자료공간 새 글 작성 시 인증 작성자에게 코인.
 *
 * 파밍 방지(사장님 선택: "하루 보상 횟수 제한"):
 *  - 게시글당 1회: ForumPostReward.message_id(unique) 를 먼저 create → 같은 글 재처리(반응→여러 이벤트 등)는 dedupe.
 *  - 유저 하루(KST) 보상 게시글 수 상한(forumPostDailyMax): coin>0 인 행만 세어 판정 → 삭제 후 재게시 반복 파밍 억제.
 *  - deliverCoins 의 24h 유입 상한(dailyEarnCap)도 추가로 적용된다.
 *  - forumPostCoin<=0 이면 게시 보상 전체 비활성.
 */

const KST_OFFSET_MS = 9 * 3600 * 1000; // KST=UTC+9 고정. countTodayShares 와 동일 패턴(서버 타임존 무관).

/** 오늘(KST 자정 00:00) 시작 instant. */
function kstDayStart(nowMs = Date.now()): Date {
  const kst = new Date(nowMs + KST_OFFSET_MS); // KST 벽시계를 UTC 필드로 읽기 위해 +9h 시프트
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - KST_OFFSET_MS);
}

/**
 * 게시 보상 코어. messageId = 게시글 고유키(네이티브 포럼 스레드 시작 메시지 id, 또는 블루프린트 게시물 id).
 * 호출부는 작성자가 인증 회원임을 이미 확정한 뒤 호출한다(authorProfileId 는 신뢰된 Profile.id).
 */
export async function rewardForumPost(args: {
  messageId: string;
  channelId: string;
  authorProfileId: string;
  authorUuid: string | null;
  title?: string | null;
}): Promise<void> {
  const { messageId, channelId, authorProfileId, authorUuid } = args;
  if (!messageId || !authorProfileId) return;
  if (!authorUuid) return; // 마크 미연동 → 정산 불가(다운로드/반응 보상과 동일 정책, 유령 원장 방지)

  const cfg = await getEconomyConfig();
  if (cfg.forumPostCoin <= 0) return; // 게시 보상 비활성

  // ① 게시글당 1회 dedupe(먼저 행을 잡는다 — coin=0 으로 생성 후 지급 성공 시 갱신).
  try {
    await prisma.forumPostReward.create({ data: { message_id: messageId, channel_id: channelId, author_id: authorProfileId } });
  } catch {
    return; // unique(message_id) → 이미 처리된 글
  }

  // ② 하루 보상 게시글 상한 — 방금 만든 행은 coin=0 이라 제외되고, 오늘 이미 '지급된(coin>0)' 글만 센다.
  if (cfg.forumPostDailyMax > 0) {
    const paidToday = await prisma.forumPostReward.count({
      where: { author_id: authorProfileId, coin: { gt: 0 }, created_at: { gte: kstDayStart() } },
    });
    if (paidToday >= cfg.forumPostDailyMax) return; // 상한 도달 — 이 글은 무보상(dedupe 행만 유지)
  }

  // ③ 지급(미접속/오프라인이면 미지급 원장→접속 시 정산). 제목은 인게임 알림 주입 방지 위해 §/제어문자 제거.
  const safeTitle = (args.title || "").replace(/[§ -]/g, "").trim().slice(0, 40);
  const { awarded } = await deliverCoins({
    profileId: authorProfileId,
    minecraftUuid: authorUuid,
    amount: cfg.forumPostCoin,
    source: "forum_post",
    reason: safeTitle ? `게시 보상: ${safeTitle}` : "게시 보상",
  });
  if (awarded <= 0) return; // 상한 등으로 실지급 0 → coin 갱신/알림 없음(dedupe 행은 coin=0 으로 남음)

  await prisma.forumPostReward.update({ where: { message_id: messageId }, data: { coin: awarded } }).catch(() => {});
  await prisma.notification
    .create({
      data: {
        recipient_id: authorProfileId,
        sender_name: "system",
        category: "coin",
        title: "게시 보상",
        body: `새 게시물 작성으로 ${awarded} 코인을 받았습니다.`,
        meta: JSON.stringify({ coin: awarded }),
      },
    })
    .catch(() => {});
}

/**
 * 네이티브 포럼(전시관·자료공간) 새 글 → 게시 보상. 봇 ThreadCreate → /api/discord/forum-post 가 호출.
 * 게이트: ① 부모 채널이 네이티브 보상 allowlist(전시관+자료공간) ② 작성자가 인증 회원(canUseBuildDashboard).
 * 블루프린트 포럼은 여기 포함되지 않는다(웹 createBlueprintPost 가 별도 지급 — 이중 지급 방지).
 */
export async function recordForumPostCreationAndReward(args: {
  messageId: string; // 스레드 시작 메시지 id(=스레드 id)
  parentId: string | null; // 부모 포럼 채널 id
  authorDiscordId: string | null;
  title?: string | null;
}): Promise<void> {
  const { messageId, parentId, authorDiscordId } = args;
  if (!messageId || !authorDiscordId) return;

  const allowed = getNativeForumRewardIds();
  if (!allowed.length || !parentId || !allowed.includes(parentId)) return;

  const author = await prisma.profile.findFirst({
    where: { discord_id: authorDiscordId },
    select: { id: true, role: true, discord_id: true, discord_in_guild: true, minecraft_uuid: true, email: true, password: true },
  });
  if (!author || !canUseBuildDashboard(author)) return; // 미인증/미연동 작성자 → 보상 없음

  await rewardForumPost({ messageId, channelId: parentId, authorProfileId: author.id, authorUuid: author.minecraft_uuid, title: args.title });
}
