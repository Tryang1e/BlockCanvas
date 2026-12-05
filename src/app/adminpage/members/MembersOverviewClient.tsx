'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, UserRound, RefreshCcw, Check, X, Users } from 'lucide-react'
import { adminRecheckGuildMembership, adminBulkUpdateRole } from '@/app/actions/adminMembers'
import { Button, Badge, RoleBadge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'

export type MemberRow = {
  id: string; name: string; display: string | null; role: string | null
  web: boolean; discord: boolean; inGuild: boolean; mc: boolean; mcName: string | null
  twoFa: boolean; full: boolean; lastSeen: string | null
}

function StepBadge({ ok, label, warn }: { ok: boolean; label: string; warn?: boolean }) {
  return (
    <Badge tone={ok ? 'success' : warn ? 'danger' : 'neutral'} className="gap-1">
      {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
      {label}
    </Badge>
  )
}

const FILTERS = [
  { key: 'issues', label: '문제 있음' },
  { key: 'left-guild', label: '디스코드 이탈' },
  { key: 'incomplete', label: '인증 미완' },
  { key: 'priv-no-2fa', label: '스태프 2FA 미설정' },
  { key: 'all', label: '전체' },
]

export default function MembersOverviewClient({ rows, currentFilter, canSuper }: { rows: MemberRow[]; currentFilter: string; canSuper: boolean }) {
  const router = useRouter()
  const { open: openUser } = useAdminUserModal()
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkRole, setBulkRole] = useState('creator')

  const toggle = (id: string) => setSelected((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const toggleAll = () => setSelected(() => { if (allSelected) return new Set(); return new Set(rows.map((r) => r.id)) })

  async function recheck(r: MemberRow) {
    setBusy(r.id); setMsg(null)
    try {
      const res = await adminRecheckGuildMembership(r.id)
      if (res?.error) setMsg({ ok: false, text: `${r.name}: ${res.error}` })
      else { setMsg({ ok: true, text: `${r.name}: ${res.message}` }); router.refresh() }
    } finally { setBusy(null) }
  }

  async function bulkRoleChange() {
    if (selected.size === 0) return
    if (!confirm(`선택한 ${selected.size}명의 역할을 [${bulkRole}] 로 일괄 변경할까요?`)) return
    setBusy('bulk'); setMsg(null)
    try {
      const res = await adminBulkUpdateRole([...selected], bulkRole)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '완료' }); setSelected(new Set()); router.refresh() }
    } finally { setBusy(null) }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-200 bg-neutral-50/70 p-4">
        <div className="flex flex-wrap rounded-lg border border-neutral-200 bg-white p-1">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => router.push(`/adminpage/members${f.key === 'issues' ? '' : `?filter=${f.key}`}`)}
              className={`rounded-md px-3 py-1 text-xs font-bold transition-colors ${currentFilter === f.key ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-neutral-100'}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {msg && <div className={`m-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {canSuper && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-b border-neutral-200 bg-blue-50/50 px-4 py-3">
          <span className="inline-flex items-center gap-1.5 text-sm font-bold text-blue-700"><Users className="h-4 w-4" />{selected.size}명 선택</span>
          <span className="text-xs text-neutral-500">일괄 역할 변경:</span>
          <select value={bulkRole} onChange={(e) => setBulkRole(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1.5 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-blue-500">
            <option value="official">Official</option><option value="creator">Creator</option><option value="lite">Lite</option><option value="user">User</option><option value="manager">Manager</option><option value="admin">Admin</option>
          </select>
          <Button size="sm" variant="primary" onClick={bulkRoleChange} disabled={busy === 'bulk'}>{busy === 'bulk' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '적용'}</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>선택 해제</Button>
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState icon={<Check className="h-8 w-8" />} title="해당 조건의 회원이 없습니다." description="모든 회원이 정상 상태입니다." />
      ) : (
        <TableShell>
          <Thead>
            <tr>
              {canSuper && <Th><input type="checkbox" checked={allSelected} onChange={toggleAll} className="h-3.5 w-3.5 align-middle" aria-label="전체 선택" /></Th>}
              <Th>회원</Th><Th>역할</Th><Th>웹가입</Th><Th>디스코드</Th><Th>마크</Th><Th>2FA</Th><Th>최근 접속</Th><Th align="right">조치</Th>
            </tr>
          </Thead>
          <Tbody>
            {rows.map((r) => (
              <Tr key={r.id}>
                {canSuper && <Td><input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} className="h-3.5 w-3.5 align-middle" aria-label={`${r.name} 선택`} /></Td>}
                <Td>
                  <button onClick={() => openUser({ id: r.id })} className="inline-flex items-center gap-1.5 text-sm font-bold text-neutral-800 hover:text-blue-600 hover:underline">
                    <UserRound className="h-3.5 w-3.5 text-neutral-400" />{r.name}
                  </button>
                  {r.display && <span className="ml-1.5 text-xs text-neutral-400">({r.display})</span>}
                </Td>
                <Td><RoleBadge role={r.role} /></Td>
                <Td><StepBadge ok={r.web} label="웹" /></Td>
                <Td>
                  {r.discord ? (
                    <StepBadge ok={r.inGuild} warn={!r.inGuild} label={r.inGuild ? '디스코드 참여' : '디스코드 이탈'} />
                  ) : (
                    <StepBadge ok={false} label="미연동" />
                  )}
                </Td>
                <Td>
                  <StepBadge ok={r.mc} label={r.mc ? (r.mcName || '연동') : '미연동'} />
                </Td>
                <Td>{r.twoFa ? <Badge tone="success" dot>ON</Badge> : <Badge tone="neutral">OFF</Badge>}</Td>
                <Td className="whitespace-nowrap text-xs text-neutral-400">{r.lastSeen ? new Date(r.lastSeen).toLocaleDateString('ko-KR') : '-'}</Td>
                <Td align="right">
                  {r.discord && (
                    <Button size="sm" variant="secondary" title="디스코드 참여 상태 실시간 재확인·보정" onClick={() => recheck(r)} disabled={busy === r.id}>
                      {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCcw className="h-3.5 w-3.5" />} 디스코드 재확인
                    </Button>
                  )}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </TableShell>
      )}
    </div>
  )
}
