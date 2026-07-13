import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

// 어드민 공용 카드 셸 — 반경/보더/그림자를 한 곳에서 통일(예전엔 rounded-md·rounded-2xl 혼용).

export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('rounded-xl border border-neutral-200 bg-white shadow-sm', className)}>
      {children}
    </div>
  )
}

export function PanelHeader({
  title,
  description,
  icon,
  action,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 border-b border-neutral-200 px-5 py-4',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && <span className="shrink-0 text-neutral-400">{icon}</span>}
        <div className="min-w-0">
          <h3 className="truncate text-sm font-bold text-neutral-800">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-neutral-500">{description}</p>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

export function PanelBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('p-5', className)}>{children}</div>
}

export function PanelFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 border-t border-neutral-100 bg-neutral-50/60 px-5 py-3 text-xs text-neutral-500',
        className,
      )}
    >
      {children}
    </div>
  )
}
