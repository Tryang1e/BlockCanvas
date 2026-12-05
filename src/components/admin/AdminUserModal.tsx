'use client'

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  X, ExternalLink, KeyRound, ShieldCheck, UserCog, LogIn, Loader2, Palette,
} from 'lucide-react'
import {
  getAdminUserProfile,
  impersonateUserAction,
  resetUser2FAAction,
  updateUserRoleAction,
} from '@/app/actions/admin'
import { RoleBadge, StatusBadge, Button } from '@/components/admin/ui'
import { cn } from '@/lib/utils'
import { canManagePortfolio } from '@/lib/roles'
import { adminCreatorHref } from '@/lib/adminUserLinks'
import { useAdminCreatorHref } from './useAdminCreatorHref'

// 공용 회원 상세 모달 — 회원 목록뿐 아니라 게시물·문의·경제 등 유저가 등장하는 어디서든
// openUser({ id | name | email }) 한 줄로 동일한 상세/관리 모달을 띄운다.
//   레이아웃(adminpage/layout.tsx)이 <AdminUserModalProvider> 로 감싸므로 클라이언트 어디서든 useAdminUserModal() 사용 가능.

export type UserRef = { id?: string | null; name?: string | null; email?: string | null }

type Profile = {
  id: string
  creator_name: string
  display_name: string | null
  avatar_url: string | null
  email: string | null
  role: string
  discord_id: string | null
  discord_username: string | null
  minecraft_uuid: string | null
  minecraft_username: string | null
  minecraft_nick: string | null
  two_factor_enabled: boolean
  created_at: string
  last_seen_at: string | null
  status: string | null
  suspended_until: string | null
  muted_until: string | null
  portfolio_published: boolean
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : '오류가 발생했습니다.')

const Ctx = createContext<{ open: (ref: UserRef) => void } | null>(null)

export function useAdminUserModal() {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useAdminUserModal must be used within <AdminUserModalProvider>')
  return ctx
}

const ROLE_OPTIONS = [
  { value: 'official', label: 'Official (공식 크리에이터)' },
  { value: 'creator', label: 'Creator (일반 크리에이터)' },
  { value: 'lite', label: 'Lite (라이트 · 포트폴리오 없음)' },
  { value: 'user', label: 'User (일반 사용자)' },
  { value: 'manager', label: 'Manager (중간 관리자/스태프)' },
  { value: 'admin', label: 'Admin (최종 관리자)' },
]

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className="shrink-0 text-xs text-neutral-400">{label}</span>
      <span className="min-w-0 text-right text-sm font-medium text-neutral-800">{children}</span>
    </div>
  )
}

export function AdminUserModalProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const creatorHref = useAdminCreatorHref()
  const [active, setActive] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [canSuper, setCanSuper] = useState(false)

  const [busy, setBusy] = useState<null | 'imp' | '2fa' | 'role'>(null)
  const [confirming, setConfirming] = useState<null | 'imp' | '2fa'>(null)
  const [roleEditing, setRoleEditing] = useState(false)
  const [roleValue, setRoleValue] = useState('creator')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const reset = () => {
    setActive(false)
    setLoading(false)
    setError(null)
    setProfile(null)
    setCanSuper(false)
    setBusy(null)
    setConfirming(null)
    setRoleEditing(false)
    setMsg(null)
  }

  const open = useCallback((ref: UserRef) => {
    setActive(true)
    setLoading(true)
    setError(null)
    setProfile(null)
    setMsg(null)
    setConfirming(null)
    setRoleEditing(false)
    getAdminUserProfile(ref)
      .then((res) => {
        if ('error' in res) {
          setError(res.error ?? '조회 실패')
        } else {
          setProfile(res.profile as Profile)
          setCanSuper(res.canSuper)
          setRoleValue(res.profile.role || 'creator')
        }
      })
      .catch((e) => setError(e?.message || '조회 실패'))
      .finally(() => setLoading(false))
  }, [])

  const doImpersonate = async () => {
    if (!profile) return
    setBusy('imp')
    setMsg(null)
    try {
      const res = await impersonateUserAction(profile.creator_name)
      if (res?.error) {
        setMsg({ ok: false, text: `대리 로그인 실패: ${res.error}` })
        setBusy(null)
      } else {
        window.location.href = adminCreatorHref(profile.creator_name, 'dashboard', window.location.origin)
      }
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
      setBusy(null)
    }
  }

  const doReset2FA = async () => {
    if (!profile) return
    setBusy('2fa')
    setMsg(null)
    try {
      const res = await resetUser2FAAction(profile.id)
      if (res?.error) setMsg({ ok: false, text: `오류: ${res.error}` })
      else {
        setProfile({ ...profile, two_factor_enabled: false })
        setMsg({ ok: true, text: '2FA 보안 설정을 초기화했습니다.' })
        router.refresh()
      }
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setBusy(null)
      setConfirming(null)
    }
  }

  const doRoleChange = async () => {
    if (!profile || roleValue === profile.role) {
      setRoleEditing(false)
      return
    }
    setBusy('role')
    setMsg(null)
    try {
      const res = await updateUserRoleAction(profile.id, roleValue)
      if (res?.error) setMsg({ ok: false, text: `오류: ${res.error}` })
      else {
        setProfile({ ...profile, role: roleValue })
        setMsg({ ok: true, text: '권한을 변경했습니다.' })
        router.refresh()
      }
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setBusy(null)
      setRoleEditing(false)
    }
  }

  const goPasswordReset = () => {
    if (!profile?.email) return
    reset()
    router.push(`/adminpage/password-reset?email=${encodeURIComponent(profile.email)}`)
  }

  return (
    <Ctx.Provider value={{ open }}>
      {children}
      {active && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="회원 상세 정보" className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
            {/* 헤더 */}
            <div className="flex items-start justify-between gap-3 border-b border-neutral-100 bg-neutral-50/70 px-5 py-4">
              {loading ? (
                <div className="flex items-center gap-2 text-sm font-semibold text-neutral-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
                </div>
              ) : profile ? (
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-neutral-100 text-lg font-bold text-blue-600">
                    {profile.avatar_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={profile.avatar_url} alt="" className="h-full w-full object-cover" />
                    ) : (
                      (profile.display_name || profile.creator_name || 'U').charAt(0).toUpperCase()
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-base font-bold text-neutral-900">{profile.creator_name}</span>
                      <RoleBadge role={profile.role} />
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="truncate text-xs text-neutral-500">{profile.display_name || '-'}</span>
                      <StatusBadge status={profile.status} suspendedUntil={profile.suspended_until} mutedUntil={profile.muted_until} />
                    </div>
                  </div>
                </div>
              ) : (
                <span className="text-sm font-bold text-neutral-800">회원 상세 정보</span>
              )}
              <button
                type="button"
                onClick={reset}
                aria-label="닫기"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-200/60 hover:text-neutral-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 본문 */}
            {error ? (
              <div className="px-5 py-10 text-center text-sm font-medium text-neutral-500">{error}</div>
            ) : loading ? (
              <div className="flex items-center justify-center px-5 py-14 text-neutral-300">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
            ) : profile ? (
              <>
                <div className="max-h-[46vh] overflow-y-auto px-5 py-1">
                  <Row label="계정 ID">
                    <span className="select-all rounded bg-neutral-50 px-2 py-0.5 font-mono text-xs text-neutral-600">{profile.id}</span>
                  </Row>
                  <Row label="이메일">{profile.email || '-'}</Row>
                  <Row label="디스코드">
                    {profile.discord_username || profile.discord_id ? (
                      <span className="font-mono text-xs text-indigo-600">{profile.discord_username || profile.discord_id}</span>
                    ) : '연동 안 됨'}
                  </Row>
                  <Row label="마인크래프트">
                    {profile.minecraft_username || profile.minecraft_nick || profile.minecraft_uuid ? (
                      <span className="font-mono text-xs text-emerald-600">
                        {profile.minecraft_nick || profile.minecraft_username || '이름 미상'}{profile.minecraft_uuid ? ` · ${profile.minecraft_uuid}` : ''}
                      </span>
                    ) : '연동 안 됨'}
                  </Row>
                  <Row label="2차 보안(2FA)">
                    {profile.two_factor_enabled ? (
                      <span className="text-emerald-600">활성화됨</span>
                    ) : (
                      <span className="text-neutral-400">비활성화</span>
                    )}
                  </Row>
                  <Row label="가입일">{new Date(profile.created_at).toLocaleString('ko-KR')}</Row>
                  {profile.last_seen_at && (
                    <Row label="최근 접속">{new Date(profile.last_seen_at).toLocaleString('ko-KR')}</Row>
                  )}

                  {/* 바로가기 */}
                  <div className="mt-2 grid grid-cols-2 gap-2 border-t border-neutral-100 pt-3">
                    <Link
                      href={`/adminpage/users/${encodeURIComponent(profile.id)}`}
                      prefetch={false}
                      onClick={reset}
                      className="col-span-2 flex items-center justify-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-neutral-700"
                    >
                      <UserCog className="h-3.5 w-3.5" /> 회원 상세 관리
                    </Link>
                    <a
                      href={creatorHref(profile.creator_name, 'dashboard')}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 transition-colors hover:bg-neutral-50"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> 대시보드
                    </a>
                    {canManagePortfolio(profile.role) && profile.portfolio_published ? (
                      <a
                        href={creatorHref(profile.creator_name, 'portfolio')}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-600 transition-colors hover:bg-indigo-100"
                      >
                        <Palette className="h-3.5 w-3.5" /> 포트폴리오
                      </a>
                    ) : (
                      <span className="flex cursor-not-allowed items-center justify-center gap-1.5 rounded-lg border border-neutral-100 bg-neutral-50 px-3 py-2 text-xs font-semibold text-neutral-300">
                        포트폴리오 ({canManagePortfolio(profile.role) ? '비공개' : '미사용'})
                      </span>
                    )}
                  </div>

                  {/* 권한 변경(인라인, 최종관리자 전용) */}
                  {roleEditing && (
                    <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/50 p-3">
                      <label className="mb-1.5 block text-xs font-bold text-neutral-500">새 권한</label>
                      <div className="flex gap-2">
                        <select
                          value={roleValue}
                          onChange={(e) => setRoleValue(e.target.value)}
                          className="min-w-0 flex-1 rounded-lg border border-neutral-300 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {ROLE_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                        <Button size="sm" onClick={doRoleChange} disabled={busy === 'role' || roleValue === profile.role}>
                          {busy === 'role' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '변경'}
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => { setRoleEditing(false); setRoleValue(profile.role) }}>취소</Button>
                      </div>
                    </div>
                  )}
                </div>

                {/* 피드백 메시지 */}
                {msg && (
                  <div className={cn('mx-5 mb-1 rounded-lg px-3 py-2 text-xs font-medium', msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>
                    {msg.text}
                  </div>
                )}

                {/* 인라인 확인(대리 로그인 / 2FA) */}
                {confirming ? (
                  <div className="border-t border-neutral-100 bg-amber-50/60 px-5 py-4">
                    <p className="mb-3 text-xs font-semibold text-amber-800">
                      {confirming === 'imp'
                        ? `[${profile.creator_name}] 계정으로 대리(강제) 로그인합니다. 현재 세션이 해당 사용자로 전환됩니다.`
                        : `[${profile.creator_name}]의 2FA 보안을 해제(초기화)합니다. 이후 비밀번호만으로 로그인할 수 있게 됩니다.`}
                    </p>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setConfirming(null)} disabled={!!busy}>취소</Button>
                      <Button
                        size="sm"
                        variant={confirming === 'imp' ? 'primary' : 'warning'}
                        onClick={confirming === 'imp' ? doImpersonate : doReset2FA}
                        disabled={!!busy}
                      >
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : confirming === 'imp' ? '대리 로그인' : '초기화'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  /* 액션 바 */
                  <div className="flex flex-wrap justify-end gap-2 border-t border-neutral-100 bg-neutral-50/70 px-5 py-4">
                    {canSuper && !roleEditing && (
                      <Button size="sm" variant="secondary" onClick={() => setRoleEditing(true)}>
                        <UserCog className="h-3.5 w-3.5" /> 권한 변경
                      </Button>
                    )}
                    {profile.two_factor_enabled && (
                      <Button size="sm" variant="secondary" onClick={() => setConfirming('2fa')}>
                        <ShieldCheck className="h-3.5 w-3.5" /> 2FA 초기화
                      </Button>
                    )}
                    {/* 계정 인수 경로(비밀번호 재설정·대리 로그인)는 최종 관리자 전용 — 서버 게이트와 짝. */}
                    {canSuper && profile.email && (
                      <Button size="sm" variant="secondary" onClick={goPasswordReset}>
                        <KeyRound className="h-3.5 w-3.5" /> 비밀번호 재설정
                      </Button>
                    )}
                    {canSuper && (
                      <Button size="sm" variant="primary" onClick={() => setConfirming('imp')}>
                        <LogIn className="h-3.5 w-3.5" /> 대리 로그인
                      </Button>
                    )}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      )}
    </Ctx.Provider>
  )
}
