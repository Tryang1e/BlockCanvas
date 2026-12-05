import Link from 'next/link'
import { prisma } from '@/lib/prisma'
import { LayoutDashboard, Users, FileText, Eye, Inbox, Globe2, Map, ArrowUpRight } from 'lucide-react'
import AdminTable from './AdminTable'
import AddUserModal from '@/components/admin/AddUserModal'
import { currentAdminRole } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import { AdminPageHeader, StatCard, StatGrid, Panel, PanelHeader } from '@/components/admin/ui'
import styles from './AdminDashboard.module.css'

export const dynamic = 'force-dynamic'

const OPERATIONS = [
  { href: '/adminpage/inquiries', label: '고객 문의', hint: '문의 확인과 답변', icon: Inbox },
  { href: '/adminpage/worlds', label: '월드 관리', hint: '월드 상태와 저장 용량', icon: Globe2 },
  { href: '/adminpage/projects', label: '작품 관리', hint: '작품 공개 상태와 목록', icon: FileText },
  { href: '/adminpage/plots', label: '플롯 경매', hint: '경매와 소유권 양도', icon: Map },
]

export default async function AdminDashboardPage() {
  const viewerRole = await currentAdminRole()

  const [creatorCount, projectCount, viewCountResult, profiles] = await Promise.all([
    prisma.profile.count({
      where: { role: { in: ['creator', 'official', 'admin', 'manager'] } },
    }),
    prisma.project.count(),
    prisma.project.aggregate({ _sum: { view_count: true } }),
    prisma.profile.findMany({
      include: { portfolios: { select: { is_published: true } } },
      orderBy: { created_at: 'desc' },
    }),
  ])
  const totalViews = viewCountResult._sum.view_count || 0

  return (
    <div className={styles.dashboard}>
      <AdminPageHeader
        icon={<LayoutDashboard className="h-5 w-5" />}
        title="대시보드 · 회원"
        description="회원 정보를 찾고 필요한 운영 메뉴로 이동합니다."
      />

      <StatGrid cols={3} className={styles.stats}>
        <StatCard
          tone="neutral"
          icon={<Users className="h-5 w-5" />}
          label="포트폴리오 이용 가능 회원"
          value={creatorCount.toLocaleString('ko-KR')}
          hint="크리에이터·공식·운영진 계정"
        />
        <StatCard
          tone="neutral"
          icon={<FileText className="h-5 w-5" />}
          label="등록 작품"
          value={projectCount.toLocaleString('ko-KR')}
          hint="전체 포트폴리오 작품 수"
        />
        <StatCard
          tone="neutral"
          icon={<Eye className="h-5 w-5" />}
          label="작품 누적 조회"
          value={totalViews.toLocaleString('ko-KR')}
          hint="작품별 조회수 합계"
        />
      </StatGrid>

      <nav className={styles.shortcuts} aria-label="운영 바로가기">
        {OPERATIONS.map(({ href, label, hint, icon: Icon }) => (
          <Link key={href} href={href} prefetch={false}>
            <Icon size={17} aria-hidden="true" />
            <span><strong>{label}</strong><small>{hint}</small></span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
        ))}
      </nav>

      <Panel className={styles.members}>
        <PanelHeader
          title="회원 목록"
          description="닉네임을 누르면 회원 상세 정보가 열립니다."
          action={isSuperAdmin(viewerRole) ? <AddUserModal /> : undefined}
        />
        <AdminTable profiles={profiles} viewerRole={viewerRole ?? undefined} />
      </Panel>
    </div>
  )
}
