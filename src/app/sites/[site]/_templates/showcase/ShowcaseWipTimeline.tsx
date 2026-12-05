'use client'

import { useEffect, useId, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, Check, GripVertical, ImageOff, Pencil, Plus, Trash2, X } from 'lucide-react'

export type ShowcaseWipEntry = {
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

export interface ShowcaseWipTimelineProps {
  entries: ShowcaseWipEntry[]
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

function JournalImage({ src, title }: { src: string; title: string }) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  return (
    <figure className="sc-journal-media">
      {failedSource === src ? (
        <div className="sc-journal-media-fallback" role="img" aria-label={`${title} · 이미지를 불러오지 못했습니다`}><ImageOff size={20} aria-hidden="true" /><span>이미지를 불러오지 못했습니다.</span></div>
      ) : (
        // Preserve the existing WIP attachment host policy and original URL.
        // eslint-disable-next-line @next/next/no-img-element
        <img className="sc-journal-image" src={src} alt={`${title}의 작업 과정`} loading="lazy" decoding="async" draggable={false} onError={() => setFailedSource(src)} />
      )}
    </figure>
  )
}

function JournalDescription({ entry }: { entry: ShowcaseWipEntry }) {
  // Only standalone web addresses become links; the stored description stays intact.
  const links: { href: string; label: string }[] = []
  const description = entry.description.split('\n').filter(line => {
    if (entry.mediaUrl || !/^https?:\/\/\S+$/i.test(line.trim())) return true
    try {
      const url = new URL(line.trim())
      if (url.username || url.password) return true
      links.push({ href: url.href, label: line.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '') })
      return false
    } catch { return true }
  }).join('\n').trim()
  return <>
    {description && <p className={`sc-journal-description ${entry.fontClass}`} style={entry.fontStyle}>{description}</p>}
    {links.length > 0 && <div className="sc-journal-links">{links.map((link, index) => <a key={`${link.href}-${index}`} href={link.href} target="_blank" rel="noopener noreferrer"><span>{link.label}</span><ArrowUpRight size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>)}</div>}
  </>
}

/** Presentation only. Storage, dates, editing and project routing stay with WipTimelineSection. */
export default function ShowcaseWipTimeline({
  entries, heading, layout, direction, isOwner, showHeading = true, busy = false,
  onLayoutChange, onDirectionChange, onHeadingChange, onAdd, onEdit, onDelete, onMove, onOpenProject,
}: ShowcaseWipTimelineProps) {
  const headingId = useId()
  const headingInputId = useId()
  const editHeadingButton = useRef<HTMLButtonElement>(null)
  const restoreHeadingFocus = useRef(false)
  const [editingHeading, setEditingHeading] = useState(false)
  const [headingDraft, setHeadingDraft] = useState('')
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)
  const photographic = layout === 'horizontal'
  const label = heading || '작업 기록'

  useEffect(() => {
    if (!editingHeading && restoreHeadingFocus.current) {
      restoreHeadingFocus.current = false
      editHeadingButton.current?.focus()
    }
  }, [editingHeading])

  const closeHeading = () => {
    restoreHeadingFocus.current = true
    setEditingHeading(false)
  }
  const saveHeading = () => {
    if (busy) return
    onHeadingChange(headingDraft.trim().slice(0, 60))
    closeHeading()
  }
  const clearDrag = () => { setDraggingId(null); setDropId(null) }
  const drop = (event: DragEvent<HTMLLIElement>, targetId: string) => {
    if (!isOwner || busy) return
    const sourceId = draggingId || event.dataTransfer.getData('text/plain')
    if (!entries.some(entry => entry.id === sourceId) || sourceId === targetId) { clearDrag(); return }
    event.preventDefault()
    event.stopPropagation()
    clearDrag()
    onMove(sourceId, targetId)
  }

  return (
    <section className="sc-journal" data-sc-journal data-layout={layout} data-direction={direction} aria-labelledby={headingId} aria-busy={busy}>
      <header className="sc-journal-header">
        <div className="sc-journal-heading">
          <span className="sc-journal-eyebrow">WORK IN PROGRESS</span>
          {editingHeading && isOwner ? <div className="sc-journal-heading-editor">
            <label className="sr-only" htmlFor={headingInputId}>작업 기록 제목</label>
            <input id={headingInputId} autoFocus value={headingDraft} maxLength={60} placeholder="작업 기록" disabled={busy} onChange={event => setHeadingDraft(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); saveHeading() }
              if (event.key === 'Escape') { event.preventDefault(); closeHeading() }
            }} />
            <button type="button" className="sc-journal-icon-button" disabled={busy} onClick={saveHeading} aria-label="작업 기록 제목 저장"><Check size={17} aria-hidden="true" /></button>
            <button type="button" className="sc-journal-icon-button" onClick={closeHeading} aria-label="제목 수정 취소"><X size={17} aria-hidden="true" /></button>
            <h2 id={headingId} className="sr-only">{label}</h2>
          </div> : <div className="sc-journal-heading-row">
            <h2 id={headingId} className={showHeading ? undefined : 'sr-only'}>{label}</h2>
            <span className="sc-journal-count" aria-label={`${entries.length}개의 작업 기록`}>{String(entries.length).padStart(2, '0')}</span>
            {isOwner && <button ref={editHeadingButton} type="button" className="sc-journal-icon-button" disabled={busy} aria-label="작업 기록 제목 바꾸기" onClick={() => { setHeadingDraft(heading); setEditingHeading(true) }}><Pencil size={14} aria-hidden="true" /></button>}
          </div>}
        </div>
        <div className="sc-journal-toolbar">
          <div className="sc-journal-control" role="group" aria-label="작업 기록 배치">
            <button type="button" aria-pressed={photographic} disabled={busy} onClick={() => { if (!photographic) onLayoutChange('horizontal') }}>{isOwner ? '사진 중심' : 'Images'}</button>
            <button type="button" aria-pressed={!photographic} disabled={busy} onClick={() => { if (photographic) onLayoutChange('vertical') }}>{isOwner ? '목록' : 'List'}</button>
          </div>
          <div className="sc-journal-control" role="group" aria-label="작업 기록 표시 방향">
            <button type="button" aria-pressed={direction === 'asc'} disabled={busy} onClick={() => { if (direction !== 'asc') onDirectionChange('asc') }}>{isOwner ? '정방향 ↑' : 'Forward ↑'}</button>
            <button type="button" aria-pressed={direction === 'desc'} disabled={busy} onClick={() => { if (direction !== 'desc') onDirectionChange('desc') }}>{isOwner ? '역방향 ↓' : 'Reverse ↓'}</button>
          </div>
          {isOwner && <button className="sc-journal-add" type="button" disabled={busy} onClick={onAdd}><Plus size={15} aria-hidden="true" />기록 추가</button>}
        </div>
        <span className="sc-journal-rule" data-sc-rule aria-hidden="true" />
      </header>
      {entries.length === 0 ? <div className="sc-journal-empty"><p>아직 작업 기록이 없습니다.</p>{isOwner && <button className="sc-journal-add" type="button" disabled={busy} onClick={onAdd}><Plus size={15} aria-hidden="true" />첫 기록 추가</button>}</div> : <ol className="sc-journal-list">
        {entries.map((entry, index) => <li key={entry.id} className={`sc-journal-item${draggingId === entry.id ? ' is-dragging' : ''}${dropId === entry.id && draggingId !== entry.id ? ' is-drop-target' : ''}`} data-sc-journal-entry={entry.id} data-has-media={Boolean(entry.mediaUrl)} onDragOver={event => {
          if (!isOwner || busy || !draggingId || draggingId === entry.id) return
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropId(entry.id)
        }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropId(null) }} onDrop={event => drop(event, entry.id)}>
          <span className="sc-journal-node" data-sc-journal-node aria-hidden="true"><i /></span>
          <div className="sc-journal-meta">
            <span className="sc-journal-period">{entry.period}</span>
            {entry.mediaUrl && <span className="sc-journal-index"><span>ENTRY</span>{String(index + 1).padStart(2, '0')}</span>}
          </div>
          <article className="sc-journal-entry" data-sc-reveal>
            {entry.mediaUrl && <JournalImage src={entry.mediaUrl} title={entry.title} />}
            <div className="sc-journal-copy">
              <div className="sc-journal-text-heading">
                <h3>{entry.title}</h3>
                {!entry.mediaUrl && <span className="sc-journal-item-mark" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>}
              </div>
              {entry.description && <JournalDescription entry={entry} />}
              {entry.projectId && onOpenProject && <button className="sc-journal-project" type="button" onClick={() => onOpenProject(entry.projectId!)}><span>{entry.projectTitle || '연결된 작품 보기'}</span><ArrowUpRight size={15} aria-hidden="true" /></button>}
              {isOwner && <div className="sc-journal-item-tools" aria-label={`${entry.title} 관리`}>
                <button className="sc-journal-edit" type="button" disabled={busy} onClick={() => onEdit(entry.id)} aria-label={`${entry.title} 수정`}><Pencil size={14} aria-hidden="true" />수정</button>
                <div className="sc-journal-order" role="group" aria-label={`${entry.title} 순서 변경`}>
                  <button className="sc-journal-icon-button" type="button" disabled={busy || index === 0} onClick={() => onMove(entry.id, entries[index - 1].id)} aria-label={`${entry.title} 앞 순서로 이동`}><ArrowUp size={15} aria-hidden="true" /></button>
                  <button className="sc-journal-icon-button" type="button" disabled={busy || index === entries.length - 1} onClick={() => onMove(entry.id, entries[index + 1].id)} aria-label={`${entry.title} 뒤 순서로 이동`}><ArrowDown size={15} aria-hidden="true" /></button>
                  <button className="sc-journal-drag sc-journal-icon-button" type="button" draggable={!busy} disabled={busy} aria-label={`${entry.title} 끌어서 순서 바꾸기`} title="끌어서 순서 바꾸기 · 키보드는 앞/뒤 순서 버튼 사용" onPointerDown={event => event.stopPropagation()} onDragStart={event => {
                    event.stopPropagation(); setDraggingId(entry.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', entry.id)
                  }} onDragEnd={clearDrag}><GripVertical size={15} aria-hidden="true" /></button>
                </div>
                <button className="sc-journal-delete sc-journal-icon-button" type="button" disabled={busy} onClick={() => onDelete(entry.id)} aria-label={`${entry.title} 삭제`}><Trash2 size={14} aria-hidden="true" /></button>
              </div>}
            </div>
          </article>
        </li>)}
      </ol>}
      <p className="sr-only" role="status" aria-live="polite">{entries.length}개의 작업 기록 · {photographic ? '사진 중심' : '목록'} 보기 · {direction === 'asc' ? '정방향' : '역방향'}</p>
    </section>
  )
}
