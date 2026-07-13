import { prisma } from '@/lib/prisma'
import { ScrollText } from 'lucide-react'
import { AdminPageHeader, Panel, PanelHeader, EmptyState, Badge, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function AuditLogsPage() {
  const logs = await prisma.auditLog.findMany({
    orderBy: { created_at: 'desc' },
    take: 100 // Show recent 100 logs
  })

  return (
    <div>
      <AdminPageHeader
        icon={<ScrollText className="h-5 w-5" />}
        title="관리자 활동 로그"
        description="최근 관리자의 주요 활동 기록 100건 (보안 감사 목적)."
      />

      <Panel className="overflow-hidden">
        <PanelHeader title="활동 기록" description={`${logs.length}건`} />
        {logs.length === 0 ? (
          <EmptyState icon={<ScrollText className="h-8 w-8" />} title="기록된 로그가 없습니다." />
        ) : (
          <TableShell>
            <Thead>
              <tr>
                <Th>시간</Th>
                <Th>관리자 계정</Th>
                <Th>작업 유형</Th>
                <Th>상세 내용</Th>
                <Th align="right">대상 ID</Th>
              </tr>
            </Thead>
            <Tbody>
              {logs.map(log => (
                <Tr key={log.id}>
                  <Td className="whitespace-nowrap text-xs text-neutral-400">
                    {new Date(log.created_at).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </Td>
                  <Td>
                    <Badge tone="purple">{log.admin_name}</Badge>
                  </Td>
                  <Td>
                    <span className="text-xs font-semibold tracking-wide text-neutral-700">
                      {log.action.replaceAll('_', ' ')}
                    </span>
                  </Td>
                  <Td className="max-w-sm truncate text-neutral-600" title={log.details || ''}>
                    {log.details || '-'}
                  </Td>
                  <Td align="right" className="font-mono text-xs text-neutral-400">
                    {log.target_id ? log.target_id.slice(0, 8) + '...' : '-'}
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </TableShell>
        )}
      </Panel>
    </div>
  )
}
