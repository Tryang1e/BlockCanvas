'use client'

import { useEffect, useRef } from 'react'
import { Pause, Play } from 'lucide-react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useAtlasBackgroundMotion } from './useAtlasBackgroundMotion'

gsap.registerPlugin(useGSAP, ScrollTrigger)

// Match the shared renderer's mobile exclusions without changing other templates.
const MOBILE_FALLBACKS = new Set([
  'particle_network', 'gravity_stars', 'fireworks', 'flickering_grid', 'shooting_stars',
  'wavy_waves', 'animate_bubble', 'animate_fireworks', 'animate_gravity_stars',
  'animate_hexagon', 'animate_stars',
])

/** Ambient motion stays behind the portfolio and never intercepts a card or drag. */
export default function AtlasBackdrop({ effect }: { effect: string }) {
  const backdrop = useRef<HTMLDivElement>(null)
  const syncScroll = useRef<(() => void) | null>(null)
  const { preference, reduced, motionPreferenceReady, paused, toggle, allowMotion } = useAtlasBackgroundMotion()
  const effectName = effect.split('|')[0] || 'none'
  const reducedFallback = motionPreferenceReady && reduced

  useGSAP(() => {
    const element = backdrop.current
    const root = element?.closest<HTMLElement>('.at-root')
    const layer = element?.querySelector('.at-backdrop-depth')
    if (!element || !root || !layer || !allowMotion) return
      // A separate layer keeps scroll movement independent of the ambient loops.
      const motion = gsap.timeline({ paused: true }).fromTo(layer, { y: 0, rotation: 0, scale: 1 }, {
        y: () => -Math.min(window.innerHeight * .18, 180),
        rotation: 7, scale: 1.08, duration: 1, ease: 'none',
      })
      const applyProgress = (progress: number) => {
        if (element.dataset.atAmbient !== 'true' || root.dataset.atBackgroundPaused === 'true' || document.hidden) return
        motion.progress(progress)
      }
      const trigger = ScrollTrigger.create({
        trigger: root, start: 'top top', end: 'bottom bottom', invalidateOnRefresh: true,
        onUpdate: self => applyProgress(self.progress),
        onRefresh: self => { motion.invalidate(); applyProgress(self.progress) },
      })
      syncScroll.current = () => applyProgress(trigger.progress)
      syncScroll.current()
    return () => { syncScroll.current = null }
  }, { scope: backdrop, dependencies: [allowMotion], revertOnUpdate: true })

  useEffect(() => {
    const element = backdrop.current
    if (!element) return
    const mobile = window.matchMedia('(max-width: 768px)')
    let activeEffect = effect
    const syncEffect = (value: string) => {
      activeEffect = value.split('|')[0] || 'none'
      // Only use the accessibility fallback once the browser confirms its preference.
      // Otherwise SSR would flash the grid/lights before the saved effect loads.
      element.dataset.atAmbient = String(activeEffect === 'none' || reducedFallback || (mobile.matches && MOBILE_FALLBACKS.has(activeEffect)))
      syncScroll.current?.()
    }
    const onEffectChange = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail
      if (typeof value === 'string') syncEffect(value)
    }
    const onViewportChange = () => syncEffect(activeEffect)
    syncEffect(effect)
    window.addEventListener('theme-effect-change', onEffectChange)
    mobile.addEventListener('change', onViewportChange)
    return () => {
      window.removeEventListener('theme-effect-change', onEffectChange)
      mobile.removeEventListener('change', onViewportChange)
    }
  }, [effect, reducedFallback])

  useEffect(() => {
    const root = backdrop.current?.closest<HTMLElement>('.at-root')
    if (!root) return
    root.dataset.atBackgroundPaused = String(paused)
    syncScroll.current?.()
    return () => { delete root.dataset.atBackgroundPaused }
  }, [paused])

  useEffect(() => {
    const root = backdrop.current?.closest<HTMLElement>('.at-root')
    if (!root) return
    const syncVisibility = () => {
      root.dataset.atBackgroundHidden = String(document.hidden)
      if (!document.hidden) syncScroll.current?.()
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      delete root.dataset.atBackgroundHidden
    }
  }, [])

  return (
    <>
      <div ref={backdrop} className="at-backdrop" data-at-motion={preference} data-at-ambient={effectName === 'none' || reducedFallback} aria-hidden="true">
        <div className="at-backdrop-field at-backdrop-field-mint" />
        <div className="at-backdrop-field at-backdrop-field-blue" />
        <div className="at-backdrop-depth">
          <div className="at-backdrop-grid" />
          <div className="at-backdrop-plane at-backdrop-plane-one" />
          <div className="at-backdrop-plane at-backdrop-plane-two" />
          <span className="at-backdrop-square at-backdrop-square-one" />
          <span className="at-backdrop-square at-backdrop-square-two" />
        </div>
      </div>
      <button
        type="button"
        className="at-background-toggle"
        aria-label={paused ? '배경 애니메이션 재생' : '배경 애니메이션 일시정지'}
        title={paused ? '배경 애니메이션 재생' : '배경 애니메이션 일시정지'}
        aria-pressed={paused}
        onClick={toggle}
      >
        {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
        <span>{paused ? '배경 재생' : '배경 모션'}</span>
      </button>
    </>
  )
}
