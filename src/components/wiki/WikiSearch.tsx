'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { searchWiki, WIKI_CATEGORIES, wikiHref, type WikiSearchEntry } from '@/lib/wiki/catalog'
import styles from './Wiki.module.css'

export default function WikiSearch({ entries }: { entries: WikiSearchEntry[] }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const router = useRouter()
  const results = searchWiki(entries, query)
  const displayed = query.trim() ? results.slice(0, 12) : entries.filter((entry) => ['getting-started', 'building', 'building/world-cloud', 'community/help'].includes(entry.slug))

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (open) {
      if (!dialog.current?.open) dialog.current?.showModal()
      input.current?.focus()
    } else if (dialog.current?.open) {
      dialog.current.close()
      trigger.current?.focus()
    }
  }, [open])

  useEffect(() => {
    if (open) document.getElementById(`wiki-search-result-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  return <>
    <button ref={trigger} type="button" className={styles.searchTrigger} onClick={() => setOpen(true)} aria-label="위키 검색" aria-haspopup="dialog">
      <Search size={17} aria-hidden="true" /><span>위키 검색</span><kbd>Ctrl K</kbd>
    </button>
    <dialog ref={dialog} className={styles.searchDialog} aria-labelledby="wiki-search-title" onCancel={() => setOpen(false)} onClick={(event) => { if (event.target === event.currentTarget) setOpen(false) }}>
      <div className={styles.searchDialogBody}>
        <h2 id="wiki-search-title" className={styles.srOnly}>위키 문서 검색</h2>
        <div className={styles.searchInputRow}>
          <Search size={20} aria-hidden="true" />
          <input ref={input} type="search" value={query} placeholder="예: 월드 백업, 계정 연결, 변경사항 저장" aria-label="검색어" role="combobox" aria-expanded="true" aria-controls="wiki-search-results" aria-activedescendant={displayed[active] ? `wiki-search-result-${active}` : undefined} autoComplete="off"
            onChange={(event) => { setQuery(event.target.value); setActive(0) }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Escape') {
                event.preventDefault()
                setOpen(false)
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                if (displayed.length) setActive((value) => (value + (event.key === 'ArrowDown' ? 1 : -1) + displayed.length) % displayed.length)
              } else if (event.key === 'Enter' && displayed[active]) {
                event.preventDefault()
                setOpen(false)
                router.push(wikiHref(displayed[active].slug))
              }
            }} />
          <button type="button" onClick={() => setOpen(false)} aria-label="검색 닫기"><X size={18} /></button>
        </div>
        <p className={styles.searchStatus} role="status">{query.trim() ? `${results.length}개의 문서를 찾았습니다${results.length > 12 ? ' · 관련도순으로 12개 표시' : ''}` : '자주 찾는 이용 안내'}</p>
        <div id="wiki-search-results" role="listbox" aria-label="검색 결과" className={styles.searchResults}>
          {displayed.map((entry, index) => <Link id={`wiki-search-result-${index}`} key={entry.slug} href={wikiHref(entry.slug)} role="option" aria-selected={active === index} className={styles.searchResult} onMouseEnter={() => setActive(index)} onClick={() => setOpen(false)}>
            <span><small>{WIKI_CATEGORIES.find((category) => category.id === entry.category)?.title}</small><strong>{entry.title}</strong><span>{entry.description}</span></span><ArrowUpRight size={18} aria-hidden="true" />
          </Link>)}
        </div>
        {query.trim() && results.length === 0 && <div className={styles.noResults}><strong>검색 결과가 없습니다.</strong><p>짧은 단어로 다시 검색해 보세요. 예: 백업, 플롯, 로그인</p><Link href="/wiki/community/help" onClick={() => setOpen(false)}>문제 해결과 문의 보기 <ArrowUpRight size={14} /></Link></div>}
        <p className={styles.searchHint}>↑ ↓ 이동 <span>Enter 문서 열기</span><span>Esc 닫기</span></p>
      </div>
    </dialog>
  </>
}
