'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ArrowUpRight, BookOpen, ChevronRight, Menu, X } from 'lucide-react'
import { WIKI_CATEGORIES, WIKI_PAGES, wikiHref } from '@/lib/wiki/catalog'
import styles from './Wiki.module.css'

export function WikiNavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname()
  return <nav className={styles.navLinks} aria-label="위키 문서">
    <Link href="/wiki" onClick={onNavigate} aria-current={pathname === '/wiki' ? 'page' : undefined} className={styles.navHome}><BookOpen size={16} />위키 홈</Link>
    {WIKI_CATEGORIES.map((category) => <div key={category.id} className={styles.navGroup}>
      <h2>{category.title}</h2>
      {WIKI_PAGES.filter((page) => page.category === category.id).map((page) => <Link key={page.slug} href={wikiHref(page.slug)} onClick={onNavigate} aria-current={pathname === wikiHref(page.slug) ? 'page' : undefined}><span>{page.title}</span><ChevronRight size={13} aria-hidden="true" /></Link>)}
    </div>)}
    <Link href="/" className={styles.navBack} onClick={onNavigate}>사이트로 돌아가기 <ArrowUpRight size={14} /></Link>
  </nav>
}

export default function WikiNavigation() {
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (open) {
      if (!dialog.current?.open) dialog.current?.showModal()
    } else if (dialog.current?.open) {
      dialog.current.close()
      button.current?.focus()
    }
  }, [open])

  return <>
    <button type="button" ref={button} className={styles.mobileNavButton} onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label="위키 메뉴 열기"><Menu size={20} /></button>
    <dialog ref={dialog} className={styles.mobileDialog} aria-labelledby="wiki-menu-title" onCancel={() => setOpen(false)} onClick={(event) => { if (event.target === event.currentTarget) setOpen(false) }}>
      <div className={styles.mobileDialogHeader}><strong id="wiki-menu-title">이용 가이드</strong><button type="button" onClick={() => setOpen(false)} aria-label="위키 메뉴 닫기"><X size={20} /></button></div>
      <WikiNavLinks onNavigate={() => setOpen(false)} />
    </dialog>
  </>
}
