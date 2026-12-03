'use client'

// ── 세션 만료 → 재로그인 유도 ────────────────────────────────────────────
// 편집 중 세션이 끊기면(쿠키 만료·로그아웃·도메인 불일치) 저장 액션이 전부 거부된다.
// 예전엔 "이름 변경에 실패했습니다" 류의 일반 문구만 떠서 원인도 해법도 보이지 않았다.
// 이제 액션이 SESSION_EXPIRED 를 돌려주면 이 다이얼로그가 떠서 재로그인을 안내한다.
//
// ⚠ 같은 탭에서 로그인 페이지로 보내면 저장 안 된 편집 내용이 통째로 날아간다 → 반드시 새 탭.
//   로그인 후 원래 탭으로 돌아와 다시 저장하면 그대로 이어진다.

import { useEffect, useState } from 'react'
import { isSessionExpired, SESSION_EXPIRED_MESSAGE } from '@/lib/authResult'

type Listener = () => void
const listeners = new Set<Listener>()

/** 세션 만료 다이얼로그 표시. 마운트된 다이얼로그가 없으면(편집 화면 밖) 조용히 무시된다. */
export function notifySessionExpired(): void {
  // 여러 화면에 다이얼로그가 동시에 마운트돼도 오버레이가 겹치지 않도록 첫 구독자만 연다.
  const first = listeners.values().next().value
  if (first) first()
}

/**
 * 서버 액션 결과가 세션 만료면 다이얼로그를 띄우고 true 를 돌려준다.
 * 호출부: `if (handleSessionExpired(res)) return` — 그 외 실패는 기존 안내를 그대로 쓴다.
 */
export function handleSessionExpired(res: unknown): boolean {
  if (!isSessionExpired(res)) return false
  notifySessionExpired()
  return true
}

/** 세션 만료를 이미 안내한 실패 — 호출부 catch 가 중복 안내를 띄우지 않도록 구분한다. */
export class HandledActionError extends Error {
  constructor(message = 'handled') {
    super(message)
    this.name = 'HandledActionError'
  }
}

/**
 * 액션 실패를 예외로 승격해 호출부의 기존 catch(낙관적 UI 롤백 + 안내)를 그대로 재사용한다.
 * 인증 실패는 더 이상 throw 되지 않으므로(actions/section.ts 참고), 결과를 검사하지 않으면
 * 실패한 저장이 성공한 것처럼 보인다 — 낙관적 UI 는 롤백도 안 된다.
 */
export function assertActionOk<T>(res: T): T {
  const r = res as { success?: boolean; error?: string } | null | undefined
  if (r && r.success === false) {
    if (handleSessionExpired(r)) throw new HandledActionError()
    throw new Error(r.error || 'Action failed')
  }
  return res
}

/** assertActionOk 가 이미 사용자에게 안내한(=재로그인 다이얼로그를 띄운) 오류인지. */
export function isHandledActionError(e: unknown): boolean {
  return (
    e instanceof HandledActionError ||
    (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'HandledActionError')
  )
}

/**
 * 로그인 페이지 URL.
 * 세션 쿠키는 .craftopia.work 전역이라(서브도메인 공유) 아펙스에서 로그인하면
 * {크리에이터}.craftopia.work 편집 탭의 세션도 함께 살아난다.
 */
function loginUrl(): string {
  if (typeof window === 'undefined') return '/login'
  const { protocol, hostname, port } = window.location
  const isLocal =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost')
  // 로컬은 호스트 전용 쿠키라 지금 이 호스트에서 로그인해야 한다(아펙스로 보내면 안 됨).
  if (isLocal) return `${protocol}//${hostname}${port ? `:${port}` : ''}/login`
  const parts = hostname.split('.')
  const apex = parts.length > 2 ? parts.slice(-2).join('.') : hostname
  return `${protocol}//${apex}/login`
}

export function SessionExpiredDialog() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const listener = () => setOpen(true)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-expired-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false)
      }}
      className="fixed inset-0 bg-black/60 z-[300] flex items-center justify-center p-4 backdrop-blur-sm"
    >
      <div className="bg-white dark:bg-neutral-900 dark:border-neutral-800 dark:text-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        <div className="p-6 border-b border-neutral-100 dark:border-neutral-800">
          <h2 id="session-expired-title" className="text-xl font-bold text-neutral-900 dark:text-white">
            로그인이 필요합니다
          </h2>
        </div>

        <div className="p-6">
          <p className="text-neutral-700 dark:text-neutral-200 font-medium">{SESSION_EXPIRED_MESSAGE}</p>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-2">
            <strong>새 탭</strong>에서 로그인한 뒤 이 탭으로 돌아와 다시 저장하면 됩니다. 편집 중인 내용은
            그대로 남아 있어요.
          </p>
        </div>

        <div className="p-4 bg-white dark:bg-neutral-900 border-t border-neutral-100 dark:border-neutral-800 flex justify-end gap-3">
          <button
            onClick={() => setOpen(false)}
            className="px-5 py-2 text-sm font-bold text-neutral-600 hover:text-neutral-800 dark:text-neutral-300 dark:hover:text-white transition-colors"
          >
            닫기
          </button>
          <a
            href={loginUrl()}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
            className="px-6 py-2 bg-neutral-900 text-white text-sm font-bold rounded-full shadow hover:bg-black transition-colors"
          >
            새 탭에서 로그인
          </a>
        </div>
      </div>
    </div>
  )
}
