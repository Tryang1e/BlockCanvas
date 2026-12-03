'use client'

import { useState, useEffect, useCallback } from 'react'
import { Loader2, Blocks, Search, EyeOff, Eye, Trash2, Flag, UserRound, Star } from 'lucide-react'
import { adminListBlueprints, adminModerateBlueprintAction, adminSetBlueprintFeatured } from '@/app/actions/gallery'
import { AdminPageHeader, Panel, Button, Badge, EmptyState } from '@/components/admin/ui'
import { useAdminUserModal } from '@/components/admin/AdminUserModal'

type Post = {
  id: string; title: string; ext: string; coverUrl: string | null; status: string; price: number; featured: boolean
  downloads: number; reactions: number; reportCount: number; sales: number; removalReason: string | null
  createdAt: number; authorName: string; authorHandle: string
}

function statusBadge(s: string) {
  if (s === 'hidden') return <Badge tone="warning">숨김</Badge>
  if (s === 'removed') return <Badge tone="danger">제거됨</Badge>
  return <Badge tone="success" dot>공개</Badge>
}

export default function BlueprintCatalogClient({ canSuper }: { canSuper: boolean }) {
  const { open: openUser } = useAdminUserModal()
  const [posts, setPosts] = useState<Post[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [paid, setPaid] = useState('all')
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(1)
  const [total, setTotal] = useState(0)

  const fetchRows = useCallback((p: number) => {
    return adminListBlueprints({ q, status, paid, page: p }).then((res) => {
      if (res.success) {
        setPosts(res.posts as Post[]); setPageCount(res.pageCount); setTotal(res.total); setPage(res.page)
      } else setMsg({ ok: false, text: res.error || '목록을 불러오지 못했습니다.' })
    }).finally(() => { setLoading(false) })
  }, [q, status, paid])
  const load = (p: number) => { setLoading(true); return fetchRows(p) }

  useEffect(() => { fetchRows(1) }, [status, paid, fetchRows])

  async function toggleFeatured(p: Post) {
    setBusy(p.id); setMsg(null)
    try {
      const res = await adminSetBlueprintFeatured(p.id, !p.featured)
      if (res.success) { setMsg({ ok: true, text: res.message || '완료' }); load(page) }
      else setMsg({ ok: false, text: res.error || '처리 실패' })
    } finally { setBusy(null) }
  }

  async function moderate(p: Post, action: 'hide' | 'unhide' | 'remove') {
    let reason: string | undefined
    if (action === 'remove') {
      if (!confirm(`'${p.title}' 게시물을 영구 제거합니다.${p.sales > 0 ? `\n⚠ 유료 판매 ${p.sales}건이 있습니다(환불은 자동 처리되지 않음).` : ''}\n계속하시겠습니까?`)) return
      reason = prompt('제거 사유(작성자에게 안내됩니다):') || undefined
    } else if (action === 'hide') {
      reason = prompt('숨김 사유(작성자에게 안내됩니다):') || undefined
    }
    setBusy(p.id); setMsg(null)
    try {
      const res = await adminModerateBlueprintAction(p.id, action, reason)
      if (res.success) { setMsg({ ok: true, text: res.message || '완료' }); load(page) }
      else setMsg({ ok: false, text: res.error || '처리 실패' })
    } finally { setBusy(null) }
  }

  const segBtn = (val: string, cur: string, set: (v: string) => void, label: string) => (
    <button
      onClick={() => { if (val !== cur) { setLoading(true); set(val) } }}
      className={`rounded-md px-3 py-1 text-xs font-bold transition-colors ${cur === val ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:bg-neutral-100'}`}
    >
      {label}
    </button>
  )

  return (
    <div>
      <AdminPageHeader
        icon={<Blocks className="h-5 w-5" />}
        title="블루프린트 카탈로그"
        description="신고와 무관하게 모든 갤러리 게시물을 검색·필터하고 선제적으로 숨김/제거합니다."
      />

      {msg && (
        <div className={`mb-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>
      )}

      <Panel className="overflow-hidden">
        {/* 필터 바 */}
        <div className="flex flex-wrap items-center gap-3 border-b border-neutral-200 bg-neutral-50/70 p-4">
          <form
            onSubmit={(e) => { e.preventDefault(); load(1) }}
            className="flex items-center gap-2"
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
              <input
                value={q}
                onChange={(e) => { setLoading(true); setQ(e.target.value) }}
                placeholder="제목·작성자 검색"
                className="w-52 rounded-lg border border-neutral-300 py-2 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <Button size="sm" variant="secondary" type="submit">검색</Button>
          </form>
          <div className="flex rounded-lg border border-neutral-200 bg-white p-1">
            {segBtn('all', status, setStatus, '전체')}
            {segBtn('published', status, setStatus, '공개')}
            {segBtn('hidden', status, setStatus, '숨김')}
            {segBtn('removed', status, setStatus, '제거')}
          </div>
          <div className="flex rounded-lg border border-neutral-200 bg-white p-1">
            {segBtn('all', paid, setPaid, '전체')}
            {segBtn('paid', paid, setPaid, '유료')}
            {segBtn('free', paid, setPaid, '무료')}
          </div>
          <span className="ml-auto text-xs text-neutral-400">총 {total.toLocaleString()}건</span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16 text-neutral-300"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : posts.length === 0 ? (
          <EmptyState icon={<Blocks className="h-8 w-8" />} title="게시물이 없습니다." />
        ) : (
          <ul className="divide-y divide-neutral-100">
            {posts.map((p) => (
              <li key={p.id} className="flex items-center gap-4 p-4">
                <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.coverUrl ? <img src={p.coverUrl} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full w-full items-center justify-center text-neutral-300"><Blocks className="h-5 w-5" /></div>}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-bold text-neutral-800">{p.title}</span>
                    {statusBadge(p.status)}
                    {p.featured && <Badge tone="warning"><Star className="h-3 w-3" />추천</Badge>}
                    {p.price > 0 ? <Badge tone="primary">{p.price.toLocaleString()}코인</Badge> : <Badge tone="neutral">무료</Badge>}
                    {p.reportCount > 0 && <Badge tone="danger"><Flag className="h-3 w-3" />{p.reportCount}</Badge>}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-neutral-500">
                    <button onClick={() => openUser({ name: p.authorHandle })} title="회원 상세" className="inline-flex items-center gap-1 font-semibold text-neutral-600 hover:text-blue-600 hover:underline">
                      <UserRound className="h-3 w-3" />@{p.authorHandle}
                    </button>
                    <span>{p.ext}</span>
                    <span>다운 {p.downloads.toLocaleString()}</span>
                    <span>👍 {p.reactions.toLocaleString()}</span>
                    {p.price > 0 && <span>판매 {p.sales.toLocaleString()}건</span>}
                    <span className="text-neutral-400">{new Date(p.createdAt).toLocaleDateString('ko-KR')}</span>
                  </div>
                  {p.removalReason && <p className="mt-1 truncate text-xs text-amber-600">사유: {p.removalReason}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {p.status === 'published' && (
                    <Button size="sm" variant={p.featured ? 'warning' : 'secondary'} onClick={() => toggleFeatured(p)} disabled={busy === p.id} title={p.featured ? '추천 해제' : '갤러리 상단 추천 고정'}>
                      <Star className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {p.status === 'hidden' ? (
                    <Button size="sm" variant="secondary" onClick={() => moderate(p, 'unhide')} disabled={busy === p.id}>
                      <Eye className="h-3.5 w-3.5" /> 공개
                    </Button>
                  ) : p.status === 'published' ? (
                    <Button size="sm" variant="warning" onClick={() => moderate(p, 'hide')} disabled={busy === p.id}>
                      <EyeOff className="h-3.5 w-3.5" /> 숨김
                    </Button>
                  ) : null}
                  {/* 영구제거(행+파일+디스코드 스레드)는 최종 관리자 전용 — 스태프는 숨김까지. */}
                  {canSuper && (
                    <Button size="sm" variant="danger" onClick={() => moderate(p, 'remove')} disabled={busy === p.id || p.status === 'removed'}>
                      {busy === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {pageCount > 1 && (
          <div className="flex items-center justify-center gap-2 border-t border-neutral-100 p-3">
            <Button size="sm" variant="secondary" onClick={() => load(page - 1)} disabled={page <= 1 || loading}>이전</Button>
            <span className="text-xs text-neutral-500">{page} / {pageCount}</span>
            <Button size="sm" variant="secondary" onClick={() => load(page + 1)} disabled={page >= pageCount || loading}>다음</Button>
          </div>
        )}
      </Panel>
    </div>
  )
}
