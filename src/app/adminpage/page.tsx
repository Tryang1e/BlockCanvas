import { prisma } from '@/lib/prisma'
import { LayoutDashboard, Users, FileText, Eye } from 'lucide-react'
import AdminTable from './AdminTable'
import AddUserModal from '@/components/admin/AddUserModal'
import { currentAdminRole } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import { AdminPageHeader, StatCard, StatGrid, Panel, PanelHeader, PanelFooter } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function AdminDashboardPage() {
  const viewerRole = await currentAdminRole()

  // 1. Fetch total creator count
  const creatorCount = await prisma.profile.count({
    where: { role: { in: ['creator', 'official', 'admin', 'manager'] } }
  })

  // 2. Fetch total projects count
  const projectCount = await prisma.project.count()

  // 3. Fetch total views
  const viewCountResult = await prisma.project.aggregate({
    _sum: { view_count: true }
  })
  const totalViews = viewCountResult._sum.view_count || 0

  // 4. Fetch all profiles with their portfolio published status for detail actions
  const profiles = await prisma.profile.findMany({
    include: {
      portfolios: {
        select: {
          is_published: true
        }
      }
    },
    orderBy: { created_at: 'desc' }
  })

  return (
    <div>
      <AdminPageHeader
        icon={<LayoutDashboard className="h-5 w-5" />}
        title="대시보드 · 회원"
        description="커뮤니티 지표 요약과 전체 회원 관리."
      />

      <StatGrid cols={3} className="mb-6">
        <StatCard
          tone="primary"
          icon={<Users className="h-5 w-5" />}
          label="총 크리에이터"
          value={creatorCount.toLocaleString()}
        />
        <StatCard
          tone="neutral"
          icon={<FileText className="h-5 w-5" />}
          label="총 작품 수"
          value={projectCount.toLocaleString()}
        />
        <StatCard
          tone="info"
          icon={<Eye className="h-5 w-5" />}
          label="누적 페이지뷰"
          value={totalViews.toLocaleString()}
        />
      </StatGrid>

      <Panel className="overflow-hidden">
        <PanelHeader
          title="전체 회원"
          description="닉네임을 클릭하면 상세 정보를 볼 수 있습니다."
          action={isSuperAdmin(viewerRole) ? <AddUserModal /> : undefined}
        />
        <AdminTable profiles={profiles} viewerRole={viewerRole ?? undefined} />
        <PanelFooter>총 {profiles?.length || 0}명의 회원</PanelFooter>
      </Panel>
    </div>
  )
}
