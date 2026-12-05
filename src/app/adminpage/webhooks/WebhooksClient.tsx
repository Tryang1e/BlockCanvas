'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, Webhook, Send, Save } from 'lucide-react'
import { adminGetWebhookConfig, adminSaveWebhook, adminTestWebhook } from '@/app/actions/adminWebhooks'
import { AdminPageHeader, Panel, PanelHeader, Button, Badge, EmptyState } from '@/components/admin/ui'

type Kind = 'gallery' | 'ops' | 'general'
type Status = Record<Kind, { db: boolean; env: boolean; dbValue: string }>

const META: { key: Kind; label: string; desc: string }[] = [
  { key: 'gallery', label: '갤러리 공유', desc: '블루프린트 갤러리 게시 자동 알림' },
  { key: 'ops', label: '운영 경보', desc: '스윕 실패·백업 실패·결제 미정산 등 운영 경보' },
  { key: 'general', label: '일반(쿼터 등)', desc: '클라우드 용량 경고·기본 웹훅' },
]

export default function WebhooksClient() {
  const [status, setStatus] = useState<Status | null>(null)
  const [values, setValues] = useState<Record<Kind, string>>({ gallery: '', ops: '', general: '' })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const fetchRows = useCallback(() => {
    return adminGetWebhookConfig().then((res) => {
      if (res.success && res.status) {
        setStatus(res.status as Status)
        setValues({ gallery: res.status.gallery.dbValue, ops: res.status.ops.dbValue, general: res.status.general.dbValue })
      } else setMsg({ ok: false, text: res.error || '조회 실패' })
    }).finally(() => { setLoading(false) })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }
  useEffect(() => { fetchRows() }, [fetchRows])

  async function save(kind: Kind) {
    setBusy(kind + '-save'); setMsg(null)
    try {
      const res = await adminSaveWebhook(kind, values[kind])
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '저장됨' }); load() }
    } finally { setBusy(null) }
  }

  async function test(kind: Kind) {
    setBusy(kind + '-test'); setMsg(null)
    try {
      const res = await adminTestWebhook(kind)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else setMsg({ ok: true, text: res.message || '발송됨' })
    } finally { setBusy(null) }
  }

  return (
    <div>
      <AdminPageHeader
        icon={<Webhook className="h-5 w-5" />}
        title="Discord 웹훅 설정"
        description="갤러리·운영경보·일반 웹훅 URL 을 재배포 없이 교체하고 테스트합니다. 비워두면 환경변수(env) 값으로 폴백합니다."
      />

      {msg && <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {loading ? (
        <div className="flex justify-center py-16 text-neutral-300"><Loader2 className="h-7 w-7 animate-spin" /></div>
      ) : !status ? (
        <EmptyState title="설정을 불러오지 못했습니다." />
      ) : (
        <div className="space-y-6">
          {META.map((m) => {
            const st = status[m.key]
            const active = st.db || st.env
            return (
              <Panel key={m.key}>
                <PanelHeader
                  title={m.label}
                  description={m.desc}
                  action={
                    active ? (
                      <Badge tone="success" dot>{st.db ? 'DB 설정됨' : 'env 폴백'}</Badge>
                    ) : (
                      <Badge tone="neutral">미설정</Badge>
                    )
                  }
                />
                <div className="flex flex-wrap items-end gap-3 p-5">
                  <div className="min-w-0 flex-1">
                    <label className="mb-1 block text-xs font-bold text-neutral-500">웹훅 URL (비우면 env 폴백)</label>
                    <input
                      type="text"
                      value={values[m.key]}
                      onChange={(e) => setValues({ ...values, [m.key]: e.target.value })}
                      placeholder={st.env ? 'env 값 사용 중 — 여기 입력하면 덮어씀' : 'https://discord.com/api/webhooks/...'}
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-[11px] text-neutral-400">
                      {st.env ? '환경변수(env) 폴백이 있습니다. ' : '환경변수 폴백 없음. '}
                      빈 값으로 저장하면 이 채널로 통지하지 않습니다.
                    </p>
                  </div>
                  <Button size="sm" variant="primary" onClick={() => save(m.key)} disabled={busy === m.key + '-save'}>
                    {busy === m.key + '-save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} 저장
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => test(m.key)} disabled={busy === m.key + '-test' || !active}>
                    {busy === m.key + '-test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} 테스트 발송
                  </Button>
                </div>
              </Panel>
            )
          })}
        </div>
      )}
    </div>
  )
}
