'use client'

import { createContext, useContext, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { animateShowcaseGallery } from './showcaseGalleryMotion'
import { animateShowcaseSections } from './showcaseSectionMotion'
import { animateShowcaseIntro } from './showcaseIntroMotion'
import ShowcaseSmoothScroll from './ShowcaseSmoothScroll'

gsap.registerPlugin(useGSAP, ScrollTrigger)

const reducedQuery = '(prefers-reduced-motion: reduce)'
function subscribeReducedMotion(callback: () => void) {
  const query = window.matchMedia(reducedQuery)
  query.addEventListener('change', callback)
  return () => query.removeEventListener('change', callback)
}
const getReducedMotion = () => window.matchMedia(reducedQuery).matches
const getServerReducedMotion = () => false
const MotionContext = createContext(false)
export const useShowcaseMotion = () => useContext(MotionContext)

// Rich text can arrive in renderer wrappers or nested columns. Select reading
// blocks without moving both a container and its paragraphs.
function textReadingSurfaces(root: HTMLElement): HTMLElement[] {
  const surfaces: HTMLElement[] = []
  const blocks = 'p,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,pre,figure,table,details,img,video,iframe,a,button'
  const visit = (element: HTMLElement) => {
    if (element.matches('style,script,[data-drag-handle]')) return
    if (element.matches(blocks) || !element.querySelector(`${blocks},[data-type="column-block"]`) && element.textContent?.trim()) {
      surfaces.push(element)
      return
    }
    Array.from(element.children).forEach(child => { if (child instanceof HTMLElement) visit(child) })
  }
  Array.from(root.children).forEach(child => { if (child instanceof HTMLElement) visit(child) })
  return surfaces
}

/** Native scrolling stays available; editing pauses the presentation. */
export default function ShowcaseMotion({ isOwner, children }: { isOwner: boolean; children: ReactNode }) {
  const [enabled, setEnabled] = useState(!isOwner)
  const reduced = useSyncExternalStore(subscribeReducedMotion, getReducedMotion, getServerReducedMotion)
  const active = enabled && !reduced

  const stopForEditing = (event: SyntheticEvent<HTMLDivElement>) => {
    if (!isOwner || !active || !(event.target instanceof Element)) return
    // Keyboard navigation landing on a section is not an editing action.
    if (event.type === 'focus' && event.target.matches('#portfolio-start, #sc-editor-tools, #sc-about, #contact, #showcase-top')) return
    if (event.target.closest('#portfolio-start, .sc-owner-tools, .sc-avatar')) setEnabled(false)
  }

  return (
    <MotionContext.Provider value={active}>
      <ShowcaseSmoothScroll active={active}>
        <div className="sc-experience" data-sc-motion={active ? 'on' : 'off'} data-sc-owner={isOwner ? 'true' : 'false'} onPointerDownCapture={stopForEditing} onFocusCapture={stopForEditing}>
          {children}
          <button type="button" className="sc-motion-control" disabled={reduced} aria-pressed={active} onClick={() => setEnabled(value => !value)}>
            <i aria-hidden="true" />{reduced ? 'Reduced motion' : isOwner ? active ? '편집 보기로 돌아가기' : '모션 미리보기' : active ? 'Motion off' : 'Motion on'}
          </button>
        </div>
      </ShowcaseSmoothScroll>
    </MotionContext.Provider>
  )
}

/** Only inner reading surfaces move. Sortable roots and modal ancestors stay still. */
export function ShowcaseDirector({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const folio = useRef<HTMLElement>(null)
  const active = useContext(MotionContext)

  useGSAP(() => {
    const element = root.current
    if (!element || !active) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      let scene: gsap.Context | undefined
      let cleanups: (() => void)[] = []
      let frame = 0
      let rebuildFrame = 0
      let live = true
      const compact = window.matchMedia('(max-width: 639px)')
      const finishOnFocus = (target: HTMLElement, animation: gsap.core.Tween, focusTarget = target) => {
        const finish = () => { animation.scrollTrigger?.kill(false); animation.progress(1) }
        focusTarget.addEventListener('focusin', finish)
        cleanups.push(() => focusTarget.removeEventListener('focusin', finish))
        if (focusTarget.contains(document.activeElement)) finish()
      }
      const build = () => {
        cleanups.forEach(cleanup => cleanup())
        cleanups = []
        scene?.revert()
        scene = gsap.context(() => {
          const small = compact.matches
          if (folio.current) cleanups.push(animateShowcaseGallery(element, folio.current, small))
          cleanups.push(animateShowcaseSections(element, small))
          cleanups.push(animateShowcaseIntro(element, small))
          const readingSurfaces = [...element.querySelectorAll<HTMLElement>([
            '[data-sc-reveal]',
            '.sc-contact-row',
          ].join(',')), ...Array.from(element.querySelectorAll<HTMLElement>('.sc-text-body')).flatMap(textReadingSurfaces)]
          for (const surface of readingSurfaces) {
            if (surface.closest('[data-sc-journal], .sc-works-title, .sc-introduction')) continue
            if (surface.parentElement?.closest('[data-sc-reveal]') || !surface.textContent?.trim() && !surface.querySelector('img') && surface.tagName !== 'IMG') continue
            const reveal = gsap.fromTo(surface, { y: small ? 22 : 48, opacity: .28 }, {
              y: 0, opacity: 1, ease: 'none',
              scrollTrigger: { trigger: surface, start: 'top 96%', end: 'top 62%', scrub: .55, invalidateOnRefresh: true },
            })
            finishOnFocus(surface, reveal)
          }
          for (const rule of element.querySelectorAll<HTMLElement>('.sc-chapter-label, [data-sc-rule]')) {
            gsap.fromTo(rule, rule.matches('[data-sc-rule]') ? { scaleX: 0 } : { '--sc-rule-scale': 0 }, {
              ...(rule.matches('[data-sc-rule]') ? { scaleX: 1 } : { '--sc-rule-scale': 1 }), ease: 'none',
              scrollTrigger: { trigger: rule, start: 'top 96%', end: 'top 70%', scrub: .5 },
            })
          }
          for (const journal of element.querySelectorAll<HTMLElement>('.sc-journal-list')) {
            gsap.fromTo(journal, { '--sc-journal-progress': 0 }, {
              '--sc-journal-progress': 1, ease: 'none',
              scrollTrigger: { trigger: journal, start: 'top 70%', end: 'bottom 65%', scrub: .5, invalidateOnRefresh: true },
            })
          }
          for (const image of element.querySelectorAll<HTMLElement>('.sc-journal-image')) {
            const frame = image.closest<HTMLElement>('.sc-journal-media')
            if (!frame) continue
            gsap.fromTo(image, { scale: 1.16, yPercent: -3 }, {
              scale: 1.08, yPercent: 3, ease: 'none',
              scrollTrigger: { trigger: frame, start: 'top bottom', end: 'bottom top', scrub: .65, invalidateOnRefresh: true },
            })
          }
        }, element)
      }
      build()
      const refresh = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { if (live) ScrollTrigger.refresh() }) }
      const observer = new ResizeObserver(refresh)
      observer.observe(element)
      const rebuild = () => {
        cancelAnimationFrame(rebuildFrame)
        rebuildFrame = requestAnimationFrame(() => { if (live) { build(); refresh() } })
      }
      compact.addEventListener('change', rebuild)
      // Re-collect after journal/gallery structure changes, excluding animated
      // styles and the folio's own text updates.
      const mutations = new MutationObserver(records => {
        if (!records.some(record => record.target instanceof Element && !record.target.closest('[data-sc-thread]') && record.target.closest('[data-sc-journal], [id^="grid-wrapper-"]'))) return
        rebuild()
      })
      mutations.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-layout', 'data-has-media'] })
      element.addEventListener('load', refresh, true)
      void document.fonts.ready.then(() => { if (live) refresh() })
      refresh()
      return () => {
        live = false
        cleanups.forEach(cleanup => cleanup())
        scene?.revert()
        observer.disconnect()
        mutations.disconnect()
        compact.removeEventListener('change', rebuild)
        element.removeEventListener('load', refresh, true)
        cancelAnimationFrame(frame)
        cancelAnimationFrame(rebuildFrame)
      }
    }, root)
    return () => media.revert()
  }, { scope: root, dependencies: [active], revertOnUpdate: true })

  return <div ref={root} className="sc-content-motion">
    {children}
    <aside ref={folio} className="sc-gallery-folio" aria-hidden="true">
      <span className="sc-folio-label">Selected works</span>
      <span className="sc-folio-count"><span className="sc-folio-mask"><b data-sc-folio-number>01</b></span><span>/ <span data-sc-folio-total>00</span></span></span>
      <span className="sc-folio-mask sc-folio-name"><span data-sc-folio-title /></span>
      <span className="sc-folio-arrow">↓</span>
      <i className="sc-folio-line" />
    </aside>
  </div>
}
