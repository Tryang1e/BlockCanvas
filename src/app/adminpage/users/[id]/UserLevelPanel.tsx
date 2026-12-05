'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Layers } from 'lucide-react'
import { setUserLevelForUser } from '@/app/actions/adminEconomy'
import { Panel, PanelHeader, Button, Badge } from '@/components/admin/ui'
import { levelQuotaBytes } from '@/lib/worldQuota'
import { gbLabel } from '@/lib/userLevel'
import { isOfficialOrAbove } from '@/lib/roles'

// 회원 상세의 클라우드 레벨 — 레벨·자격 합계는 누구나 보고, 변경은 최종 관리자만(환불·CS 용, 코인 차감 없음).

export default function UserLevelPanel({
  userId,
  canSuper,
  role,
  level,
  playtimeMinutesTotal,
  blockNetTotal,
}: {
  userId: string
  canSuper: boolean
  role: string
  level: number
  playtimeMinutesTotal: number
  blockNetTotal: number
}) {
  const router = useRouter()
  const [target, setTarget] = useState(level)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const hours = Math.floor(playtimeMinutesTotal / 60)
  const minutes = playtimeMinutesTotal % 60

  async function doChange() {
    if (target === level) { setMsg({ ok: false, text: `이미 Lv.${level} 입니다.` }); return }
    const question =
      target < level
        ? '레벨을 낮추면 용량이 줄어 월드가 자동으로 비활성화될 수 있어요. 계속할까요?'
        : `코인 없이 Lv.${target} 을(를) 부여합니다. 계속할까요?`
    if (!confirm(question)) return
    setBusy(true); setMsg(null)
    try {
      const res = await setUserLevelForUser(userId, target, level, reason.trim() || null)
      if ('error' in res) setMsg({ ok: false, text: res.error || '레벨 변경 실패' })
      else {
        setMsg({ ok: true, text: 'message' in res && res.message ? res.message : '완료' })
        setReason('')
        router.refresh()
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : '레벨 변경 실패' })
    } finally { setBusy(false) }
  }

  return (
    <div className="mt-6">
      <Panel>
        <PanelHeader title="클라우드 레벨" icon={<Layers className="h-4 w-4" />} action={<Badge tone="neutral">Lv.{level}</Badge>} />
        <div className="space-y-1 p-5 text-sm text-neutral-700">
          <div>클라우드 레벨 Lv.{level} · 레벨 용량 {gbLabel(levelQuotaBytes(level))}</div>
          <div>레벨 기준 접속시간 {hours.toLocaleString('ko-KR')}시간 {minutes}분 (메인 서버·잠수 제외, 저장된 합계)</div>
          <div>블록 순설치 {blockNetTotal.toLocaleString('ko-KR')}개</div>
          {isOfficialOrAbove(role) && <div className="text-xs text-neutral-400">이 역할은 레벨과 무관하게 더 큰 용량을 씁니다</div>}
        </div>
        {canSuper && (
          <div className="flex flex-wrap items-end gap-3 border-t border-neutral-100 p-5">
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">변경할 레벨</label>
              <select
                value={target}
                onChange={(e) => setTarget(Number(e.target.value))}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>Lv.{n}</option>)}
              </select>
            </div>
            <div className="min-w-0 flex-1">
              <label className="mb-1 block text-xs font-bold text-neutral-500">사유 (감사 기록)</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="예: 결제 취소로 인한 환불"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <Button size="sm" variant="danger" onClick={doChange} disabled={busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '레벨 변경'}
            </Button>
          </div>
        )}
        {msg && (
          <div className={`mx-5 mb-5 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
            {msg.text}
          </div>
        )}
      </Panel>
    </div>
  )
}
