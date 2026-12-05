import { redirect } from 'next/navigation'
import { Tags } from 'lucide-react'
import { currentAdminIdentity } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import { getCategoryUsage } from '@/app/actions/admin'
import AdminCategoryForm from './AdminCategoryForm'
import CategoryListClient from './CategoryListClient'
import { AdminPageHeader, Panel, PanelHeader } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function CategoriesPage() {
  // 🔒 최종 관리자 전용 — 매니저의 URL 직접접근 차단(사이드바 canSuper 숨김의 서버측 백업).
  const me = await currentAdminIdentity()
  if (!isSuperAdmin(me?.role)) redirect('/adminpage')

  const res = await getCategoryUsage()
  const usage = res.success ? res.usage : []
  const orphan = res.success ? res.orphan : 0

  return (
    <div>
      <AdminPageHeader
        icon={<Tags className="h-5 w-5" />}
        title="카테고리 마스터"
        description="크리에이터가 포트폴리오 업로드 시 선택하는 공식 카테고리를 관리합니다. 사용량 확인·병합 지원."
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Category List */}
        <div className="lg:col-span-2">
          <Panel className="overflow-hidden">
            <PanelHeader title="카테고리 목록" description={`총 ${usage.length}개`} />
            <CategoryListClient usage={usage} orphan={orphan} />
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
