'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Check, ChevronLeft, ChevronRight, ImageOff, LayoutGrid, List, Pencil, Plus, Trash2, X } from 'lucide-react'

export type AtlasWipEntry = {
  id: string
  title: string
  period: string
  description: string
  fontClass: string
  fontStyle?: CSSProperties
  mediaUrl?: string | null
  projectId?: string | null
  projectTitle?: string
}

type AtlasWipTimelineProps = {
  entries: AtlasWipEntry[]
  heading: string
  layout: 'horizontal' | 'vertical'
  direction: 'asc' | 'desc'
  isOwner: boolean
  showHeading?: boolean
  busy?: boolean
  onLayoutChange: (value: 'horizontal' | 'vertical') => void
  onDirectionChange: (value: 'asc' | 'desc') => void
  onHeadingChange: (value: string) => void
  onAdd: () => void
  onEdit: (id: string) => void
  onDelete: (id: string) => void
  onMove: (id: string, targetId: string) => void
  onOpenProject?: (id: string) => void
}

type WipTransitionSnapshot = {
  height: number
  layout: 'horizontal' | 'vertical'
  direction: 'asc' | 'desc'
  cards: Map<string, { box: DOMRect; opacity: number; visible: boolean }>
}

function cardIsVisible(box: DOMRect, viewport: DOMRect, horizontal: boolean) {
  return box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth &&
    (!horizontal || (box.right > viewport.left && box.left < viewport.right))
}

function WipImage({ src, title }: { src: string; title: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  return (
    <div className="at-wip-media">
      {failedSrc === src ? (
        <div className="at-wip-media-fallback"><ImageOff size={22} aria-hidden="true" /><span>이미지를 불러오지 못했습니다</span></div>
      ) : (
        // Uploaded and externally hosted WIP images already use their original URLs.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={title} loading="lazy" decoding="async" onError={() => setFailedSrc(src)} />
      )}
    </div>
  )
}

export default function AtlasWipTimeline({
  entries, heading, layout, direction, isOwner, showHeading = true, busy = false,
  onLayoutChange, onDirectionChange, onHeadingChange, onAdd, onEdit, onDelete, onMove, onOpenProject,
}: AtlasWipTimelineProps) {
  const headingId = useId()
  const listId = useId()
  const scroller = useRef<HTMLOListElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const pendingTransition = useRef<WipTransitionSnapshot | null>(null)
  const animations = useRef<Animation[]>([])
  const [editingHeading, setEditingHeading] = useState(false)
  const [headingDraft, setHeadingDraft] = useState('')
  const [edges, setEdges] = useState({ previous: false, next: false })
  const horizontal = layout === 'horizontal'
  const entryOrder = entries.map(entry => entry.id).join('|')

  const cancelTransition = useCallback(() => {
    for (const animation of animations.current) animation.cancel()
    animations.current = []
    if (body.current) delete body.current.dataset.transitioning
  }, [])

  // Measure the currently painted cards before React changes their layout/order.
  // An interrupted transition starts here too, rather than snapping to its old endpoint.
  const prepareTransition = () => {
    const element = scroller.current
    const container = body.current
    if (!element || !container || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      pendingTransition.current = null
      cancelTransition()
      return
    }
    element.scrollTo({ left: element.scrollLeft, behavior: 'instant' })
    const viewport = element.getBoundingClientRect()
    const cards: WipTransitionSnapshot['cards'] = new Map()
    for (const card of element.querySelectorAll<HTMLElement>('[data-wip-entry]')) {
      const box = card.getBoundingClientRect()
      cards.set(card.dataset.wipEntry!, { box, opacity: Number(getComputedStyle(card).opacity), visible: cardIsVisible(box, viewport, horizontal) })
    }
    pendingTransition.current = { height: parseFloat(getComputedStyle(container).height), layout, direction, cards }
    cancelTransition()
  }

  useLayoutEffect(() => {
    const before = pendingTransition.current
    pendingTransition.current = null
    const element = scroller.current
    const container = body.current
    if (!before || !element || !container || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const layoutChanged = before.layout !== layout
    if (layoutChanged || before.direction !== direction) element.scrollTo({ left: 0, behavior: 'instant' })

    const duration = layoutChanged ? 480 : 420
    const timing: KeyframeAnimationOptions = { duration, easing: 'cubic-bezier(.22, .68, .24, 1)' }
    const viewport = element.getBoundingClientRect()
    const height = parseFloat(getComputedStyle(container).height)
    const nextAnimations: Animation[] = []
    const targets = Array.from(element.querySelectorAll<HTMLElement>('[data-wip-entry]'), card => ({ card, box: card.getBoundingClientRect() }))
    container.dataset.transitioning = 'true'

    for (const { card, box } of targets) {
      if (!cardIsVisible(box, viewport, horizontal)) continue
      const previous = before.cards.get(card.dataset.wipEntry!)
      const previousVisible = previous?.visible === true
      const dx = previousVisible ? previous.box.left - box.left : horizontal ? (direction === 'desc' ? 28 : -28) : 0
      const dy = previousVisible ? previous.box.top - box.top : horizontal ? 0 : 20
      // Long journals can reorder across thousands of pixels. Keep their motion local
      // and leave offscreen cards static instead of sweeping them across the viewport.
      const x = Math.max(-120, Math.min(120, dx))
      const y = Math.max(-80, Math.min(80, dy))
      const continuous = previousVisible && x === dx && y === dy && !layoutChanged
      nextAnimations.push(card.animate([
        { transform: `translate3d(${x}px, ${y}px, 0)`, opacity: continuous ? previous.opacity : Math.min(previous?.opacity ?? 1, .68) },
        { transform: 'translate3d(0, 0, 0)', opacity: 1 },
      ], timing))
    }
    if (Math.abs(before.height - height) > 1) {
      nextAnimations.push(container.animate([{ height: `${before.height}px` }, { height: `${height}px` }], timing))
    }
    animations.current = nextAnimations
    void Promise.all(nextAnimations.map(animation => animation.finished.catch(() => undefined))).then(() => {
      if (animations.current !== nextAnimations) return
      animations.current = []
      delete container.dataset.transitioning
    })
  }, [layout, direction, entryOrder, horizontal])

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const cancel = () => {
      pendingTransition.current = null
      cancelTransition()
    }
    const onMotionPreference = () => { if (media.matches) cancel() }
    media.addEventListener('change', onMotionPreference)
    window.addEventListener('resize', cancel)
    return () => {
      media.removeEventListener('change', onMotionPreference)
      window.removeEventListener('resize', cancel)
      cancel()
    }
  }, [cancelTransition])

  const changeLayout = (next: 'horizontal' | 'vertical') => {
    if (next === layout) return
    prepareTransition()
    onLayoutChange(next)
  }

  const changeDirection = (next: 'asc' | 'desc') => {
    if (next === direction) return
    prepareTransition()
    onDirectionChange(next)
  }

  const moveEntry = (id: string, targetId: string) => {
    prepareTransition()
    onMove(id, targetId)
  }

  useEffect(() => {
    const element = scroller.current
    if (!element || !horizontal) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const next = { previous: element.scrollLeft > 2, next: element.scrollLeft + element.clientWidth < element.scrollWidth - 2 }
        setEdges(previous => previous.previous === next.previous && previous.next === next.next ? previous : next)
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    for (const child of element.children) observer.observe(child)
    element.addEventListener('scroll', measure, { passive: true })
    measure()
    return () => { cancelAnimationFrame(frame); observer.disconnect(); element.removeEventListener('scroll', measure) }
  }, [entries, horizontal])

  const moveViewport = (move: 'previous' | 'next' | 'first' | 'last') => {
    const element = scroller.current
    if (!element) return
    const max = Math.max(0, element.scrollWidth - element.clientWidth)
    const viewportLeft = element.getBoundingClientRect().left
    const stops = Array.from(element.children, card => Math.min(max, card.getBoundingClientRect().left - viewportLeft + element.scrollLeft))
    const left = move === 'first' ? 0 : move === 'last' ? max : move === 'next'
      ? stops.find(stop => stop > element.scrollLeft + 2) ?? max
      : stops.findLast(stop => stop < element.scrollLeft - 2) ?? 0
    element.scrollTo({ left, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    if (!horizontal || event.target !== event.currentTarget) return
    const moves = { ArrowLeft: 'previous', ArrowRight: 'next', Home: 'first', End: 'last' } as const
    const move = moves[event.key as keyof typeof moves]
    if (move) { event.preventDefault(); moveViewport(move) }
  }

  const saveHeading = () => {
    onHeadingChange(headingDraft.trim().slice(0, 60))
    setEditingHeading(false)
  }

  return (
    <section className="at-wip" data-wip-timeline="atlas" data-layout={layout} aria-labelledby={headingId} aria-busy={busy}>
      <header className="at-wip-header">
        <div className="at-wip-heading">
          <span className="at-wip-eyebrow"><i aria-hidden="true" />WORK IN PROGRESS</span>
          {editingHeading && isOwner ? (
            <div className="at-wip-heading-editor">
              <label className="at-wip-sr-only" htmlFor={headingId}>작업 노트 제목</label>
              <input id={headingId} autoFocus value={headingDraft} maxLength={60} placeholder="작업 노트" disabled={busy} onChange={event => setHeadingDraft(event.target.value)} onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); saveHeading() }
                if (event.key === 'Escape') setEditingHeading(false)
              }} />
              <button type="button" className="at-wip-icon-button" aria-label="제목 저장" title="제목 저장" disabled={busy} onClick={saveHeading}><Check size={17} aria-hidden="true" /></button>
              <button type="button" className="at-wip-icon-button" aria-label="제목 수정 취소" title="취소" onClick={() => setEditingHeading(false)}><X size={17} aria-hidden="true" /></button>
            </div>
          ) : (
            <div className="at-wip-heading-row">
              <h2 id={headingId} className={!showHeading ? 'at-wip-sr-only' : undefined}>{heading || '작업 노트'}</h2>
              <span className="at-wip-count" aria-label={`${entries.length}개의 작업 기록`}>{String(entries.length).padStart(2, '0')}</span>
              {isOwner && <button type="button" className="at-wip-icon-button" aria-label="작업 노트 제목 바꾸기" title="제목 바꾸기" disabled={busy} onClick={() => { setHeadingDraft(heading); setEditingHeading(true) }}><Pencil size={14} aria-hidden="true" /></button>}
            </div>
          )}
        </div>
        <div className="at-wip-toolbar">
          <div className="at-wip-toggle" role="group" aria-label="작업 기록 배치">
            <button type="button" aria-pressed={horizontal} disabled={busy} onClick={() => changeLayout('horizontal')}><LayoutGrid size={15} aria-hidden="true" />가로</button>
            <button type="button" aria-pressed={!horizontal} disabled={busy} onClick={() => changeLayout('vertical')}><List size={15} aria-hidden="true" />세로</button>
          </div>
          <div className="at-wip-toggle" role="group" aria-label="작업 기록 표시 방향">
            <button type="button" aria-pressed={direction === 'asc'} disabled={busy} onClick={() => changeDirection('asc')}><ArrowUp size={14} aria-hidden="true" />정순</button>
            <button type="button" aria-pressed={direction === 'desc'} disabled={busy} onClick={() => changeDirection('desc')}><ArrowDown size={14} aria-hidden="true" />역순</button>
          </div>
          {isOwner && <button type="button" className="at-wip-add" disabled={busy} onClick={onAdd}><Plus size={16} aria-hidden="true" />기록 추가</button>}
        </div>
      </header>

      {entries.length === 0 ? (
        <div className="at-wip-empty">
          <span className="at-wip-empty-mark" aria-hidden="true">↗</span>
          <p>{isOwner ? '완성되기까지의 과정을 남겨보세요.' : '아직 등록된 작업 기록이 없습니다.'}</p>
          {isOwner && <button type="button" className="at-wip-add" disabled={busy} onClick={onAdd}><Plus size={16} aria-hidden="true" />첫 기록 추가</button>}
        </div>
      ) : (
        <div ref={body} className="at-wip-body">
          <ol id={listId} ref={scroller} className="at-wip-list" tabIndex={horizontal ? 0 : undefined} aria-label={`${heading || '작업 노트'} 기록 목록`} onKeyDown={onListKeyDown}>
            {entries.map((entry, index) => (
              <li key={entry.id} className="at-wip-item" data-wip-entry={entry.id}>
                <div className="at-wip-meta"><span className="at-wip-index">{String(index + 1).padStart(2, '0')}</span><span className="at-wip-period">{entry.period}</span><i className="at-wip-marker" aria-hidden="true" /></div>
                <article className="at-wip-card" data-has-media={Boolean(entry.mediaUrl)}>
                  {entry.mediaUrl && <WipImage src={entry.mediaUrl} title={entry.title} />}
                  <div className="at-wip-copy">
                    <h3>{entry.title}</h3>
                    {entry.description && <p className={`at-wip-description ${entry.fontClass}`} style={entry.fontStyle}>{entry.description}</p>}
                    {entry.projectId && onOpenProject && <button type="button" className="at-wip-project" onClick={() => onOpenProject(entry.projectId!)} aria-label={`${entry.projectTitle || entry.title} 프로젝트 보기`}><span>{entry.projectTitle || '프로젝트 보기'}</span><ArrowUpRight size={16} aria-hidden="true" /></button>}
                  </div>
                  {isOwner && <div className="at-wip-item-tools" aria-label={`${entry.title} 관리`}>
                    <button type="button" className="at-wip-edit" disabled={busy} onClick={() => onEdit(entry.id)} aria-label={`${entry.title} 수정`}><Pencil size={14} aria-hidden="true" />수정</button>
                    <div className="at-wip-order">
                      <button type="button" className="at-wip-icon-button" disabled={busy || index === 0} onClick={() => moveEntry(entry.id, entries[index - 1].id)} aria-label={`${entry.title} 앞 순서로 이동`} title="앞 순서로 이동">{horizontal ? <ArrowLeft size={15} aria-hidden="true" /> : <ArrowUp size={15} aria-hidden="true" />}</button>
                      <button type="button" className="at-wip-icon-button" disabled={busy || index === entries.length - 1} onClick={() => moveEntry(entry.id, entries[index + 1].id)} aria-label={`${entry.title} 뒤 순서로 이동`} title="뒤 순서로 이동">{horizontal ? <ArrowRight size={15} aria-hidden="true" /> : <ArrowDown size={15} aria-hidden="true" />}</button>
                    </div>
                    <button type="button" className="at-wip-icon-button at-wip-delete" disabled={busy} onClick={() => onDelete(entry.id)} aria-label={`${entry.title} 삭제`} title="기록 삭제"><Trash2 size={14} aria-hidden="true" /></button>
                  </div>}
                </article>
              </li>
            ))}
          </ol>
          {horizontal && <div className="at-wip-navigation">
            <span>{entries.length}개의 기록</span>
            <div><button type="button" className="at-wip-icon-button" aria-label="이전 작업 기록" aria-controls={listId} disabled={!edges.previous} onClick={() => moveViewport('previous')}><ChevronLeft size={19} aria-hidden="true" /></button><button type="button" className="at-wip-icon-button" aria-label="다음 작업 기록" aria-controls={listId} disabled={!edges.next} onClick={() => moveViewport('next')}><ChevronRight size={19} aria-hidden="true" /></button></div>
          </div>}
        </div>
      )}
    </section>
  )
}
