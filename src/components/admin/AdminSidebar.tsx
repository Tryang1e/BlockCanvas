'use client'

import { useEffect, useId, useRef, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { usePathname } from 'next/navigation'
import { ArrowLeft, ChevronDown, Menu, Search, ShieldCheck, X } from 'lucide-react'
import { roleLabel } from '@/lib/roles'
import { ADMIN_NAV, resolveActiveHref } from './nav'
import styles from './AdminSidebar.module.css'

// Authorization remains in the server layout and pages; these props only control visibility.
function NavList({ canSuper, pathname, query, onQueryChange, onNavigate }: {
  canSuper: boolean
  pathname: string
  query: string
  onQueryChange: (value: string) => void
  onNavigate?: () => void
}) {
  const id = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const [expansion, setExpansion] = useState<{ pathname: string; groups: Record<string, boolean> }>({ pathname, groups: {} })
  const activeHref = resolveActiveHref(pathname)
  const visibleGroups = ADMIN_NAV.map((group) => ({ ...group, items: group.items.filter((item) => !item.super || canSuper) })).filter((group) => group.items.length > 0)
  const currentGroup = visibleGroups.find((group) => group.items.some((item) => item.href === activeHref))
  const currentItem = currentGroup?.items.find((item) => item.href === activeHref)
  const terms = query.normalize('NFKC').toLocaleLowerCase('ko').trim().split(/\s+/).filter(Boolean)
  const groups = visibleGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => terms.every((term) => `${group.label} ${item.label}`.normalize('NFKC').toLocaleLowerCase('ko').includes(term))),
  })).filter((group) => group.items.length > 0)
  const resultCount = groups.reduce((count, group) => count + group.items.length, 0)

  function clearSearch() {
    onQueryChange('')
    searchInput.current?.focus()
  }

  return <div className={styles.navigationBody}>
    <div className={styles.searchArea}>
      <label htmlFor={`${id}-search`} className={styles.searchLabel}>메뉴 찾기</label>
      <div className={styles.searchField}>
        <Search size={16} aria-hidden="true" />
        <input ref={searchInput} id={`${id}-search`} type="search" value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="메뉴 이름으로 검색" autoComplete="off" spellCheck={false} />
        {query && <button type="button" onClick={clearSearch} aria-label="메뉴 검색 지우기"><X size={15} aria-hidden="true" /></button>}
      </div>
      {terms.length > 0 && <p className={styles.searchStatus} role="status">{resultCount}개 메뉴</p>}
    </div>
    <div className={styles.currentLocation}>
      <span>현재 위치{currentGroup ? ` · ${currentGroup.label}` : ''}</span>
      <strong>{currentItem?.label || '관리자 페이지'}</strong>
    </div>
    <nav className={styles.navigation} aria-label="관리자 메뉴">
      {groups.map((group, index) => {
        const expanded = terms.length > 0 || ((expansion.pathname === pathname ? expansion.groups[group.label] : undefined) ?? group.label === (currentGroup?.label || visibleGroups[0]?.label))
        const contentId = `${id}-group-${index}`
        const heading = <><span>{group.label}</span><span className={styles.groupCount}>{group.items.length}</span><ChevronDown className={styles.groupChevron} size={14} aria-hidden="true" /></>
        return <section className={styles.group} key={group.label} aria-labelledby={`${contentId}-title`}>
          <h2 id={`${contentId}-title`} className={styles.groupTitle}>
            {terms.length > 0 ? <span className={styles.groupHeading} data-expanded>{heading}</span> : <button
              type="button"
              className={styles.groupHeading}
              aria-expanded={expanded}
              aria-controls={contentId}
              data-expanded={expanded || undefined}
              onClick={() => setExpansion((previous) => ({ pathname, groups: { ...(previous.pathname === pathname ? previous.groups : {}), [group.label]: !expanded } }))}
            >{heading}</button>}
          </h2>
          <ul id={contentId} className={styles.items} hidden={!expanded}>
            {group.items.map((item) => {
              const active = item.href === activeHref
              const Icon = item.icon
              return <li key={item.href}>
                <Link href={item.href} prefetch={false} onNavigate={onNavigate} aria-current={active ? 'page' : undefined} className={styles.navLink}>
                  <Icon size={17} className={styles.navIcon} aria-hidden="true" />
                  <span className={styles.itemLabel}>{item.label}</span>
                  {item.super && <span className={styles.superIcon} title="최종 관리자 전용"><ShieldCheck size={13} aria-hidden="true" /><span className={styles.srOnly}>최종 관리자 전용</span></span>}
                </Link>
              </li>
            })}
          </ul>
        </section>
      })}
      {resultCount === 0 && <div className={styles.noResults}><Search size={20} aria-hidden="true" /><p>일치하는 메뉴가 없어요.</p><button type="button" onClick={clearSearch}>검색 지우기</button></div>}
    </nav>
  </div>
}

function Brand({ onNavigate }: { onNavigate?: () => void }) {
  return <Link href="/adminpage" prefetch={false} className={styles.brand} aria-label="관리자 대시보드" onNavigate={onNavigate}>
    <Image src="/logo_text.png" alt="BLOCK CANVAS" width={133} height={16} className={styles.logo} />
    <span>Admin</span>
  </Link>
}

function ViewerCard({ viewerName, viewerRole, onNavigate }: { viewerName: string; viewerRole: string; onNavigate?: () => void }) {
  return <footer className={styles.footer}>
    <Link href="/" prefetch={false} className={styles.returnLink} onNavigate={onNavigate}><ArrowLeft size={16} aria-hidden="true" />사이트로 돌아가기</Link>
    <div className={styles.viewer}>
      <span className={styles.avatar} aria-hidden="true">{(viewerName || 'A').charAt(0).toUpperCase()}</span>
      <div className={styles.viewerText}><p>{viewerName}</p><span>{roleLabel(viewerRole)}</span></div>
    </div>
  </footer>
}

function isOutside(dialog: HTMLDialogElement, x: number, y: number) {
  const bounds = dialog.getBoundingClientRect()
  return x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom
}

export default function AdminSidebar({ canSuper, viewerName, viewerRole }: { canSuper: boolean; viewerName: string; viewerRole: string }) {
  const pathname = usePathname() || '/adminpage'
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const pointerStartedOutside = useRef(false)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const desktop = window.matchMedia('(min-width: 1024px)')
    const closeOnDesktop = () => { if (desktop.matches) dialog.current?.close() }
    desktop.addEventListener('change', closeOnDesktop)
    closeOnDesktop()
    return () => {
      document.body.style.overflow = previousOverflow
      desktop.removeEventListener('change', closeOnDesktop)
    }
  }, [open])

  useEffect(() => {
    if (dialog.current?.open) dialog.current.close()
  }, [pathname])

  function closeMenu() { dialog.current?.close() }

  function openMenu() {
    if (!dialog.current || dialog.current.open) return
    pointerStartedOutside.current = false
    dialog.current.showModal()
    setOpen(true)
    closeButton.current?.focus({ preventScroll: true })
  }

  const navigationProps = { canSuper, pathname, query, onQueryChange: setQuery }

  return <>
    <aside className={styles.desktopSidebar} aria-label="관리자 탐색">
      <div className={styles.desktopBrand}><Brand /></div>
      <NavList {...navigationProps} />
      <ViewerCard viewerName={viewerName} viewerRole={viewerRole} />
    </aside>

    <div className={styles.mobileHeader}>
      <button ref={trigger} type="button" className={styles.iconButton} onClick={openMenu} aria-label="관리자 메뉴 열기" aria-haspopup="dialog" aria-expanded={open} aria-controls={`${id}-dialog`}><Menu size={21} aria-hidden="true" /></button>
      <Brand />
    </div>

    <dialog
      ref={dialog}
      id={`${id}-dialog`}
      className={styles.mobileDialog}
      aria-labelledby={`${id}-title`}
      onClose={() => {
        setOpen(false)
        pointerStartedOutside.current = false
        if (trigger.current?.isConnected && !window.matchMedia('(min-width: 1024px)').matches) trigger.current.focus({ preventScroll: true })
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          closeMenu()
        }
      }}
      onPointerDown={(event) => { pointerStartedOutside.current = event.target === event.currentTarget && isOutside(event.currentTarget, event.clientX, event.clientY) }}
      onPointerCancel={() => { pointerStartedOutside.current = false }}
      onClick={(event) => {
        const shouldClose = pointerStartedOutside.current && event.target === event.currentTarget && isOutside(event.currentTarget, event.clientX, event.clientY)
        pointerStartedOutside.current = false
        if (shouldClose) closeMenu()
      }}
    >
      <h2 id={`${id}-title`} className={styles.srOnly}>관리자 메뉴</h2>
      <div className={styles.drawerHeader}><Brand onNavigate={closeMenu} /><button ref={closeButton} type="button" className={styles.iconButton} onClick={closeMenu} aria-label="관리자 메뉴 닫기"><X size={20} aria-hidden="true" /></button></div>
      <NavList {...navigationProps} onNavigate={closeMenu} />
      <ViewerCard viewerName={viewerName} viewerRole={viewerRole} onNavigate={closeMenu} />
    </dialog>
  </>
}
