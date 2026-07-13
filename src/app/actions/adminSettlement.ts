"use server";

import { prisma } from "@/lib/prisma";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { chargeCoins, awardCoins } from "@/lib/minecraft";
import { refundIntent, resolveIntent } from "@/lib/shopChargeGuard";

// 어드민 결제 정산 — 상점 결제 림보(ChargeIntent) 수동 처리 + 유료 블루프린트 환불.
// 🔒 requireSuperAdmin — 환불/무효화는 코인 발행·회수와 동급의 가치 이동이므로 최종 관리자 전용.

async function audit(admin: string, action: string, targetId: string | null, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: targetId, details } }).catch(() => {});
}

/** 이름 해석용 — profile_id/uuid 배열로 creator_name 맵 구성. */
async function nameMap(profileIds: string[], uuids: string[]) {
  const profiles = await prisma.profile.findMany({
    where: { OR: [{ id: { in: profileIds } }, { minecraft_uuid: { in: uuids } }] },
    select: { id: true, creator_name: true, minecraft_uuid: true },
  });
  const byId = new Map(profiles.map((p) => [p.id, p.creator_name]));
  const byUuid = new Map(profiles.filter((p) => p.minecraft_uuid).map((p) => [p.minecraft_uuid as string, p.creator_name]));
  return { byId, byUuid };
}

// ── 상점 결제 림보(ChargeIntent) ─────────────────────────────────────────

/** 미해결 결제 의도 목록 — charging(차감 불명) + charged(차감 확인·부여 미완). 오래된 순. */
export async function adminListChargeIntents() {
  try {
    await requireSuperAdmin();
    const rows = await prisma.chargeIntent.findMany({
      where: { status: { in: ["charging", "charged"] } },
      orderBy: { created_at: "asc" },
      take: 100,
    });
    const { byId, byUuid } = await nameMap(
      rows.map((r) => r.profile_id).filter((x): x is string => !!x),
      rows.map((r) => r.minecraft_uuid),
    );
    return {
      success: true as const,
      intents: rows.map((r) => ({
        id: r.id,
        status: r.status,
        amount: r.amount,
        purpose: r.purpose,
        minecraftUuid: r.minecraft_uuid,
        userName: (r.profile_id && byId.get(r.profile_id)) || byUuid.get(r.minecraft_uuid) || null,
        createdAt: r.created_at.getTime(),
        ageMinutes: Math.floor((Date.now() - r.created_at.getTime()) / 60000),
      })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), intents: [] };
  }
}

/**
 * 림보 결제 수동 처리.
 *  - refund: 내구성 환불(CoinAward delivered=false + 지급 재시도) 후 종료. charged 건은 안전.
 *    ⚠ charging(차감 여부 불명) 건 환불은 관리자가 CMI 로그/잔액으로 실제 차감을 확인한 뒤에만 실행할 것(무상지급 위험).
 *  - dismiss: 환불 없이 종료(차감이 실제로 없었음을 확인한 경우).
 */
export async function adminResolveChargeIntent(intentId: string, action: "refund" | "dismiss") {
  try {
    const admin = await requireSuperAdmin();
    const it = await prisma.chargeIntent.findUnique({ where: { id: intentId } });
    if (!it) return { error: "결제 의도를 찾을 수 없습니다." };
    if (it.status === "resolved") return { error: "이미 종료된 건입니다." };

    if (action === "refund") {
      await refundIntent(it.id, {
        minecraftUuid: it.minecraft_uuid,
        amount: it.amount,
        reason: `관리자 수동 환불 (${it.purpose})`,
      });
      await audit(admin, "CHARGE_INTENT_REFUND", it.id, `${it.minecraft_uuid} +${it.amount}코인 (${it.purpose}, was ${it.status})`);
      return { success: true, message: `${it.amount.toLocaleString()} 코인을 환불 처리했습니다. (미접속 시 접속 정산)` };
    }

    await resolveIntent(it.id);
    await audit(admin, "CHARGE_INTENT_DISMISS", it.id, `${it.minecraft_uuid} ${it.amount}코인 (${it.purpose}) — 차감 없음 확인·환불 없이 종료`);
    return { success: true, message: "환불 없이 종료 처리했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "처리 실패" };
  }
}

// ── 유료 블루프린트 판매 원장·환불 ───────────────────────────────────────

/** 최근 판매(구매) 원장 — 게시물 제목/구매자/판매자·금액 분해(가격/소각/판매자 수령). */
export async function adminListBlueprintPurchases(opts?: { q?: string; page?: number }) {
  try {
    await requireSuperAdmin();
    const take = 30;
    const page = Math.max(1, Number(opts?.page) || 1);
    const q = (opts?.q || "").trim();
    const where = q
      ? {
          OR: [
            { post: { title: { contains: q } } },
            { buyer: { creator_name: { contains: q } } },
            { post: { author: { creator_name: { contains: q } } } },
          ],
        }
      : {};
    const [total, rows] = await Promise.all([
      prisma.blueprintPurchase.count({ where }),
      prisma.blueprintPurchase.findMany({
        where,
        orderBy: { created_at: "desc" },
        take,
        skip: (page - 1) * take,
        select: {
          id: true,
          price: true,
          fee: true,
          seller_amount: true,
          created_at: true,
          buyer: { select: { id: true, creator_name: true, minecraft_uuid: true } },
          post: { select: { id: true, title: true, status: true, author: { select: { id: true, creator_name: true, minecraft_uuid: true } } } },
        },
      }),
    ]);
    return {
      success: true as const,
      total,
      page,
      pageCount: Math.max(1, Math.ceil(total / take)),
      purchases: rows.map((r) => ({
        id: r.id,
        price: r.price,
        fee: r.fee,
        sellerAmount: r.seller_amount,
        gross: r.seller_amount + r.fee, // 구매자 총지불(가격+구매수수료)
        createdAt: r.created_at.getTime(),
        buyerName: r.buyer.creator_name,
        buyerMc: !!r.buyer.minecraft_uuid,
        postId: r.post.id,
        postTitle: r.post.title,
        postStatus: r.post.status,
        sellerName: r.post.author.creator_name,
        sellerMc: !!r.post.author.minecraft_uuid,
      })),
    };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), purchases: [], total: 0, page: 1, pageCount: 1 };
  }
}

/**
 * 블루프린트 구매 환불 — 구매자에게 총지불(gross=가격+구매수수료)을 돌려주고 구매 기록을 삭제(접근권 회수).
 *  clawSeller=true 면 판매자 수령액(seller_amount)을 CMI 에서 회수한다(도용 제재 등).
 *  판매자 회수 실패(잔액부족/오프라인) 시 전체를 중단하고 오류 반환 — clawSeller=false 로 재시도하면
 *  사이트가 판매금을 흡수(구매자만 환불)한다.
 *  구매자 환불은 내구성(delivered=false 원장 + 멱등키 재시도) — 오프라인이어도 접속 시 정산.
 */
export async function adminRefundBlueprintPurchase(purchaseId: string, clawSeller: boolean, reason?: string) {
  try {
    const admin = await requireSuperAdmin();
    const p = await prisma.blueprintPurchase.findUnique({
      where: { id: purchaseId },
      select: {
        id: true,
        price: true,
        fee: true,
        seller_amount: true,
        buyer: { select: { id: true, creator_name: true, minecraft_uuid: true } },
        post: { select: { id: true, title: true, author: { select: { id: true, creator_name: true, minecraft_uuid: true } } } },
      },
    });
    if (!p) return { error: "구매 기록을 찾을 수 없습니다." };
    const gross = p.seller_amount + p.fee;
    if (!p.buyer.minecraft_uuid) return { error: "구매자가 마크 미연동 상태라 환불(입금)할 수 없습니다." };
    const r = (reason || "").trim().slice(0, 200) || "관리자 환불";

    // 1) 판매자 회수(선택) — 실패 시 전체 중단(관리자가 clawSeller=false 로 재결정).
    if (clawSeller && p.seller_amount > 0) {
      if (!p.post.author.minecraft_uuid) return { error: "판매자가 마크 미연동 상태라 판매금을 회수할 수 없습니다. (구매자만 환불로 재시도 가능)" };
      const claw = await chargeCoins(p.post.author.minecraft_uuid, p.seller_amount);
      if (!claw.success) {
        return {
          error:
            claw.status === 402
              ? "판매자 잔액이 부족해 판매금을 회수할 수 없습니다. (구매자만 환불로 재시도 가능)"
              : "판매금 회수 실패(서버 오프라인). 잠시 후 재시도하거나 구매자만 환불을 선택하세요.",
        };
      }
      await prisma.coinAward
        .create({
          data: { profile_id: p.post.author.id, minecraft_uuid: p.post.author.minecraft_uuid, amount: p.seller_amount, source: "blueprint_refund_claw", direction: "out", reason: `${p.post.title} · ${r}` },
        })
        .catch(() => {});
    }

    // 2) 구매 기록 삭제(접근권 회수) + 판매수 감소. 삭제를 환불 지급보다 먼저 — 실패 시 돈이 안 움직인 상태로 중단.
    await prisma.blueprintPurchase.delete({ where: { id: p.id } });
    await prisma.blueprintPost.update({ where: { id: p.post.id }, data: { download_count: { decrement: 1 } } }).catch(() => {});

    // 3) 구매자 환불(내구성 — delivered=false 원장 + 멱등키 지급 재시도).
    let delivered = false;
    let ledgerId: string | null = null;
    try {
      const row = await prisma.coinAward.create({
        data: { profile_id: p.buyer.id, minecraft_uuid: p.buyer.minecraft_uuid, amount: gross, source: "blueprint_refund", direction: "in", reason: `${p.post.title} · ${r}`, delivered: false },
        select: { id: true },
      });
      ledgerId = row.id;
    } catch { /* 원장 실패해도 지급은 진행 */ }
    const paid = await awardCoins(p.buyer.minecraft_uuid, gross, `블루프린트 환불: ${p.post.title}`, ledgerId ?? undefined);
    delivered = paid.success;
    if (delivered && ledgerId) await prisma.coinAward.update({ where: { id: ledgerId }, data: { delivered: true } }).catch(() => {});

    // 4) 통지 + 감사.
    await prisma.notification
      .create({
        data: { recipient_id: p.buyer.id, sender_name: admin, category: "coin", title: "블루프린트 구매 환불", body: `'${p.post.title}' 구매가 환불되었습니다. +${gross.toLocaleString()} 코인${delivered ? "" : " (서버 접속 시 정산)"}\n사유: ${r}`, meta: JSON.stringify({ coin: gross }) },
      })
      .catch(() => {});
    if (clawSeller && p.seller_amount > 0) {
      await prisma.notification
        .create({
          data: { recipient_id: p.post.author.id, sender_name: admin, category: "coin", title: "블루프린트 판매금 회수", body: `'${p.post.title}' 판매가 환불 처리되어 판매금 ${p.seller_amount.toLocaleString()} 코인이 회수되었습니다.\n사유: ${r}`, meta: JSON.stringify({ coin: -p.seller_amount }) },
        })
        .catch(() => {});
    }
    await audit(admin, "BLUEPRINT_REFUND", p.post.id, `${p.buyer.creator_name} +${gross} (판매자 회수 ${clawSeller && p.seller_amount > 0 ? p.seller_amount : 0}) · ${p.post.title} · ${r}`);
    return {
      success: true,
      message: `구매자에게 ${gross.toLocaleString()} 코인을 환불했습니다.${clawSeller && p.seller_amount > 0 ? ` 판매금 ${p.seller_amount.toLocaleString()} 코인을 회수했습니다.` : ""}${delivered ? "" : " (구매자 미접속 — 접속 시 정산)"}`,
    };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "환불 처리 실패" };
  }
}
