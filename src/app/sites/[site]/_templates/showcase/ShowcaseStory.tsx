'use client'

import { useRef } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import ShowcaseImage from './ShowcaseImage'
import { useShowcaseMotion } from './ShowcaseMotion'

gsap.registerPlugin(useGSAP, ScrollTrigger)

type Props = { name: string; headline: string; banner: string | null }

/** The cover gives way to the editable introduction on the normal page scroll. */
export default function ShowcaseStory({ name, headline, banner }: Props) {
  const root = useRef<HTMLElement>(null)
  const entrancePlayed = useRef(false)
  const active = useShowcaseMotion()

  useGSAP(() => {
    const element = root.current
    if (!element || !active || entrancePlayed.current) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      // A restored reading position should keep its current scene visible.
      if (window.scrollY > 16) { entrancePlayed.current = true; return }
      element.dataset.scEntrance = 'running'
      const complete = () => {
        entrancePlayed.current = true
        element.dataset.scEntrance = 'complete'
      }
      const entrance = gsap.timeline({ defaults: { ease: 'power3.out' }, onComplete: complete })
      entrance.fromTo('.sc-cover-arrival', { scale: 1.075, opacity: .45 }, { scale: 1, opacity: 1, duration: 1.35 }, 0)
      entrance.fromTo('.sc-cover-title-text', { yPercent: 105, opacity: 0 }, { yPercent: 0, opacity: 1, duration: 1.05 }, .12)
      entrance.fromTo('.sc-cover-kicker', { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: .65 }, .28)
      entrance.fromTo('.sc-cover-bottom', { '--sc-cover-rule': 0 }, { '--sc-cover-rule': 1, duration: .85 }, .4)
      entrance.fromTo('.sc-cover-bottom > *', { y: 12, opacity: 0 }, { y: 0, opacity: 1, duration: .6, stagger: .08 }, .58)
      // Starting to read immediately completes the arrival without blocking input.
      const finish = () => { entrance.progress(1).pause(); complete() }
      window.addEventListener('scroll', finish, { once: true, passive: true })
      window.addEventListener('wheel', finish, { once: true, passive: true })
      window.addEventListener('touchstart', finish, { once: true, passive: true })
      return () => {
        window.removeEventListener('scroll', finish)
        window.removeEventListener('wheel', finish)
        window.removeEventListener('touchstart', finish)
        delete element.dataset.scEntrance
      }
    }, root)
    return () => media.revert()
  }, { scope: root, dependencies: [active], revertOnUpdate: true })

  useGSAP(() => {
    const element = root.current
    if (!element || !active) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const cover = element.querySelector<HTMLElement>('.sc-story-cover')!
      const explore = element.querySelector<HTMLAnchorElement>('.sc-cover-explore')!
      // Each layer owns one motion: arrival, scroll, then the slow resting drift.
      gsap.timeline({
        defaults: { ease: 'none' },
        scrollTrigger: { trigger: cover, start: 'top top', end: 'bottom top', scrub: .35, invalidateOnRefresh: true },
      })
        .fromTo('.sc-cover-parallax', { y: 0, scale: 1.025 }, { y: () => Math.min(100, cover.clientHeight * .12), scale: 1.09, duration: 1 }, 0)
        .fromTo('.sc-cover-title', { y: 0, opacity: 1 }, { y: () => -Math.min(80, cover.clientHeight * .1), opacity: .12, duration: .85 }, 0)
        .fromTo('.sc-cover-bottom', { opacity: 1 }, { opacity: .35, duration: .85 }, .1)

      const drift = gsap.to('.sc-cover-idle', { scale: 1.018, duration: 9, ease: 'sine.inOut', repeat: -1, yoyo: true, paused: true })
      const cue = gsap.to('.sc-cover-arrow-idle', { y: 3, duration: 1.6, ease: 'sine.inOut', repeat: -1, yoyo: true, paused: true })
      const bounds = cover.getBoundingClientRect()
      let visible = bounds.bottom > 0 && bounds.top < window.innerHeight
      let scrolling = ScrollTrigger.isScrolling()
      let interacting = false
      const syncIdle = () => {
        const running = visible && !document.hidden && !scrolling
        drift.paused(!running)
        cue.paused(!running || interacting)
      }
      const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; syncIdle() }, { threshold: 0 })
      observer.observe(cover)
      const scrollStart = () => { scrolling = true; syncIdle() }
      const scrollEnd = () => { scrolling = false; syncIdle() }
      const enter = () => { interacting = true; syncIdle() }
      const leave = () => { interacting = explore.matches(':hover, :focus-visible'); syncIdle() }
      ScrollTrigger.addEventListener('scrollStart', scrollStart)
      ScrollTrigger.addEventListener('scrollEnd', scrollEnd)
      document.addEventListener('visibilitychange', syncIdle)
      explore.addEventListener('pointerenter', enter)
      explore.addEventListener('pointerleave', leave)
      explore.addEventListener('focus', enter)
      explore.addEventListener('blur', leave)
      syncIdle()
      return () => {
        observer.disconnect()
        ScrollTrigger.removeEventListener('scrollStart', scrollStart)
        ScrollTrigger.removeEventListener('scrollEnd', scrollEnd)
        document.removeEventListener('visibilitychange', syncIdle)
        explore.removeEventListener('pointerenter', enter)
        explore.removeEventListener('pointerleave', leave)
        explore.removeEventListener('focus', enter)
        explore.removeEventListener('blur', leave)
      }
    }, root)
    return () => media.revert()
  }, { scope: root, dependencies: [active, name, headline, banner], revertOnUpdate: true })

  return (
    <section ref={root} className="sc-story" id="showcase-top" aria-label="Portfolio cover">
        <header className="sc-story-panel sc-story-cover">
          <div className="sc-cover-arrival"><div className="sc-cover-parallax"><div className="sc-cover-idle"><div className="sc-cover-image"><ShowcaseImage src={banner} alt={`${name} portfolio cover`} eager /></div></div></div></div>
          <div className="sc-cover-shade" aria-hidden="true" />
          <span className="sc-cover-kicker">A portfolio of built worlds</span>
          <h1 className={`sc-cover-title${name.length > 40 ? ' sc-cover-title-very-long' : name.length > 18 ? ' sc-cover-title-long' : ''}`}><span className="sc-cover-title-mask"><span className="sc-cover-title-text">{name}</span></span></h1>
          <div className="sc-cover-bottom">
            <span>{headline || `@${name}`}</span>
            <a className="sc-cover-explore" href="#portfolio-start"><span>Explore work</span><span className="sc-cover-arrow-ring" aria-hidden="true"><span className="sc-cover-arrow-hover"><svg className="sc-cover-arrow-idle" viewBox="0 0 20 20" fill="none"><path d="M10 3v13m-5-5 5 5 5-5" /></svg></span></span></a>
          </div>
        </header>
    </section>
  )
}
