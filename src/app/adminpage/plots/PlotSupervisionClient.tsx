'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, Gavel, ArrowLeftRight, XCircle, UserRound, RefreshCw } from 'lucide-react'
import { adminListPlotSupervision, adminCancelPlotAuction } from '@/app/actions/adminWorlds'
import { AdminPageHeader, Panel, PanelHeader, Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'

type Auction = { cacheId: string; plotId: string; world: string; alias: string | null; price: number; ownerId: string; ownerName: string }
type Transfer = { id: string; plotId: string; world: string; target: string; targetUuid: string | null; fromId: string; fromName: string; at: number }

export default function PlotSupervisionClient() {
  const { open: openUser } = useAdminUserModal()
  const [auctions, setAuctions] = useState<Auction[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const fetchRows = useCallback(() => {
    return adminListPlotSupervision().then((res) => {
      if (res.success) { setAuctions(res.auctions as Auction[]); setTransfers(res.transfers as Transfer[]) }
      else setMsg({ ok: false, text: res.error || '조회 실패' })
    }).finally(() => { setLoading(false) })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }
  useEffect(() => { fetchRows() }, [fetchRows])

  async function cancel(a: Auction) {
    if (!confirm(`플롯 ${a.plotId}(${a.ownerName})의 경매(${a.price.toLocaleString()}코인)를 강제 취소할까요?`)) return
    const reason = prompt('취소 사유(소유자 안내):') || undefined
    setBusy(a.cacheId); setMsg(null)
    try {
      const res = await adminCancelPlotAuction(a.cacheId, reason)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '취소됨' }); load() }
    } finally { setBusy(null) }
  }

  return (
    <div>
      <AdminPageHeader
        icon={<Gavel className="h-5 w-5" />}
        title="플롯 경매 · 양도 감독"
        description="진행 중인 플롯 경매를 감시하고 사기/시세조작 매물을 강제 취소하며, 양도 대기(분쟁 증빙)를 열람합니다."
        actions={<Button size="sm" variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-3.5 w-3.5" /> 새로고침</Button>}
      />

      {msg && <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {loading ? (
        <div className="flex justify-center py-16 text-neutral-300"><Loader2 className="h-7 w-7 animate-spin" /></div>
      ) : (
        <div className="space-y-6">
          <Panel className="overflow-hidden">
            <PanelHeader icon={<Gavel className="h-4 w-4" />} title="진행 중 경매" description={`${auctions.length}건 — 강제 취소는 판매자 대행으로 인게임 취소됩니다`} />
            {auctions.length === 0 ? (
              <EmptyState icon={<Gavel className="h-8 w-8" />} title="진행 중인 경매가 없습니다." />
            ) : (
              <TableShell>
                <Thead><tr><Th>플롯</Th><Th>월드</Th><Th>판매자</Th><Th align="right">가격</Th><Th align="right">조치</Th></tr></Thead>
                <Tbody>
                  {auctions.map((a) => (
                    <Tr key={a.cacheId}>
                      <Td className="text-sm font-bold text-neutral-800">{a.plotId}{a.alias ? <span className="ml-1 text-xs font-normal text-neutral-400">({a.alias})</span> : null}</Td>
                      <Td className="text-xs text-neutral-500">{a.world}</Td>
                      <Td><button onClick={() => openUser({ id: a.ownerId })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline"><UserRound className="h-3 w-3" />{a.ownerName}</button></Td>
                      <Td align="right" className="tabular-nums font-bold text-amber-600">{a.price.toLocaleString()}</Td>
                      <Td align="right">
                        <Button size="sm" variant="danger" onClick={() => cancel(a)} disabled={busy === a.cacheId}>
                          {busy === a.cacheId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />} 강제 취소
                        </Button>
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </TableShell>
            )}
          </Panel>

          <Panel className="overflow-hidden">
            <PanelHeader icon={<ArrowLeftRight className="h-4 w-4" />} title="양도 대기(PendingTransfer)" description="수락 대기 중인 플롯 양도 — 양도 분쟁 증빙(읽기 전용)" />
            {transfers.length === 0 ? (
              <EmptyState icon={<ArrowLeftRight className="h-8 w-8" />} title="대기 중인 양도가 없습니다." />
            ) : (
              <TableShell>
                <Thead><tr><Th>플롯</Th><Th>월드</Th><Th>양도인</Th><Th>수신 닉네임</Th><Th>신청일</Th></tr></Thead>
                <Tbody>
                  {transfers.map((t) => (
                    <Tr key={t.id}>
                      <Td className="text-sm font-semibold text-neutral-700">{t.plotId}</Td>
                      <Td className="text-xs text-neutral-500">{t.world}</Td>
                      <Td><button onClick={() => openUser({ id: t.fromId })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline"><UserRound className="h-3 w-3" />{t.fromName}</button></Td>
                      <Td>
                        <Badge tone="neutral">{t.target}</Badge>
                        <span className="mt-1 block font-mono text-[10px] text-neutral-400">{t.targetUuid || '레거시 이름-only'}</span>
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-neutral-400">{new Date(t.at).toLocaleString('ko-KR')}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </TableShell>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
