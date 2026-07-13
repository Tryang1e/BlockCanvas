import { prisma } from '@/lib/prisma'
import { KeyRound } from 'lucide-react'
import { currentAdminIdentity } from '@/lib/admin-auth'
import { isSuperAdmin, isAdminPanelAccess } from '@/lib/roles'
import PasswordResetForm from './PasswordResetForm'
import { AdminPageHeader, Panel } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function PasswordResetPage() {
  // 1. 비밀번호 초기화가 가능한 전체 크리에이터 프로필 리스트 획득 (이메일이 존재하는 계정 대상)
  const profiles = await prisma.profile.findMany({
    where: {
      AND: [
        { email: { not: null } },
        { email: { not: '' } }
      ]
    },
    select: {
      id: true,
      email: true,
      display_name: true,
      creator_name: true,
      role: true
    },
    orderBy: {
      email: 'asc'
    }
  })

  // 🔒 C-3: 최종 관리자가 아니면(=매니저) 스태프/관리자 계정은 목록에서 제외한다.
  //   서버측 assertCanActOn 이 이미 스태프 비번 재설정을 차단하므로, 목록에서도 감춰
  //   관리자 이메일 노출과 혼란을 막는다(매니저는 일반 사용자 비번만 재설정 가능).
  const viewer = await currentAdminIdentity()
  const canSuper = isSuperAdmin(viewer?.role)
  const visible = canSuper
    ? profiles
    : profiles.filter(p => !isAdminPanelAccess(p.role) && p.creator_name !== 'admin')

  // 안전하게 타입 가공 처리 (Null 방어)
  const userList = visible.map(p => ({
    email: p.email || '',
    display_name: p.display_name || p.creator_name || '이름 없음',
    creator_name: p.creator_name
  })).filter(u => u.email !== '')

  return (
    <div className="mx-auto max-w-2xl">
      <AdminPageHeader
        icon={<KeyRound className="h-5 w-5" />}
        title="비밀번호 초기화"
        description="크리에이터 계정의 비밀번호를 이메일로 조회해 즉시 재설정합니다. 초기화 즉시 관리자 활동 로그에 기록됩니다."
      />

      <Panel className="p-6 sm:p-8">
        <PasswordResetForm userList={userList} />
      </Panel>
    </div>
  )
}
