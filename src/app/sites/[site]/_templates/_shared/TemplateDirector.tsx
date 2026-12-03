'use client'

import { useEffect } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(ScrollTrigger)

/**
 * 템플릿 공용 스크롤 연출. 템플릿마다 디렉터를 새로 쓰면 같은 실수(아래 ⚠들)를 매번 반복하게 된다.
 *
 * ── 손대면 안 되는 것(실측으로 확인한 설계 제약) ────────────────────────────────
 *  ⚠ ProjectCard 루트(`div.block.group.break-inside-avoid`) = dnd-kit 이 인라인 transform 소유
 *  ⚠ 그 안 ScrollReveal 래퍼                                = CSS transition 으로 transform/opacity 소유
 *  ✅ 카드 '프레임'(인라인 --card-corner-radius + overflow-hidden) = 주인 없음 → 유일한 안전 표적
 *  ⚠ 썸네일 <img> 도 표적에서 뺀다 — ProjectCard 가 group-hover:scale 로 이미 transform 을
 *    쓰고 있어 겹치면 호버가 죽는다. 한 겹 위 홀더를 굴린다.
 *  ⚠ 섹션 컨테이너 자체도 금지 — dnd-kit 이 인라인 transform 을 소유해 드래그와 매 프레임 싸운다.
 *  ⚠ 섹션 제목 셀렉터는 반드시 헤더 래퍼로 한정한다. `[id^="section-"] h2` 로 잡으면 텍스트
 *    섹션 본문에 유저가 넣은 리치텍스트 h2 까지 잡혀 소제목이 제멋대로 튀어오른다.
 */

const CARD_FRAME = '#portfolio-start div[style*="card-corner-radius"].overflow-hidden'
const SECTION_TITLE = '#portfolio-start [class~="group/header"] h2'
const EASE = 'expo.out'

export default function TemplateDirector({
  coverSelector,
  coverImageSelector,
  introSelectors,
  parallax = true,
}: {
  /** 표지 루트(시차의 트리거). 없으면 표지 연출을 건다 */
  coverSelector?: string
  coverImageSelector?: string
  /** 진입 시 순서대로 떠오를 요소들 */
  introSelectors?: string[]
  /** 액자 안 썸네일 시차 */
  parallax?: boolean
}) {
  useEffect(() => {
    if (typeof window === 'undefined') return

    // ── 내비 높이 실측 → --tpl-nav-h ──────────────────────────────────────────
    // ⚠ 모션이 아니라 **레이아웃**이다(좌측 레일의 sticky 기준선). 그래서 모션 최소화
    //   환경에서도 반드시 돌아야 한다 — 아래 reduced-motion 조기 반환보다 위에 둔다.
    // ⚠ CreatorNavbar 는 공유 컴포넌트라 표식(data-*)을 심지 않는다. z-[9999] 는 그 내비가
    //   사이트에서 유일하게 갖는 값이라 셀렉터만으로 충분히 특정된다.
    // ⚠ 상수(64px)로 박으면 어긋난다 — 실측으로 800px 폭에서 내비가 92px 였다.
    const navEl =
      document.querySelector<HTMLElement>('nav[class~="z-[9999]"]') ??
      document.querySelector<HTMLElement>('nav.fixed')
    const syncNavHeight = () => {
      const h = navEl?.getBoundingClientRect().height
      if (h) document.documentElement.style.setProperty('--tpl-nav-h', `${Math.round(h)}px`)
    }
    syncNavHeight()
    window.addEventListener('resize', syncNavHeight)
    const cleanupNav = () => {
      window.removeEventListener('resize', syncNavHeight)
      document.documentElement.style.removeProperty('--tpl-nav-h')
    }

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return cleanupNav

    const ctx = gsap.context(() => {
      // ── 진입 ────────────────────────────────────────────────────────────────
      let introSafety = 0
      if (introSelectors?.length) {
        const targets = introSelectors.join(', ')
        gsap.set(targets, { opacity: 0 })
        const intro = gsap.timeline({ defaults: { ease: EASE } })
        intro.fromTo(targets, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 1.1, stagger: 0.09 }, 0)

        // ⚠ 위 set 이 요소를 opacity 0 으로 눕힌다. 타임라인이 진행하지 못하면 **첫 화면이 통째로
        //   빈다**. GSAP 의 ticker 는 rAF 라 배경 탭에서 문서를 열면 0틱이 되는 경우가 실제로 있다
        //   (실측). 연출 실패가 콘텐츠 소실로 번지지 않도록 안전망을 둔다.
        introSafety = window.setTimeout(() => {
          if (intro.progress() === 0) intro.progress(1)
        }, 1600)
      }

      // ── 표지 시차 ───────────────────────────────────────────────────────────
      if (coverSelector && coverImageSelector && document.querySelector(coverSelector)) {
        gsap.to(coverImageSelector, {
          yPercent: 10,
          ease: 'none',
          scrollTrigger: { trigger: coverSelector, start: 'top top', end: 'bottom top', scrub: 1 },
        })
      }

      // ── 장 표제 ─────────────────────────────────────────────────────────────
      gsap.utils.toArray<HTMLElement>(SECTION_TITLE).forEach((title) => {
        gsap.from(title, {
          y: 18,
          autoAlpha: 0,
          duration: 0.9,
          ease: EASE,
          scrollTrigger: { trigger: title, start: 'top 88%', once: true },
        })
      })

      // ── 액자 안 시차 ────────────────────────────────────────────────────────
      // ⚠ scale 을 먼저 깔지 않으면 이동분만큼 액자 아래위에 빈틈이 생긴다.
      if (parallax) {
        gsap.utils.toArray<HTMLElement>(CARD_FRAME).forEach((frame) => {
          const holder = frame.querySelector('img')?.parentElement
          if (!holder) return
          gsap.fromTo(
            holder,
            { yPercent: -4.5, scale: 1.1 },
            {
              yPercent: 4.5,
              ease: 'none',
              scrollTrigger: { trigger: frame, start: 'top bottom', end: 'bottom top', scrub: 1.4 },
            }
          )
        })
      }

      // ── 늦게 뜬 썸네일 대응 ─────────────────────────────────────────────────
      // 이미지가 나중에 로드되면 카드 높이가 바뀌어 위에서 잡은 start/end 가 전부 밀린다.
      const onLoad = () => ScrollTrigger.refresh()
      window.addEventListener('load', onLoad)
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('#portfolio-start img'))
      imgs.forEach((i) => { if (!i.complete) i.addEventListener('load', onLoad, { once: true }) })

      return () => {
        if (introSafety) window.clearTimeout(introSafety)
        window.removeEventListener('load', onLoad)
        imgs.forEach((i) => i.removeEventListener('load', onLoad))
      }
    })

    return () => {
      ctx.revert()
      cleanupNav()
    }
  }, [coverSelector, coverImageSelector, introSelectors, parallax])

  return null
}
