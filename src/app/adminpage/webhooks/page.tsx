import { redirect } from "next/navigation";
import { currentAdminIdentity } from "@/lib/admin-auth";
import { isSuperAdmin } from "@/lib/roles";
import WebhooksClient from "./WebhooksClient";

export const dynamic = "force-dynamic";

// 🔒 최종 관리자 전용 — 웹훅 URL 은 채널 접근 권한이므로 매니저에게 열지 않는다(액션도 재검증).
export default async function AdminWebhooksPage() {
  const me = await currentAdminIdentity();
  if (!isSuperAdmin(me?.role)) redirect("/adminpage");
  return <WebhooksClient />;
}
