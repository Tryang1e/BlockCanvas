'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, ReceiptText, RotateCcw, XCircle, Search, UserRound, AlertTriangle } from 'lucide-react'
import {
  adminListChargeIntents,
  adminResolveChargeIntent,
  adminListBlueprintPurchases,
  adminRefundBlueprintPurchase,
} from '@/app/actions/adminSettlement'
import { AdminPageHeader, Panel, PanelHeader, Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'

type Intent = {
  id: string; status: string; amount: number; purpose: string
  minecraftUuid: string; userName: string | null; createdAt: number; ageMinutes: number
}
type Purchase = {
  id: string; price: number; fee: number; sellerAmount: number; gross: number; createdAt: number
  buyerName: string; buyerMc: boolean; postId: string; postTitle: string; postStatus: string
  sellerName: string; sellerMc: boolean
}

function fmtAge(min: number) {
  if (min < 60) return `${min}분`
  if (min < 60 * 24) return `${Math.floor(min / 60)}시간`
  return `${Math.floor(min / 1440)}일`
}

export default function SettlementsClient() {
  const { open: openUser } = useAdminUserModal()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // 림보 큐
  const [intents, setIntents] = useState<Intent[]>([])
  const [intentsLoading, setIntentsLoading] = useState(true)

  // 판매 원장
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [purchasesLoading, setPurchasesLoading] = useState(true)
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(1)
  const [total, setTotal] = useState(0)

  const fetchIntents = useCallback(() => {
    return adminListChargeIntents().then((res) => {
      if (res.success) setIntents(res.intents as Intent[])
      else setMsg({ ok: false, text: res.error || '림보 목록 조회 실패' })
    }).finally(() => { setIntentsLoading(false) })
  }, [])
  const loadIntents = () => { setIntentsLoading(true); return fetchIntents() }

  const fetchPurchases = useCallback((p: number) => {
    return adminListBlueprintPurchases({ q, page: p }).then((res) => {
      if (res.success) { setPurchases(res.purchases as Purchase[]); setPage(res.page); setPageCount(res.pageCount); setTotal(res.total) }
      else setMsg({ ok: false, text: res.error || '판매 원장 조회 실패' })
    }).finally(() => { setPurchasesLoading(false) })
  }, [q])
  const loadPurchases = (p: number) => { setPurchasesLoading(true); return fetchPurchases(p) }

  useEffect(() => { fetchIntents(); fetchPurchases(1) }, [fetchIntents, fetchPurchases])

  async function resolveIntent(it: Intent, action: 'refund' | 'dismiss') {
    if (action === 'refund') {
      const warn = it.status === 'charging'
        ? '⚠ 이 건은 차감 여부가 "불명"(charging)입니다. CMI 로그/잔액으로 실제 차감을 확인했을 때만 환불하세요(무상지급 위험).\n\n'
        : ''
      if (!confirm(`${warn}${it.amount.toLocaleString()} 코인을 환불 처리할까요?`)) return
    } else {
      if (!confirm('환불 없이 종료할까요? (차감이 실제로 없었음을 확인한 경우만)')) return
    }
    setBusy(it.id); setMsg(null)
    try {
      const res = await adminResolveChargeIntent(it.id, action)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '완료' }); loadIntents() }
    } finally { setBusy(null) }
  }

  async function refundPurchase(p: Purchase, clawSeller: boolean) {
    const label = clawSeller
      ? `구매자 ${p.buyerName}에게 ${p.gross.toLocaleString()} 코인 환불 + 판매자 ${p.sellerName}에게서 ${p.sellerAmount.toLocaleString()} 코인 회수`
      : `구매자 ${p.buyerName}에게 ${p.gross.toLocaleString()} 코인 환불 (판매금 회수 없음 — 사이트 흡수)`
    if (!confirm(`'${p.postTitle}' 구매를 환불합니다.\n\n${label}\n\n구매 기록이 삭제되어 다운로드 접근권도 회수됩니다. 계속할까요?`)) return
    const reason = prompt('환불 사유(양측에 안내):') || undefined
    setBusy(p.id); setMsg(null)
    try {
      const res = await adminRefundBlueprintPurchase(p.id, clawSeller, reason)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '환불 완료' }); loadPurchases(page) }
    } finally { setBusy(null) }
  }

  return (
    <div>
      <AdminPageHeader
        icon={<ReceiptText className="h-5 w-5" />}
        title="결제 정산"
        description="멈춘 상점 결제(림보)를 수동 정산하고, 유료 블루프린트 판매를 조회·환불합니다."
      />

      {msg && (
        <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>
      )}

      {/* 림보 큐 */}
      <Panel className="mb-6 overflow-hidden">
        <PanelHeader
          icon={<AlertTriangle className="h-4 w-4" />}
          title="상점 결제 림보"
          description="차감과 부여 사이에서 멈춘 결제. charged=차감 확인(환불 안전) · charging=차감 불명(수동 확인 후 처리)"
          action={<Button size="sm" variant="secondary" onClick={loadIntents} disabled={intentsLoading}>새로고침</Button>}
        />
        {intentsLoading ? (
          <div className="flex justify-center py-10 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : intents.length === 0 ? (
          <EmptyState icon={<ReceiptText className="h-8 w-8" />} title="미해결 결제가 없습니다." description="모든 상점 결제가 정상 정산되었습니다." />
        ) : (
          <TableShell>
            <Thead>
              <tr>
                <Th>상태</Th><Th>대상</Th><Th>용도</Th><Th align="right">금액</Th><Th>경과</Th><Th align="right">처리</Th>
              </tr>
            </Thead>
            <Tbody>
              {intents.map((it) => (
                <Tr key={it.id}>
                  <Td>{it.status === 'charged' ? <Badge tone="warning">charged</Badge> : <Badge tone="danger">charging</Badge>}</Td>
                  <Td>
                    {it.userName ? (
                      <button onClick={() => openUser({ name: it.userName! })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline">
                        <UserRound className="h-3 w-3" />{it.userName}
                      </button>
                    ) : (
                      <span className="font-mono text-[10px] text-neutral-400" title={it.minecraftUuid}>{it.minecraftUuid.slice(0, 8)}…</span>
                    )}
                  </Td>
                  <Td className="text-xs text-neutral-600">{it.purpose}</Td>
                  <Td align="right" className="tabular-nums font-bold text-neutral-800">{it.amount.toLocaleString()}</Td>
                  <Td className="text-xs text-neutral-400">{fmtAge(it.ageMinutes)}</Td>
                  <Td align="right">
                    <span className="inline-flex gap-1.5">
                      <Button size="sm" variant="primary" onClick={() => resolveIntent(it, 'refund')} disabled={busy === it.id}>
                        {busy === it.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} 환불
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => resolveIntent(it, 'dismiss')} disabled={busy === it.id}>
                        <XCircle className="h-3.5 w-3.5" /> 종료
                      </Button>
                    </span>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </TableShell>
        )}
      </Panel>

      {/* 블루프린트 판매 원장 */}
      <Panel className="overflow-hidden">
        <PanelHeader
          title="블루프린트 판매 원장"
          description={`유료 판매 내역 · 총 ${total.toLocaleString()}건. 환불 시 구매 기록이 삭제되어 접근권이 회수됩니다.`}
          action={
            <form onSubmit={(e) => { e.preventDefault(); loadPurchases(1) }} className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                <input value={q} onChange={(e) => { setIntentsLoading(true); setPurchasesLoading(true); setQ(e.target.value) }} placeholder="제목·구매자·판매자" className="w-44 rounded-lg border border-neutral-300 py-1.5 pl-8 pr-3 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <Button size="sm" variant="secondary" type="submit">검색</Button>
            </form>
          }
        />
        {purchasesLoading ? (
          <div className="flex justify-center py-10 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : purchases.length === 0 ? (
          <EmptyState icon={<ReceiptText className="h-8 w-8" />} title="판매 내역이 없습니다." />
        ) : (
          <TableShell>
            <Thead>
              <tr>
                <Th>시간</Th><Th>게시물</Th><Th>구매자</Th><Th>판매자</Th>
                <Th align="right">가격</Th><Th align="right">소각</Th><Th align="right">판매자 수령</Th><Th align="right">환불</Th>
              </tr>
            </Thead>
            <Tbody>
              {purchases.map((p) => (
                <Tr key={p.id}>
                  <Td className="whitespace-nowrap text-xs text-neutral-400">{new Date(p.createdAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</Td>
                  <Td className="max-w-[180px] truncate text-xs font-semibold text-neutral-700" title={p.postTitle}>{p.postTitle}</Td>
                  <Td>
                    <button onClick={() => openUser({ name: p.buyerName })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline">
                      <UserRound className="h-3 w-3" />{p.buyerName}
                    </button>
                  </Td>
                  <Td>
                    <button onClick={() => openUser({ name: p.sellerName })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline">
                      <UserRound className="h-3 w-3" />{p.sellerName}
                    </button>
                  </Td>
                  <Td align="right" className="tabular-nums text-xs">{p.price.toLocaleString()}</Td>
                  <Td align="right" className="tabular-nums text-xs text-rose-500">{p.fee.toLocaleString()}</Td>
                  <Td align="right" className="tabular-nums text-xs text-emerald-600">{p.sellerAmount.toLocaleString()}</Td>
                  <Td align="right">
                    <span className="inline-flex gap-1.5">
                      <Button size="sm" variant="danger" onClick={() => refundPurchase(p, true)} disabled={busy === p.id} title="구매자 환불 + 판매금 회수">
                        {busy === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '환불+회수'}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => refundPurchase(p, false)} disabled={busy === p.id} title="구매자만 환불(판매금 회수 없음)">
                        구매자만
                      </Button>
                    </span>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </TableShell>
        )}
        {pageCount > 1 && (
          <div className="flex items-center justify-center gap-2 border-t border-neutral-100 p-3">
            <Button size="sm" variant="secondary" onClick={() => loadPurchases(page - 1)} disabled={page <= 1 || purchasesLoading}>이전</Button>
            <span className="text-xs text-neutral-500">{page} / {pageCount}</span>
            <Button size="sm" variant="secondary" onClick={() => loadPurchases(page + 1)} disabled={page >= pageCount || purchasesLoading}>다음</Button>
          </div>
        )}
      </Panel>
    </div>
  )
}
