import { redirect } from 'next/navigation'
import { sessionProfile } from '@/lib/server-auth'
import { isAdminPanelAccess, isSuperAdmin } from '@/lib/roles'
import { getModerationState } from '@/lib/moderation'
import AdminSidebar from '@/components/admin/AdminSidebar'
import { AdminUserModalProvider } from '@/components/admin/AdminUserModal'
import AdminWorkspace from '@/components/admin/AdminWorkspace'
import styles from '@/components/admin/AdminWorkspace.module.css'

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const profile = await sessionProfile()
  if (!profile) redirect('/login')
  const session = profile.creator_name

  // 슈퍼계정('admin')은 role 무관 최종관리자. 그 외는 Profile.role 로 패널 접근 판정.
  let viewerRole = 'admin'
  let viewerName = 'admin'
  if (session !== 'admin') {
    if (!isAdminPanelAccess(profile.role)) {
      redirect(`http://${session}.craftopia.work/dashboard`)
    }
    if (getModerationState(profile).isBlocked) redirect('/suspended')
    viewerRole = profile.role
    viewerName = profile.display_name || profile.creator_name
  }

  const canSuper = isSuperAdmin(viewerRole)

  return (
    <div className={styles.shell}>
      <a href="#admin-content" className={styles.skipLink}>관리 본문으로 바로가기</a>
      <AdminSidebar canSuper={canSuper} viewerName={viewerName} viewerRole={viewerRole} />
      <AdminWorkspace><AdminUserModalProvider>{children}</AdminUserModalProvider></AdminWorkspace>
    </div>
  )
}
