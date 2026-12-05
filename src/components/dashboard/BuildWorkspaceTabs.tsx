'use client'

import { useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { useGSAP } from '@gsap/react'
import gsap from 'gsap'
import BuildWorkspaceIcon from './BuildWorkspaceIcon'
import styles from './BuildWorkspaceTabs.module.css'

gsap.registerPlugin(useGSAP)

export type BuildWorkspaceTab = 'plots' | 'schematic' | 'world'

export type BuildWorkspaceTabsProps = {
  value: BuildWorkspaceTab
  onChange: (value: BuildWorkspaceTab) => void
  onActivate?: (value: BuildWorkspaceTab) => void
  counts?: { plots?: number; world?: number }
  readOnly?: boolean
}

const WORKSPACES = [
  { value: 'plots', label: '플롯', description: '서버 안의 건축 구역' },
  { value: 'schematic', label: '스키매틱', description: '도면 파일 보관·공유' },
  { value: 'world', label: '월드', description: '개인 월드의 멤버·환경' },
] as const

function animateWorkspaceIcon(button: HTMLButtonElement) {
  const part = (name: string) => button.querySelector(`[data-motion-part="${name}"]`)
  const motion = gsap.timeline({ defaults: { overwrite: 'auto' } })

  switch (button.dataset.workspace) {
    case 'plots':
      motion.to(part('plot-block'), { y: -3, duration: .14, ease: 'steps(2)' })
        .to(part('plot-block'), { y: 0, duration: .22, ease: 'steps(3)' })
        .fromTo(part('plot-shadow'), { opacity: .08 }, { opacity: .14, duration: .36 }, 0)
      break
    case 'schematic':
      motion.to(part('sheet-top'), { x: 1, y: -3, duration: .18, ease: 'power2.out' }, 0)
        .to(part('sheet-bottom'), { x: -1, y: 3, duration: .18, ease: 'power2.out' }, 0)
        .to([part('sheet-top'), part('sheet-bottom')], { x: 0, y: 0, duration: .24, ease: 'power2.inOut' }, .24)
      break
    case 'world':
      motion.to(part('world-globe'), { rotation: 22, svgOrigin: '16 16', duration: .28, ease: 'power2.out' })
        .to(part('world-globe'), { rotation: 0, duration: .28, ease: 'power2.inOut' })
      break
  }
  return motion
}

export default function BuildWorkspaceTabs({
  value,
  onChange,
  onActivate,
  counts,
  readOnly = false,
}: BuildWorkspaceTabsProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef<Partial<Record<BuildWorkspaceTab, HTMLButtonElement | null>>>({})
  const workspaces = WORKSPACES.filter((workspace) => !readOnly || workspace.value !== 'schematic')
  const selectedWorkspace = workspaces.find((workspace) => workspace.value === value)
  const tabStop = selectedWorkspace?.value ?? workspaces[0].value

  useGSAP(() => {
    const root = rootRef.current
    const selected = root?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if (!root || !selected) return
    const media = gsap.matchMedia()
    // Event timelines must belong to this media context, not its parent useGSAP context.
    media.add('(prefers-reduced-motion: no-preference)', (_mediaContext, contextSafe) => {
      if (!contextSafe) return
      const motions = new Map<HTMLButtonElement, gsap.core.Timeline>()
      const play = contextSafe((button: HTMLButtonElement) => {
        if (button.disabled || button.getAttribute('aria-disabled') === 'true') return
        let motion = motions.get(button)
        if (!motion) {
          motion = animateWorkspaceIcon(button)
          motions.set(button, motion)
        }
        motion.restart()
      })
      const cleanups = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).map((button) => {
        const onPointerEnter = (event: PointerEvent) => {
          if (event.pointerType !== 'touch' && window.matchMedia('(hover: hover) and (pointer: fine)').matches) play(button)
        }
        const onFocus = () => { if (button.matches(':focus-visible')) play(button) }
        button.addEventListener('pointerenter', onPointerEnter)
        button.addEventListener('focus', onFocus)
        return () => {
          button.removeEventListener('pointerenter', onPointerEnter)
          button.removeEventListener('focus', onFocus)
        }
      })
      const label = selected.querySelector('[data-tab-label]')
      gsap.fromTo(label, { y: 4, opacity: .55 },
        { y: 0, opacity: 1, duration: .28, ease: 'power2.out', clearProps: 'transform,opacity' })
      play(selected)
      return () => {
        cleanups.forEach((cleanup) => cleanup())
        motions.forEach((motion) => motion.revert())
      }
    })
    return () => media.revert()
  }, { scope: rootRef, dependencies: [value, readOnly], revertOnUpdate: true })

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let nextIndex: number

    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (index + 1) % workspaces.length
        break
      case 'ArrowLeft':
        nextIndex = (index - 1 + workspaces.length) % workspaces.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = workspaces.length - 1
        break
      default:
        return
    }

    event.preventDefault()
    event.stopPropagation()
    const nextValue = workspaces[nextIndex].value
    buttonRefs.current[nextValue]?.focus({ preventScroll: true })
    if (nextValue !== value) onChange(nextValue)
    onActivate?.(nextValue)
  }

  return (
    <div ref={rootRef} className={styles.workspaceTabs} data-compact={value === 'plots' || undefined}>
      <div className={styles.tabList} role="tablist" aria-label="건축 작업 공간" aria-orientation="horizontal" data-read-only={readOnly || undefined}>
        {workspaces.map(({ value: workspaceValue, label, description }, index) => {
          const count = workspaceValue === 'schematic' ? undefined : counts?.[workspaceValue]
          const showCount = typeof count === 'number' && Number.isInteger(count) && count >= 0

          return (
            <button
              key={workspaceValue}
              ref={(button) => { buttonRefs.current[workspaceValue] = button }}
              id={`build-tab-${workspaceValue}`}
              type="button"
              role="tab"
              aria-selected={value === workspaceValue}
              aria-controls={`build-panel-${workspaceValue}`}
              aria-describedby={`build-tab-description-${workspaceValue}`}
              aria-label={showCount ? `${label}, ${count}개` : label}
              tabIndex={tabStop === workspaceValue ? 0 : -1}
              className={styles.tab}
              data-workspace={workspaceValue}
              onClick={() => {
                if (workspaceValue !== value) onChange(workspaceValue)
                onActivate?.(workspaceValue)
              }}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              <span className={styles.iconWrap} aria-hidden="true">
                <BuildWorkspaceIcon workspace={workspaceValue} className={styles.icon} />
              </span>
              <span className={styles.tabContent}>
                <span className={styles.titleRow}>
                  <span className={styles.label} data-tab-label>{label}</span>
                  {showCount && <span className={styles.count} aria-hidden="true">{count.toLocaleString('ko-KR')}</span>}
                </span>
                <span id={`build-tab-description-${workspaceValue}`} className={styles.description}>{description}</span>
              </span>
            </button>
          )
        })}
        {selectedWorkspace && (
          <span
            className={styles.activeIndicator}
            data-workspace={value}
            aria-hidden="true"
            style={{ '--selected-index': workspaces.findIndex((workspace) => workspace.value === value) } as CSSProperties}
          />
        )}
      </div>
    </div>
  )
}
