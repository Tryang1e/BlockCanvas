'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, LogOut, Award, BellRing, Inbox, Download } from 'lucide-react'
import { adminForceLogout, adminRevokeTitle } from '@/app/actions/adminMembers'
import { adminExportUserData } from '@/app/actions/adminCompliance'
import { Panel, PanelHeader, Button, Badge, EmptyState } from '@/components/admin/ui'

// 회원 상세 허브 — 보안(세션 강제 만료)·칭호 회수·알림/문의 이력.
// 데이터는 서버 컴포넌트(page.tsx)가 조회해 내려주고, 변경은 adminMembers 서버 액션으로.

export type NotificationRow = {
  id: string; category: string; title: string; sender: string; isRead: boolean; createdAt: string
}
export type InquiryRow = {
  id: string; toCreator: string; message: string; replied: boolean; createdAt: string
}
export type PurchaseRow = { itemKey: string; kind: string; price: number; createdAt: string }

const CATEGORY_LABEL: Record<string, { label: string; tone: 'neutral' | 'primary' | 'warning' | 'success' | 'info' }> = {
  dm: { label: 'DM', tone: 'primary' },
  notice: { label: '공지', tone: 'info' },
  moderation: { label: '제재', tone: 'warning' },
  coin: { label: '코인', tone: 'success' },
  system: { label: '시스템', tone: 'neutral' },
}

export default function UserSecurityPanels({
  userId,
  userName,
  canSuper,
  activeTitle,
  purchases,
  notifications,
  inquiries,
}: {
  userId: string
  userName: string
  canSuper: boolean
  activeTitle: string | null
  purchases: PurchaseRow[]
  notifications: NotificationRow[]
  inquiries: InquiryRow[]
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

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

  async function exportData() {
    setBusy('export'); setMsg(null)
    try {
      const res = await adminExportUserData(userId)
      if ('error' in res && res.error) { setMsg({ ok: false, text: res.error }); return }
      if ('json' in res && res.json) {
        const blob = new Blob([res.json], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = res.filename || `bc-userdata-${userName}.json`
        a.click()
        URL.revokeObjectURL(url)
        setMsg({ ok: true, text: '개인정보 JSON을 내보냈습니다.' })
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : '내보내기 실패' })
    } finally { setBusy(null) }
  }

  function forceLogout() {
    if (!confirm('이 회원의 모든 활성 세션을 즉시 무효화합니다(제재 아님 — 재로그인 가능).\n계정 탈취 대응·전체 기기 로그아웃 용도입니다. 계속할까요?')) return
    const reason = prompt('사유(선택 — 회원에게 안내):') || undefined
    run('logout', () => adminForceLogout(userId, reason))
  }

  function revokeTitle(alsoVoid: boolean) {
    const what = alsoVoid ? '적용 칭호 해제 + 보유 해금 무효화' : '적용 칭호 해제(해금은 유지)'
    if (!confirm(`${what} 를 실행할까요?`)) return
    const reason = prompt('사유(회원에게 안내):') || undefined
    run('title', () => adminRevokeTitle(userId, alsoVoid, null, reason))
  }

  return (
    <div className="mt-6 space-y-6">
      {msg && (
        <div className={`rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>
      )}

      {/* 보안·칭호 조치 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel>
          <PanelHeader
            icon={<LogOut className="h-4 w-4" />}
            title="세션 강제 만료"
            description="제재 없이 모든 기기에서 로그아웃(token_version 갱신). 계정 탈취 대응용."
          />
          <div className="flex flex-wrap gap-2 p-5">
            <Button size="sm" variant="warning" onClick={forceLogout} disabled={busy === 'logout'}>
              {busy === 'logout' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />} 모든 세션 무효화
            </Button>
            {canSuper && (
              <Button size="sm" variant="secondary" onClick={exportData} disabled={busy === 'export'} title="개인정보 열람권 대응 — 전체 데이터 JSON 다운로드">
                {busy === 'export' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} 데이터 내보내기
              </Button>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader
            icon={<Award className="h-4 w-4" />}
            title="칭호 관리"
            description={activeTitle ? `현재 적용: ${activeTitle}` : '적용 중인 칭호 없음'}
          />
          <div className="p-5">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => revokeTitle(false)} disabled={busy === 'title' || !activeTitle}>
                칭호 해제
              </Button>
              {/* 해금(구매) 무효화는 유상 가치 소멸 — 최종 관리자 전용(서버 requireSuperAdmin 과 짝). */}
              {canSuper && (
                <Button size="sm" variant="danger" onClick={() => revokeTitle(true)} disabled={busy === 'title' || (!activeTitle && purchases.length === 0)}>
                  해제 + 해금 무효화
                </Button>
              )}
            </div>
            {purchases.length > 0 && (
              <div className="mt-3 space-y-1">
                <p className="text-xs font-bold text-neutral-500">보유 해금 ({purchases.length})</p>
                <div className="flex flex-wrap gap-1.5">
                  {purchases.map((p) => (
                    <Badge key={p.itemKey} tone={p.itemKey === activeTitle ? 'primary' : 'neutral'}>
                      {p.itemKey}{p.itemKey === activeTitle ? ' (적용중)' : ''}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* 알림·문의 이력 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel className="overflow-hidden">
          <PanelHeader icon={<BellRing className="h-4 w-4" />} title="받은 알림 이력" description={`최근 ${notifications.length}건 — 공지/DM/제재/코인 통지가 실제 갔는지 확인`} />
          <div className="max-h-80 divide-y divide-neutral-100 overflow-y-auto">
            {notifications.length === 0 ? (
              <EmptyState icon={<BellRing className="h-7 w-7" />} title="알림 이력이 없습니다." />
            ) : (
              notifications.map((n) => {
                const c = CATEGORY_LABEL[n.category] || CATEGORY_LABEL.system
                return (
                  <div key={n.id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Badge tone={c.tone}>{c.label}</Badge>
                        <span className="truncate text-sm font-semibold text-neutral-800">{n.title}</span>
                        {!n.isRead && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" title="미읽음" />}
                      </div>
                      <p className="mt-0.5 text-xs text-neutral-400">발신 {n.sender}</p>
                    </div>
                    <span className="shrink-0 text-xs text-neutral-400">{new Date(n.createdAt).toLocaleDateString('ko-KR')}</span>
                  </div>
                )
              })
            )}
          </div>
        </Panel>

        <Panel className="overflow-hidden">
          <PanelHeader icon={<Inbox className="h-4 w-4" />} title="보낸 문의 이력" description={`이 회원 이메일로 접수된 문의 최근 ${inquiries.length}건`} />
          <div className="max-h-80 divide-y divide-neutral-100 overflow-y-auto">
            {inquiries.length === 0 ? (
              <EmptyState icon={<Inbox className="h-7 w-7" />} title="문의 이력이 없습니다." />
            ) : (
              inquiries.map((q) => (
                <div key={q.id} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge tone={q.replied ? 'success' : 'warning'}>{q.replied ? '답변됨' : '미답변'}</Badge>
                      <span className="truncate text-xs text-neutral-500">→ {q.toCreator}</span>
                    </div>
                    <span className="shrink-0 text-xs text-neutral-400">{new Date(q.createdAt).toLocaleDateString('ko-KR')}</span>
                  </div>
                  <p className="mt-1 truncate text-sm text-neutral-700" title={q.message}>{q.message}</p>
                </div>
              ))
            )}
          </div>
        </Panel>
      </div>
    </div>
  )
}
