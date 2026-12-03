'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Search, UserRound, Archive, ArchiveRestore, Trash2, DatabaseBackup, EyeOff, Eye, RefreshCcw } from 'lucide-react'
import {
  adminBackupWorld, adminArchiveWorld, adminRestoreWorld, adminDeleteWorld,
  adminSetExploreSuspended, adminReevaluateQuota,
} from '@/app/actions/adminWorlds'
import { Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'

export type WorldRow = {
  id: string; name: string; status: string; sizeLabel: string
  ownerId: string; ownerName: string; ownerAccount: string; ownerUuid: string | null; ownerQuotaState: string
  lastActive: string | null; backupCount: number; hasBackup: boolean
  exploreShared: boolean; exploreSuspended: boolean; mvWorld: string | null
}
export type QuotaRow = {
  id: string; name: string; role: string | null; state: string
  usedLabel: string; totalLabel: string; pct: number; used: number
}

function worldStatusBadge(s: string) {
  if (s === 'active') return <Badge tone="success" dot>활성</Badge>
  if (s === 'archived') return <Badge tone="neutral">보관</Badge>
  return <Badge tone="warning">준비중</Badge>
}
function quotaBadge(s: string) {
  if (s === 'locked') return <Badge tone="danger">잠김</Badge>
  if (s === 'warned') return <Badge tone="warning">경고</Badge>
  return <Badge tone="success" dot>정상</Badge>
}

export default function WorldConsoleClient({
  mode, quotaRows, worlds, canSuper, currentQ, currentStatus,
}: {
  mode: 'quota' | 'worlds'
  quotaRows: QuotaRow[]
  worlds: WorldRow[]
  canSuper: boolean
  currentQ: string
  currentStatus: string
}) {
  const router = useRouter()
  const { open: openUser } = useAdminUserModal()
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [q, setQ] = useState(currentQ)

  async function run(key: string, fn: () => Promise<{ error?: string; success?: boolean; message?: string }>) {
    setBusy(key); setMsg(null)
    try {
      const res = await fn()
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res?.message || '완료' }); router.refresh() }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : '처리 실패' })
    } finally { setBusy(null) }
  }

  if (mode === 'quota') {
    return (
      <div>
        {msg && <div className={`m-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}
        {quotaRows.length === 0 ? (
          <EmptyState title="표시할 유저가 없습니다." />
        ) : (
          <TableShell>
            <Thead>
              <tr><Th>유저</Th><Th>상태</Th><Th>사용량</Th><Th className="w-40">사용률</Th><Th align="right">조치</Th></tr>
            </Thead>
            <Tbody>
              {quotaRows.map((r) => (
                <Tr key={r.id}>
                  <Td>
                    <button onClick={() => openUser({ id: r.id })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline">
                      <UserRound className="h-3 w-3" />{r.name}
                    </button>
                  </Td>
                  <Td>{quotaBadge(r.state)}</Td>
                  <Td className="whitespace-nowrap text-xs tabular-nums text-neutral-600">{r.usedLabel} / {r.totalLabel}</Td>
                  <Td>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-neutral-100">
                      <div
                        className={`h-full rounded-full ${r.pct >= 100 ? 'bg-rose-500' : r.pct >= 90 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                        style={{ width: `${Math.min(100, r.pct)}%` }}
                      />
                    </div>
                  </Td>
                  <Td align="right">
                    <Button size="sm" variant="secondary" onClick={() => run(r.id, () => adminReevaluateQuota(r.id))} disabled={busy === r.id}>
                      {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCcw className="h-3.5 w-3.5" />} 재평가
                    </Button>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </TableShell>
        )}
      </div>
    )
  }

  const applyFilter = (nq: string, ns: string) => {
    const sp = new URLSearchParams()
    if (nq) sp.set('q', nq)
    if (ns !== 'all') sp.set('status', ns)
    router.push(`/adminpage/worlds${sp.toString() ? `?${sp.toString()}` : ''}`)
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-neutral-200 bg-neutral-50/70 p-4">
        <form onSubmit={(e) => { e.preventDefault(); applyFilter(q, currentStatus) }} className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="월드명·소유자 검색" className="w-52 rounded-lg border border-neutral-300 py-2 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          <Button size="sm" variant="secondary" type="submit">검색</Button>
        </form>
        <div className="flex rounded-lg border border-neutral-200 bg-white p-1">
          {(['all', 'active', 'archived', 'provisioning'] as const).map((s) => (
            <button
              key={s}
              onClick={() => applyFilter(currentQ, s)}
              className={`rounded-md px-3 py-1 text-xs font-bold transition-colors ${currentStatus === s ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-neutral-100'}`}
            >
              {s === 'all' ? '전체' : s === 'active' ? '활성' : s === 'archived' ? '보관' : '준비중'}
            </button>
          ))}
        </div>
      </div>

      {msg && <div className={`m-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {worlds.length === 0 ? (
        <EmptyState title="월드가 없습니다." />
      ) : (
        <TableShell>
          <Thead>
            <tr>
              <Th>월드</Th><Th>소유자</Th><Th>상태</Th><Th align="right">용량</Th><Th>최근 사용</Th><Th>백업</Th><Th>탐방</Th><Th align="right">조치</Th>
            </tr>
          </Thead>
          <Tbody>
            {worlds.map((w) => (
              <Tr key={w.id}>
                <Td className="max-w-[160px]">
                  <span className="block truncate text-sm font-bold text-neutral-800" title={w.name}>{w.name}</span>
                  {w.mvWorld && <span className="block truncate font-mono text-[10px] text-neutral-400">{w.mvWorld}</span>}
                </Td>
                <Td>
                  <button onClick={() => openUser({ id: w.ownerId })} className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700 hover:text-blue-600 hover:underline">
                    <UserRound className="h-3 w-3" />{w.ownerName}
                  </button>
                  <span className="block font-mono text-[10px] text-neutral-400">@{w.ownerAccount}{w.ownerUuid ? ` · ${w.ownerUuid}` : ' · 미연동'}</span>
                  {w.ownerQuotaState !== 'ok' && <span className="ml-1 align-middle">{quotaBadge(w.ownerQuotaState)}</span>}
                </Td>
                <Td>{worldStatusBadge(w.status)}</Td>
                <Td align="right" className="tabular-nums text-xs font-bold text-neutral-700">{w.sizeLabel}</Td>
                <Td className="whitespace-nowrap text-xs text-neutral-400">{w.lastActive ? new Date(w.lastActive).toLocaleDateString('ko-KR') : '-'}</Td>
                <Td className="text-xs text-neutral-500">{w.backupCount}개</Td>
                <Td>
                  {w.exploreSuspended ? <Badge tone="danger">정지됨</Badge> : w.exploreShared ? <Badge tone="info">공유중</Badge> : <span className="text-xs text-neutral-300">-</span>}
                </Td>
                <Td align="right">
                  <span className="inline-flex flex-wrap justify-end gap-1.5">
                    {w.status === 'active' && (
                      <>
                        <Button size="sm" variant="secondary" title="강제 백업(24h 제한 무시)" onClick={() => run(w.id + 'b', () => adminBackupWorld(w.id))} disabled={busy?.startsWith(w.id) ?? false}>
                          {busy === w.id + 'b' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <DatabaseBackup className="h-3.5 w-3.5" />}
                        </Button>
                        <Button size="sm" variant="secondary" title="보관(비활성화)" onClick={() => { if (confirm(`'${w.name}' 을(를) 보관 처리할까요? (백업 후 서버에서 내려갑니다)`)) run(w.id + 'a', () => adminArchiveWorld(w.id)) }} disabled={busy?.startsWith(w.id) ?? false}>
                          {busy === w.id + 'a' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
                        </Button>
                      </>
                    )}
                    {w.status === 'archived' && w.hasBackup && (
                      <Button size="sm" variant="secondary" title="대행 복구(최신 백업)" onClick={() => { if (confirm(`'${w.name}' 을(를) 최신 백업으로 복구할까요?`)) run(w.id + 'r', () => adminRestoreWorld(w.id)) }} disabled={busy?.startsWith(w.id) ?? false}>
                        {busy === w.id + 'r' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArchiveRestore className="h-3.5 w-3.5" />}
                      </Button>
                    )}
                    {w.exploreShared && (
                      <Button
                        size="sm"
                        variant={w.exploreSuspended ? 'secondary' : 'warning'}
                        title={w.exploreSuspended ? '탐방 정지 해제' : '탐방 공유 정지'}
                        onClick={() => run(w.id + 'e', () => adminSetExploreSuspended(w.id, !w.exploreSuspended))}
                        disabled={busy?.startsWith(w.id) ?? false}
                      >
                        {busy === w.id + 'e' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : w.exploreSuspended ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      </Button>
                    )}
                    {canSuper && (
                      <Button
                        size="sm"
                        variant="danger"
                        title="영구 삭제(서버 폴더+백업+DB)"
                        onClick={() => {
                          if (!confirm(`'${w.name}' 을(를) 영구 삭제합니다. 서버 폴더·백업 zip·DB 기록이 모두 제거되며 되돌릴 수 없습니다.\n계속할까요?`)) return
                          const reason = prompt('삭제 사유(소유자에게 안내됩니다):')
                          if (!reason) return
                          run(w.id + 'd', () => adminDeleteWorld(w.id, reason))
                        }}
                        disabled={busy?.startsWith(w.id) ?? false}
                      >
                        {busy === w.id + 'd' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      </Button>
                    )}
                  </span>
                </Td>
              </Tr>
            ))}
          </Tbody>
        </TableShell>
      )}
    </div>
  )
}
