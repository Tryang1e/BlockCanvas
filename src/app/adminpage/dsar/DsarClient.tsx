'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, FileText, Download, Plus, RefreshCw } from 'lucide-react'
import { adminListDsar, adminCreateDsar, adminUpdateDsar } from '@/app/actions/adminCompliance'
import { AdminPageHeader, Panel, PanelHeader, Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

type Req = {
  id: string; email: string; type: string; detail: string | null; status: string
  resultNote: string | null; handledBy: string | null; dueAt: number; createdAt: number; resolvedAt: number | null; overdue: boolean
}

const TYPE_LABEL: Record<string, string> = { access: '열람', correct: '정정', delete: '삭제' }
const STATUS_META: Record<string, { label: string; tone: 'primary' | 'warning' | 'success' | 'neutral' | 'danger' }> = {
  open: { label: '접수', tone: 'primary' }, processing: { label: '처리중', tone: 'warning' },
  done: { label: '완료', tone: 'success' }, rejected: { label: '거부', tone: 'neutral' },
}

export default function DsarClient() {
  const [requests, setRequests] = useState<Req[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState({ email: '', type: 'access', detail: '' })

  const fetchRows = useCallback(() => {
    return adminListDsar().then((res) => {
      if (res.success) setRequests(res.requests as Req[])
      else setMsg({ ok: false, text: res.error || '조회 실패' })
    }).finally(() => { setLoading(false) })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }
  useEffect(() => { fetchRows() }, [fetchRows])

  async function create() {
    if (!form.email.trim()) { setMsg({ ok: false, text: '요청자 이메일을 입력하세요.' }); return }
    setBusy('create'); setMsg(null)
    try {
      const res = await adminCreateDsar(form)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '접수 완료' }); setForm({ email: '', type: 'access', detail: '' }); setShowNew(false); load() }
    } finally { setBusy(null) }
  }

  async function update(r: Req, status: string) {
    let note: string | undefined
    if (status === 'done' || status === 'rejected') note = prompt(status === 'done' ? '처리 결과(기록):' : '거부 사유(기록):') || undefined
    setBusy(r.id); setMsg(null)
    try {
      const res = await adminUpdateDsar(r.id, status, note)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '갱신 완료' }); load() }
    } finally { setBusy(null) }
  }

  return (
    <div>
      <AdminPageHeader
        icon={<FileText className="h-5 w-5" />}
        title="개인정보 요청 (DSAR)"
        description="열람·정정·삭제 요청을 접수→처리→기록합니다. 법정 처리기한 10일(개인정보보호법 제35·36·38조)."
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={load} disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>
            <Button size="sm" variant="primary" onClick={() => setShowNew((v) => !v)}><Plus className="h-3.5 w-3.5" /> 요청 접수</Button>
          </>
        }
      />

      {msg && <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {showNew && (
        <Panel className="mb-6">
          <PanelHeader title="새 요청 접수" />
          <div className="flex flex-wrap items-end gap-3 p-5">
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">요청자 이메일</label>
              <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@example.com" className="w-56 rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-500">유형</label>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="access">열람</option><option value="correct">정정</option><option value="delete">삭제</option>
              </select>
            </div>
            <div className="min-w-0 flex-1">
              <label className="mb-1 block text-xs font-bold text-neutral-500">상세</label>
              <input value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} placeholder="요청 내용" className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <Button size="sm" variant="primary" onClick={create} disabled={busy === 'create'}>{busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '접수'}</Button>
          </div>
        </Panel>
      )}

      <Panel className="overflow-hidden">
        <PanelHeader title="요청 대장" description="상태·기한순 정렬 — 기한 초과 건은 붉게 표시" />
        {loading ? (
          <div className="flex justify-center py-12 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : requests.length === 0 ? (
          <EmptyState icon={<FileText className="h-8 w-8" />} title="접수된 요청이 없습니다." description="고객센터 문의로 들어온 열람·삭제 요청을 여기 등록해 기록·관리하세요." />
        ) : (
          <TableShell>
            <Thead><tr><Th>요청자</Th><Th>유형</Th><Th>상태</Th><Th>처리기한</Th><Th>담당</Th><Th align="right">처리</Th></tr></Thead>
            <Tbody>
              {requests.map((r) => {
                const sm = STATUS_META[r.status] || STATUS_META.open
                return (
                  <Tr key={r.id}>
                    <Td>
                      <div className="text-sm font-semibold text-neutral-800">{r.email}</div>
                      {r.detail && <div className="max-w-[220px] truncate text-xs text-neutral-400" title={r.detail}>{r.detail}</div>}
                    </Td>
                    <Td><Badge tone="neutral">{TYPE_LABEL[r.type] || r.type}</Badge></Td>
                    <Td><Badge tone={sm.tone}>{sm.label}</Badge></Td>
                    <Td className={`whitespace-nowrap text-xs ${r.overdue ? 'font-bold text-rose-600' : 'text-neutral-500'}`}>
                      {new Date(r.dueAt).toLocaleDateString('ko-KR')}{r.overdue ? ' (초과)' : ''}
                    </Td>
                    <Td className="text-xs text-neutral-500">{r.handledBy || '-'}</Td>
                    <Td align="right">
                      <span className="inline-flex gap-1.5">
                        {r.status !== 'done' && r.status !== 'rejected' && (
                          <>
                            {r.status === 'open' && <Button size="sm" variant="secondary" onClick={() => update(r, 'processing')} disabled={busy === r.id}>처리시작</Button>}
                            <Button size="sm" variant="success" onClick={() => update(r, 'done')} disabled={busy === r.id}>완료</Button>
                            <Button size="sm" variant="secondary" onClick={() => update(r, 'rejected')} disabled={busy === r.id}>거부</Button>
                          </>
                        )}
                        {(r.status === 'done' || r.status === 'rejected') && r.resultNote && (
                          <span className="max-w-[160px] truncate text-xs text-neutral-400" title={r.resultNote}>{r.resultNote}</span>
                        )}
                      </span>
                    </Td>
                  </Tr>
                )
              })}
            </Tbody>
          </TableShell>
        )}
      </Panel>

      <Panel className="mt-6">
        <PanelHeader icon={<Download className="h-4 w-4" />} title="회원 데이터 내보내기(열람권)" description="특정 회원의 모든 개인정보를 JSON 으로 내보냅니다. 회원 상세 페이지에서 실행하세요." />
        <div className="p-5 text-xs text-neutral-500">
          데이터 내보내기는 <b>회원 목록 → 회원 상세</b>에서 실행합니다(회원 특정 필요). 상세 페이지 상단의 <b>데이터 내보내기</b> 버튼을 사용하세요.
        </div>
      </Panel>
    </div>
  )
}
