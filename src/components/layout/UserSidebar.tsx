'use client'

import { useState, useRef, useEffect, useCallback, useId, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import dynamic from 'next/dynamic'
import Image from 'next/image'
import Link from 'next/link'
import { ArrowUpRight, BookOpen, ChevronDown, Globe2, HelpCircle, LayoutDashboard, Loader2, LogOut, Map, Settings2 } from 'lucide-react'

import { logout } from '@/app/actions/auth'
import { canManagePortfolio, roleLabel } from '@/lib/roles'
import styles from './UserSidebar.module.css'

const SupportFeedbackModal = dynamic(() => import('./SupportFeedbackModal'), { ssr: false })
const MENU_ITEMS = '[role="menuitem"]:not(:disabled)'

function focusMenuItem(menu: HTMLDivElement | null, target: HTMLElement | undefined) {
  if (!menu || !target) return
  target.focus({ preventScroll: true })

  // Keep keyboard focus visible inside the menu without scrolling the page behind it.
  const menuBounds = menu.getBoundingClientRect()
  const targetBounds = target.getBoundingClientRect()
  const visibleTop = menuBounds.top + menu.clientTop + 8
  const visibleBottom = menuBounds.top + menu.clientTop + menu.clientHeight - 8
  if (targetBounds.top < visibleTop) menu.scrollTop += targetBounds.top - visibleTop
  else if (targetBounds.bottom > visibleBottom) menu.scrollTop += targetBounds.bottom - visibleBottom
}

export default function UserSidebar({
  userName = '사용자 이름',
  userHandle = 'user_id',
  avatarUrl = '',
  userRole = 'creator',
}: {
  userName?: string
  userHandle?: string
  avatarUrl?: string
  isOwner?: boolean
  userRole?: string
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [isPresent, setIsPresent] = useState(false)
  const [isSupportFeedbackOpen, setIsSupportFeedbackOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const firstFocus = useRef<'first' | 'last'>('first')
  const menuId = useId()
  const hasPortfolioAccess = canManagePortfolio(userRole)

  const closeMenu = useCallback((restoreFocus = false) => {
    setIsOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  const openMenu = (focus: 'first' | 'last' = 'first') => {
    firstFocus.current = focus
    setIsPresent(true)
    setIsOpen(true)
  }

  useEffect(() => {
    if (isOpen || !isPresent) return
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 140
    const timer = window.setTimeout(() => setIsPresent(false), duration)
    return () => window.clearTimeout(timer)
  }, [isOpen, isPresent])

  useEffect(() => {
    if (!isOpen) return

    const positionMenu = () => {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const bounds = trigger.getBoundingClientRect()
      const width = Math.min(304, window.innerWidth - 24)
      const top = Math.max(12, Math.min(bounds.bottom + 10, window.innerHeight - 160))
      menu.style.width = `${width}px`
      menu.style.left = `${Math.max(12, Math.min(bounds.right - width, window.innerWidth - width - 12))}px`
      menu.style.top = `${top}px`
      menu.style.maxHeight = `${Math.max(120, window.innerHeight - top - 12)}px`
      menu.style.visibility = 'visible'
    }

    positionMenu()
    const items = menuRef.current?.querySelectorAll<HTMLElement>(MENU_ITEMS)
    const target = firstFocus.current === 'last' ? items?.[items.length - 1] : items?.[0]
    focusMenuItem(menuRef.current, target)

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) closeMenu()
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) closeMenu()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu(true)
      }
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', positionMenu)
    window.addEventListener('scroll', positionMenu, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', positionMenu)
      window.removeEventListener('scroll', positionMenu, true)
    }
  }, [isOpen, closeMenu])

  const handleMenuKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? [])
    const index = items.indexOf(document.activeElement as HTMLElement)
    let next = index
    if (event.key === 'ArrowDown') next = (index + 1) % items.length
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else if (event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      const outsideItems = Array.from(document.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'))
        .filter((element) => !menuRef.current?.contains(element) && element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[inert]'))
      const triggerIndex = outsideItems.indexOf(triggerRef.current as HTMLElement)
      const nextIndex = triggerIndex + (event.shiftKey ? -1 : 1)
      closeMenu()
      ;(outsideItems[nextIndex] ?? triggerRef.current)?.focus({ preventScroll: true })
      return
    } else return
    event.preventDefault()
    event.stopPropagation()
    focusMenuItem(menuRef.current, items[next])
  }

  const closeSupport = useCallback(() => {
    setIsSupportFeedbackOpen(false)
    requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
  }, [])

  // Resolve only while the client-side menu is present, preserving the current local port.
  const location = isPresent && typeof window !== 'undefined' ? window.location : null
  const isLocal = location && (location.hostname.includes('localhost') || location.hostname === '127.0.0.1')
  const baseDomain = isLocal ? `localhost${location.port ? `:${location.port}` : ''}` : 'craftopia.work'
  const rootUrl = `${location?.protocol ?? 'https:'}//${userHandle}.${baseDomain}`

  return (
    <div className={styles.root}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${userName} 계정 메뉴`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isPresent ? menuId : undefined}
        onClick={() => isOpen ? closeMenu(true) : openMenu()}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            event.stopPropagation()
            openMenu(event.key === 'ArrowUp' ? 'last' : 'first')
          }
        }}
        className={styles.trigger}
      >
        <span className={styles.triggerAvatar}>
          <Image src={avatarUrl || '/default_avatar.png'} alt="" fill sizes="36px" className={styles.avatarImage} unoptimized />
        </span>
        <ChevronDown size={12} strokeWidth={2} aria-hidden="true" className={styles.chevron} />
      </button>

      {isPresent && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`${userName} 계정 메뉴`}
          aria-orientation="vertical"
          data-state={isOpen ? 'open' : 'closed'}
          data-lenis-prevent
          inert={!isOpen}
          className={styles.menu}
          onKeyDown={handleMenuKeys}
        >
          <div className={styles.profile} role="presentation">
            <span className={styles.profileAvatar}>
              <Image src={avatarUrl || '/default_avatar.png'} alt="" fill sizes="42px" className={styles.avatarImage} unoptimized />
            </span>
            <div className={styles.profileText}>
              <strong>{userName}</strong>
              <span>@{userHandle}</span>
              <span className={styles.roleBadge}>{roleLabel(userRole)}</span>
            </div>
          </div>

          <div className={styles.menuGroup} role="group" aria-label="내 공간">
            <p className={styles.groupLabel} role="presentation">내 공간</p>
            <Link href={`${rootUrl}/dashboard`} role="menuitem" tabIndex={-1} onClick={() => closeMenu()} className={`${styles.menuItem} ${styles.primaryItem}`}>
              <LayoutDashboard size={18} aria-hidden="true" />
              <span>{hasPortfolioAccess ? '크리에이터 대시보드' : '대시보드'}</span>
              <ArrowUpRight size={15} className={styles.itemArrow} aria-hidden="true" />
            </Link>
            {hasPortfolioAccess && (
              <Link href={rootUrl} role="menuitem" tabIndex={-1} onClick={() => closeMenu()} className={styles.menuItem}>
                <Globe2 size={18} aria-hidden="true" />
                <span>내 포트폴리오</span>
                <ArrowUpRight size={15} className={styles.itemArrow} aria-hidden="true" />
              </Link>
            )}
            <Link href="/map" role="menuitem" tabIndex={-1} onClick={() => closeMenu()} className={styles.menuItem}>
              <Map size={18} aria-hidden="true" />
              <span>월드 지도</span>
              <ArrowUpRight size={15} className={styles.itemArrow} aria-hidden="true" />
            </Link>
          </div>

          <div className={styles.menuGroup} role="group" aria-label="계정 및 도움말">
            <p className={styles.groupLabel} role="presentation">계정 및 도움말</p>
            <Link href="/wiki" role="menuitem" tabIndex={-1} onClick={() => closeMenu()} className={styles.menuItem}>
              <BookOpen size={16} aria-hidden="true" /><span>위키 · 이용 가이드</span><ArrowUpRight size={14} aria-hidden="true" />
            </Link>
            <Link href={`${rootUrl}/dashboard/${hasPortfolioAccess ? 'settings' : 'account'}`} role="menuitem" tabIndex={-1} onClick={() => closeMenu()} className={styles.menuItem}>
              <Settings2 size={18} aria-hidden="true" />
              <span>{hasPortfolioAccess ? '설정' : '계정 및 보안 설정'}</span>
            </Link>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={styles.menuItem}
              onClick={() => {
                closeMenu(true)
                setIsSupportFeedbackOpen(true)
              }}
            >
              <HelpCircle size={18} aria-hidden="true" />
              <span>고객지원 및 의견 보내기</span>
            </button>
          </div>

          <div className={styles.menuFooter} role="presentation">
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={loggingOut}
              className={`${styles.menuItem} ${styles.logoutItem}`}
              onClick={async () => {
                setLoggingOut(true)
                try { await logout() } finally { setLoggingOut(false) }
              }}
            >
              {loggingOut ? <Loader2 size={17} className={styles.spinner} aria-hidden="true" /> : <LogOut size={17} aria-hidden="true" />}
              <span>{loggingOut ? '로그아웃 중…' : '로그아웃'}</span>
            </button>
          </div>
        </div>,
        document.body,
      )}

      {isSupportFeedbackOpen && <SupportFeedbackModal onClose={closeSupport} defaultName={userName} />}
    </div>
  )
}
