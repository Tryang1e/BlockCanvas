'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Menu, X } from 'lucide-react'
import { normalizeDashboardPath } from './DashboardNavLink'
import styles from './DashboardShell.module.css'

export default function DashboardMobileNav({
  shortcuts,
  shortcutHrefs,
  children,
  workspaceName,
}: {
  shortcuts: React.ReactNode
  shortcutHrefs: string[]
  children: React.ReactNode
  workspaceName: string
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const pathname = normalizeDashboardPath(usePathname() || '')
  const dialogId = useId()
  const titleId = useId()
  const isOtherPage = !shortcutHrefs.some((href) =>
    pathname === href || (href !== '/dashboard' && pathname.startsWith(`${href}/`)),
  )

  // The layout survives route changes; close its modal after navigation commits.
  useEffect(() => {
    dialogRef.current?.close()
  }, [pathname])

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)')
    const closeOnDesktop = () => { if (desktop.matches) dialogRef.current?.close() }
    desktop.addEventListener('change', closeOnDesktop)
    return () => desktop.removeEventListener('change', closeOnDesktop)
  }, [])

  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previousOverflow }
  }, [open])

  return (
    <>
      <nav className={styles.mobileBar} aria-label="대시보드 빠른 메뉴">
        {shortcuts}
        <button
          type="button"
          className={`${styles.mobileLink} ${open || isOtherPage ? styles.mobileActive : styles.mobileIdle}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={dialogId}
          onClick={() => {
            const dialog = dialogRef.current
            if (dialog && !dialog.open) {
              dialog.showModal()
              setOpen(true)
            }
          }}
        >
          <Menu size={20} aria-hidden="true" />
          <span>전체 메뉴</span>
        </button>
      </nav>

      <dialog
        id={dialogId}
        ref={dialogRef}
        className={styles.mobileDialog}
        aria-labelledby={titleId}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          const dialog = event.currentTarget
          if (event.target === dialog) {
            const bounds = dialog.getBoundingClientRect()
            if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
              dialog.close()
            }
          } else if ((event.target as HTMLElement).closest('a[aria-current="page"]')) {
            // An already-active link has no pathname change to close the panel for us.
            dialog.close()
          }
        }}
      >
        <div className={styles.dialogHeader}>
          <div>
            <h2 id={titleId}>전체 메뉴</h2>
            <p>{workspaceName}</p>
          </div>
          <button type="button" className={styles.closeButton} aria-label="전체 메뉴 닫기" onClick={() => dialogRef.current?.close()}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <nav className={styles.dialogNavigation} aria-label="대시보드 전체 메뉴">
          {children}
        </nav>
      </dialog>
    </>
  )
}
