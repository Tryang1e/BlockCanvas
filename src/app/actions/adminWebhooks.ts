"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { getWebhookConfigStatus, resolveWebhookUrl, WEBHOOK_SETTING_KEY, type WebhookKind } from "@/lib/webhookConfig";
import { postToDiscordWebhook } from "@/lib/discord";

// Discord 웹훅 설정 — SiteSetting(DB)에 URL 저장(env 폴백 유지) + 테스트 발송. 🔒 super 전용.

const KINDS: WebhookKind[] = ["gallery", "ops", "general"];

async function audit(admin: string, action: string, details: string) {
  await prisma.auditLog.create({ data: { admin_name: admin, action, target_id: null, details } }).catch(() => {});
}

export async function adminGetWebhookConfig() {
  try {
    await requireSuperAdmin();
    const status = await getWebhookConfigStatus();
    return { success: true as const, status };
  } catch (e: unknown) {
    return { success: false as const, error: e instanceof Error ? e.message : String(e), status: null };
  }
}

/** 웹훅 URL 저장 — 빈 문자열 저장 = "이 채널 사용 안 함(env 폴백도 무시)". http 로 시작하지 않으면 거부. */
export async function adminSaveWebhook(kind: WebhookKind, url: string) {
  try {
    const admin = await requireSuperAdmin();
    if (!KINDS.includes(kind)) return { error: "잘못된 웹훅 종류입니다." };
    const v = (url || "").trim();
    if (v && !v.startsWith("https://discord.com/api/webhooks/") && !v.startsWith("https://discordapp.com/api/webhooks/") && !v.startsWith("http")) {
      return { error: "올바른 Discord 웹훅 URL 이 아닙니다." };
    }
    const key = WEBHOOK_SETTING_KEY[kind];
    await prisma.siteSetting.upsert({ where: { key }, update: { value: v }, create: { key, value: v } });
    await audit(admin, "WEBHOOK_CONFIG", `${kind}: ${v ? "설정" : "비움(사용 안 함)"}`);
    revalidatePath("/adminpage/webhooks");
    return { success: true, message: v ? "웹훅 URL 을 저장했습니다." : "웹훅을 비활성화(빈 값)했습니다." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "저장 실패" };
  }
}

/** 테스트 발송 — 현재 해석된 URL(DB→env)로 확인 메시지 1건 전송. */
export async function adminTestWebhook(kind: WebhookKind) {
  try {
    const admin = await requireSuperAdmin();
    if (!KINDS.includes(kind)) return { error: "잘못된 웹훅 종류입니다." };
    const url = await resolveWebhookUrl(kind);
    if (!url) return { error: "이 종류의 웹훅 URL 이 설정되어 있지 않습니다(DB·env 모두 없음)." };
    const label = kind === "gallery" ? "갤러리" : kind === "ops" ? "운영 경보" : "일반";
    const res = await postToDiscordWebhook(url, {
      content: `✅ [craftopia] ${label} 웹훅 테스트 — 관리자(${admin})가 발송. 이 메시지가 보이면 정상입니다.`,
    });
    await audit(admin, "WEBHOOK_TEST", `${kind}: ${res.ok ? "성공" : "실패"}`);
    return res.ok ? { success: true, message: "테스트 메시지를 발송했습니다. Discord 채널을 확인하세요." } : { error: "발송 실패 — URL 이 유효하지 않거나 채널 권한을 확인하세요." };
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : "테스트 실패" };
  }
}
