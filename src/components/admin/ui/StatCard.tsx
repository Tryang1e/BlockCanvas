import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { BadgeTone } from './Badge'

// 어드민 공용 통계 카드 — 아이콘 칩 + 라벨 + 큰 값. 대시보드/경제/문의 등 요약 KPI 공통.

const ICON_TONE: Record<BadgeTone, string> = {
  neutral: 'bg-neutral-100 text-neutral-500',
  primary: 'bg-neutral-100 text-neutral-700',
  success: 'bg-emerald-50 text-emerald-600',
  warning: 'bg-amber-50 text-amber-600',
  danger: 'bg-rose-50 text-rose-600',
  info: 'bg-slate-100 text-slate-600',
  purple: 'bg-purple-50 text-purple-600',
  teal: 'bg-teal-50 text-teal-600',
  orange: 'bg-orange-50 text-orange-600',
}

export function StatCard({
  label,
  value,
  icon,
  tone = 'neutral',
  hint,
  className,
}: {
  label: ReactNode
  value: ReactNode
  icon?: ReactNode
  tone?: BadgeTone
  hint?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-start gap-3 rounded-lg border border-neutral-200 bg-white p-5',
        className,
      )}
    >
      {icon && (
        <span
          className={cn(
            'hidden h-9 w-9 shrink-0 items-center justify-center rounded-md sm:flex',
            ICON_TONE[tone],
          )}
        >
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <div className="text-xs font-semibold text-neutral-500">{label}</div>
        <div className="mt-1.5 bc-stat-num break-words text-2xl font-bold tracking-tight tabular-nums text-neutral-900">
          {value}
        </div>
        {hint && <div className="mt-1.5 text-xs leading-relaxed text-neutral-500">{hint}</div>}
      </div>
    </div>
  )
}

export function StatGrid({
  cols = 3,
  className,
  children,
}: {
  cols?: 2 | 3 | 4
  className?: string
  children: ReactNode
}) {
  const colClass =
    cols === 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : cols === 4
        ? 'grid-cols-2 lg:grid-cols-4'
        : 'grid-cols-1 sm:grid-cols-3'
  return <div className={cn('grid gap-4', colClass, className)}>{children}</div>
}
