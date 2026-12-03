'use client'

import { useRef, type ReactNode } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import AtlasImage from './AtlasImage'

gsap.registerPlugin(useGSAP)

interface Props {
  displayName: string
  headline: string
  about: string
  banner: string
  socialLinks: { key: string; href: string; label: string }[]
  avatar: ReactNode
  ownerTools: ReactNode
}

/** Stable first paint; AtlasStoryMotion coordinates the cover and following sections. */
export default function AtlasExperience({ displayName, headline, about, banner, socialLinks, avatar, ownerTools }: Props) {
  const root = useRef<HTMLElement>(null)

  useGSAP(() => {
    const hero = root.current
    if (!hero) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      // Only inner details enter; the story director owns the cover and banner.
      // Keep the image at its natural size throughout the first paint.
      const details = hero.querySelectorAll('.at-avatar, .at-identity h1, .at-headline, .at-about, .at-hero-actions, .at-social-links')
      const trace = hero.querySelector('.at-hero-trace rect')
      const intro = gsap.timeline({ defaults: { ease: 'power2.out' } })
      intro.fromTo(details, { y: 12, opacity: .72 }, {
        y: 0, opacity: 1, duration: .85, stagger: .065, clearProps: 'transform,opacity',
      })
      if (trace) intro.fromTo(trace, { strokeDasharray: 1, strokeDashoffset: 1 }, {
        strokeDashoffset: 0, duration: 1.45, clearProps: 'strokeDasharray,strokeDashoffset',
      }, .12)
      if (hero.getBoundingClientRect().bottom <= 0) intro.progress(1)
      const finish = () => { intro.progress(1) }
      hero.addEventListener('focusin', finish)
      return () => hero.removeEventListener('focusin', finish)
    })
    return () => media.revert()
  }, { scope: root })

  return (
    <header ref={root} className="at-hero" id="atlas-top">
      {ownerTools}
      <div className="at-cover-stage"><div className="at-hero-layout" data-at-cover>
        <div className="at-profile" data-at-profile>
          <div className="at-avatar">{avatar}</div>
          <div className="at-identity">
            <h1>{displayName}<span className="at-title-period">.</span></h1>
            {headline && <p className="at-headline">{headline}</p>}
          </div>
          {about && <div className="at-about"><p>{about}</p></div>}
          <div className="at-hero-actions">
            <a href="#portfolio-start" className="at-primary-link">작품 보기 <span aria-hidden="true">↗</span></a>
            <a href="#contact" className="at-text-link">연락하기</a>
          </div>
          {socialLinks.length > 0 && <div className="at-social-links">{socialLinks.map(link => <a key={link.key} href={link.href} target="_blank" rel="noopener noreferrer">{link.label}<span aria-hidden="true"> ↗</span></a>)}</div>}
        </div>
        <div className="at-hero-media" data-at-banner>
          <div className="at-hero-image"><AtlasImage src={banner} alt={`${displayName}의 포트폴리오 배너`} eager /></div>
          <div className="at-hero-shade" aria-hidden="true" />
          <svg className="at-hero-trace" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <rect x=".5" y=".5" width="99" height="99" pathLength="1" />
          </svg>
        </div>
      </div></div>
    </header>
  )
}
