"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireStaff, requireSuperAdmin } from "@/lib/admin-auth";

// 어드민 콘텐츠 모더레이션(신고 무관 선제 대응) — 포트폴리오 랜딩 · WIP 로그 · 신고/피신고 유저 집계.

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

// ── 포트폴리오 랜딩 공개/비공개 ───────────────────────────────────────
export async function adminListPortfolios(opts?: { q?: string; onlyPublished?: boolean; page?: number }) {
  try {
    await requireStaff();
    const take = 30;
    const page = Math.max(1, Number(opts?.page) || 1);
    const q = (opts?.q || "").trim();
    const where: Record<string, unknown> = {};
    if (opts?.onlyPublished) where.is_published = true;
    if (q) where.creator = { creator_name: { contains: q } };
    const [total, rows] = await Promise.all([
      prisma.portfolio.count({ where }),
      prisma.portfolio.findMany({
        where,
        orderBy: { creator: { created_at: "desc" } },
        take,
        skip: (page - 1) * take,
        select: {
          creator_id: true, headline: true, banner_url: true, is_published: true,
          creator: { select: { creator_name: true, display_name: true, role: true } },
        },
      }),
    ]);
    return {
      success: true as const,
      total,
      page,
      pageCount: Math.max(1, Math.ceil(total / take)),
      portfolios: rows.map((p) => ({
        creatorId: p.creator_id,
        handle: p.creator.creator_name,
        display: p.creator.display_name,
        role: p.creator.role,
        headline: p.headline,
        bannerUrl: p.banner_url,
        published: p.is_published,
      })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), portfolios: [], total: 0, page: 1, pageCount: 1 };
  }
}

export async function adminSetPortfolioPublished(creatorId: string, published: boolean, reason?: string) {
  try {
    const admin = await requireStaff();
    const pf = await prisma.portfolio.findUnique({ where: { creator_id: creatorId }, select: { creator: { select: { creator_name: true } } } });
    if (!pf) return { error: "포트폴리오를 찾을 수 없습니다." };
    await prisma.portfolio.update({ where: { creator_id: creatorId }, data: { is_published: published } });
    if (!published) {
      await prisma.notification
        .create({ data: { recipient_id: creatorId, sender_name: admin, category: "moderation", title: "포트폴리오 비공개 처리", body: `포트폴리오 페이지가 관리자에 의해 비공개 처리되었습니다.${reason ? `\n사유: ${reason}` : ""}` } })
        .catch(() => {});
    }
    await audit(admin, published ? "PORTFOLIO_PUBLISH" : "PORTFOLIO_HIDE", creatorId, `${pf.creator.creator_name}${reason ? ` · ${reason}` : ""}`);
    revalidatePath("/adminpage/content");
    return { success: true, message: published ? "포트폴리오를 공개했습니다." : "포트폴리오를 비공개 처리했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

// ── WIP(건축 진행) 로그 모더레이션 ───────────────────────────────────
export async function adminListWipLogs(opts?: { q?: string; page?: number }) {
  try {
    await requireStaff();
    const take = 30;
    const page = Math.max(1, Number(opts?.page) || 1);
    const q = (opts?.q || "").trim();
    const where = q ? { OR: [{ title: { contains: q } }, { profile: { creator_name: { contains: q } } }] } : {};
    const [total, rows] = await Promise.all([
      prisma.wipLog.count({ where }),
      prisma.wipLog.findMany({
        where,
        orderBy: { created_at: "desc" },
        take,
        skip: (page - 1) * take,
        select: { id: true, title: true, description: true, media_url: true, created_at: true, profile: { select: { id: true, creator_name: true } } },
      }),
    ]);
    return {
      success: true as const,
      total,
      page,
      pageCount: Math.max(1, Math.ceil(total / take)),
      logs: rows.map((w) => ({
        id: w.id,
        title: w.title,
        description: w.description,
        mediaUrl: w.media_url,
        createdAt: w.created_at.getTime(),
        authorId: w.profile.id,
        authorName: w.profile.creator_name,
      })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), logs: [], total: 0, page: 1, pageCount: 1 };
  }
}

/** WIP 로그 삭제 — 🔒 최종 관리자 전용(영구삭제·복구 불가). */
export async function adminDeleteWipLog(id: string, reason?: string) {
  try {
    const admin = await requireSuperAdmin();
    const w = await prisma.wipLog.findUnique({ where: { id }, select: { title: true, creator_id: true } });
    if (!w) return { error: "WIP 로그를 찾을 수 없습니다." };
    await prisma.wipLog.delete({ where: { id } });
    await prisma.notification
      .create({ data: { recipient_id: w.creator_id, sender_name: admin, category: "moderation", title: "WIP 게시물 삭제", body: `공개된 진행 기록 '${w.title}' 이(가) 관리자에 의해 삭제되었습니다.${reason ? `\n사유: ${reason}` : ""}` } })
      .catch(() => {});
    await audit(admin, "WIP_DELETE", id, `${w.title}${reason ? ` · ${reason}` : ""}`);
    revalidatePath("/adminpage/content");
    return { success: true, message: "WIP 로그를 삭제했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "삭제 실패" };
  }
}

// ── 반응 보상 어뷰징 감사(👍 파밍·주간 시상) ─────────────────────────
export async function adminReactionAudit() {
  try {
    await requireStaff();
    const [forumTop, weekly, bpTop, sourceSum] = await Promise.all([
      // 전시관 포럼: 반응 상위 게시물(작성자별 파밍 후보). author_id 는 FK 아님 → 이름 별도 해석.
      prisma.forumReactionPost.findMany({
        orderBy: { reaction_count: "desc" },
        take: 20,
        select: { message_id: true, reaction_count: true, milestones_paid: true, bonus_paid: true, author_id: true },
      }),
      // 주간 최다반응 시상 이력
      prisma.forumWeeklyAward.findMany({ orderBy: { created_at: "desc" }, take: 12 }),
      // 갤러리: 반응 상위 유료/무료 게시물
      prisma.blueprintPost.findMany({
        where: { reaction_count: { gt: 0 } },
        orderBy: { reaction_count: "desc" },
        take: 20,
        select: { id: true, title: true, reaction_count: true, reaction_milestones_paid: true, reaction_bonus_paid: true, author: { select: { id: true, creator_name: true } } },
      }),
      // 반응 소스 코인 누적(faucet 규모)
      prisma.coinAward.groupBy({
        by: ["source"],
        where: { source: { in: ["forum_reaction", "forum_reaction_bonus", "blueprint_reaction", "blueprint_reaction_bonus", "forum_weekly"] } },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);
    // 작성자 이름 해석(forum 게시물 + 주간 시상 — author_id 는 FK 아님).
    const authorIds = [...new Set([...forumTop.map((f) => f.author_id), ...weekly.map((w) => w.author_id)].filter((x): x is string => !!x))];
    const authors = authorIds.length ? await prisma.profile.findMany({ where: { id: { in: authorIds } }, select: { id: true, creator_name: true } }) : [];
    const nameById = new Map(authors.map((a) => [a.id, a.creator_name]));
    return {
      success: true as const,
      forumTop: forumTop.map((f) => ({ messageId: f.message_id, reactions: f.reaction_count, paid: f.milestones_paid + f.bonus_paid, authorId: f.author_id, authorName: (f.author_id && nameById.get(f.author_id)) || "(미상)" })),
      blueprintTop: bpTop.map((b) => ({ id: b.id, title: b.title, reactions: b.reaction_count, paid: b.reaction_milestones_paid + b.reaction_bonus_paid, authorId: b.author.id, authorName: b.author.creator_name })),
      weekly: weekly.map((w) => ({ id: w.id, week: w.week_key, reactions: w.reaction_count, coin: w.coin, authorName: w.author_id ? nameById.get(w.author_id) || "(미상)" : "(없음)", at: w.created_at.getTime() })),
      sources: sourceSum.map((s) => ({ source: s.source, total: s._sum.amount ?? 0, count: s._count._all })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), forumTop: [], blueprintTop: [], weekly: [], sources: [] };
  }
}

// ── 커미션(연락) 폼 오남용 감독 — 방문자→크리에이터 ContactMessage 교차 모니터링 ──
export async function adminListCommissionMessages(opts?: { q?: string; page?: number }) {
  try {
    await requireStaff();
    const take = 30;
    const page = Math.max(1, Number(opts?.page) || 1);
    const q = (opts?.q || "").trim();
    // 어드민 문의(고객센터)는 제외 — 크리에이터에게 간 커미션/연락만.
    const where: Record<string, unknown> = { creator: { role: { not: "admin" } } };
    if (q) where.OR = [{ email: { contains: q } }, { name: { contains: q } }, { creator: { creator_name: { contains: q } } }];
    const [total, rows, spammers] = await Promise.all([
      prisma.contactMessage.count({ where }),
      prisma.contactMessage.findMany({
        where,
        orderBy: { created_at: "desc" },
        take,
        skip: (page - 1) * take,
        select: { id: true, name: true, email: true, message: true, created_at: true, creator: { select: { creator_name: true } } },
      }),
      // 여러 크리에이터에게 도배하는 발신 이메일(교차 발송 상위)
      prisma.contactMessage.groupBy({
        by: ["email"],
        where: { creator: { role: { not: "admin" } } },
        _count: { _all: true },
        orderBy: { _count: { email: "desc" } },
        take: 15,
      }),
    ]);
    return {
      success: true as const,
      total,
      page,
      pageCount: Math.max(1, Math.ceil(total / take)),
      messages: rows.map((m) => ({ id: m.id, name: m.name, email: m.email, message: m.message, toCreator: m.creator.creator_name, at: m.created_at.getTime() })),
      topSenders: spammers.map((s) => ({ email: s.email, count: s._count._all })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), messages: [], topSenders: [], total: 0, page: 1, pageCount: 1 };
  }
}

// ── 신고·피신고 유저 집계(상습 위반/신고 남용) ───────────────────────
export async function adminReportedUsers() {
  try {
    await requireStaff();
    // 블루프린트 신고를 작성자(피신고)·신고자별로 집계.
    const reports = await prisma.blueprintReport.findMany({
      select: {
        reporter: { select: { id: true, creator_name: true } },
        post: { select: { author: { select: { id: true, creator_name: true } } } },
      },
      take: 5000,
    });
    const authorCount = new Map<string, { id: string; name: string; count: number }>();
    const reporterCount = new Map<string, { id: string; name: string; count: number }>();
    for (const r of reports) {
      const a = r.post?.author;
      if (a) {
        const cur = authorCount.get(a.id) || { id: a.id, name: a.creator_name, count: 0 };
        cur.count++; authorCount.set(a.id, cur);
      }
      const rep = r.reporter;
      if (rep) {
        const cur = reporterCount.get(rep.id) || { id: rep.id, name: rep.creator_name, count: 0 };
        cur.count++; reporterCount.set(rep.id, cur);
      }
    }
    return {
      success: true as const,
      reportedAuthors: [...authorCount.values()].sort((a, b) => b.count - a.count).slice(0, 20),
      topReporters: [...reporterCount.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), reportedAuthors: [], topReporters: [] };
  }
}
