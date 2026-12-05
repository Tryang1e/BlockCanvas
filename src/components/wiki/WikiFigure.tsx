'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Expand, Minimize2, X, ZoomIn } from 'lucide-react'
import { WIKI_MEDIA_SIZES } from '@/lib/wiki/media'
import styles from './Wiki.module.css'

type Props = { src: string; alt: string; title?: string }

function outsideDialog(dialog: HTMLDialogElement, x: number, y: number) {
  const bounds = dialog.getBoundingClientRect()
  return x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom
}

export default function WikiFigure({ src, alt, title }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const pointerStartedOutside = useRef(false)
  const [open, setOpen] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const dialogId = useId()
  const headingId = useId()
  const captionId = useId()
  const caption = title?.trim() || alt
  const dimensions = WIKI_MEDIA_SIZES[src]

  useEffect(() => {
    if (!open) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previousOverflow }
  }, [open])

  function showImage() {
    const element = dialog.current
    if (!element || element.open) return
    setEnlarged(window.matchMedia('(max-width: 760px)').matches)
    setOpen(true)
    pointerStartedOutside.current = false
    element.showModal()
    closeButton.current?.focus({ preventScroll: true })
    if (viewport.current) {
      viewport.current.scrollTop = 0
      viewport.current.scrollLeft = 0
    }
  }

  return <>
    <figure className={styles.figure}>
      <button ref={trigger} type="button" className={styles.figurePreview} aria-haspopup="dialog" aria-expanded={open} aria-controls={dialogId} onClick={showImage}>
        {/* Document screenshots and SVGs have varying dimensions; keep their native aspect ratios. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} width={dimensions?.width} height={dimensions?.height} loading="lazy" decoding="async" />
        <span className={styles.figureAction}><Expand size={14} aria-hidden="true" />화면 크게 보기</span>
      </button>
      {caption && <figcaption className={styles.figureCaption}>{caption}</figcaption>}
    </figure>

    <dialog
      ref={dialog}
      id={dialogId}
      className={styles.figureDialog}
      aria-labelledby={headingId}
      aria-describedby={caption ? captionId : undefined}
      onClose={() => {
        setOpen(false)
        pointerStartedOutside.current = false
        if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        pointerStartedOutside.current = event.target === event.currentTarget && outsideDialog(event.currentTarget, event.clientX, event.clientY)
      }}
      onPointerCancel={() => { pointerStartedOutside.current = false }}
      onClick={(event) => {
        const close = pointerStartedOutside.current && event.target === event.currentTarget && outsideDialog(event.currentTarget, event.clientX, event.clientY)
        pointerStartedOutside.current = false
        if (close) event.currentTarget.close()
      }}
    >
      <div className={styles.figureDialogHeader}>
        <h2 id={headingId} className={styles.figureDialogTitle}>화면 크게 보기</h2>
        <button ref={closeButton} type="button" className={styles.figureClose} onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" />닫기</button>
      </div>
      {caption && <p id={captionId} className={styles.figureDialogCaption}>{caption}</p>}
      <div className={styles.figureToolbar}>
        <button type="button" onClick={() => setEnlarged((value) => !value)}>
          {enlarged ? <Minimize2 size={15} aria-hidden="true" /> : <ZoomIn size={15} aria-hidden="true" />}
          {enlarged ? '너비에 맞추기' : '더 크게 보기'}
        </button>
        <span>{enlarged ? '이미지를 좌우로 움직이며 자세히 살펴보세요.' : '작은 글씨는 더 크게 볼 수 있어요.'}</span>
      </div>
      <div ref={viewport} className={styles.figureViewport} data-enlarged={enlarged || undefined} tabIndex={0} role="region" aria-label="안내 이미지, 스크롤해서 보기">
        {open && (
          // Full-size document images must remain scrollable without resizing their source files.
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.figureFullImage} src={src} alt={alt} decoding="async" />
        )}
      </div>
    </dialog>
  </>
}
