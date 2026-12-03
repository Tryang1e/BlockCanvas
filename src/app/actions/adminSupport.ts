"use server";

import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireStaff, requireSuperAdmin } from "@/lib/admin-auth";
import { sendEmail, verificationEmailHtml } from "@/lib/email";

// 어드민 지원·소통 액션 — 문의 티켓 워크플로우 · 답변 서버측 발송 · 공지 회수 · 이메일 발송 운영.
// staff 게이트(문의 페이지 자체는 admin 전용이지만 액션은 staff 재검증으로 통일 — 향후 위임 대비).

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

// ── 문의 티켓 워크플로우 ─────────────────────────────────────────────

const TICKET_STATUSES = ["open", "pending", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** 티켓 상태/담당자/내부메모 갱신. assign: 'me'=나에게 배정, 'none'=배정 해제, undefined=변경 없음. */
export async function adminUpdateTicket(
  messageId: string,
  patch: { status?: TicketStatus; assign?: "me" | "none"; note?: string | null },
) {
  try {
    const admin = await requireStaff();
    const msg = await prisma.contactMessage.findUnique({ where: { id: messageId }, select: { id: true, admin_status: true, assigned_to: true } });
    if (!msg) return { error: "문의를 찾을 수 없습니다." };

    const data: Record<string, unknown> = {};
    if (patch.status) {
      if (!TICKET_STATUSES.includes(patch.status)) return { error: "잘못된 상태값입니다." };
      data.admin_status = patch.status;
    }
    if (patch.assign === "me") data.assigned_to = admin;
    else if (patch.assign === "none") data.assigned_to = null;
    if (patch.note !== undefined) data.internal_note = patch.note ? patch.note.slice(0, 2000) : null;
    if (Object.keys(data).length === 0) return { error: "변경할 내용이 없습니다." };

    await prisma.contactMessage.update({ where: { id: messageId }, data });
    if (patch.status && patch.status !== msg.admin_status) {
      await audit(admin, "TICKET_STATUS", messageId, `${msg.admin_status} → ${patch.status}`);
    }
    revalidatePath("/adminpage/inquiries");
    return { success: true, message: "티켓을 갱신했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

/**
 * 문의 답변 서버측 발송 — reply 저장 + Resend 로 실제 메일 발송(kind=inquiry_reply)
 * + 발신자 이메일이 회원이면 인앱 알림함에도 동시 전달. 예전 mailto(관리자 로컬 메일앱) 의존 제거.
 * 메일 실패 시에도 reply 는 저장(재발송 가능)하고 실패를 알려준다.
 */
export async function adminReplyToInquiry(messageId: string, replyText: string) {
  try {
    const admin = await requireStaff();
    const text = (replyText || "").trim();
    if (!text) return { error: "답변 내용을 입력해주세요." };
    if (text.length > 5000) return { error: "답변은 5000자 이하로 입력해주세요." };

    const msg = await prisma.contactMessage.findUnique({
      where: { id: messageId },
      select: { id: true, name: true, email: true, message: true },
    });
    if (!msg) return { error: "문의를 찾을 수 없습니다." };

    await prisma.contactMessage.update({
      where: { id: messageId },
      data: { reply: text, replied_at: new Date(), reply_read: false, is_read: true, admin_status: "resolved" },
    });

    // 인앱 알림(회원인 경우) — 이메일 유실과 무관하게 사이트에서 답변 확인 가능.
    const member = await prisma.profile.findFirst({ where: { email: msg.email }, select: { id: true } });
    if (member) {
      await prisma.notification
        .create({
          data: { recipient_id: member.id, sender_name: admin, category: "dm", title: "문의 답변이 도착했습니다", body: text },
        })
        .catch(() => {});
    }

    // 이메일 발송(서버측 — Resend). 실패해도 reply 저장은 유지.
    const html = `<!DOCTYPE html>
<html lang="ko"><body style="margin:0;padding:0;background:#fafafa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',sans-serif;">
  <div style="max-width:520px;margin:40px auto;background:#ffffff;border:1px solid #ececec;border-radius:20px;padding:40px 36px;">
    <h1 style="font-size:18px;font-weight:800;color:#111;margin:0 0 8px;">craftopia 문의 답변</h1>
    <p style="font-size:13px;color:#888;margin:0 0 20px;">안녕하세요, ${msg.name}님. 보내주신 문의에 대한 답변입니다.</p>
    <div style="background:#fafafa;border:1px solid #ececec;border-radius:14px;padding:16px 18px;margin:0 0 20px;">
      <p style="font-size:11px;color:#aaa;margin:0 0 6px;">문의 내용</p>
      <p style="font-size:13px;color:#555;line-height:1.6;margin:0;white-space:pre-wrap;">${msg.message.slice(0, 1000)}</p>
    </div>
    <div style="border-left:3px solid #0a0a0a;padding:2px 0 2px 16px;margin:0 0 24px;">
      <p style="font-size:14px;color:#111;line-height:1.7;margin:0;white-space:pre-wrap;">${text}</p>
    </div>
    <p style="font-size:11px;color:#bbb;margin:0;">이 메일은 발신 전용입니다. 추가 문의는 사이트 고객센터를 이용해주세요.</p>
  </div>
</body></html>`;
    const sent = await sendEmail(msg.email, "[craftopia] 문의 답변이 도착했습니다", html, "inquiry_reply");

    await audit(admin, "INQUIRY_REPLY", messageId, `${msg.email} · 메일 ${sent.ok ? "발송됨" : `실패(${sent.error})`}${member ? " · 인앱 전달" : ""}`);
    revalidatePath("/adminpage/inquiries");

    if (!sent.ok) {
      return {
        success: true,
        emailSent: false,
        message: member
          ? `답변을 저장하고 인앱 알림으로 전달했습니다. ⚠ 메일 발송은 실패했습니다(${sent.error === "not_configured" ? "메일 미설정" : sent.error}).`
          : `답변을 저장했지만 메일 발송에 실패했습니다(${sent.error === "not_configured" ? "메일 미설정" : sent.error}). 재발송하거나 수동으로 안내해주세요.`,
      };
    }
    return { success: true, emailSent: true, message: `답변을 저장하고 ${msg.email} 로 발송했습니다.${member ? " (인앱 알림 동시 전달)" : ""}` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

// ── 예약 공지 ────────────────────────────────────────────────────────

/** 예약 공지 등록 — 미래 시각에 스윕이 발송. audience 는 all 또는 역할명. 🔒 즉시 공지와 동일하게 최종 관리자 전용. */
export async function adminScheduleBroadcast(title: string, body: string, audience: string, sendAtIso: string) {
  try {
    const admin = await requireSuperAdmin();
    const t = (title || "").trim();
    const b = (body || "").trim();
    if (!t || !b) return { error: "제목과 내용을 입력해 주세요." };
    if (t.length > 200) return { error: "제목은 200자 이하로 입력해 주세요." };
    if (b.length > 5000) return { error: "내용은 5000자 이하로 입력해 주세요." };
    if (!["all", "user", "creator", "official", "manager", "admin"].includes(audience)) return { error: "발송 대상이 올바르지 않습니다." };
    const when = sendAtIso ? new Date(sendAtIso) : null;
    if (!when || Number.isNaN(when.getTime())) return { error: "발송 예정 시각이 올바르지 않습니다." };
    if (when.getTime() < Date.now() - 60_000) return { error: "발송 예정 시각은 현재 이후여야 합니다." };

    await prisma.scheduledBroadcast.create({ data: { title: t, body: b, audience, send_at: when, created_by: admin } });
    await audit(admin, "BROADCAST_SCHEDULE", null, `예약(${audience}, ${when.toLocaleString("ko-KR")}): ${t}`);
    revalidatePath("/adminpage/announcements");
    return { success: true, message: `${when.toLocaleString("ko-KR")} 발송 예정으로 등록했습니다.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "예약 실패" };
  }
}

/** 예약 공지 목록(미발송 + 최근 발송분). */
export async function adminListScheduledBroadcasts() {
  try {
    await requireStaff();
    const rows = await prisma.scheduledBroadcast.findMany({ orderBy: [{ sent_at: "asc" }, { send_at: "asc" }], take: 50 });
    return {
      success: true as const,
      items: rows.map((r) => ({
        id: r.id, title: r.title, audience: r.audience, sendAt: r.send_at.getTime(),
        sentAt: r.sent_at ? r.sent_at.getTime() : null, recipients: r.recipients, createdBy: r.created_by,
      })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), items: [] };
  }
}

/** 예약 공지 취소 — 미발송 건만 삭제 가능. 🔒 등록과 같은 등급(최종 관리자)이어야 스태프가 남의 예약을 지우지 못한다. */
export async function adminCancelScheduledBroadcast(id: string) {
  try {
    const admin = await requireSuperAdmin();
    const row = await prisma.scheduledBroadcast.findUnique({ where: { id }, select: { sent_at: true, title: true } });
    if (!row) return { error: "예약을 찾을 수 없습니다." };
    if (row.sent_at) return { error: "이미 발송된 공지는 취소할 수 없습니다." };
    await prisma.scheduledBroadcast.delete({ where: { id } });
    await audit(admin, "BROADCAST_SCHEDULE_CANCEL", id, row.title);
    revalidatePath("/adminpage/announcements");
    return { success: true, message: "예약을 취소했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "취소 실패" };
  }
}

// ── 발송 공지 회수 ───────────────────────────────────────────────────

/** 최근 14일 내 발송된 전체 공지(notice) 목록 — 제목·발신자별 그룹(수신자 수·읽음 수 포함). */
export async function adminListRecentBroadcasts() {
  try {
    await requireStaff();
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const groups = await prisma.notification.groupBy({
      by: ["title", "sender_name"],
      where: { category: "notice", created_at: { gte: since } },
      _count: { _all: true },
      _min: { created_at: true },
    });
    // 읽음 수는 그룹별 개별 집계(그룹 수가 적어 N+1 무해).
    const rows = [];
    for (const g of groups) {
      const read = await prisma.notification.count({
        where: { category: "notice", title: g.title, sender_name: g.sender_name, created_at: { gte: since }, is_read: true },
      });
      rows.push({
        title: g.title,
        sender: g.sender_name,
        count: g._count._all,
        readCount: read,
        sentAt: g._min.created_at ? g._min.created_at.getTime() : 0,
      });
    }
    rows.sort((a, b) => b.sentAt - a.sentAt);
    return { success: true as const, broadcasts: rows };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), broadcasts: [] };
  }
}

/**
 * 공지 회수 — 같은 제목·발신자의 notice 알림을 전 수신자에게서 삭제(오발송·개인정보 노출 대응).
 * 🔒 최종 관리자 전용 — 발송이 super 이므로 회수도 같은 등급이어야 한다(스태프가 남이 보낸 공지를 지우지 못하게).
 */
export async function adminRecallBroadcast(title: string, senderName: string) {
  try {
    const admin = await requireSuperAdmin();
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const del = await prisma.notification.deleteMany({
      where: { category: "notice", title, sender_name: senderName, created_at: { gte: since } },
    });
    if (del.count === 0) return { error: "회수할 알림이 없습니다(이미 회수됐거나 14일 경과)." };
    await audit(admin, "BROADCAST_RECALL", null, `'${title}' (발신 ${senderName}) ${del.count}건 회수`);
    revalidatePath("/adminpage/announcements");
    return { success: true, message: `${del.count.toLocaleString()}건의 알림을 회수(삭제)했습니다.` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "회수 실패" };
  }
}

// ── 이메일 발송 운영(로그·대기열·재발송) ─────────────────────────────

/** 이메일 운영 현황 — 최근 발송 로그 + 미인증 가입 대기열 + 비번재설정 토큰 대기열. */
export async function adminListEmailOps() {
  try {
    await requireStaff();
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const [logs, pendingVerifications, pendingResets] = await Promise.all([
      prisma.emailLog.findMany({ orderBy: { created_at: "desc" }, take: 100 }),
      prisma.emailVerification.findMany({ orderBy: { created_at: "desc" }, take: 50, select: { email: true, display_name: true, profile_id: true, created_at: true } }),
      prisma.passwordReset.findMany({ orderBy: { created_at: "desc" }, take: 50, select: { email: true, created_at: true } }),
    ]);
    return {
      success: true as const,
      logs: logs.map((l) => ({ id: l.id, to: l.to_email, subject: l.subject, kind: l.kind, status: l.status, error: l.error, createdAt: l.created_at.getTime() })),
      verifications: pendingVerifications.map((v) => ({
        email: v.email,
        nickname: v.display_name,
        isLink: !!v.profile_id, // 기존 계정에 이메일 추가(3종 충족) 경로
        createdAt: v.created_at.getTime(),
        expired: v.created_at < dayAgo, // 24h TTL
      })),
      resets: pendingResets.map((r) => ({ email: r.email, createdAt: r.created_at.getTime(), expired: r.created_at < hourAgo })), // 1h TTL
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), logs: [], verifications: [], resets: [] };
  }
}

/** 가입 인증 메일 재발송 — 토큰 재발급(24h 연장) 후 같은 이메일로 재전송. */
export async function adminResendVerification(email: string) {
  try {
    const admin = await requireStaff();
    const pending = await prisma.emailVerification.findUnique({ where: { email } });
    if (!pending) return { error: "해당 이메일의 인증 대기가 없습니다." };

    const token = crypto.randomBytes(32).toString("hex");
    await prisma.emailVerification.update({ where: { email }, data: { token, created_at: new Date() } });

    const host = (await headers()).get("host") || "craftopia.work";
    const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
    const protoHeader = (await headers()).get("x-forwarded-proto");
    const protocol = protoHeader === "https" ? "https" : isLocal ? "http" : "https";
    const baseDomain = isLocal ? host : "craftopia.work";
    const verifyUrl = `${protocol}://${baseDomain}/api/auth/verify-email?token=${token}`;

    const sent = await sendEmail(email, "craftopia 이메일 인증", verificationEmailHtml(verifyUrl), "verification");
    if (!sent.ok) return { error: `재발송 실패: ${sent.error === "not_configured" ? "메일 미설정" : sent.error}` };
    await audit(admin, "VERIFICATION_RESEND", null, email);
    revalidatePath("/adminpage/emails");
    return { success: true, message: `${email} 로 인증 메일을 재발송했습니다. (24시간 유효)` };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "재발송 실패" };
  }
}
