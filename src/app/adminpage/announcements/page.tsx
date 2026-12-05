import { prisma } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { Megaphone } from 'lucide-react'
import { currentAdminIdentity } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import BroadcastComposer from './BroadcastComposer'
import BroadcastRecall from './BroadcastRecall'
import ScheduledBroadcasts from './ScheduledBroadcasts'
import { AdminPageHeader, Panel, PanelHeader, EmptyState, Badge } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

// 전체 공지 작성 + 발송 이력(감사 로그 기반). 개인 DM 은 유저 관리 허브(/adminpage/users/[id])에서 발송.
// 🔒 최종 관리자 전용 — 이 페이지의 기능(즉시/예약 공지·회수)이 전부 super 게이트라 페이지 자체를 막는다.
//    스태프는 개인 DM(회원 상세)과 발송 이력 열람(/adminpage/audit-logs)으로 갈음한다.
export default async function AnnouncementsPage() {
  const me = await currentAdminIdentity()
  if (!isSuperAdmin(me?.role)) redirect('/adminpage')

  const history = await prisma.auditLog.findMany({
    where: { action: { in: ['BROADCAST', 'SEND_DM'] } },
    orderBy: { created_at: 'desc' },
    take: 50,
  })

  return (
    <div className="max-w-3xl">
      <AdminPageHeader
        icon={<Megaphone className="h-5 w-5" />}
        title="공지 · 메시지"
        description="전체 회원 또는 특정 역할에게 공지를 발송합니다. 개인 메시지(DM)는 회원 상세 관리에서 보낼 수 있습니다."
      />

      <BroadcastComposer />

      <Panel className="mt-8 overflow-hidden">
        <ScheduledBroadcasts />
      </Panel>

      <Panel className="mt-8 overflow-hidden">
        <BroadcastRecall />
      </Panel>

      <Panel className="mt-8 overflow-hidden">
        <PanelHeader title="최근 발송 이력" description={`최근 ${history.length}건`} />
        <div className="max-h-[420px] divide-y divide-neutral-100 overflow-y-auto">
          {history.length === 0 ? (
            <EmptyState icon={<Megaphone className="h-8 w-8" />} title="발송 이력이 없습니다." />
          ) : (
            history.map((h) => (
              <div key={h.id} className="flex items-start justify-between gap-3 px-5 py-4">
                <div className="min-w-0">
                  <span className="mr-2 inline-block align-middle">
                    <Badge tone={h.action === 'BROADCAST' ? 'info' : 'primary'}>
                      {h.action === 'BROADCAST' ? '전체 공지' : '개인 DM'}
                    </Badge>
                  </span>
                  <span className="align-middle text-sm text-neutral-700 break-words">{h.details}</span>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-xs text-neutral-400">{new Date(h.created_at).toLocaleString('ko-KR')}</div>
                  <div className="text-[11px] font-medium text-neutral-500">{h.admin_name}</div>
                </div>
              </div>
            ))
          )}
        </div>
      </Panel>
    </div>
  )
}
