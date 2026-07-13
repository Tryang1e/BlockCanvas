import { prisma } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { Settings } from 'lucide-react'
import { currentAdminIdentity } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import AdminSettingsForm from './AdminSettingsForm'
import { AdminPageHeader, Panel, PanelHeader } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function AdminSettingsPage() {
  // 🔒 최종 관리자 전용 — 매니저의 URL 직접접근 차단(사이드바 canSuper 숨김의 서버측 백업).
  const me = await currentAdminIdentity()
  if (!isSuperAdmin(me?.role)) redirect('/adminpage')

  const settings = await prisma.siteSetting.findMany()

  // Convert settings array to object for easier consumption
  const settingsObj = settings.reduce((acc: Record<string, string>, curr: any) => {
    acc[curr.key] = curr.value
    return acc
  }, {} as Record<string, string>)

  // Fetch all available creators (active profiles)
  const creators = await prisma.profile.findMany({
    select: {
      creator_name: true,
      display_name: true,
      avatar_url: true
    },
    orderBy: { creator_name: 'asc' }
  })

  return (
    <div>
      <AdminPageHeader
        icon={<Settings className="h-5 w-5" />}
        title="사이트 설정"
        description="사이트 전역에 적용되는 글로벌 서비스 설정을 관리합니다."
      />
      <Panel className="max-w-3xl">
        <PanelHeader title="글로벌 서비스 설정" />
        <div className="p-6">
          <AdminSettingsForm initialSettings={settingsObj} availableCreators={creators} />
        </div>
      </Panel>
    </div>
  )
}
