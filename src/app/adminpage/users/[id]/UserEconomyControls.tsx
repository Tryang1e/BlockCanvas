'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Coins, CalendarClock, Undo2 } from 'lucide-react'
import { clawbackCoinsFromUser, setSubscriptionForUser } from '@/app/actions/adminEconomy'
import { Panel, PanelHeader, Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

// 회원 상세 허브의 경제 통제 — 코인 원장(CoinAward) 조회 + 회수(clawback) + 구독 조정(해지/만료일).
// 조회는 서버 컴포넌트(page.tsx)가 넘겨주고, 변경은 서버 액션(adminEconomy)으로 처리한다.

export type LedgerRow = {
  id: string
  amount: number
  source: string
  direction: string
  reason: string | null
  delivered: boolean
  created_at: string
}

const SOURCE_LABEL: Record<string, string> = {
  admin_grant: '관리자 지급',
  admin_clawback: '관리자 회수',
  blueprint_download: '블프 다운로드',
  blueprint_download_bonus: '블프 다운로드 보너스',
  blueprint_reaction: '블프 반응',
  blueprint_reaction_bonus: '블프 반응 보너스',
  blueprint_sale: '블프 판매금',
  blueprint_purchase: '블프 구매',
  forum_reaction: '전시관 반응',
  forum_reaction_bonus: '전시관 반응 보너스',
  forum_weekly: '전시관 주간상',
  block_place: '블록 설치',
  playtime: '접속 보상',
  signup_bonus: '가입 보너스',
  shop_subscription: '구독 구매',
  shop_nickname: '닉네임 변경권',
  shop_item: '상점 구매',
  plot_claim: '플롯 구매',
  auction_buy: '경매 낙찰',
  coin_transfer: '유저 송금',
}

function directionBadge(dir: string) {
  if (dir === 'out') return <Badge tone="danger">유출</Badge>
  if (dir === 'transfer') return <Badge tone="neutral">이체</Badge>
  return <Badge tone="success">유입</Badge>
}

export default function UserEconomyControls({
  userId,
  canSuper,
  mcLinked,
  subscriptionUntil,
  roleGrantedBySub,
  ledger,
}: {
  userId: string
  canSuper: boolean
  mcLinked: boolean
  subscriptionUntil: string | null
  roleGrantedBySub: boolean
  ledger: LedgerRow[]
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<null | 'clawback' | 'sub'>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // 회수 폼
  const [showClawback, setShowClawback] = useState(false)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')

  // 구독 폼
  const [expiry, setExpiry] = useState('')

  const subActive = !!subscriptionUntil && new Date(subscriptionUntil).getTime() > Date.now()

  async function doClawback() {
    const amt = Math.floor(Number(amount))
    if (!Number.isFinite(amt) || amt <= 0) { setMsg({ ok: false, text: '회수 금액을 입력하세요.' }); return }
    if (!reason.trim()) { setMsg({ ok: false, text: '회수 사유를 입력하세요.' }); return }
    if (!confirm(`정말로 ${amt.toLocaleString()} 코인을 회수하시겠습니까? 인게임 잔액에서 즉시 차감됩니다.`)) return
    setBusy('clawback'); setMsg(null)
    try {
      const res = await clawbackCoinsFromUser(userId, amt, reason.trim())
      if (res?.error) setMsg({ ok: false, text: res.error })
      else {
        setMsg({ ok: true, text: res.message || '회수 완료' })
        setAmount(''); setReason(''); setShowClawback(false)
        router.refresh()
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : '회수 실패' })
    } finally { setBusy(null) }
  }

  async function doSubscription(mode: 'revoke' | 'expiry') {
    if (mode === 'revoke' && !confirm('구독을 즉시 해지하시겠습니까? 구독 혜택으로 승격된 계정은 user로 강등됩니다.')) return
    if (mode === 'expiry' && !expiry) { setMsg({ ok: false, text: '만료일을 선택하세요.' }); return }
    setBusy('sub'); setMsg(null)
    try {
      const iso = mode === 'expiry' ? new Date(expiry).toISOString() : null
      const res = await setSubscriptionForUser(userId, mode, iso, null)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else {
        setMsg({ ok: true, text: res.message || '완료' })
        setExpiry('')
        router.refresh()
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : '구독 처리 실패' })
    } finally { setBusy(null) }
  }

  return (
    <div className="mt-6 space-y-6">
      {msg && (
        <div className={`rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
          {msg.text}
        </div>
      )}

      {/* 구독 조정 */}
      <Panel>
        <PanelHeader
          title="구독 관리"
          icon={<CalendarClock className="h-4 w-4" />}
          description={subActive ? `구독 중 · 만료 ${new Date(subscriptionUntil!).toLocaleString('ko-KR')}${roleGrantedBySub ? ' · 구독 승격(creator)' : ''}` : '미구독'}
        />
        {canSuper ? (
          <div className="flex flex-wrap items-end gap-3 p-5">
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">만료일 설정</label>
              <input
                type="datetime-local"
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <Button size="sm" variant="secondary" onClick={() => doSubscription('expiry')} disabled={busy === 'sub' || !expiry}>
              {busy === 'sub' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '만료일 적용'}
            </Button>
            <Button size="sm" variant="danger" onClick={() => doSubscription('revoke')} disabled={busy === 'sub' || !subActive}>
              구독 즉시 해지
            </Button>
          </div>
        ) : (
          <div className="p-5 text-xs text-neutral-400">구독 조정은 최종 관리자만 가능합니다.</div>
        )}
      </Panel>

      {/* 코인 원장 */}
      <Panel className="overflow-hidden">
        <PanelHeader
          title="코인 원장"
          icon={<Coins className="h-4 w-4" />}
          description={`최근 ${ledger.length}건 (유입/유출/이체)`}
          action={
            canSuper && mcLinked ? (
              <Button size="sm" variant="secondary" onClick={() => setShowClawback((v) => !v)}>
                <Undo2 className="h-3.5 w-3.5" /> 코인 회수
              </Button>
            ) : undefined
          }
        />

        {showClawback && canSuper && mcLinked && (
          <div className="flex flex-wrap items-end gap-3 border-b border-neutral-100 bg-rose-50/40 p-5">
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">회수 금액</label>
              <input
                type="number"
                min={1}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="예: 5000"
                className="w-32 rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-rose-400"
              />
            </div>
            <div className="min-w-0 flex-1">
              <label className="mb-1 block text-xs font-bold text-neutral-500">사유 (필수·감사 기록)</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="예: 파밍 어뷰징 부당취득 몰수"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-rose-400"
              />
            </div>
            <Button size="sm" variant="danger" onClick={doClawback} disabled={busy === 'clawback'}>
              {busy === 'clawback' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '회수 실행'}
            </Button>
          </div>
        )}

        {ledger.length === 0 ? (
          <EmptyState icon={<Coins className="h-8 w-8" />} title="코인 내역이 없습니다." />
        ) : (
          <TableShell>
            <Thead>
              <tr>
                <Th>시간</Th>
                <Th>구분</Th>
                <Th>소스</Th>
                <Th align="right">금액</Th>
                <Th>사유</Th>
              </tr>
            </Thead>
            <Tbody>
              {ledger.map((r) => (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap text-xs text-neutral-400">
                    {new Date(r.created_at).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </Td>
                  <Td>{directionBadge(r.direction)}</Td>
                  <Td className="text-xs text-neutral-600">
                    {SOURCE_LABEL[r.source] || r.source}
                    {!r.delivered && <span className="ml-1 text-[10px] text-amber-600">(미지급)</span>}
                  </Td>
                  <Td align="right" className={`tabular-nums font-bold ${r.direction === 'out' ? 'text-rose-600' : r.direction === 'transfer' ? 'text-neutral-600' : 'text-emerald-600'}`}>
                    {r.direction === 'out' ? '-' : r.direction === 'in' ? '+' : ''}{r.amount.toLocaleString()}
                  </Td>
                  <Td className="max-w-[220px] truncate text-xs text-neutral-500" title={r.reason || ''}>{r.reason || '-'}</Td>
                </Tr>
              ))}
            </Tbody>
          </TableShell>
        )}
      </Panel>
    </div>
  )
}
