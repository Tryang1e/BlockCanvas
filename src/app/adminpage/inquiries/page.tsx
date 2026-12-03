import { prisma } from '@/lib/prisma'
import { sessionProfile } from '@/lib/server-auth'
import { redirect } from 'next/navigation'
import { Inbox } from 'lucide-react'
import { isAdminPanelAccess } from '@/lib/roles'
import AdminInquiriesClient from './AdminInquiriesClient'
import { AdminPageHeader } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function AdminInquiriesPage() {
  const profile = await sessionProfile()
  if (!profile) {
    redirect('/login')
  }

  // 스태프(admin·manager) 접근 허용 — 문의 응대를 매니저에게 위임(SLA·부하 분산). 슈퍼계정은 무조건 통과.
  const canView = profile.creator_name === 'admin' || isAdminPanelAccess(profile.role)

  if (!canView) {
    redirect('/login')
  }

  // Fetch inquiries sent to admin creators starting with specific prefixes
  const inquiries = await prisma.contactMessage.findMany({
    where: {
      creator: {
        role: 'admin'
      },
      OR: [
        { message: { startsWith: '[고객센터]' } },
        { message: { startsWith: '[의견 보내기]' } }
      ]
    },
    orderBy: {
      created_at: 'desc'
    }
  })

  // Format date and map to simple types for client consumption
  const initialInquiries = inquiries.map(inquiry => {
    // Determine type: message text starting with [의견 보내기] is feedback, else support
    const isFeedback = inquiry.message.startsWith('[의견 보내기]')
    const typeLabel = isFeedback ? '서비스 의견' : '1:1 문의'
    const typeCode: 'support' | 'feedback' = isFeedback ? 'feedback' : 'support'
    const displayMessage = isFeedback 
      ? inquiry.message.replace('[의견 보내기]', '').trim() 
      : inquiry.message.replace('[고객센터]', '').trim()

    return {
      id: inquiry.id,
      name: inquiry.name,
      email: inquiry.email,
      message: displayMessage,
      is_read: inquiry.is_read,
      reply: inquiry.reply,
      replied_at: inquiry.replied_at ? inquiry.replied_at.toISOString() : null,
      created_at: inquiry.created_at.toISOString(),
      typeLabel,
      typeCode,
      adminStatus: inquiry.admin_status,
      assignedTo: inquiry.assigned_to,
    }
  })

  return (
    <div>
      <AdminPageHeader
        icon={<Inbox className="h-5 w-5" />}
        title="고객 문의"
        description="사용자가 보낸 1:1 고객문의와 서비스 개선 의견을 한곳에서 모니터링·관리합니다."
      />

      <AdminInquiriesClient initialInquiries={initialInquiries} />
    </div>
  )
}
