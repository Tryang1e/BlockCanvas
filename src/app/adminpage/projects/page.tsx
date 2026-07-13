import { prisma } from '@/lib/prisma'
import { FileText } from 'lucide-react'
import AdminProjectTable from './AdminProjectTable'
import { AdminPageHeader, Panel } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function AdminProjectsPage({
  searchParams
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const params = await searchParams
  const page = Number(params.page) || 1
  const search = typeof params.search === 'string' ? params.search : ''
  const status = typeof params.status === 'string' ? params.status : 'all'

  const limit = 20
  const skip = (page - 1) * limit

  // Build where clause
  const where: any = {}

  if (search) {
    where.OR = [
      { title: { contains: search } },
      { creator: { creator_name: { contains: search } } }
    ]
  }

  if (status === 'published') {
    where.is_published = true
  } else if (status === 'hidden') {
    where.is_published = false
  }

  const [totalCount, projects] = await Promise.all([
    prisma.project.count({ where }),
    prisma.project.findMany({
      where,
      orderBy: { created_at: 'desc' },
      take: limit,
      skip,
      include: {
        creator: true
      }
    })
  ])

  const totalPages = Math.ceil(totalCount / limit)

  return (
    <div>
      <AdminPageHeader
        icon={<FileText className="h-5 w-5" />}
        title="게시물 관리"
        description="전체 크리에이터의 작품을 검색·필터하고 공개/비공개·삭제를 관리합니다."
      />

      <Panel className="overflow-hidden">
        <AdminProjectTable
          projects={projects}
          currentPage={page}
          totalPages={totalPages}
          totalCount={totalCount}
          currentSearch={search}
          currentStatus={status}
        />
      </Panel>
    </div>
  )
}
