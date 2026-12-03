'use client'

import { useEffect, useMemo, type ReactNode } from 'react'
import { ReactLenis, useLenis } from 'lenis/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import 'lenis/dist/lenis.css'

function ScrollSync() {
  const lenis = useLenis()

  useEffect(() => {
    if (!lenis) return
    // Use elapsed time for navigation so GSAP's lag smoothing cannot stretch
    // a short scroll journey when rendering a large gallery takes a long frame.
    const tick = () => lenis.raf(performance.now())
    let releaseFocus = () => {}
    const releaseAnchor = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || lenis.isStopped || !(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>('.sc-experience a[href^="#"]')
      if (!link || link.hasAttribute('download') || link.target && link.target !== '_self') return
      if (link.closest('.sc-site-nav') || link.matches('.sc-cover-explore')) {
        const hash = link.getAttribute('href')!
        let id: string
        try { id = decodeURIComponent(hash.slice(1)) } catch { return }
        const target = document.getElementById(id)
        if (!target) return
        event.preventDefault()
        releaseFocus()
        if (window.location.hash !== hash) window.history.pushState(window.history.state, '', hash)
        const distance = Math.abs(target.getBoundingClientRect().top)
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        // Navigation has a short, bounded journey independent of wheel inertia.
        // Lenis already respects the destination's CSS scroll-margin-top.
        lenis.scrollTo(target, {
          duration: Math.min(1.65, .65 + distance / 6000),
          easing: (t: number) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
          immediate: reduced,
          lock: false,
          onComplete: () => {
            if (event.detail !== 0 || document.activeElement !== link) return
            const temporaryTabIndex = !target.hasAttribute('tabindex')
            if (temporaryTabIndex) target.setAttribute('tabindex', '-1')
            releaseFocus = () => {
              if (temporaryTabIndex) target.removeAttribute('tabindex')
              target.removeEventListener('blur', releaseFocus)
              releaseFocus = () => {}
            }
            target.addEventListener('blur', releaseFocus, { once: true })
            target.focus({ preventScroll: true })
          },
        })
        return
      }
      // Clear residual wheel motion before the browser performs its native
      // anchor jump, preserving the URL, focus and CSS scroll-margin behavior.
      lenis.stop()
      lenis.start()
    }
    lenis.on('scroll', ScrollTrigger.update)
    gsap.ticker.add(tick)
    document.addEventListener('click', releaseAnchor, true)
    return () => {
      releaseFocus()
      document.removeEventListener('click', releaseAnchor, true)
      gsap.ticker.remove(tick)
      lenis.off('scroll', ScrollTrigger.update)
    }
  }, [lenis])

  return null
}

/** Only Showcase owns this scroller; other templates keep their existing tuning. */
export default function ShowcaseSmoothScroll({ active, children }: { active: boolean; children: ReactNode }) {
  const options = useMemo(() => ({
    lerp: .18,
    wheelMultiplier: 1.25,
    smoothWheel: active,
    syncTouch: false,
    autoRaf: false,
  }), [active])

  // Keep the provider mounted so changing motion mode preserves forms and editors.
  return <ReactLenis root options={options}>
    <ScrollSync />
    {children}
  </ReactLenis>
}
