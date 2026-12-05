'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, LayoutTemplate, Hammer, Flag, EyeOff, Eye, Trash2, Search, UserRound, ThumbsUp, Mailbox } from 'lucide-react'
import {
  adminListPortfolios, adminSetPortfolioPublished,
  adminListWipLogs, adminDeleteWipLog, adminReportedUsers,
  adminReactionAudit, adminListCommissionMessages,
} from '@/app/actions/adminContent'
import { AdminPageHeader, Panel, PanelHeader, Button, Badge, EmptyState, StatGrid, StatCard, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'
import { useAdminCreatorHref } from '@/components/admin/useAdminCreatorHref'

/* eslint-disable @typescript-eslint/no-explicit-any */

type Tab = 'portfolios' | 'wip' | 'reported' | 'reactions' | 'commission'

const SOURCE_LABEL: Record<string, string> = {
  forum_reaction: '전시관 반응', forum_reaction_bonus: '전시관 반응 보너스',
  blueprint_reaction: '갤러리 반응', blueprint_reaction_bonus: '갤러리 반응 보너스', forum_weekly: '주간 시상',
}

export default function ContentModerationClient({ canSuper }: { canSuper: boolean }) {
  const { open: openUser } = useAdminUserModal()
  const creatorHref = useAdminCreatorHref()
  const [tab, setTab] = useState<Tab>('portfolios')
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const [portfolios, setPortfolios] = useState<any[]>([])
  const [wip, setWip] = useState<any[]>([])
  const [reported, setReported] = useState<{ reportedAuthors: any[]; topReporters: any[] }>({ reportedAuthors: [], topReporters: [] })
  const [reactions, setReactions] = useState<any | null>(null)
  const [commission, setCommission] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')

  const fetchContent = useCallback((t: Tab, query = '') => {
    const request = t === 'portfolios'
      ? adminListPortfolios({ q: query }).then((r) => { if (r.success) setPortfolios(r.portfolios) })
      : t === 'wip'
        ? adminListWipLogs({ q: query }).then((r) => { if (r.success) setWip(r.logs) })
        : t === 'reported'
          ? adminReportedUsers().then((r) => { if (r.success) setReported({ reportedAuthors: r.reportedAuthors, topReporters: r.topReporters }) })
          : t === 'reactions'
            ? adminReactionAudit().then((r) => { if (r.success) setReactions(r) })
            : adminListCommissionMessages({ q: query }).then((r) => { if (r.success) setCommission(r) });
    return request.finally(() => setLoading(false))
  }, [])
  const load = (t: Tab, query = '') => { setLoading(true); return fetchContent(t, query) }

  useEffect(() => { void fetchContent('portfolios') }, [fetchContent])

  async function run(key: string, fn: () => Promise<{ error?: string; success?: boolean; message?: string }>) {
    setBusy(key); setMsg(null)
    try {
      const res = await fn()
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res?.message || '완료' }); load(tab, q) }
    } finally { setBusy(null) }
  }

  const TABS: { key: Tab; label: string; icon: any }[] = [
    { key: 'portfolios', label: '포트폴리오 랜딩', icon: LayoutTemplate },
    { key: 'wip', label: 'WIP 진행 로그', icon: Hammer },
    { key: 'reported', label: '신고 유저 집계', icon: Flag },
    { key: 'reactions', label: '반응 보상 감사', icon: ThumbsUp },
    { key: 'commission', label: '커미션 폼 감독', icon: Mailbox },
  ]
  const showSearch = tab === 'portfolios' || tab === 'wip' || tab === 'commission'

  return (
    <div>
      <AdminPageHeader
        icon={<LayoutTemplate className="h-5 w-5" />}
        title="콘텐츠 모더레이션"
        description="신고와 무관하게 포트폴리오 랜딩·WIP 진행 로그를 선제적으로 관리하고, 신고·피신고 유저를 집계합니다."
      />

      {msg && <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-neutral-200 bg-white p-1">
          {TABS.map((t) => {
            const Icon = t.icon
            return (
              <button
                key={t.key}
                onClick={() => { setTab(t.key); void load(t.key, q) }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-bold transition-colors ${tab === t.key ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-neutral-100'}`}
              >
                <Icon className="h-4 w-4" /> {t.label}
              </button>
            )
          })}
        </div>
        {showSearch && (
          <form onSubmit={(e) => { e.preventDefault(); load(tab, q) }} className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="제목·작성자 검색" className="w-52 rounded-lg border border-neutral-300 py-2 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <Button size="sm" variant="secondary" type="submit">검색</Button>
          </form>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-16 text-neutral-300"><Loader2 className="h-7 w-7 animate-spin" /></div>
      ) : tab === 'portfolios' ? (
        <Panel className="overflow-hidden">
          <PanelHeader title="포트폴리오 랜딩" description="크리에이터 랜딩 페이지(배너·헤드라인) — 부적절 시 계정 정지 없이 페이지만 비공개" />
          {portfolios.length === 0 ? <EmptyState title="포트폴리오가 없습니다." /> : (
            <ul className="divide-y divide-neutral-100">
              {portfolios.map((p) => (
                <li key={p.creatorId} className="flex items-center gap-4 p-4">
                  <div className="h-12 w-20 shrink-0 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.bannerUrl ? <img src={p.bannerUrl} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full w-full items-center justify-center text-neutral-300"><LayoutTemplate className="h-5 w-5" /></div>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <button onClick={() => openUser({ id: p.creatorId })} className="inline-flex items-center gap-1 text-sm font-bold text-neutral-800 hover:text-blue-600 hover:underline"><UserRound className="h-3 w-3" />@{p.handle}</button>
                      {p.published ? <Badge tone="success" dot>공개</Badge> : <Badge tone="warning">비공개</Badge>}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-neutral-500">{p.headline || '(헤드라인 없음)'}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <a href={creatorHref(p.handle, 'portfolio')} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-lg border border-neutral-200 px-3 text-xs font-semibold text-neutral-600 hover:bg-neutral-50">보기</a>
                    {p.published ? (
                      <Button size="sm" variant="warning" onClick={() => { const r = prompt('비공개 사유(작성자 안내):') ?? undefined; run(p.creatorId, () => adminSetPortfolioPublished(p.creatorId, false, r)) }} disabled={busy === p.creatorId}>
                        {busy === p.creatorId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <EyeOff className="h-3.5 w-3.5" />} 비공개
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => run(p.creatorId, () => adminSetPortfolioPublished(p.creatorId, true))} disabled={busy === p.creatorId}>
                        {busy === p.creatorId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />} 공개
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : tab === 'wip' ? (
        <Panel className="overflow-hidden">
          <PanelHeader title="WIP 진행 로그" description="탐방/포트폴리오에 공개되는 진행 기록(유저 제공 이미지·URL) — 개별 삭제" />
          {wip.length === 0 ? <EmptyState title="WIP 로그가 없습니다." /> : (
            <ul className="divide-y divide-neutral-100">
              {wip.map((w) => (
                <li key={w.id} className="flex items-center gap-4 p-4">
                  <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {w.mediaUrl ? <img src={w.mediaUrl} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full w-full items-center justify-center text-neutral-300"><Hammer className="h-5 w-5" /></div>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-bold text-neutral-800">{w.title}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-neutral-500">
                      <button onClick={() => openUser({ id: w.authorId })} className="inline-flex items-center gap-1 font-semibold hover:text-blue-600 hover:underline"><UserRound className="h-3 w-3" />@{w.authorName}</button>
                      <span className="text-neutral-400">{new Date(w.createdAt).toLocaleDateString('ko-KR')}</span>
                    </div>
                    {w.description && <p className="mt-0.5 truncate text-xs text-neutral-400">{w.description}</p>}
                  </div>
                  {/* 영구삭제는 최종 관리자 전용(서버 requireSuperAdmin) — 스태프에겐 버튼을 감춘다. */}
                  {canSuper && (
                    <Button size="sm" variant="danger" onClick={() => { const r = prompt('삭제 사유(작성자 안내):') ?? undefined; run(w.id, () => adminDeleteWipLog(w.id, r)) }} disabled={busy === w.id}>
                      {busy === w.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : tab === 'reactions' ? (
        <div className="space-y-6">
          <StatGrid cols={4}>
            {(reactions?.sources ?? []).length === 0 ? (
              <StatCard tone="neutral" label="반응 소스 코인" value="0" hint="집계 없음" />
            ) : reactions.sources.map((s: any) => (
              <StatCard key={s.source} tone="warning" icon={<ThumbsUp className="h-5 w-5" />} label={SOURCE_LABEL[s.source] || s.source} value={`${(s.total as number).toLocaleString()}`} hint={`${s.count}건 지급`} />
            ))}
          </StatGrid>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Panel className="overflow-hidden">
              <PanelHeader title="전시관 반응 상위" description="반응 수 상위 게시물 — 파밍 후보(반응 대비 지급 확인)" />
              {(reactions?.forumTop ?? []).length === 0 ? <EmptyState title="반응 데이터가 없습니다." /> : (
                <TableShell>
                  <Thead><tr><Th>작성자</Th><Th align="right">반응</Th><Th align="right">지급 마일스톤</Th></tr></Thead>
                  <Tbody>
                    {reactions.forumTop.map((f: any) => (
                      <Tr key={f.messageId}>
                        <Td>{f.authorId ? <button onClick={() => openUser({ id: f.authorId })} className="text-sm font-semibold text-neutral-700 hover:text-blue-600 hover:underline">@{f.authorName}</button> : <span className="text-sm text-neutral-400">{f.authorName}</span>}</Td>
                        <Td align="right" className="tabular-nums font-bold text-neutral-700">{f.reactions}</Td>
                        <Td align="right" className="tabular-nums text-neutral-500">{f.paid}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </TableShell>
              )}
            </Panel>
            <Panel className="overflow-hidden">
              <PanelHeader title="갤러리 반응 상위" description="블루프린트 반응 수 상위" />
              {(reactions?.blueprintTop ?? []).length === 0 ? <EmptyState title="반응 데이터가 없습니다." /> : (
                <TableShell>
                  <Thead><tr><Th>게시물</Th><Th>작성자</Th><Th align="right">반응</Th></tr></Thead>
                  <Tbody>
                    {reactions.blueprintTop.map((b: any) => (
                      <Tr key={b.id}>
                        <Td className="max-w-[160px] truncate text-xs font-semibold text-neutral-700" title={b.title}>{b.title}</Td>
                        <Td><button onClick={() => openUser({ id: b.authorId })} className="text-xs font-semibold text-neutral-600 hover:text-blue-600 hover:underline">@{b.authorName}</button></Td>
                        <Td align="right" className="tabular-nums font-bold text-neutral-700">{b.reactions}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </TableShell>
              )}
            </Panel>
          </div>
          <Panel className="overflow-hidden">
            <PanelHeader title="주간 최다반응 시상 이력" description="주(週)당 1회 보너스 — 잘못된 수상 검토" />
            {(reactions?.weekly ?? []).length === 0 ? <EmptyState title="시상 이력이 없습니다." /> : (
              <div className="divide-y divide-neutral-100">
                {reactions.weekly.map((w: any) => (
                  <div key={w.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <div className="flex items-center gap-2">
                      <Badge tone="neutral">{w.week}</Badge>
                      <span className="text-sm font-semibold text-neutral-700">{w.authorName}</span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-neutral-400">
                      <span>반응 {w.reactions}</span>
                      <span className="font-bold text-emerald-600">+{w.coin} 코인</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      ) : tab === 'commission' ? (
        <div className="space-y-6">
          {(commission?.topSenders ?? []).length > 0 && (
            <Panel className="overflow-hidden">
              <PanelHeader title="교차 발송 상위(도배 후보)" description="여러 크리에이터에게 반복 발송하는 이메일 — 차단 목록 등록 검토" />
              <div className="flex flex-wrap gap-1.5 p-4">
                {commission.topSenders.map((s: any) => (
                  <Badge key={s.email} tone={s.count >= 5 ? 'danger' : 'neutral'}>{s.email} · {s.count}건</Badge>
                ))}
              </div>
            </Panel>
          )}
          <Panel className="overflow-hidden">
            <PanelHeader title="커미션·연락 폼" description={`방문자→크리에이터로 전송된 메시지 · 총 ${(commission?.total ?? 0).toLocaleString()}건`} />
            {(commission?.messages ?? []).length === 0 ? <EmptyState icon={<Mailbox className="h-8 w-8" />} title="메시지가 없습니다." /> : (
              <TableShell>
                <Thead><tr><Th>발신자</Th><Th>수신 크리에이터</Th><Th>내용</Th><Th>시간</Th></tr></Thead>
                <Tbody>
                  {commission.messages.map((m: any) => (
                    <Tr key={m.id}>
                      <Td>
                        <div className="text-sm font-semibold text-neutral-800">{m.name}</div>
                        <div className="font-mono text-[10px] text-neutral-400">{m.email}</div>
                      </Td>
                      <Td><button onClick={() => openUser({ name: m.toCreator })} className="text-xs font-semibold text-neutral-600 hover:text-blue-600 hover:underline">@{m.toCreator}</button></Td>
                      <Td className="max-w-[260px] truncate text-xs text-neutral-500" title={m.message}>{m.message}</Td>
                      <Td className="whitespace-nowrap text-xs text-neutral-400">{new Date(m.at).toLocaleDateString('ko-KR')}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </TableShell>
            )}
          </Panel>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Panel className="overflow-hidden">
            <PanelHeader title="피신고 상위(상습 위반 후보)" description="블루프린트 신고 누적이 많은 작성자" />
            {reported.reportedAuthors.length === 0 ? <EmptyState title="신고 내역이 없습니다." /> : (
              <ul className="divide-y divide-neutral-100">
                {reported.reportedAuthors.map((u) => (
                  <li key={u.id} className="flex items-center justify-between px-4 py-2.5">
                    <button onClick={() => openUser({ id: u.id })} className="inline-flex items-center gap-1 text-sm font-semibold text-neutral-700 hover:text-blue-600 hover:underline"><UserRound className="h-3 w-3" />@{u.name}</button>
                    <Badge tone={u.count >= 5 ? 'danger' : 'warning'}>{u.count}건 피신고</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel className="overflow-hidden">
            <PanelHeader title="신고 상위(신고 남용 후보)" description="신고를 많이 제출한 유저 — 표 조작/괴롭힘 감시" />
            {reported.topReporters.length === 0 ? <EmptyState title="신고 내역이 없습니다." /> : (
              <ul className="divide-y divide-neutral-100">
                {reported.topReporters.map((u) => (
                  <li key={u.id} className="flex items-center justify-between px-4 py-2.5">
                    <button onClick={() => openUser({ id: u.id })} className="inline-flex items-center gap-1 text-sm font-semibold text-neutral-700 hover:text-blue-600 hover:underline"><UserRound className="h-3 w-3" />@{u.name}</button>
                    <Badge tone={u.count >= 10 ? 'danger' : 'neutral'}>{u.count}건 신고</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
