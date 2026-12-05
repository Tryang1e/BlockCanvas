import styles from '@/components/admin/AdminWorkspace.module.css'

export default function AdminLoading() {
  return <div className={styles.loading} role="status" aria-live="polite">
    <p>관리 화면을 불러오는 중입니다.</p>
    <div className={styles.skeletonHeading} aria-hidden="true" />
    <div className={styles.skeletonPanel} aria-hidden="true">
      {[0, 1, 2, 3].map((row) => <div key={row} className={styles.skeletonRow} />)}
    </div>
  </div>
}
