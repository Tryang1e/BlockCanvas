import { prisma } from "@/lib/prisma";

// 공지 fan-out 공유 코어 — 즉시 발송(actions/notifications.sendBroadcastAction)과
// 예약 발송 스윕(scheduledBroadcast)이 동일 로직을 쓴다. 세션 의존 없음(스윕에서도 호출 가능).
// 대상 유저별 1행 Notification 으로 fan-out(통합 인박스/읽음추적 단순화).

export const BROADCAST_AUDIENCES = ["all", "user", "creator", "official", "manager", "admin"] as const;

/** audience 로 필터한 수신자(정지 제외)에게 notice 알림을 fan-out. 발송 수 반환. */
export async function broadcastToAudience(input: {
  title: string;
  body: string;
  audience: string;
  senderName: string;
}): Promise<number> {
  const roleFilter = input.audience && input.audience !== "all" ? { role: input.audience } : {};
  const recipients = await prisma.profile.findMany({
    where: { ...roleFilter, status: { not: "banned" } },
    select: { id: true },
  });
  if (recipients.length === 0) return 0;
  await prisma.notification.createMany({
    data: recipients.map((r) => ({
      recipient_id: r.id,
      sender_name: input.senderName,
      category: "notice",
      title: input.title,
      body: input.body,
    })),
  });
  return recipients.length;
}
