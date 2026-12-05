'use client'

import { useLinkStatus } from 'next/link'
import Link from './CreatorSiteLink'
import { usePathname } from 'next/navigation'
import styles from './DashboardShell.module.css'

export function normalizeDashboardPath(pathname: string) {
  return pathname.replace(/^\/sites\/[^/]+/, '').replace(/\/$/, '') || '/'
}

function NavigationHint() {
  const { pending } = useLinkStatus()

  return (
    <>
      <span aria-hidden="true" className={styles.navigationHint} data-pending={pending || undefined} />
      <span className="sr-only" role="status">{pending ? '페이지를 불러오는 중' : ''}</span>
    </>
  )
}

/**
 * 대시보드 내비 링크 — 현재 경로와 비교해 활성 항목을 잉크 필(ink fill)로 표시한다.
 * 프록시 리라이트 특성상 경로가 /dashboard(브라우저) 또는 /sites/{site}/dashboard(내부)
 * 두 형태로 올 수 있어 내부 프리픽스를 벗겨 동일 기준으로 비교한다(SSR/CSR 값 차이도 함께 중화).
 * 스타일은 호출부(layout)가 소유하며, 이동이 지연될 때만 고정 크기 표시를 더한다.
 */
export default function DashboardNavLink({
  href,
  exact = false,
  className = '',
  activeClassName = '',
  inactiveClassName = '',
  children,
}: {
  href: string
  /** true면 완전 일치만 활성(오버뷰 루트용) — 기본은 하위 경로 포함 */
  exact?: boolean
  className?: string
  activeClassName?: string
  inactiveClassName?: string
  children: React.ReactNode
}) {
  const raw = usePathname() || ''
  const pathname = normalizeDashboardPath(raw)
  const isActive = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`)

  return (
    <Link
      href={href}
      aria-current={isActive ? 'page' : undefined}
      data-dashboard-nav="true"
      className={`${className} ${isActive ? activeClassName : inactiveClassName}`.trim()}
    >
      {children}
      <NavigationHint />
    </Link>
  )
}
