import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

/** Called inside the ShowcaseDirector context; no sortable or editable root moves. */
export function animateShowcaseIntro(root: HTMLElement, small: boolean) {
  const cleanups: (() => void)[] = []
  for (const note of root.querySelectorAll<HTMLElement>('.sc-introduction')) {
    const surfaces = note.querySelectorAll<HTMLElement>('.sc-introduction-profile, .sc-introduction-copy h2, .sc-introduction-lead, .sc-introduction-detail, .sc-introduction-contact')
    const arrival = gsap.fromTo(surfaces, { y: small ? 12 : 20, opacity: .18 }, {
      y: 0, opacity: 1, duration: .7, stagger: .065, ease: 'power3.out',
      scrollTrigger: { trigger: note, start: 'top 88%', toggleActions: 'play none none reverse' },
    })
    const rule = note.querySelector<HTMLElement>('.sc-introduction-rule')
    const draw = rule ? gsap.fromTo(rule, { scaleX: .12 }, {
      scaleX: 1, ease: 'none',
      scrollTrigger: { trigger: note, start: 'top 92%', end: 'bottom 48%', scrub: .45, invalidateOnRefresh: true },
    }) : null
    const portrait = note.querySelector<HTMLElement>('.sc-introduction-portrait')
    const drift = portrait ? gsap.fromTo(portrait, { y: small ? 2 : 6 }, {
      y: small ? -2 : -6, ease: 'none',
      scrollTrigger: { trigger: note, start: 'top bottom', end: 'bottom top', scrub: .55, invalidateOnRefresh: true },
    }) : null

    // Keyboard focus must never land in a partially hidden reading surface.
    const settle = () => {
      arrival.scrollTrigger?.kill(false)
      arrival.progress(1).pause()
      draw?.scrollTrigger?.kill(false)
      draw?.progress(1).pause()
      drift?.scrollTrigger?.kill(false)
      drift?.progress(.5).pause()
    }
    note.addEventListener('focusin', settle)
    if (note.contains(document.activeElement)) settle()

    let visible = false
    let scrolling = ScrollTrigger.isScrolling()
    const syncIdle = () => { note.dataset.scIdle = visible && !document.hidden && !scrolling ? 'true' : 'false' }
    const observer = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting)
      syncIdle()
    }, { threshold: 0 })
    observer.observe(note)
    const scrollStart = () => { scrolling = true; syncIdle() }
    const scrollEnd = () => { scrolling = false; syncIdle() }
    ScrollTrigger.addEventListener('scrollStart', scrollStart)
    ScrollTrigger.addEventListener('scrollEnd', scrollEnd)
    document.addEventListener('visibilitychange', syncIdle)
    syncIdle()
    cleanups.push(() => {
      observer.disconnect()
      ScrollTrigger.removeEventListener('scrollStart', scrollStart)
      ScrollTrigger.removeEventListener('scrollEnd', scrollEnd)
      document.removeEventListener('visibilitychange', syncIdle)
      note.removeEventListener('focusin', settle)
      delete note.dataset.scIdle
    })
  }
  return () => cleanups.forEach(cleanup => cleanup())
}
