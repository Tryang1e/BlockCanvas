import { prisma } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { KeyRound } from 'lucide-react'
import { currentAdminIdentity } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import PasswordResetForm from './PasswordResetForm'
import { AdminPageHeader, Panel } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

// 🔒 최종 관리자 전용 — 관리자가 대상의 비밀번호를 정하는 것은 사실상 계정 인수라 스태프에게 열지 않는다
//    (서버 액션 resetUserPasswordByAdminAction 의 isSuperAdmin 게이트와 짝).
//    스태프는 유저에게 셀프 비밀번호 재설정(이메일) 안내로 대응한다.
export default async function PasswordResetPage() {
  const viewer = await currentAdminIdentity()
  if (!isSuperAdmin(viewer?.role)) redirect('/adminpage')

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

  // 안전하게 타입 가공 처리 (Null 방어)
  const userList = profiles.map(p => ({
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
