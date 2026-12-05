import type { ReactNode, ThHTMLAttributes, TdHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

// 어드민 공용 테이블 프리미티브 — thead/셀 스타일을 통일(가로 스크롤 래퍼 포함).
// 기존 페이지의 <table> 로직은 그대로 두고 표면 스타일만 이 컴포넌트로 정렬한다.

export function TableShell({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('max-w-full overflow-x-auto overscroll-x-contain', className)} role="region" aria-label="관리 목록 — 좌우로 스크롤할 수 있습니다" tabIndex={0}>
      <table className="w-full border-collapse text-left text-sm">{children}</table>
    </div>
  )
}

export function Thead({ children }: { children: ReactNode }) {
  return (
    <thead className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-500">
      {children}
    </thead>
  )
}

export function Th({
  align = 'left',
  className,
  children,
  ...props
}: ThHTMLAttributes<HTMLTableCellElement> & { align?: 'left' | 'right' | 'center'; children?: ReactNode }) {
  return (
    <th
      className={cn(
        'whitespace-nowrap px-5 py-3 font-semibold',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        className,
      )}
      {...props}
    >
      {children}
    </th>
  )
}

export function Tbody({ children }: { children: ReactNode }) {
  return <tbody className="divide-y divide-neutral-100 text-neutral-700">{children}</tbody>
}

export function Tr({ className, children }: { className?: string; children: ReactNode }) {
  return <tr className={cn('transition-colors duration-150 hover:bg-neutral-50/70 focus-within:bg-neutral-50/70 motion-reduce:transition-none', className)}>{children}</tr>
}

export function Td({
  align = 'left',
  className,
  children,
  ...props
}: TdHTMLAttributes<HTMLTableCellElement> & { align?: 'left' | 'right' | 'center'; children?: ReactNode }) {
  return (
    <td
      className={cn(
        'px-5 py-3 align-middle',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        className,
      )}
      {...props}
    >
      {children}
    </td>
  )
}
