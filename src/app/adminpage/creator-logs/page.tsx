import { prisma } from '@/lib/prisma'
import { Activity } from 'lucide-react'
import { AdminPageHeader, Panel, PanelHeader, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

export const dynamic = 'force-dynamic'

export default async function AdminCreatorLogsPage() {
  const logs = await prisma.creatorLog.findMany({
    orderBy: { created_at: 'desc' },
    take: 200 // Show recent 200 logs
  })

  return (
    <div>
      <AdminPageHeader
        icon={<Activity className="h-5 w-5" />}
        title="유저 활동 로그"
        description="모든 유저(크리에이터)의 사이트 내 활동 내역 (최근 200건)."
      />

      <Panel className="overflow-hidden">
        <PanelHeader title="활동 기록" description={`${logs.length}건`} />
        {logs.length === 0 ? (
          <EmptyState icon={<Activity className="h-8 w-8" />} title="기록된 유저 로그가 없습니다." />
        ) : (
          <TableShell>
            <Thead>
              <tr>
                <Th>시간</Th>
                <Th>유저명 (크리에이터)</Th>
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
                    <a
                      href={`https://${log.creator_name}.craftopia.work`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 ring-1 ring-inset ring-blue-200 transition-colors hover:bg-blue-100 hover:underline"
                    >
                      {log.creator_name}
                    </a>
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
