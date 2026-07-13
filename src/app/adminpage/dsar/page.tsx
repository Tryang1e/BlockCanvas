import DsarClient from "./DsarClient";

export const dynamic = "force-dynamic";

// 접근 권한은 상위 adminpage/layout.tsx 에서 staff(admin|manager) 로 게이트됨. 데이터 내보내기는 super(액션에서 재검증).
export default function AdminDsarPage() {
  return <DsarClient />;
}
