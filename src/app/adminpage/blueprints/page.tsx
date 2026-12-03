import { currentAdminRole } from "@/lib/admin-auth";
import { isSuperAdmin } from "@/lib/roles";
import BlueprintReportsClient from "./BlueprintReportsClient";

export const dynamic = "force-dynamic";

// 접근 권한은 상위 adminpage/layout.tsx 에서 staff(admin|manager) 로 게이트됨.
// canSuper 는 표시용 — 신고 처리 중 '영구제거'만 최종 관리자 전용(스태프는 기각·숨김).
export default async function AdminBlueprintsPage() {
  const canSuper = isSuperAdmin(await currentAdminRole());
  return <BlueprintReportsClient canSuper={canSuper} />;
}
