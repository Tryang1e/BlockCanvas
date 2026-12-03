'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import ThemeColorEditor from '@/components/creator/ThemeColorEditor'

export default function ShowcaseOwnerTools({ creatorName, color, effect, children }: {
  creatorName: string; color: string; effect: string | null; children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const pathname = usePathname()
  const base = pathname.startsWith('/sites/') ? `/sites/${encodeURIComponent(creatorName)}` : ''

  useEffect(() => {
    const root = ref.current?.closest<HTMLElement>('.sc-root')
    const target = ref.current?.querySelector<HTMLElement>('.sc-theme-preview')
    if (!root || !target) return
    const sync = () => {
      root.style.setProperty('--bc-theme', target.style.backgroundColor)
      for (const token of ['--card-corner-radius', '--section-corner-radius', '--editor-image-corner-radius', '--grid-gap']) {
        const value = document.documentElement.style.getPropertyValue(token)
        if (value) root.style.setProperty(token, value)
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    observer.observe(target, { attributes: true, attributeFilter: ['style'] })
    sync()
    return () => observer.disconnect()
  }, [color, effect])

  return (
    <div className="sc-owner-tools" ref={ref}>
      <div className="sc-theme-preview hero-container" hidden aria-hidden="true" style={{ backgroundColor: color }} />
      <div className="sc-owner-actions">
        <a className="sc-owner-add" href="#sc-post-tools">게시글 추가 <span aria-hidden="true">↗</span></a>
        <details className="sc-design-menu">
          <summary>디자인 설정 <span aria-hidden="true">＋</span></summary>
          <div className="sc-design-panel">
            <span>지면색 · 간격 · 모서리</span>
            <ThemeColorEditor creatorName={creatorName} currentThemeColor={color} currentThemeEffect={effect} />
            {children}
            <Link href={`${base}/dashboard/settings`}>전체 설정 ↗</Link>
          </div>
        </details>
      </div>
      <a className="sc-add-shortcut" href="#sc-post-tools" aria-label="새 게시글 작성 위치로 이동">새 게시글 <span aria-hidden="true">＋</span></a>
    </div>
  )
}
