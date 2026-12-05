import { currentAdminRole } from "@/lib/admin-auth";
import { isSuperAdmin } from "@/lib/roles";
import BlueprintCatalogClient from "./BlueprintCatalogClient";

export const dynamic = "force-dynamic";

// 접근 권한은 상위 adminpage/layout.tsx 에서 staff(admin|manager) 로 게이트됨.
// canSuper 는 표시용 — 카탈로그 '영구제거'만 최종 관리자 전용(스태프는 숨김/재공개).
export default async function AdminBlueprintCatalogPage() {
  const canSuper = isSuperAdmin(await currentAdminRole());
  return <BlueprintCatalogClient canSuper={canSuper} />;
}
