import { redirect } from "next/navigation";
import { currentAdminIdentity } from "@/lib/admin-auth";
import { isSuperAdmin } from "@/lib/roles";
import SettlementsClient from "./SettlementsClient";

export const dynamic = "force-dynamic";

// 🔒 최종 관리자 전용 — 환불/무효화는 가치 이동이므로 매니저에게 열지 않는다(서버 액션도 재검증).
export default async function AdminSettlementsPage() {
  const me = await currentAdminIdentity();
  if (!isSuperAdmin(me?.role)) redirect("/adminpage");
  return <SettlementsClient />;
}
