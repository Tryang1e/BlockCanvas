'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, Undo2, RefreshCw } from 'lucide-react'
import { adminListRecentBroadcasts, adminRecallBroadcast } from '@/app/actions/adminSupport'
import { PanelHeader, Button, Badge, EmptyState } from '@/components/admin/ui'

type Broadcast = { title: string; sender: string; count: number; readCount: number; sentAt: number }

export default function BroadcastRecall() {
  const [rows, setRows] = useState<Broadcast[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const fetchRows = useCallback(() => {
    return adminListRecentBroadcasts().then((res) => {
      if (res.success) setRows(res.broadcasts as Broadcast[])
      else setMsg({ ok: false, text: res.error || '조회 실패' })
    }).finally(() => { setLoading(false) })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }

  useEffect(() => { fetchRows() }, [fetchRows])

  async function recall(b: Broadcast) {
    if (!confirm(`'${b.title}' 공지를 전 수신자(${b.count}명)에게서 회수(삭제)할까요? 되돌릴 수 없습니다.`)) return
    setBusy(b.title + b.sender); setMsg(null)
    try {
      const res = await adminRecallBroadcast(b.title, b.sender)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '회수 완료' }); load() }
    } finally { setBusy(null) }
  }

  return (
    <div>
      <PanelHeader
        title="최근 공지 회수"
        description="최근 14일 발송 공지 — 오발송·개인정보 노출·잘못된 링크를 전 수신자에게서 삭제(회수)"
        action={<Button size="sm" variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-3.5 w-3.5" /> 새로고침</Button>}
      />
      {msg && <div className={`mx-5 mt-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}
      {loading ? (
        <div className="flex justify-center py-10 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : rows.length === 0 ? (
        <EmptyState icon={<Undo2 className="h-7 w-7" />} title="최근 14일 내 발송 공지가 없습니다." />
      ) : (
        <div className="divide-y divide-neutral-100">
          {rows.map((b) => (
            <div key={b.title + b.sender} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-semibold text-neutral-800">{b.title}</span>
                  <Badge tone="neutral">{b.readCount}/{b.count} 읽음</Badge>
                </div>
                <p className="text-xs text-neutral-400">발신 {b.sender} · {new Date(b.sentAt).toLocaleString('ko-KR')}</p>
              </div>
              <Button size="sm" variant="danger" onClick={() => recall(b)} disabled={busy === b.title + b.sender}>
                {busy === b.title + b.sender ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />} 회수
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
