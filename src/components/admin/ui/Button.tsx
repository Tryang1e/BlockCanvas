import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'

// 어드민 공용 버튼 — 의미(variant)별 색을 한 곳에서 관리.
// 예전엔 페이지마다 bg-blue-600 / bg-neutral-800 / red text-link 등 제각각이었다.

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success' | 'warning'
export type ButtonSize = 'sm' | 'md'

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-blue-600 text-white hover:bg-blue-700',
  secondary: 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50',
  ghost: 'border-transparent bg-transparent text-neutral-600 hover:bg-neutral-100',
  danger: 'border-transparent bg-rose-600 text-white hover:bg-rose-700',
  success: 'border-transparent bg-emerald-600 text-white hover:bg-emerald-700',
  warning: 'border-transparent bg-amber-500 text-white hover:bg-amber-600',
}

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 px-3 text-xs',
  md: 'h-10 gap-2 px-4 text-sm',
}

const BASE =
  'inline-flex items-center justify-center rounded-lg border font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50'

/** `<a>`·`<Link>` 등 비-button 요소에 버튼 스타일만 입힐 때 사용. */
export function buttonClass(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  className?: string,
) {
  return cn(BASE, VARIANT[variant], SIZE[size], className)
}

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
  children?: ReactNode
}) {
  return (
    <button className={buttonClass(variant, size, className)} {...props}>
      {children}
    </button>
  )
}
