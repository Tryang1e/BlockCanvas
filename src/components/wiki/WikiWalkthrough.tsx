'use client'

import Link from 'next/link'
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowRight, Pause, Play } from 'lucide-react'
import styles from './WikiWalkthrough.module.css'

type Kind = 'building' | 'world-backup' | 'profile-save'
type Rect = { x: number; y: number; width: number; height: number }
type Step = {
  label: string
  description: string
  href?: string
  linkLabel?: string
  image: { src: string; width: number; height: number; alt: string }
  target: Rect
}
type Guide = { title: string; hint: string; steps: Step[]; sharedTargets?: boolean }

// Coordinates refer to the original screenshots, before responsive scaling.
// Replace the image dimensions and target together when recapturing a screen.
const GUIDES: Record<Kind, Guide> = {
  building: {
    title: '탭 사용 예시',
    hint: '화면 위의 탭을 직접 눌러보세요.',
    sharedTargets: true,
    steps: [
      {
        label: '플롯', description: '서버 안의 내 건축 구역에서 짓고, 함께 지을 사람을 초대해요.',
        href: '/wiki/building/plots', linkLabel: '플롯 관리 보기',
        image: { src: '/wiki/screenshots/build-tabs.webp', width: 685, height: 163, alt: '건축 대시보드에서 플롯 탭을 선택한 화면' },
        target: { x: 1, y: 86, width: 222, height: 76 },
      },
      {
        label: '스키매틱', description: '건축 도면을 파일로 보관하고, 필요한 곳으로 옮겨요.',
        href: '/wiki/building/schematics', linkLabel: '스키매틱 사용법 보기',
        image: { src: '/wiki/screenshots/build-tabs-schematic.webp', width: 685, height: 163, alt: '건축 대시보드에서 스키매틱 탭을 선택한 화면' },
        target: { x: 230, y: 86, width: 225, height: 76 },
      },
      {
        label: '월드', description: '개인 월드를 만들고, 멤버와 백업을 관리해요.',
        href: '/wiki/building/world-cloud', linkLabel: '개인 월드 관리 보기',
        image: { src: '/wiki/screenshots/build-tabs-world.webp', width: 685, height: 163, alt: '건축 대시보드에서 월드 탭을 선택한 화면' },
        target: { x: 463, y: 86, width: 221, height: 76 },
      },
    ],
  },
  'world-backup': {
    title: '어디에 보관할까요?',
    hint: '파일을 어디에 보관할지 골라 보세요.',
    steps: [
      {
        label: '서버에 백업 남기기', description: '개요의 ‘백업 만들기’는 현재 월드의 사본을 서버에 보관해요.',
        image: { src: '/wiki/screenshots/world-backup.webp', width: 433, height: 313, alt: '월드 개요의 보관 및 복제 카드와 백업 만들기 버튼' },
        target: { x: 18, y: 99, width: 106, height: 45 },
      },
      {
        label: '내 컴퓨터로 받기', description: '월드 위쪽의 ‘다운로드’에서 받을 파일을 선택해요. 완료 후 브라우저의 다운로드 목록을 확인하세요.',
        image: { src: '/wiki/screenshots/world-download.webp', width: 433, height: 62, alt: '월드 상세 화면 위쪽의 인게임 입장과 다운로드 버튼' },
        target: { x: 131, y: 8, width: 93, height: 44 },
      },
    ],
  },
  'profile-save': {
    title: '수정부터 저장까지',
    hint: '입력과 저장, 두 단계를 확인하세요.',
    steps: [
      {
        label: '1. 소개 수정', description: '프로필 및 설정에서 한 줄 소개 등 바꾸고 싶은 내용을 입력해요.',
        image: { src: '/wiki/screenshots/profile-edit.webp', width: 645, height: 86, alt: '직업 또는 한 줄 소개 입력칸에 마인크래프트 건축가가 입력된 화면' },
        target: { x: 1, y: 29, width: 630, height: 46 },
      },
      {
        label: '2. 변경사항 저장', description: '화면 아래의 ‘변경사항 저장하기’를 누르세요. ‘설정이 성공적으로 저장되었습니다.’라는 안내가 나오면 완료예요.',
        image: { src: '/wiki/screenshots/profile-save.webp', width: 360, height: 70, alt: '저장하지 않은 변경사항 안내와 변경사항 저장하기 버튼' },
        target: { x: 190, y: 10, width: 160, height: 48 },
      },
    ],
  },
}

export default function WikiWalkthrough({ kind }: { kind: Kind }) {
  return <Walkthrough key={kind} kind={kind} guide={GUIDES[kind]} />
}

function Walkthrough({ kind, guide }: { kind: Kind; guide: Guide }) {
  const root = useRef<HTMLDivElement>(null)
  const playbackButton = useRef<HTMLButtonElement>(null)
  const playbackPointerDown = useRef(false)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const attemptedAutoplay = useRef(false)
  const userInteracted = useRef(false)
  const inView = useRef(false)
  const [selected, setSelected] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [motionAllowed, setMotionAllowed] = useState(false)
  const [cue, setCue] = useState({ run: 0, active: false })
  const id = useId()
  const step = guide.steps[selected]

  useEffect(() => {
    const element = root.current
    if (!element) return
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    function updatePreference() {
      setMotionAllowed(!preference.matches)
      if (preference.matches) {
        setPlaying(false)
        setCue((value) => ({ ...value, active: false }))
      }
    }
    function updateVisibility() {
      if (document.hidden) {
        setPlaying(false)
        setCue((value) => ({ ...value, active: false }))
      }
    }
    function updateIntersection(visible: boolean) {
      inView.current = visible
      if (!visible) {
        setPlaying(false)
        setCue((value) => ({ ...value, active: false }))
        return
      }
      if (attemptedAutoplay.current) return
      attemptedAutoplay.current = true
      if (!userInteracted.current && !preference.matches && !document.hidden) {
        setCue((value) => ({ run: value.run + 1, active: true }))
        setPlaying(true)
      }
    }
    preference.addEventListener('change', updatePreference)
    document.addEventListener('visibilitychange', updateVisibility)
    updatePreference()
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(
      ([entry]) => updateIntersection(entry.isIntersecting && entry.intersectionRatio >= 0.35),
      { threshold: [0, 0.35] },
    )
    if (observer) observer.observe(element)
    // Without visibility observation, keep the guide manual rather than autoplaying offscreen.
    else inView.current = true
    return () => {
      observer?.disconnect()
      preference.removeEventListener('change', updatePreference)
      document.removeEventListener('visibilitychange', updateVisibility)
    }
  }, [])

  useEffect(() => {
    if (!playing || !motionAllowed) return
    const timer = window.setTimeout(() => {
      if (document.hidden || !inView.current || selected === guide.steps.length - 1) {
        setPlaying(false)
        return
      }
      setSelected(selected + 1)
      setCue((value) => ({ run: value.run + 1, active: true }))
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [playing, motionAllowed, selected, guide.steps.length])

  function pause() {
    userInteracted.current = true
    setPlaying(false)
    setCue((value) => ({ ...value, active: false }))
  }

  function choose(index: number) {
    pause()
    setSelected(index)
    setCue((value) => ({ run: value.run + 1, active: true }))
  }

  function replay() {
    userInteracted.current = true
    setSelected(0)
    setCue((value) => ({ run: value.run + 1, active: true }))
    setPlaying(motionAllowed && inView.current && !document.hidden)
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    if (event.key === 'ArrowRight') next = (index + 1) % guide.steps.length
    else if (event.key === 'ArrowLeft') next = (index + guide.steps.length - 1) % guide.steps.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = guide.steps.length - 1
    else return
    event.preventDefault()
    choose(next)
    tabs.current[next]?.focus()
  }

  return <div ref={root} className={styles.walkthrough} data-wiki-walkthrough={kind} role="group" aria-labelledby={`${id}-title`} onFocusCapture={(event) => {
    // Pointer focus precedes click: keep its current Stop/Replay action stable.
    // Keyboard focus always pauses, including when entering the playback control.
    if (!playbackPointerDown.current || !playbackButton.current?.contains(event.target)) pause()
  }}>
    <header className={styles.header}>
      <div><p id={`${id}-title`} className={styles.title}>{guide.title}</p><p className={styles.hint}>{guide.hint}</p></div>
      {motionAllowed && <button
        ref={playbackButton}
        type="button"
        className={styles.playback}
        onPointerDown={(event) => { playbackPointerDown.current = event.button === 0 }}
        onPointerUp={() => { playbackPointerDown.current = false }}
        onPointerCancel={() => { playbackPointerDown.current = false }}
        onPointerLeave={() => { playbackPointerDown.current = false }}
        onBlur={() => { playbackPointerDown.current = false }}
        onClick={playing ? pause : replay}
        aria-label={playing ? '안내 자동 재생 정지' : '안내 처음부터 다시 보기'}
      >
        {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
        {playing ? '정지' : '다시 보기'}
      </button>}
    </header>

    <div className={styles.media}>
      {guide.steps.map((item, index) => {
        const active = selected === index
        const targets = guide.sharedTargets ? guide.steps.map((targetStep, targetIndex) => ({ target: targetStep.target, label: targetStep.label, index: targetIndex })) : [{ target: item.target, label: item.label, index }]
        const pointer = { x: item.target.x + item.target.width * 0.68, y: item.target.y + item.target.height * 0.54 }
        return <div key={item.image.src} className={styles.scene} style={{ maxWidth: item.image.width }} data-active={active || undefined} aria-hidden={!active}>
          {/* Native dimensions keep screenshots and their coordinate overlays in the same aspect ratio. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.image.src} width={item.image.width} height={item.image.height} alt={item.image.alt} decoding="async" />
          {active && <>
            <svg key={cue.run} className={styles.annotation} viewBox={`0 0 ${item.image.width} ${item.image.height}`} aria-hidden="true" data-animate={motionAllowed && cue.active || undefined}>
              <rect className={styles.outline} {...item.target} rx="4" fill="none" vectorEffect="non-scaling-stroke" />
              <g transform={`translate(${pointer.x} ${pointer.y})`}>
                <circle className={styles.clickRing} r="11" fill="none" vectorEffect="non-scaling-stroke" />
                <g className={styles.pointer}><path d="M0 0 4 22 10 15 16 23 21 19 14 12 24 8Z" /></g>
              </g>
            </svg>
            {targets.map((target) => <button
              key={target.index}
              type="button"
              className={styles.hotspot}
              tabIndex={-1}
              aria-label={`${target.label} 안내 보기`}
              onClick={() => choose(target.index)}
              style={{
                left: `${(target.target.x + target.target.width / 2) / item.image.width * 100}%`,
                top: `${(target.target.y + target.target.height / 2) / item.image.height * 100}%`,
                width: `${target.target.width / item.image.width * 100}%`,
                height: `${target.target.height / item.image.height * 100}%`,
              }}
            />)}
          </>}
        </div>
      })}
    </div>

    <div className={styles.tabs} role="tablist" aria-label={guide.title} style={{ '--tab-count': guide.steps.length, '--selected-tab': selected } as CSSProperties}>
      {guide.steps.map((item, index) => <button
        key={item.label}
        ref={(element) => { tabs.current[index] = element }}
        id={`${id}-tab-${index}`}
        type="button"
        role="tab"
        aria-selected={selected === index}
        aria-controls={`${id}-panel`}
        tabIndex={selected === index ? 0 : -1}
        onClick={() => choose(index)}
        onKeyDown={(event) => onTabKey(event, index)}
      >{item.label}</button>)}
    </div>
    <div id={`${id}-panel`} className={styles.detail} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-tab-${selected}`}>
      <p className={styles.description}>{step.description}</p>
      {step.href && step.linkLabel && <Link className={styles.docLink} href={step.href} onClick={pause}>{step.linkLabel}<ArrowRight size={13} aria-hidden="true" /></Link>}
    </div>
    <p className={styles.note}>실제 계정에는 변경이 생기지 않습니다.</p>
  </div>
}
