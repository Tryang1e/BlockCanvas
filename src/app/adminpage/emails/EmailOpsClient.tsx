'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, Mail, MailWarning, Send, KeyRound, RefreshCw } from 'lucide-react'
import { adminListEmailOps, adminResendVerification } from '@/app/actions/adminSupport'
import { AdminPageHeader, StatCard, StatGrid, Panel, PanelHeader, Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

type Log = { id: string; to: string; subject: string; kind: string; status: string; error: string | null; createdAt: number }
type Verif = { email: string; nickname: string | null; isLink: boolean; createdAt: number; expired: boolean }
type Reset = { email: string; createdAt: number; expired: boolean }

const KIND_LABEL: Record<string, string> = {
  verification: '가입 인증', password_reset: '비번 재설정', inquiry_reply: '문의 답변', find_handle: '아이디 안내', other: '기타',
}

export default function EmailOpsClient() {
  const [logs, setLogs] = useState<Log[]>([])
  const [verifications, setVerifications] = useState<Verif[]>([])
  const [resets, setResets] = useState<Reset[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const fetchRows = useCallback(() => {
    return adminListEmailOps().then((res) => {
      if (res.success) { setLogs(res.logs as Log[]); setVerifications(res.verifications as Verif[]); setResets(res.resets as Reset[]) }
      else setMsg({ ok: false, text: res.error || '조회 실패' })
    }).finally(() => { setLoading(false) })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }

  useEffect(() => { fetchRows() }, [fetchRows])

  async function resend(email: string) {
    setBusy(email); setMsg(null)
    try {
      const res = await adminResendVerification(email)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '재발송 완료' }); load() }
    } finally { setBusy(null) }
  }

  const failCount = logs.filter((l) => l.status === 'failed').length

  return (
    <div>
      <AdminPageHeader
        icon={<Mail className="h-5 w-5" />}
        title="이메일 발송 운영"
        description="트랜잭션 메일(인증·비번재설정·문의답변)의 발송 성공/실패 로그와 미인증 가입·재설정 대기열을 관리합니다."
        actions={<Button size="sm" variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-3.5 w-3.5" /> 새로고침</Button>}
      />

      {msg && <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      <StatGrid cols={3} className="mb-6">
        <StatCard tone="primary" icon={<Send className="h-5 w-5" />} label="최근 발송(100건 표시)" value={logs.length.toLocaleString()} hint={failCount > 0 ? `⚠ 실패 ${failCount}건` : '전부 성공'} />
        <StatCard tone="warning" icon={<MailWarning className="h-5 w-5" />} label="미인증 가입 대기" value={verifications.length.toLocaleString()} hint="24시간 내 미완료 가입" />
        <StatCard tone="neutral" icon={<KeyRound className="h-5 w-5" />} label="비번 재설정 대기" value={resets.length.toLocaleString()} hint="1시간 유효 토큰" />
      </StatGrid>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel className="overflow-hidden">
          <PanelHeader title="미인증 가입 대기열" description="인증메일을 못 받았거나 놓친 가입자 — 재발송으로 구제" />
          {loading ? <div className="flex justify-center py-10 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div> : verifications.length === 0 ? (
            <EmptyState icon={<MailWarning className="h-7 w-7" />} title="대기 중인 가입이 없습니다." />
          ) : (
            <div className="max-h-96 divide-y divide-neutral-100 overflow-y-auto">
              {verifications.map((v) => (
                <div key={v.email} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-neutral-800">{v.email}</span>
                      {v.isLink && <Badge tone="info">계정연동</Badge>}
                      {v.expired && <Badge tone="danger">만료</Badge>}
                    </div>
                    <p className="text-xs text-neutral-400">{v.nickname || '-'} · {new Date(v.createdAt).toLocaleString('ko-KR')}</p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => resend(v.email)} disabled={busy === v.email}>
                    {busy === v.email ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} 재발송
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel className="overflow-hidden">
          <PanelHeader title="발송 로그" description="최근 트랜잭션 메일 발송 결과 100건" />
          {loading ? <div className="flex justify-center py-10 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div> : logs.length === 0 ? (
            <EmptyState icon={<Mail className="h-7 w-7" />} title="발송 로그가 없습니다." description="메일 발송이 아직 없거나 로깅이 시작되지 않았습니다." />
          ) : (
            <TableShell>
              <Thead><tr><Th>시간</Th><Th>수신</Th><Th>종류</Th><Th>결과</Th></tr></Thead>
              <Tbody>
                {logs.map((l) => (
                  <Tr key={l.id}>
                    <Td className="whitespace-nowrap text-xs text-neutral-400">{new Date(l.createdAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</Td>
                    <Td className="max-w-[140px] truncate text-xs text-neutral-600" title={l.to}>{l.to}</Td>
                    <Td className="text-xs text-neutral-500">{KIND_LABEL[l.kind] || l.kind}</Td>
                    <Td>{l.status === 'sent' ? <Badge tone="success" dot>성공</Badge> : <Badge tone="danger" className="max-w-[160px]"><span className="truncate" title={l.error || ''}>실패</span></Badge>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </TableShell>
          )}
        </Panel>
      </div>
    </div>
  )
}
