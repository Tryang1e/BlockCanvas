import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

// 어드민 공용 빈 상태 — 목록/테이블/피드가 비었을 때 일관된 표현.

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-1.5 px-6 py-14 text-center',
        className,
      )}
    >
      {icon && <div className="mb-1 text-neutral-300">{icon}</div>}
      <p className="text-sm font-semibold text-neutral-600">{title}</p>
      {description && <p className="max-w-sm text-xs text-neutral-400">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}
