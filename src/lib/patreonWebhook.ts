import crypto from "node:crypto";

// Patreon 웹훅 — 후원 결제 이벤트를 서버로 직접 밀어(push) 구독을 자동 연장한다(OAuth 재연결 불필요).
//  · 서명: Patreon 은 요청 본문을 웹훅 시크릿으로 HMAC-MD5 한 hex 를 X-Patreon-Signature 헤더로 보낸다.
//    (docs.patreon.com/#webhooks) — 시크릿 미설정 시 fail-closed(어떤 이벤트도 신뢰하지 않음).
//  · 본문은 JSON:API 문서로 data=member(후원 관계) 하나. user.id=우리 patreon_user_id, campaign.id=캠페인 필터.
//  · 트리거 종류는 X-Patreon-Event 헤더(members:pledge:create|update|delete 등).

/** 웹훅 시크릿(Patreon 개발자 포털 Webhooks 에서 발급). 미설정 시 웹훅 비활성(fail-closed). */
export function getPatreonWebhookSecret(): string {
  return process.env.PATREON_WEBHOOK_SECRET || "";
}
export function isPatreonWebhookConfigured(): boolean {
  return !!getPatreonWebhookSecret();
}

/**
 * X-Patreon-Signature(HMAC-MD5 hex) 검증. 시크릿 미설정이면 false(fail-closed).
 * 타이밍 안전 비교 — 길이가 다르면 즉시 false.
 */
export function verifyPatreonSignature(rawBody: string, signature: string | null): boolean {
  const secret = getPatreonWebhookSecret();
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("md5", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export interface PatreonMemberEvent {
  patreonUserId: string | null; // 후원자 Patreon user id(우리 patreon_user_id 매핑 키)
  campaignId: string | null; // 이 멤버십의 캠페인 id(우리 캠페인 필터)
  patronStatus: string | null; // active_patron | declined_patron | former_patron | null
  lastChargeStatus: string | null; // Paid | Declined | Pending | Refunded | ... | null
  lastChargeDate: Date | null; // 마지막 청구일(멱등 키). 파싱 실패/부재면 null.
  entitledCents: number; // 현재 유효 후원 금액(센트) — 라이트/프리미엄 티어 판정(patreonTierFromCents). 부재=0
}

/** 웹훅 본문(JSON:API member 문서)에서 우리에게 필요한 필드만 안전하게 뽑는다. */
export function parsePatreonMemberEvent(rawBody: string): PatreonMemberEvent | null {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const data = (body as { data?: unknown })?.data as
    | {
        type?: string;
        attributes?: {
          patron_status?: string;
          last_charge_status?: string;
          last_charge_date?: string | null;
          currently_entitled_amount_cents?: number;
        };
        relationships?: {
          user?: { data?: { id?: string } };
          campaign?: { data?: { id?: string } };
        };
      }
    | undefined;
  if (!data || data.type !== "member") return null;

  const rawDate = data.attributes?.last_charge_date;
  let lastChargeDate: Date | null = null;
  if (rawDate) {
    const d = new Date(rawDate);
    if (!Number.isNaN(d.getTime())) lastChargeDate = d;
  }

  const cents = Number(data.attributes?.currently_entitled_amount_cents ?? 0);

  return {
    patreonUserId: data.relationships?.user?.data?.id ?? null,
    campaignId: data.relationships?.campaign?.data?.id ?? null,
    patronStatus: data.attributes?.patron_status ?? null,
    lastChargeStatus: data.attributes?.last_charge_status ?? null,
    lastChargeDate,
    entitledCents: Number.isFinite(cents) && cents > 0 ? cents : 0,
  };
}
