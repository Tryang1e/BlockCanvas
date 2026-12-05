'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import ThemeColorEditor from '@/components/creator/ThemeColorEditor'
import ThemeEffectEditor from '@/components/creator/ThemeEffectEditor'

/** Adapt the existing editors' live preview to Atlas's scoped theme variables. */
export default function AtlasOwnerBar({ creatorName, color, effect, children }: {
  creatorName: string
  color: string
  effect: string | null
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const pathname = usePathname()
  const base = pathname.startsWith('/sites/') ? `/sites/${encodeURIComponent(creatorName)}` : ''

  useEffect(() => {
    const template = root.current?.closest<HTMLElement>('.at-root')
    const colorTarget = root.current?.querySelector<HTMLElement>('.at-theme-preview')
    if (!template || !colorTarget) return
    const tokens = ['--card-corner-radius', '--section-corner-radius', '--editor-image-corner-radius', '--grid-gap']
    const syncDesign = () => tokens.forEach(token => {
      const value = document.documentElement.style.getPropertyValue(token)
      if (value) template.style.setProperty(token, value)
    })
    const syncColor = () => template.style.setProperty('--bc-theme', colorTarget.style.backgroundColor)
    const designObserver = new MutationObserver(syncDesign)
    const colorObserver = new MutationObserver(syncColor)
    designObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    colorObserver.observe(colorTarget, { attributes: true, attributeFilter: ['style'] })
    syncDesign()
    syncColor()
    return () => { designObserver.disconnect(); colorObserver.disconnect() }
  }, [color, effect])

  return (
    <div ref={root} className="at-owner-bar">
      <div className="at-theme-preview hero-container" hidden aria-hidden="true" style={{ backgroundColor: color }} />
      <details className="at-design-menu">
        <summary>디자인 설정 <span aria-hidden="true">＋</span></summary>
        <div className="at-design-panel">
          <div className="at-extra-effects relative">
            <span>추가 배경</span>
            <ThemeEffectEditor creatorName={creatorName} currentEffect={effect} />
          </div>
          <ThemeColorEditor creatorName={creatorName} currentThemeColor={color} currentThemeEffect={effect} />
          {children}
          <a href="#atlas-layout-settings" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open') }}>섹션·게시글 배치 / 열 수 ↓</a>
          <Link href={`${base}/dashboard/settings`}>전체 설정 ↗</Link>
        </div>
      </details>
    </div>
  )
}
