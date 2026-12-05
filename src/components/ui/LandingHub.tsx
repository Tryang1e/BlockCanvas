'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { TransitionLink } from './PixelTransition'
import LandingHubArt from './LandingHubArt'
import LandingServerDialog from './LandingServerDialog'
import styles from './LandingHub.module.css'

if (typeof window !== 'undefined') gsap.registerPlugin(ScrollTrigger)

export default function LandingHub({ dashboardHref, loggedIn }: { dashboardHref: string; loggedIn: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [serverOpen, setServerOpen] = useState(false)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const media = gsap.matchMedia(root)
    media.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.fromTo(root.querySelectorAll('[data-hub-tile]'), { y: 24, opacity: 0 }, {
        y: 0,
        opacity: 1,
        duration: 0.65,
        stagger: 0.08,
        ease: 'power3.out',
        scrollTrigger: { trigger: root, start: 'top 82%', once: true },
      })
    })
    return () => media.revert()
  }, [])

  return (
    <div ref={rootRef} className={styles.hub}>
      <h2 className={styles.srOnly}>BlockCanvas 둘러보기</h2>
      <div className={styles.grid}>
        <div data-hub-tile className={`${styles.tile} ${styles.leadTile}`}>
          <a href="#staff-section" data-landing-section-link className={`${styles.card} ${styles.lead}`}>
            <span className={styles.leadLabel}>BLOCKCANVAS</span>
            <div className={styles.leadCopy}>
              <h3>마인크래프트<br />크리에이터들을<br />위한 공간.</h3>
              <p>함께 만들고, 작품을 나누며,<br />더 넓은 세상과 연결됩니다.</p>
            </div>
            <span className={styles.leadFooter}>만드는 사람들 만나기 <ArrowRight size={23} aria-hidden="true" /></span>
          </a>
        </div>

        <div data-hub-tile className={styles.tile}>
          <a href="https://discord.gg/xbA5Y5QWf5" target="_blank" rel="noopener noreferrer" className={styles.card}>
            <h3>커뮤니티</h3>
            <p>작품과 건축 이야기를 나누는 곳.<br />Discord에서 함께해요.</p>
            <span className={styles.srOnly}>(새 탭)</span>
            <LandingHubArt kind="community" className={styles.cardArt} />
          </a>
        </div>

        <div data-hub-tile className={styles.tile}>
          <button type="button" onClick={() => setServerOpen(true)} aria-haspopup="dialog" className={styles.card}>
            <h3>서버</h3>
            <p>우리의 마인크래프트 건축 서버.<br />접속 정보를 확인하고 시작하세요.</p>
            <LandingHubArt kind="server" className={styles.cardArt} />
          </button>
        </div>

        <div data-hub-tile className={styles.tile}>
          <a href={dashboardHref} className={styles.card}>
            <h3>대시보드</h3>
            <p>나의 포트폴리오와 작품, 활동 기록.<br />{loggedIn ? '내 공간을 관리하세요.' : '로그인하고 내 공간을 관리하세요.'}</p>
            <LandingHubArt kind="dashboard" className={styles.cardArt} />
          </a>
        </div>

        <div data-hub-tile className={styles.tile}>
          <TransitionLink href="/explore" className={styles.card}>
            <h3>크리에이터 탐색</h3>
            <p>다양한 크리에이터와 그들의 작품.<br />새로운 영감을 만나보세요.</p>
            <LandingHubArt kind="explore" className={styles.cardArt} />
          </TransitionLink>
        </div>
      </div>
      <LandingServerDialog open={serverOpen} onClose={() => setServerOpen(false)} />
    </div>
  )
}
