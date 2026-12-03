import { currentAdminRole } from "@/lib/admin-auth";
import { isSuperAdmin } from "@/lib/roles";
import ContentModerationClient from "./ContentModerationClient";

export const dynamic = "force-dynamic";

// 접근 권한은 상위 adminpage/layout.tsx 에서 staff(admin|manager) 로 게이트됨.
// canSuper 는 표시용 — WIP 로그 영구삭제는 최종 관리자 전용(서버 액션 requireSuperAdmin 과 일치).
export default async function AdminContentPage() {
  const canSuper = isSuperAdmin(await currentAdminRole());
  return <ContentModerationClient canSuper={canSuper} />;
}
