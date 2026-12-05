'use client'

import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, Expand, Minimize2, Pause, Play, X, ZoomIn } from 'lucide-react'
import styles from './WikiScreenTour.module.css'

type Point = { x: number; y: number }
export type WikiTour = {
  id: string
  title: string
  description?: string
  tone?: 'neutral' | 'plots' | 'schematic' | 'world'
  steps: Array<{
    title: string
    description: string
    image: { src: string; width: number; height: number; alt: string }
    target: Point & { width: number; height: number }
    gesture?: 'click' | 'drag' | 'type' | 'scroll'
    dragMode?: 'selection' | 'move'
    from?: Point
    to?: Point
    href?: string
    linkLabel?: string
  }>
}
type TourStep = WikiTour['steps'][number]
const gestureLabels = { click: '클릭 위치', drag: '드래그 경로', type: '입력 위치', scroll: '스크롤 방향' }
const STEP_DURATION = 5000

export default function WikiScreenTour({ tour }: { tour: WikiTour }) {
  return tour.steps.length ? <ScreenTour key={tour.id} tour={tour} /> : null
}

function ScreenTour({ tour }: { tour: WikiTour }) {
  const viewport = useRef<HTMLDivElement>(null)
  const scene = useRef<HTMLDivElement>(null)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const tabList = useRef<HTMLDivElement>(null)
  const playbackButton = useRef<HTMLButtonElement>(null)
  const playbackIntent = useRef<boolean | null>(null)
  const inView = useRef(false)
  const canAnimate = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const zoomTrigger = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const zoomViewport = useRef<HTMLDivElement>(null)
  const zoomScene = useRef<HTMLDivElement>(null)
  const backdropPointer = useRef(false)
  const [selected, setSelected] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [stepDuration, setStepDuration] = useState(STEP_DURATION)
  const [motionAllowed, setMotionAllowed] = useState<boolean | null>(null)
  const [cueActive, setCueActive] = useState(false)
  const [cueRun, setCueRun] = useState(0)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const id = useId()
  const index = Math.min(selected, tour.steps.length - 1)
  const step = tour.steps[index]

  const pause = useCallback(() => {
    setPlaying(false)
    setCueActive(false)
  }, [])

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updatePreference = () => {
      canAnimate.current = !preference.matches
      setMotionAllowed(!preference.matches)
      if (preference.matches) pause()
    }
    const updateVisibility = () => { if (document.hidden) pause() }
    const setVisible = (visible: boolean) => { inView.current = visible; if (!visible) pause() }
    const checkViewport = () => {
      const rect = element.getBoundingClientRect()
      setVisible(rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight)
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting && entry.intersectionRatio >= 0.15),
      { threshold: [0, 0.15] },
    )
    if (observer) observer.observe(element)
    else {
      window.addEventListener('scroll', checkViewport, { passive: true, capture: true })
      window.addEventListener('resize', checkViewport)
    }
    const initial = window.setTimeout(() => { updatePreference(); if (!observer) checkViewport() }, 0)
    preference.addEventListener('change', updatePreference)
    document.addEventListener('visibilitychange', updateVisibility)
    window.addEventListener('blur', pause)
    return () => {
      window.clearTimeout(initial)
      observer?.disconnect()
      preference.removeEventListener('change', updatePreference)
      document.removeEventListener('visibilitychange', updateVisibility)
      window.removeEventListener('blur', pause)
      window.removeEventListener('scroll', checkViewport, true)
      window.removeEventListener('resize', checkViewport)
    }
  }, [pause])

  useEffect(() => {
    if (!playing || motionAllowed !== true) return
    const timer = window.setTimeout(() => {
      if (document.hidden || !inView.current || !canAnimate.current || index === tour.steps.length - 1) { pause(); return }
      setSelected(index + 1)
      setCueRun(value => value + 1)
      setCueActive(true)
    }, stepDuration)
    return () => window.clearTimeout(timer)
  }, [playing, motionAllowed, index, tour.steps.length, stepDuration, pause])

  useEffect(() => {
    if (!playing) return
    const onInput = (event: Event) => {
      const playbackTarget = playbackButton.current?.contains(event.target as Node)
      if (playbackTarget && (event.type === 'pointerdown' || event.type === 'touchstart')) return
      if (playbackTarget && event instanceof window.KeyboardEvent && (event.key === 'Enter' || event.key === ' ')) return
      if (playbackTarget && event.type === 'focusin' && playbackIntent.current !== null) return
      pause()
    }
    document.addEventListener('pointerdown', onInput, true)
    document.addEventListener('touchstart', onInput, { passive: true, capture: true })
    document.addEventListener('wheel', onInput, { passive: true, capture: true })
    document.addEventListener('keydown', onInput, true)
    document.addEventListener('focusin', onInput, true)
    return () => {
      document.removeEventListener('pointerdown', onInput, true)
      document.removeEventListener('touchstart', onInput, true)
      document.removeEventListener('wheel', onInput, true)
      document.removeEventListener('keydown', onInput, true)
      document.removeEventListener('focusin', onInput, true)
    }
  }, [playing, pause])

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => revealTarget(viewport.current, scene.current, step))
    return () => window.cancelAnimationFrame(frame)
  }, [index, step])

  useEffect(() => {
    if (!zoomOpen) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const frame = window.requestAnimationFrame(() => revealTarget(zoomViewport.current, zoomScene.current, step))
    return () => { document.body.style.overflow = previous; window.cancelAnimationFrame(frame) }
  }, [zoomOpen, enlarged, step])

  function choose(next: number) {
    pause()
    if (next < 0 || next >= tour.steps.length) return
    setSelected(next)
    setCueRun(value => value + 1)
    setCueActive(canAnimate.current && inView.current && !document.hidden)
  }

  function togglePlayback() {
    const wasPlaying = playbackIntent.current ?? playing
    playbackIntent.current = null
    if (wasPlaying) { pause(); return }
    if (!canAnimate.current || !inView.current || document.hidden) return
    setSelected(0)
    setCueRun(value => value + 1)
    setCueActive(true)
    setPlaying(true)
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, current: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let next: number
    if (event.key === 'ArrowRight') next = (current + 1) % tour.steps.length
    else if (event.key === 'ArrowLeft') next = (current + tour.steps.length - 1) % tour.steps.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tour.steps.length - 1
    else return
    event.preventDefault()
    choose(next)
    const button = tabs.current[next]
    const list = tabList.current
    button?.focus({ preventScroll: true })
    if (button && list) {
      const buttonRect = button.getBoundingClientRect(), listRect = list.getBoundingClientRect()
      if (buttonRect.left < listRect.left) list.scrollLeft += buttonRect.left - listRect.left
      else if (buttonRect.right > listRect.right) list.scrollLeft += buttonRect.right - listRect.right
    }
  }

  function showZoom() {
    pause()
    if (!dialog.current || dialog.current.open) return
    setEnlarged(window.matchMedia('(max-width: 640px)').matches)
    setZoomOpen(true)
    backdropPointer.current = false
    dialog.current.showModal()
    closeButton.current?.focus({ preventScroll: true })
  }

  return <section id={`guide-${tour.id}`} className={styles.tour} data-wiki-screen-tour={tour.id} data-tone={tour.tone || 'neutral'} aria-labelledby={`${id}-title`} onFocusCapture={event => {
    if (playbackIntent.current !== null && playbackButton.current?.contains(event.target)) return
    pause()
  }}>
    <header className={styles.header}>
      <p id={`${id}-title`} className={styles.title}>{tour.title}</p>
      {tour.description && <p className={styles.intro}>{tour.description}</p>}
      <p className={styles.note}>안내 예시 · 실제 정보는 변경되지 않습니다.</p>
    </header>

    <div ref={tabList} className={styles.steps} role="tablist" aria-label={`${tour.title} 단계`} aria-orientation="horizontal">
      {tour.steps.map((item, itemIndex) => <button key={itemIndex} ref={element => { tabs.current[itemIndex] = element }} id={`${id}-step-${itemIndex}`} type="button" role="tab" aria-selected={index === itemIndex} aria-controls={`${id}-panel`} tabIndex={index === itemIndex ? 0 : -1} onClick={() => choose(itemIndex)} onKeyDown={event => onTabKey(event, itemIndex)}>
        <span className={styles.stepNumber} aria-hidden="true">{itemIndex + 1}</span>{item.title}
      </button>)}
    </div>

    <div className={styles.controls}>
      <div className={styles.pagination}>
        <button type="button" className={styles.control} aria-disabled={index === 0} onClick={() => choose(index - 1)}><ArrowLeft size={15} aria-hidden="true" />이전</button>
        <button type="button" className={styles.control} aria-disabled={index === tour.steps.length - 1} onClick={() => choose(index + 1)}>다음<ArrowRight size={15} aria-hidden="true" /></button>
      </div>
      <div className={styles.playbackControls}>
        <label className={styles.speed}><span>재생 속도</span><select value={stepDuration} disabled={motionAllowed !== true} onChange={event => { pause(); setStepDuration(Number(event.target.value)) }}><option value={5000}>기본 · 5초</option><option value={8000}>천천히 · 8초</option><option value={3000}>빠르게 · 3초</option></select></label>
        <button ref={playbackButton} type="button" className={styles.control} disabled={motionAllowed !== true} aria-pressed={playing} aria-label={playing ? '안내 재생 정지' : '안내 처음부터 자동 재생'} onPointerDown={event => { if (event.button === 0) playbackIntent.current = playing }} onPointerCancel={() => { playbackIntent.current = null }} onPointerLeave={() => { playbackIntent.current = null }} onBlur={() => { playbackIntent.current = null }} onClick={togglePlayback}>
          {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}{playing ? '정지' : '처음부터 재생'}
        </button>
      </div>
    </div>
    {motionAllowed === false && <p className={styles.motionNote}>동작 줄이기 설정에 따라 직접 단계를 넘겨 볼 수 있습니다.</p>}

    <div ref={viewport} className={styles.viewport} tabIndex={0} role="region" aria-label="안내 화면, 스크롤해서 보기">
      <div className={styles.stage}>
        <div key={index} ref={scene} className={styles.scene} style={{ aspectRatio: `${step.image.width} / ${step.image.height}`, maxWidth: step.image.width }} data-active>
          {/* Native image dimensions keep the screenshot and SVG coordinates aligned. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={step.image.src} width={step.image.width} height={step.image.height} alt={step.image.alt} loading="lazy" decoding="async" draggable={false} />
          <GestureCue key={`${index}-${cueRun}`} step={step} animate={motionAllowed === true && cueActive} />
        </div>
      </div>
    </div>
    <div className={styles.progress} data-playing={playing || undefined} style={{ '--step-duration': `${stepDuration}ms` } as CSSProperties} aria-hidden="true"><span key={`${index}-${cueRun}`} /></div>
    <div className={styles.mediaBar}>
      <span>{step.gesture === 'drag' && step.dragMode === 'selection' ? '선택 영역' : gestureLabels[step.gesture || 'click']} 표시</span>
      <button ref={zoomTrigger} type="button" className={styles.control} aria-haspopup="dialog" aria-expanded={zoomOpen} aria-controls={`${id}-zoom`} onClick={showZoom}><Expand size={15} aria-hidden="true" />화면 크게 보기</button>
    </div>

    <div id={`${id}-panel`} className={styles.detail} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-step-${index}`}>
      <p className={styles.stepTitle} role="status" aria-live={playing ? 'off' : 'polite'} aria-atomic="true"><span>{index + 1} / {tour.steps.length}</span>{step.title}</p>
      <p className={styles.description}>{step.description}</p>
      {step.href && <Link href={step.href} className={styles.docLink} onClick={pause}>{step.linkLabel || '관련 안내 보기'}<ArrowRight size={14} aria-hidden="true" /></Link>}
    </div>

    <dialog ref={dialog} id={`${id}-zoom`} className={styles.zoomDialog} aria-labelledby={`${id}-zoom-title`} aria-describedby={`${id}-zoom-note`} onClose={() => {
      setZoomOpen(false)
      backdropPointer.current = false
      if (zoomTrigger.current?.isConnected) zoomTrigger.current.focus({ preventScroll: true })
    }} onKeyDown={event => event.stopPropagation()} onPointerDown={event => {
      backdropPointer.current = event.target === event.currentTarget && outsideDialog(event.currentTarget, event.clientX, event.clientY)
    }} onPointerCancel={() => { backdropPointer.current = false }} onClick={event => {
      const close = backdropPointer.current && event.target === event.currentTarget && outsideDialog(event.currentTarget, event.clientX, event.clientY)
      backdropPointer.current = false
      if (close) event.currentTarget.close()
    }}>
      <header className={styles.zoomHeader}><p id={`${id}-zoom-title`}>{step.title}</p><button ref={closeButton} type="button" className={styles.control} onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" />닫기</button></header>
      <p id={`${id}-zoom-note`} className={styles.zoomNote}>안내 예시 · 실제 정보는 변경되지 않습니다.</p>
      <div className={styles.zoomToolbar}><button type="button" className={styles.control} onClick={() => setEnlarged(value => !value)}>{enlarged ? <Minimize2 size={15} aria-hidden="true" /> : <ZoomIn size={15} aria-hidden="true" />}{enlarged ? '너비에 맞추기' : '더 크게 보기'}</button><span>스크롤해서 화면을 살펴보세요.</span></div>
      <div ref={zoomViewport} className={styles.zoomViewport} tabIndex={0} role="region" aria-label="확대된 안내 화면, 스크롤해서 보기">
        {zoomOpen && <div ref={zoomScene} className={styles.zoomScene} style={{ aspectRatio: `${step.image.width} / ${step.image.height}`, width: enlarged ? Math.max(step.image.width, 960) : '100%', maxWidth: enlarged ? 'none' : step.image.width }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={step.image.src} width={step.image.width} height={step.image.height} alt={step.image.alt} decoding="async" draggable={false} />
          <GestureCue step={step} animate={false} />
        </div>}
      </div>
      <p className={styles.zoomCaption}>{step.description}</p>
    </dialog>
  </section>
}

function revealTarget(viewport: HTMLElement | null, scene: HTMLElement | null | undefined, step: TourStep) {
  if (!viewport || !scene || !scene.clientWidth) return
  const bounds = viewport.getBoundingClientRect(), image = scene.getBoundingClientRect()
  const scale = scene.clientWidth / step.image.width
  const left = image.left - bounds.left + viewport.scrollLeft + step.target.x * scale
  const top = image.top - bounds.top + viewport.scrollTop + step.target.y * scale
  const width = step.target.width * scale, height = step.target.height * scale
  if (top < viewport.scrollTop + 12 || top + height > viewport.scrollTop + viewport.clientHeight - 12) viewport.scrollTop = Math.max(0, top - (viewport.clientHeight - Math.min(height, viewport.clientHeight)) / 2)
  if (left < viewport.scrollLeft + 12 || left + width > viewport.scrollLeft + viewport.clientWidth - 12) viewport.scrollLeft = Math.max(0, left - (viewport.clientWidth - Math.min(width, viewport.clientWidth)) / 2)
}

function outsideDialog(dialog: HTMLDialogElement, x: number, y: number) {
  const bounds = dialog.getBoundingClientRect()
  return x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom
}

function GestureCue({ step, animate }: { step: TourStep; animate: boolean }) {
  const arrowId = useId()
  const gesture = step.gesture || 'click'
  const selectionDrag = gesture === 'drag' && step.dragMode === 'selection'
  const { target, image } = step
  const size = Math.max(24, Math.min(image.width * 0.045, 64))
  const center = { x: target.x + target.width * 0.55, y: target.y + target.height * 0.55 }
  const from = step.from || { x: target.x + target.width * 0.2, y: target.y + target.height * 0.75 }
  const to = step.to || { x: gesture === 'scroll' ? from.x : target.x + target.width * 0.8, y: target.y + target.height * 0.25 }
  const path = `M${from.x} ${from.y} L${to.x} ${to.y}`
  const pointer = <g transform={`scale(${size / 24})`}><path className={styles.pointerShape} d="M0 0 4 22 10 15 16 23 21 19 14 12 24 8Z" /></g>
  return <svg className={styles.cue} viewBox={`0 0 ${image.width} ${image.height}`} aria-hidden="true" focusable="false" data-animate={animate || undefined}>
    <defs><marker id={arrowId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M1 1 9 5 1 9" fill="none" stroke="currentColor" strokeWidth="1.5" /></marker></defs>
    <rect className={styles.target} {...target} rx="4" vectorEffect="non-scaling-stroke" />
    {(gesture === 'drag' || gesture === 'scroll') && <>{!selectionDrag && <path className={styles.route} d={path} markerEnd={`url(#${arrowId})`} vectorEffect="non-scaling-stroke" />}<circle cx={from.x} cy={from.y} r={size * 0.12} className={styles.startDot} /></>}
    {selectionDrag && <rect className={styles.selectionBox} x={Math.min(from.x, to.x)} y={Math.min(from.y, to.y)} width={Math.abs(to.x - from.x)} height={Math.abs(to.y - from.y)} style={{ transformOrigin: `${from.x}px ${from.y}px` }} vectorEffect="non-scaling-stroke" />}
    {gesture === 'click' && <g transform={`translate(${center.x} ${center.y})`}><circle className={styles.clickRing} r={size * 0.7} vectorEffect="non-scaling-stroke" /><g className={styles.clickPointer}>{pointer}</g></g>}
    {gesture === 'drag' && <g className={styles.dragPointer} style={{ '--from-x': `${from.x}px`, '--from-y': `${from.y}px`, '--to-x': `${to.x}px`, '--to-y': `${to.y}px` } as CSSProperties}>{pointer}</g>}
    {gesture === 'type' && <g className={styles.typingCue} transform={`translate(${center.x} ${center.y})`}><path d={`M${-size * 0.22} ${-size * 0.45} H${size * 0.22} M0 ${-size * 0.45} V${size * 0.45} M${-size * 0.22} ${size * 0.45} H${size * 0.22}`} vectorEffect="non-scaling-stroke" /></g>}
    {gesture === 'scroll' && <g transform={`translate(${to.x + size * 0.45} ${to.y}) scale(${size / 24})`}><rect className={styles.mouseShape} x="0" y="0" width="18" height="28" rx="8" /><path className={styles.mouseWheel} d="M9 6 V11" /></g>}
  </svg>
}
