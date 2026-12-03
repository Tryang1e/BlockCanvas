import styles from '@/components/dashboard/DashboardShell.module.css'

// 대시보드 세그먼트 공용 로딩 스켈레톤 — 콘텐츠가 뜨기 전 .bc-skeleton(블록셀 심머)로
// 헤더 → 타일 → 카드의 중립적 골격을 미리 그려 레이아웃 점프를 줄인다.
// ⚠공용 스켈레톤이라 특정 페이지 형태(폭 제한 등)로 고정하지 않는다 — 이 loading은
// projects/messages 등 자체 loading이 없는 하위 세그먼트에도 표시되기 때문.
// 페이지별 정밀 골격이 필요하면 해당 세그먼트에 전용 loading.tsx를 둘 것.
// prefers-reduced-motion 사용자는 전역 규칙에 의해 정지된 그리드 칩으로 보인다.
export default function DashboardLoading() {
  return (
    <div aria-busy="true">
      <p role="status" className={styles.loadingStatus}>
        <span aria-hidden="true" className={styles.loadingDot} />
        대시보드를 불러오고 있어요
      </p>
      <div aria-hidden="true">
        {/* 헤더 자리 */}
        <div className="mb-6 space-y-2.5">
          <div className="bc-skeleton h-3 w-36 rounded" />
          <div className="bc-skeleton h-7 w-52 rounded-lg" />
          <div className="bc-skeleton h-3.5 w-64 rounded" />
        </div>

        {/* 스탯 타일 자리 */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="bc-skeleton h-[88px] rounded-xl" />
          ))}
        </div>

        {/* 카드 자리 */}
        <div className="bc-skeleton h-72 rounded-2xl mb-6" />
        <div className="bc-skeleton h-44 rounded-2xl" />
      </div>
    </div>
  )
}
