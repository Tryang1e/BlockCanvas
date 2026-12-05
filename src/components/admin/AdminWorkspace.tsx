'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useTransition, type ReactNode } from 'react'
import { ChevronRight, RefreshCw, ArrowUpRight } from 'lucide-react'
import { ADMIN_NAV, resolveActiveHref } from './nav'
import styles from './AdminWorkspace.module.css'

// These lists render server props directly. Client-owned lists keep their own refresh controls.
const REFRESHABLE_LISTS = new Set(['/adminpage', '/adminpage/worlds', '/adminpage/members', '/adminpage/projects'])

export default function AdminWorkspace({ children }: { children: ReactNode }) {
  const pathname = usePathname() || '/adminpage'
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [requestedPath, setRequestedPath] = useState<string | null>(null)
  const activeHref = resolveActiveHref(pathname)
  const group = ADMIN_NAV.find((entry) => entry.items.some((item) => item.href === activeHref))
  const active = group?.items.find((item) => item.href === activeHref)
  const detail = pathname.startsWith('/adminpage/users/')
  const canRefresh = REFRESHABLE_LISTS.has(pathname)

  return <div className={styles.workspace}>
    <div className={styles.toolbar}>
      <nav className={styles.breadcrumb} aria-label="관리자 현재 위치">
        <Link href="/adminpage">관리자</Link>
        <ChevronRight size={13} aria-hidden="true" />
        <span className={styles.group}>{group?.label || '운영 관리'}</span>
        <ChevronRight className={styles.group} size={13} aria-hidden="true" />
        <span aria-current="page">{detail ? '회원 상세' : active?.label || '관리 화면'}</span>
      </nav>
      <div className={styles.tools}>
        {canRefresh && <>
          <span className={styles.refreshStatus} role="status">{requestedPath === pathname ? pending ? '불러오는 중…' : '목록을 새로 불러왔습니다.' : ''}</span>
          <button type="button" className={styles.refresh} disabled={pending} onClick={() => {
            setRequestedPath(pathname)
            startTransition(() => router.refresh())
          }} aria-label="현재 페이지 데이터 새로고침" aria-busy={pending}>
            <RefreshCw size={15} aria-hidden="true" className={pending ? styles.spinning : undefined} />
            <span>새로고침</span>
          </button>
        </>}
        <Link className={styles.siteLink} href="/">사이트 보기<ArrowUpRight size={14} aria-hidden="true" /></Link>
      </div>
    </div>
    <main id="admin-content" tabIndex={-1} className={styles.content}>{children}</main>
  </div>
}
