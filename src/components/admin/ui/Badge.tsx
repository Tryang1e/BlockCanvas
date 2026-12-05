'use client'

import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

// 어드민 전 페이지 공용 뱃지 — 색·라벨의 단일 출처(single source of truth).
// 예전엔 역할/제재 뱃지 로직이 AdminTable·유저상세 등에 서로 다른 스타일로 복붙돼 있었다.

export type BadgeTone =
  | 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'purple' | 'teal' | 'orange'

const TONE: Record<BadgeTone, string> = {
  neutral: 'bg-neutral-100 text-neutral-600 ring-neutral-200',
  primary: 'bg-blue-50 text-blue-700 ring-blue-200',
  success: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  warning: 'bg-amber-50 text-amber-700 ring-amber-200',
  danger: 'bg-rose-50 text-rose-700 ring-rose-200',
  info: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  purple: 'bg-purple-50 text-purple-700 ring-purple-200',
  teal: 'bg-teal-50 text-teal-700 ring-teal-200',
  orange: 'bg-orange-50 text-orange-700 ring-orange-200',
}

const DOT: Record<BadgeTone, string> = {
  neutral: 'bg-neutral-400',
  primary: 'bg-blue-500',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
  danger: 'bg-rose-500',
  info: 'bg-indigo-500',
  purple: 'bg-purple-500',
  teal: 'bg-teal-500',
  orange: 'bg-orange-500',
}

export function Badge({
  tone = 'neutral',
  dot = false,
  children,
  className,
}: {
  tone?: BadgeTone
  dot?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
        TONE[tone],
        className,
      )}
    >
      {dot && <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[tone])} aria-hidden="true" />}
      {children}
    </span>
  )
}

// ── 역할(role) 뱃지 ──────────────────────────────────────────────
const ROLE_MAP: Record<string, { tone: BadgeTone; label: string }> = {
  admin: { tone: 'purple', label: 'ADMIN' },
  manager: { tone: 'teal', label: 'STAFF' },
  official: { tone: 'success', label: 'OFFICIAL' },
  creator: { tone: 'primary', label: 'CREATOR' },
  lite: { tone: 'info', label: 'LITE' }, // 라이트 구독(구독 파생 역할 — 수동 지정 X)
  user: { tone: 'neutral', label: 'USER' },
}

export function RoleBadge({ role, className }: { role?: string | null; className?: string }) {
  const r = (role || '').toLowerCase()
  const m = ROLE_MAP[r] ?? { tone: 'neutral' as BadgeTone, label: (role || '-').toUpperCase() }
  return (
    <Badge tone={m.tone} className={className}>
      {m.label}
    </Badge>
  )
}

// ── 제재(moderation) 상태 뱃지 ──────────────────────────────────
// lib/moderation 은 서버 전용이라 여기서 시간 비교로 직접 판정(AdminTable modBadge 와 동일 로직).
const unknownExpiry = () => null

function useDeadlineActive(deadline: number | null) {
  const getSnapshot = useCallback(() => deadline !== null && deadline > Date.now(), [deadline])
  const subscribe = useCallback((notify: () => void) => {
    if (deadline === null || !Number.isFinite(deadline)) return () => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return
      timer = setTimeout(() => {
        notify()
        schedule()
      }, Math.min(remaining + 1, 2_147_483_647))
    }
    schedule()
    return () => clearTimeout(timer)
  }, [deadline])
  return useSyncExternalStore<boolean | null>(subscribe, getSnapshot, unknownExpiry)
}

export function StatusBadge({
  status,
  suspendedUntil,
  mutedUntil,
  className,
}: {
  status?: string | null
  suspendedUntil?: string | Date | null
  mutedUntil?: string | Date | null
  className?: string
}) {
  const suspensionDeadline = suspendedUntil ? new Date(suspendedUntil).getTime() : null
  const muteDeadline = mutedUntil ? new Date(mutedUntil).getTime() : null
  const suspensionActive = useDeadlineActive(suspensionDeadline)
  const muteActive = useDeadlineActive(muteDeadline)
  const s = (status || 'active').toLowerCase()
  if (s === 'banned') {
    return <Badge tone="danger" className={className}>영구차단</Badge>
  }
  if (s === 'suspended') {
    if (!suspensionDeadline || suspensionActive) {
      return <Badge tone="warning" className={className}>이용정지</Badge>
    }
  }
  if ((s === 'suspended' && suspensionDeadline && suspensionActive === null) || (muteDeadline && muteActive === null)) {
    return <Badge tone="neutral" className={className}>상태 확인 중</Badge>
  }
  if (muteActive) {
    return <Badge tone="orange" className={className}>뮤트</Badge>
  }
  return <Badge tone="success" dot className={className}>정상</Badge>
}
