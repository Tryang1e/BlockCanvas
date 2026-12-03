import { NextRequest, NextResponse } from "next/server";
import {
  verifyPatreonSignature,
  parsePatreonMemberEvent,
  isPatreonWebhookConfigured,
} from "@/lib/patreonWebhook";
import { getCampaignId, patreonTierFromCents } from "@/lib/patreonOAuth";
import { applyPatreonWebhookCharge } from "@/lib/patreonGrant";

export const runtime = "nodejs";

/**
 * POST /api/patreon/webhook — Patreon 후원 결제 이벤트 수신 → 구독 자동 연장.
 *  Patreon 개발자 포털(Webhooks)에 이 URL 을 등록하고 members:pledge:create/update 트리거를 켜면,
 *  매월 결제가 성사될 때 Patreon 이 이 엔드포인트로 member 문서를 push 한다(사용자 재로그인·재연결 불필요).
 *
 * 처리 규칙(fail-closed):
 *  1) 서명(HMAC-MD5) 불일치/시크릿 미설정 → 401(위조 거부).
 *  2) 우리 캠페인(PATREON_CAMPAIGN_ID)과 다른 멤버십 → 무시(200). 캠페인 id 미설정 → 무시(200, 경고).
 *  3) active_patron + 결제 성공(Paid) + 새 청구일 → applyPatreonWebhookCharge 로 +구독일 가산(멱등).
 *  4) 그 외(취소·거절·중복·미연결) → 무시(200) — Patreon 재전송을 막기 위해 2xx 로 응답한다.
 *  5) 내부 처리 오류만 500(Patreon 이 자동 재시도).
 */
export async function POST(req: NextRequest) {
  // 시크릿 미설정이면 웹훅 기능 자체가 비활성 — 위조 이벤트를 신뢰하지 않도록 fail-closed.
  if (!isPatreonWebhookConfigured()) {
    console.warn("[patreon-webhook] PATREON_WEBHOOK_SECRET 미설정 — 웹훅 비활성(fail-closed).");
    return NextResponse.json({ error: "Webhook not configured." }, { status: 401 });
  }

  const rawBody = await req.text();
  const signature = req.headers.get("X-Patreon-Signature");
  if (!verifyPatreonSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  try {
    const event = parsePatreonMemberEvent(rawBody);
    if (!event) {
      // member 문서가 아님(다른 리소스 트리거 등) — 처리 대상 아님.
      return NextResponse.json({ ok: true, ignored: "not-a-member-event" });
    }

    // 캠페인 필터 — 우리 캠페인 후원자만. (미설정 시 fail-closed: 아무것도 부여하지 않음)
    const campaignId = getCampaignId();
    if (!campaignId) {
      console.warn("[patreon-webhook] PATREON_CAMPAIGN_ID 미설정 — 결제 이벤트를 처리하지 않습니다(fail-closed).");
      return NextResponse.json({ ok: true, ignored: "no-campaign-id" });
    }
    if (event.campaignId && event.campaignId !== campaignId) {
      return NextResponse.json({ ok: true, ignored: "other-campaign" });
    }

    // 활성 후원자 + 결제 성공 + 청구일 존재일 때만 연장(취소·거절·환불·미결제는 무시 → 자연 만료).
    const paid =
      event.patronStatus === "active_patron" &&
      event.lastChargeStatus === "Paid" &&
      !!event.lastChargeDate &&
      !!event.patreonUserId;
    if (!paid) {
      return NextResponse.json({
        ok: true,
        ignored: "not-a-paid-active-charge",
        patronStatus: event.patronStatus,
        lastChargeStatus: event.lastChargeStatus,
      });
    }

    // 후원 금액으로 티어 판정(Lite=라이트 / 그 이상=프리미엄) — 해당 클럭만 연장한다.
    const tier = patreonTierFromCents(event.entitledCents);
    const result = await applyPatreonWebhookCharge(event.patreonUserId!, event.lastChargeDate!, tier);
    return NextResponse.json({ ok: true, applied: result.applied, tier, reason: result.reason });
  } catch (error: unknown) {
    // 내부 오류만 500 — Patreon 이 재시도하므로 일시적 DB 장애 등은 자동 복구된다.
    console.error("[patreon-webhook] 처리 오류:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
