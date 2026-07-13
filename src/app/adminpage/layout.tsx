import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { verifySession } from '@/lib/session'
import { isAdminPanelAccess, isSuperAdmin } from '@/lib/roles'
import { getModerationState } from '@/lib/moderation'
import AdminSidebar from '@/components/admin/AdminSidebar'
import { AdminUserModalProvider } from '@/components/admin/AdminUserModal'

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const cookieStore = await cookies()
  const sessionToken = cookieStore.get('session')?.value
  const session = verifySession(sessionToken)

  if (!session) redirect('/login')

  // 슈퍼계정('admin')은 role 무관 최종관리자. 그 외는 Profile.role 로 패널 접근 판정.
  let viewerRole = 'admin'
  let viewerName = 'admin'
  if (session !== 'admin') {
    const profile = await prisma.profile.findUnique({
      where: { creator_name: session },
    })

    if (!profile || !isAdminPanelAccess(profile.role)) {
      redirect(`http://${session}.craftopia.work/dashboard`)
    }
    if (getModerationState(profile).isBlocked) redirect('/suspended')
    viewerRole = profile.role
    viewerName = profile.display_name || profile.creator_name
  }

  const canSuper = isSuperAdmin(viewerRole)

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900">
      <AdminSidebar canSuper={canSuper} viewerName={viewerName} viewerRole={viewerRole} />
      <div className="lg:pl-64">
        <main className="mx-auto max-w-7xl px-4 pb-16 pt-20 sm:px-6 lg:px-8 lg:pt-8">
          <AdminUserModalProvider>{children}</AdminUserModalProvider>
        </main>
      </div>
    </div>
  )
}
