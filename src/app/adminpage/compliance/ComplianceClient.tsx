'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, ShieldAlert, UserCog, FileCheck2, Trash, LogIn } from 'lucide-react'
import { adminStaffAuditSummary, adminConsentStatus, adminListSweepRuns, adminLoginSignals } from '@/app/actions/adminCompliance'
import { AdminPageHeader, StatCard, StatGrid, Panel, PanelHeader, Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function ComplianceClient() {
  const { open: openUser } = useAdminUserModal()
  const [staff, setStaff] = useState<any | null>(null)
  const [consent, setConsent] = useState<any | null>(null)
  const [sweeps, setSweeps] = useState<any | null>(null)
  const [logins, setLogins] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)

  const fetchRows = useCallback(() => {
    return Promise.all([
      adminStaffAuditSummary(30), adminConsentStatus(), adminListSweepRuns(), adminLoginSignals(),
    ]).then(([a, b, c, d]) => {
      setStaff(a);
      setConsent(b);
      setSweeps(c);
      setLogins(d)
      setLoading(false)
    })
  }, [])
  const load = () => { setLoading(true); return fetchRows() }
  useEffect(() => { fetchRows() }, [fetchRows])

  if (loading) {
    return (
      <div>
        <AdminPageHeader icon={<FileCheck2 className="h-5 w-5" />} title="감사 · 컴플라이언스" description="스태프 활동 책임성 · 재동의 현황 · 파기 대장 · 로그인 신호." />
        <div className="flex justify-center py-20 text-neutral-300"><Loader2 className="h-7 w-7 animate-spin" /></div>
      </div>
    )
  }

  return (
    <div>
      <AdminPageHeader
        icon={<FileCheck2 className="h-5 w-5" />}
        title="감사 · 컴플라이언스"
        description="스태프 특권 행위 책임성 · 개인정보 재동의 현황 · 파기(retention) 실행 대장 · 의심 로그인 신호를 한 화면에서."
        actions={<Button size="sm" variant="secondary" onClick={load}>새로고침</Button>}
      />

      <StatGrid cols={4} className="mb-6">
        <StatCard tone="warning" icon={<UserCog className="h-5 w-5" />} label="특권 행위 (30일)" value={(staff?.staff ?? []).reduce((n: number, s: any) => n + s.sensitive, 0).toLocaleString()} hint="impersonate·코인·제재 등" />
        <StatCard tone="danger" icon={<FileCheck2 className="h-5 w-5" />} label="재동의 필요" value={`${(consent?.stale ?? 0).toLocaleString()}명`} hint={`현재 방침 ${consent?.currentVersion} 미동의`} />
        <StatCard tone="neutral" icon={<Trash className="h-5 w-5" />} label="파기 잡 종류" value={(sweeps?.jobs ?? []).length.toLocaleString()} hint="최근 실행 대장 기준" />
        <StatCard tone="primary" icon={<LogIn className="h-5 w-5" />} label="로그인 실패 (24h)" value={(logins?.fail24 ?? 0).toLocaleString()} hint={`전체 시도 ${logins?.total24 ?? 0}`} />
      </StatGrid>

      {/* 스태프 활동 책임성 */}
      <Panel className="mb-6 overflow-hidden">
        <PanelHeader icon={<UserCog className="h-4 w-4" />} title="스태프 활동 책임성" description="최근 30일 · 특권 행위(대행 로그인·코인 지급/회수·제재·강제 로그아웃 등) 스태프별 집계" />
        {(staff?.staff ?? []).length === 0 ? (
          <EmptyState title="집계할 활동이 없습니다." />
        ) : (
          <TableShell>
            <Thead><tr><Th>스태프</Th><Th align="right">전체 액션</Th><Th align="right">특권 행위</Th><Th>주요 행위</Th></tr></Thead>
            <Tbody>
              {staff.staff.map((s: any) => (
                <Tr key={s.admin}>
                  <Td className="font-semibold text-neutral-800">{s.admin}</Td>
                  <Td align="right" className="tabular-nums text-neutral-500">{s.total.toLocaleString()}</Td>
                  <Td align="right"><span className={`tabular-nums font-bold ${s.sensitive > 0 ? 'text-amber-600' : 'text-neutral-400'}`}>{s.sensitive.toLocaleString()}</span></Td>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      {s.breakdown.slice(0, 4).map((b: any) => <Badge key={b.action} tone="neutral">{b.action} {b.count}</Badge>)}
                    </span>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </TableShell>
        )}
      </Panel>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 재동의 현황 */}
        <Panel className="overflow-hidden">
          <PanelHeader icon={<FileCheck2 className="h-4 w-4" />} title="개인정보 재동의 현황" description={`현재 방침 ${consent?.currentVersion} · 동의 ${consent?.consented} / 전체 ${consent?.total}`} />
          <div className="border-b border-neutral-100 p-4">
            <div className="flex flex-wrap gap-1.5">
              {(consent?.byVersion ?? []).map((v: any) => <Badge key={v.version} tone={v.version === consent.currentVersion ? 'success' : 'neutral'}>{v.version}: {v.count}</Badge>)}
            </div>
          </div>
          <div className="max-h-72 divide-y divide-neutral-100 overflow-y-auto">
            {(consent?.staleList ?? []).length === 0 ? (
              <EmptyState title="전원 최신 방침에 동의했습니다." />
            ) : (
              consent.staleList.map((p: any) => (
                <div key={p.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <button onClick={() => openUser({ id: p.id })} className="text-sm font-semibold text-neutral-700 hover:text-blue-600 hover:underline">{p.name}</button>
                  <div className="flex items-center gap-2 text-xs text-neutral-400">
                    <Badge tone="warning">{p.version}</Badge>
                    {p.lastSeen && <span>{new Date(p.lastSeen).toLocaleDateString('ko-KR')}</span>}
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>

        {/* 파기 대장 */}
        <Panel className="overflow-hidden">
          <PanelHeader icon={<Trash className="h-4 w-4" />} title="파기(retention) 실행 대장" description="스윕 잡 최근 실행 결과 — 파기 이행 입증(개인정보보호법 제21조)" />
          {(sweeps?.runs ?? []).length === 0 ? (
            <EmptyState title="스윕 실행 기록이 아직 없습니다." description="스케줄러가 다음 스윕을 돌리면 여기 기록됩니다." />
          ) : (
            <div className="max-h-72 divide-y divide-neutral-100 overflow-y-auto">
              {sweeps.runs.map((r: any) => (
                <div key={r.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    {r.ok ? <Badge tone="success" dot>OK</Badge> : <Badge tone="danger">실패</Badge>}
                    <span className="text-sm font-semibold text-neutral-700">{r.job}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-neutral-400">
                    <span className="max-w-[160px] truncate" title={r.summary || ''}>{r.summary || '-'}</span>
                    <span>{new Date(r.finishedAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {/* 로그인 신호 */}
      <Panel className="mt-6 overflow-hidden">
        <PanelHeader icon={<ShieldAlert className="h-4 w-4" />} title="의심 로그인 신호 (24h)" description="실패 급증 IP·계정 — 무차별 대입/탈취 시도 탐지" />
        {(logins?.recent ?? []).length === 0 ? (
          <EmptyState title="최근 로그인 시도 기록이 없습니다." description="로그인 기록이 시작되면 여기 집계됩니다." />
        ) : (
          <div className="grid grid-cols-1 gap-4 p-4 md:grid-cols-2">
            <div>
              <p className="mb-2 text-xs font-bold text-neutral-500">실패 상위 IP</p>
              {(logins.topIps ?? []).length === 0 ? <p className="text-xs text-neutral-400">없음</p> : (
                <div className="space-y-1">
                  {logins.topIps.map((r: any) => (
                    <div key={r.ip} className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-1.5">
                      <span className="font-mono text-xs text-neutral-600">{r.ip}</span>
                      <Badge tone={r.fails >= 10 ? 'danger' : 'warning'}>{r.fails}회</Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <p className="mb-2 text-xs font-bold text-neutral-500">실패 상위 계정</p>
              {(logins.topEmails ?? []).length === 0 ? <p className="text-xs text-neutral-400">없음</p> : (
                <div className="space-y-1">
                  {logins.topEmails.map((r: any) => (
                    <div key={r.email} className="flex items-center justify-between rounded-lg bg-neutral-50 px-3 py-1.5">
                      <span className="truncate font-mono text-xs text-neutral-600">{r.email}</span>
                      <Badge tone={r.fails >= 10 ? 'danger' : 'warning'}>{r.fails}회</Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  )
}
