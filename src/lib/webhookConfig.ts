import { prisma } from "@/lib/prisma";

// Discord 웹훅 URL 해석 — SiteSetting(DB, 관리자 설정) 우선 → 없으면 env 폴백(기존 동작 보존).
// 어드민이 재배포 없이 웹훅 채널을 교체/로테이션할 수 있게 한다. env 폴백이라 미설정 시 기존과 동일.

export type WebhookKind = "gallery" | "ops" | "general" | "chat";

export const WEBHOOK_SETTING_KEY: Record<WebhookKind, string> = {
  gallery: "webhook_gallery",
  ops: "webhook_ops",
  general: "webhook_general",
  chat: "webhook_chat",
};

const ENV_CHAIN: Record<WebhookKind, string[]> = {
  gallery: ["DISCORD_GALLERY_WEBHOOK_URL", "DISCORD_WEBHOOK_URL"],
  ops: ["DISCORD_OPS_WEBHOOK_URL", "DISCORD_WEBHOOK_URL"],
  general: ["DISCORD_WEBHOOK_URL"],
  // 채팅 브릿지는 전용 채널 웹훅만 사용(general 폴백 없음 — 미설정 시 릴레이를 조용히 끔).
  chat: ["DISCORD_CHAT_WEBHOOK_URL"],
};

function envUrl(kind: WebhookKind): string | null {
  for (const e of ENV_CHAIN[kind]) {
    const v = (process.env[e] || "").trim();
    if (v) return v;
  }
  return null;
}

/** 웹훅 URL 해석(DB 우선 · env 폴백). DB 조회 실패 시 조용히 env 로 폴백한다(통지 경로를 막지 않음). */
export async function resolveWebhookUrl(kind: WebhookKind): Promise<string | null> {
  try {
    const row = await prisma.siteSetting.findUnique({ where: { key: WEBHOOK_SETTING_KEY[kind] } });
    const v = (row?.value || "").trim();
    if (v.startsWith("http")) return v;
    // DB 에 빈 문자열이 명시 저장돼 있으면(관리자가 "사용 안 함"으로 비움) env 폴백 없이 null.
    if (row && v === "") return null;
  } catch {
    /* DB 조회 실패 → env 폴백 */
  }
  return envUrl(kind);
}

/** 관리 UI 표시용 — DB 설정값 유무 + env 폴백 유무(값 자체는 노출 최소화). */
export async function getWebhookConfigStatus(): Promise<
  Record<WebhookKind, { db: boolean; env: boolean; dbValue: string }>
> {
  const kinds: WebhookKind[] = ["gallery", "ops", "general", "chat"];
  const out = {} as Record<WebhookKind, { db: boolean; env: boolean; dbValue: string }>;
  for (const k of kinds) {
    let dbValue = "";
    try {
      const row = await prisma.siteSetting.findUnique({ where: { key: WEBHOOK_SETTING_KEY[k] } });
      dbValue = (row?.value || "").trim();
    } catch { /* ignore */ }
    out[k] = { db: dbValue.startsWith("http"), env: !!envUrl(k), dbValue };
  }
  return out;
}
