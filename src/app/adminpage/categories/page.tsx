import { prisma } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { Tags } from 'lucide-react'
import { currentAdminIdentity } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import AdminCategoryForm from './AdminCategoryForm'
import { AdminPageHeader, Panel, PanelHeader, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function CategoriesPage() {
  // 🔒 최종 관리자 전용 — 매니저의 URL 직접접근 차단(사이드바 canSuper 숨김의 서버측 백업).
  const me = await currentAdminIdentity()
  if (!isSuperAdmin(me?.role)) redirect('/adminpage')

  const categories = await prisma.category.findMany({
    orderBy: { created_at: 'asc' }
  })

  return (
    <div>
      <AdminPageHeader
        icon={<Tags className="h-5 w-5" />}
        title="카테고리 마스터"
        description="크리에이터가 포트폴리오 업로드 시 선택하는 공식 카테고리를 관리합니다."
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Category List */}
        <div className="lg:col-span-2">
          <Panel className="overflow-hidden">
            <PanelHeader title="카테고리 목록" description={`총 ${categories.length}개`} />
            {categories.length === 0 ? (
              <EmptyState icon={<Tags className="h-8 w-8" />} title="생성된 카테고리가 없습니다." description="오른쪽에서 새 카테고리를 추가하세요." />
            ) : (
              <TableShell>
                <Thead>
                  <tr>
                    <Th>카테고리 이름</Th>
                    <Th>슬러그 (Slug)</Th>
                    <Th align="right">관리</Th>
                  </tr>
                </Thead>
                <Tbody>
                  {categories.map(cat => (
                    <Tr key={cat.id}>
                      <Td className="font-bold text-neutral-800">{cat.name}</Td>
                      <Td className="font-mono text-xs text-neutral-500">{cat.slug}</Td>
                      <Td align="right">
                        <AdminCategoryForm categoryId={cat.id} />
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </TableShell>
            )}
          </Panel>
        </div>

        {/* Create Form */}
        <div className="lg:col-span-1">
          <Panel className="sticky top-6">
            <PanelHeader title="새 카테고리 추가" />
            <div className="p-5">
              <AdminCategoryForm isCreate />
            </div>
          </Panel>
        </div>
      </div>
    </div>
  )
}
