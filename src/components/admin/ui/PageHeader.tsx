import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

// 어드민 전 페이지 공용 헤더 — 제목·설명·아이콘·우측 액션을 한 규격으로.
// 예전엔 페이지마다 <h2 className="text-2xl font-bold mb-6"> 를 손으로 다시 그렸다.

export function AdminPageHeader({
  title,
  description,
  icon,
  actions,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <header
      className={cn(
        'mb-7 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {icon && (
          <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600" aria-hidden="true">
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-xl font-bold leading-snug tracking-tight text-neutral-900 sm:text-2xl">{title}</h1>
          {description && <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-neutral-500">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}
