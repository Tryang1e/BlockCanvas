'use client'

import { useRef, type ReactNode } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(useGSAP, ScrollTrigger)

// Animate only the media surface. The grid cell and dnd-kit transform stay stable.
const ITEMS = '[id^="grid-"].grid > div:has(> .break-inside-avoid)'
const SURFACE = ':scope > .break-inside-avoid > div > .overflow-hidden'

export default function AtlasCardMotion({ children, layoutKey }: { children: ReactNode; layoutKey: number }) {
  const root = useRef<HTMLDivElement>(null)

  useGSAP(() => {
    const scope = root.current
    if (!scope) return
    const media = gsap.matchMedia()

    media.add({ motion: '(prefers-reduced-motion: no-preference)', mobile: '(max-width: 639px)' }, context => {
      if (!context.conditions?.motion) return
      const mobile = context.conditions.mobile
      let frame = 0
      let cells: HTMLElement[] = []
      let cardContext: gsap.Context | undefined
      const animations = new Map<HTMLElement, gsap.core.Tween>()

      const syncCards = () => {
        const next = Array.from(scope.querySelectorAll<HTMLElement>(ITEMS))
        if (next.length === cells.length && next.every((cell, index) => cell === cells[index])) return
        cardContext?.revert()
        animations.clear()
        cells = next
        cardContext = gsap.context(() => {
          cells.forEach(cell => {
            const surface = cell.querySelector<HTMLElement>(SURFACE)
            const grid = cell.parentElement
            if (!surface || !grid) return
            // Deep links, restored positions and edits must not hide already visible work.
            const alreadyVisible = cell.getBoundingClientRect().top < window.innerHeight * .66
            const currentColumn = () => Array.from(grid.children).indexOf(cell) % getComputedStyle(grid).gridTemplateColumns.split(' ').length
            if (!alreadyVisible) {
              const animation = gsap.fromTo(surface, {
                y: mobile ? 24 : 72,
                scale: mobile ? .97 : .9,
                clipPath: mobile ? 'inset(5% 0% 5% 0%)' : 'inset(14% 4% 14% 4%)',
                transformOrigin: '50% 50%',
              }, {
                y: 0, scale: 1, clipPath: 'inset(0% 0% 0% 0%)',
                ease: 'none',
                scrollTrigger: {
                  trigger: cell,
                  start: () => `top ${100 - currentColumn() * 3}%`,
                  end: () => `top ${66 - currentColumn() * 3}%`,
                  scrub: .45,
                  invalidateOnRefresh: true,
                },
              })
              animations.set(cell, animation)
            }
            // BlockImage may prepend an aria-hidden blur placeholder.
            const image = surface.querySelector('img:not([aria-hidden="true"])')
            if (image) gsap.fromTo(image, {
              scale: mobile ? 1.12 : 1.25, yPercent: mobile ? -3 : -5,
            }, {
              scale: mobile ? 1.12 : 1.16, yPercent: mobile ? 3 : 5, ease: 'none',
              scrollTrigger: { trigger: cell, start: 'top bottom', end: 'bottom top', scrub: .6, invalidateOnRefresh: true },
            })
          })
        }, scope)
        ScrollTrigger.refresh()
      }

      // Keyboard focus must be readable immediately. Pointer presses must not move
      // their hit target before click; sortable geometry lives outside this surface.
      const finishKeyboardFocus = (event: Event) => {
        if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return
        const cell = event.target.closest<HTMLElement>(ITEMS)
        const animation = cell ? animations.get(cell) : undefined
        if (!animation) return
        animation.scrollTrigger?.kill(false)
        animation.progress(1)
      }
      const observer = new MutationObserver(() => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(syncCards)
      })
      syncCards()
      observer.observe(scope, { childList: true, subtree: true })
      scope.addEventListener('focusin', finishKeyboardFocus)
      return () => {
        observer.disconnect()
        cancelAnimationFrame(frame)
        scope.removeEventListener('focusin', finishKeyboardFocus)
        cardContext?.revert()
        animations.clear()
      }
    })

    return () => media.revert()
  }, { scope: root, dependencies: [layoutKey], revertOnUpdate: true })

  return <div ref={root} className="at-card-motion">{children}</div>
}
