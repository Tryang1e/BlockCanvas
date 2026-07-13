import { prisma } from "@/lib/prisma";
import { broadcastToAudience } from "@/lib/broadcastCore";

// 예약 공지 스윕 — send_at 이 지났고 아직 미발송(sent_at=null)인 예약 공지를 발송한다.
// /api/world/sweep 에서 호출. 멱등: sent_at 을 먼저 set(claim) 한 뒤 발송해 스윕 중복 실행에도 1회만 나간다.
// best-effort — 한 건이 실패해도 나머지는 계속(스윕 격리 규약). throw 하지 않는다.
export async function sweepScheduledBroadcasts(): Promise<{ sent: number; recipients: number }> {
  const now = new Date();
  const due = await prisma.scheduledBroadcast
    .findMany({ where: { sent_at: null, send_at: { lte: now } }, orderBy: { send_at: "asc" }, take: 50 })
    .catch(() => [] as { id: string; title: string; body: string; audience: string; created_by: string }[]);

  let sent = 0;
  let recipients = 0;
  for (const b of due) {
    // claim: sent_at 을 먼저 채워 중복 발송 방지(조건부 update — 아직 null 인 건만).
    const claim = await prisma.scheduledBroadcast
      .updateMany({ where: { id: b.id, sent_at: null }, data: { sent_at: now } })
      .catch(() => ({ count: 0 }));
    if (claim.count !== 1) continue; // 다른 스윕이 이미 가져감

    try {
      const count = await broadcastToAudience({ title: b.title, body: b.body, audience: b.audience, senderName: b.created_by });
      await prisma.scheduledBroadcast.update({ where: { id: b.id }, data: { recipients: count } }).catch(() => {});
      await prisma.auditLog
        .create({ data: { admin_name: b.created_by, action: "BROADCAST_SCHEDULED_SENT", target_id: b.id, details: `예약 공지 발송(${b.audience}, ${count}명): ${b.title}` } })
        .catch(() => {});
      sent++;
      recipients += count;
    } catch {
      // 발송 실패 → claim 되돌려 다음 스윕에 재시도.
      await prisma.scheduledBroadcast.update({ where: { id: b.id }, data: { sent_at: null } }).catch(() => {});
    }
  }
  return { sent, recipients };
}
