'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, CalendarClock, Plus, Trash2, RefreshCw } from 'lucide-react'
import { adminScheduleBroadcast, adminListScheduledBroadcasts, adminCancelScheduledBroadcast } from '@/app/actions/adminSupport'
import { PanelHeader, Button, Badge, EmptyState } from '@/components/admin/ui'

type Item = { id: string; title: string; audience: string; sendAt: number; sentAt: number | null; recipients: number | null; createdBy: string }

const AUD_LABEL: Record<string, string> = { all: '전체', user: '일반', creator: '크리에이터', official: '공식', manager: '중간관리자', admin: '관리자' }

export default function ScheduledBroadcasts() {
  const [items, setItems] = useState<Item[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [show, setShow] = useState(false)
  const [form, setForm] = useState({ title: '', body: '', audience: 'all', sendAt: '' })

  const fetchRows = useCallback(() => {
    return adminListScheduledBroadcasts().then((res) => {
      if (res.success) setItems(res.items as Item[])
      else setMsg({ ok: false, text: res.error || '조회 실패' })
    }).finally(() => { setLoading(false) })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }
  useEffect(() => { fetchRows() }, [fetchRows])

  async function schedule() {
    if (!form.title.trim() || !form.body.trim() || !form.sendAt) { setMsg({ ok: false, text: '제목·내용·시각을 입력하세요.' }); return }
    setBusy('create'); setMsg(null)
    try {
      const iso = new Date(form.sendAt).toISOString()
      const res = await adminScheduleBroadcast(form.title, form.body, form.audience, iso)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '예약됨' }); setForm({ title: '', body: '', audience: 'all', sendAt: '' }); setShow(false); load() }
    } finally { setBusy(null) }
  }

  async function cancel(it: Item) {
    if (!confirm(`'${it.title}' 예약을 취소할까요?`)) return
    setBusy(it.id); setMsg(null)
    try {
      const res = await adminCancelScheduledBroadcast(it.id)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '취소됨' }); load() }
    } finally { setBusy(null) }
  }

  return (
    <div>
      <PanelHeader
        icon={<CalendarClock className="h-4 w-4" />}
        title="예약 공지"
        description="미래 시점에 자동 발송(점검 예고 등). 발송은 정기 스윕 시점에 처리돼 예정 시각보다 다소 늦을 수 있습니다."
        action={
          <span className="inline-flex gap-1.5">
            <Button size="sm" variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>
            <Button size="sm" variant="primary" onClick={() => setShow((v) => !v)}><Plus className="h-3.5 w-3.5" /> 예약</Button>
          </span>
        }
      />

      {msg && <div className={`mx-5 mt-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {show && (
        <div className="space-y-3 border-b border-neutral-100 bg-neutral-50/60 p-5">
          <div className="flex flex-wrap gap-3">
            <div className="min-w-0 flex-1">
              <label className="mb-1 block text-xs font-bold text-neutral-500">제목</label>
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">대상</label>
              <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                {Object.entries(AUD_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">발송 예정</label>
              <input type="datetime-local" value={form.sendAt} onChange={(e) => setForm({ ...form, sendAt: e.target.value })} className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-bold text-neutral-500">내용</label>
            <textarea value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} rows={3} className="w-full resize-none rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          <div className="flex justify-end">
            <Button size="sm" variant="primary" onClick={schedule} disabled={busy === 'create'}>{busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '예약 등록'}</Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-8 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : items.length === 0 ? (
        <EmptyState icon={<CalendarClock className="h-7 w-7" />} title="예약된 공지가 없습니다." />
      ) : (
        <div className="divide-y divide-neutral-100">
          {items.map((it) => (
            <div key={it.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  {it.sentAt ? <Badge tone="success" dot>발송됨</Badge> : <Badge tone="warning">대기</Badge>}
                  <Badge tone="neutral">{AUD_LABEL[it.audience] || it.audience}</Badge>
                  <span className="truncate text-sm font-semibold text-neutral-800">{it.title}</span>
                </div>
                <p className="mt-0.5 text-xs text-neutral-400">
                  {it.sentAt ? `발송 ${new Date(it.sentAt).toLocaleString('ko-KR')} · ${it.recipients ?? 0}명` : `예정 ${new Date(it.sendAt).toLocaleString('ko-KR')}`} · {it.createdBy}
                </p>
              </div>
              {!it.sentAt && (
                <Button size="sm" variant="danger" onClick={() => cancel(it)} disabled={busy === it.id}>
                  {busy === it.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
