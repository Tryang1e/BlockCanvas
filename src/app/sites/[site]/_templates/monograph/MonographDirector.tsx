'use client'

import { useEffect } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(ScrollTrigger)

/**
 * 모노그래프의 움직임.
 *
 * ── 이 템플릿의 모션 원칙 ──────────────────────────────────────────────────────
 * **느리고, 무겁고, 한 방향.** 도판을 넘기는 손의 속도를 흉내 낸다. 그래서
 *   • 이징은 전부 expo.out 하나로 통일한다(연출마다 이징이 다르면 페이지에 성격이 여럿 생긴다).
 *   • 튀거나 흔들리는 동작(bounce·elastic·회전)을 쓰지 않는다.
 *   • 표제는 '떠오르지' 않고 **마스크 안에서 올라온다** — 종이에 인쇄된 것이 드러나는 느낌.
 *
 * ⚠ 이전 버전에 있던 '적층(退)' 연출은 삭제했다 — 지나간 카드를 blur(5px)·opacity 0.3 으로
 *   물리는 연출인데, **포트폴리오에서 작품을 흐리게 만드는 건 하면 안 되는 일**이다.
 *   스크롤을 조금만 멈춰도 방금 본 작품이 뭉개진 채로 굳는다. 카드에 남긴 움직임은
 *   '액자 안 사진의 시차' 하나뿐이고, 그것도 카드 자체가 아니라 안쪽 홀더만 굴린다.
 *
 * ⚠ 카드의 '등장'은 건드리지 않는다. ProjectCard 안의 ScrollReveal 이 CSS transition 으로
 *   opacity/translate/scale 을 이미 소유하고 있어, 여기서 또 등장 연출을 걸면 두 겹이 겹쳐
 *   흐리멍덩해진다.
 */

const EASE = 'expo.out'

export default function MonographDirector() {
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

    const ctx = gsap.context(() => {
      // ── 1. 표지 등장 ───────────────────────────────────────────────────────────
      const intro = gsap.timeline({ defaults: { ease: EASE } })

      // 표지 사진은 아주 살짝 눌렸다 펴진다. 크게 주면 '슬라이드쇼'가 된다.
      intro.fromTo('.mg-cover-image', { scale: 1.07 }, { scale: 1, duration: 2.0 }, 0)
      intro.fromTo('.mg-imprint', { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 1 }, 0.15)
      // 룰은 왼쪽에서 오른쪽으로 그어진다 — 제도의 문법
      intro.fromTo('.mg-cover-rule', { scaleX: 0 }, { scaleX: 1, duration: 1.2 }, 0.3)
      // 마스크(.mg-title-mask, overflow:hidden) 안에서 올라오는 표제 — 인쇄물이 드러나는 느낌.
      // 단순 opacity 페이드는 '웹사이트'처럼 보이고, 이 방식은 '지면'처럼 보인다.
      intro.fromTo('.mg-title', { yPercent: 108 }, { yPercent: 0, duration: 1.4 }, 0.35)
      intro.fromTo('.mg-cover-sub, .mg-cover-meta', { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 1.1, stagger: 0.1 }, 0.6)

      // ⚠ 위 fromTo 들이 표제를 마스크 밖(yPercent 108)에 두고 시작한다. 타임라인이 어떤 이유로든
      //   진행하지 못하면 표지에 이름이 영영 안 뜬다(배경 탭에서 열면 rAF 가 0틱인 것을 실측했다).
      //   연출 실패가 콘텐츠 소실로 번지지 않도록 안전망을 둔다.
      const introSafety = window.setTimeout(() => {
        if (intro.progress() === 0) intro.progress(1)
      }, 1600)

      // ── 2. 표지 시차 ───────────────────────────────────────────────────────────
      // 사진은 천천히 따라 올라오고 글자는 조금 더 빨리 빠진다 = 깊이가 생긴다.
      const cover = document.querySelector('.mg-cover')
      if (cover) {
        gsap.to('.mg-cover-image', {
          yPercent: 12,
          ease: 'none',
          scrollTrigger: { trigger: cover, start: 'top top', end: 'bottom top', scrub: 1 },
        })
        // ⚠⚠ 위치 이동과 사라짐을 **분리**한다. 예전엔 한 트윈에서 yPercent 와 opacity 를 같이
        //   굴리고 end 를 'bottom 35%' 로 당겼는데, 그러면 투명도 페이드가 **스크롤 0 부터
        //   화면높이의 65% 지점까지 내내** 진행된다(= 표지를 보는 대부분의 시간 동안 이름·판권이
        //   반투명 '유령'으로 떠 있다). 2026-08-12 사장님이 그 상태를 오류로 지적했고,
        //   실제로 스크롤 48% 지점에서 opacity 0.26 이 계산으로도 화면으로도 확인됐다.
        //   → 이동은 표지 내내 완만하게, 사라짐은 **끝에서 짧고 분명하게**.
        gsap.to('.mg-cover-inner', {
          yPercent: -14,
          ease: 'none',
          scrollTrigger: { trigger: cover, start: 'top top', end: 'bottom top', scrub: 1 },
        })
        gsap.to('.mg-cover-inner', {
          autoAlpha: 0,
          ease: 'none',
          // 62% 까지는 또렷하게 읽히고, 그 뒤 26% 구간에서 빠진다.
          // (autoAlpha 를 쓰는 이유: 다 사라진 뒤 visibility:hidden 이 되어 안 보이는 링크가
          //  클릭을 가로채지 않는다)
          scrollTrigger: { trigger: cover, start: '62% top', end: '88% top', scrub: 1 },
        })
      }

      // ── 3. 여는 글 ────────────────────────────────────────────────────────────
      const foreword = document.querySelector('.mg-foreword')
      if (foreword) {
        gsap.from(foreword.children, {
          y: 26,
          autoAlpha: 0,
          duration: 1.2,
          stagger: 0.12,
          ease: EASE,
          scrollTrigger: { trigger: foreword, start: 'top 82%', once: true },
        })
      }

      // ── 4. 장 표제와 룰 ───────────────────────────────────────────────────────
      // ⚠ 셀렉터를 `[id^="section-"] h2` 로 두면 텍스트 섹션 본문의 리치텍스트 h2 까지 잡힌다.
      //   섹션 '제목'은 언제나 SectionContainer 의 헤더 래퍼 안에 있다.
      gsap.utils.toArray<HTMLElement>('#portfolio-start [class~="group/header"]').forEach((header) => {
        const h2 = header.querySelector('h2')
        if (h2) {
          gsap.from(h2, {
            y: 12,
            autoAlpha: 0,
            duration: 1,
            ease: EASE,
            scrollTrigger: { trigger: header, start: 'top 88%', once: true },
          })
        }
        // 표제 위 테마색 룰이 가운데에서 펼쳐진다(CSS 의 ::before 가 이 변수를 읽는다).
        // 가상 요소는 직접 애니메이트할 수 없으므로 부모의 커스텀 속성을 굴린다.
        // ⚠ CSS 기본값은 1 이다 — GSAP 이 돌지 않는 환경에서도 룰은 보인다(연출 실패 ≠ 콘텐츠 소실).
        gsap.fromTo(
          header,
          { '--mg-rule': 0 },
          {
            '--mg-rule': 1,
            duration: 1.2,
            ease: EASE,
            scrollTrigger: { trigger: header, start: 'top 88%', once: true },
          }
        )
      })

      // ── 5. 액자 안 시차 ───────────────────────────────────────────────────────
      // 사진이 액자 안에서 아주 천천히 흐른다. 카드가 화면에 머무는 '내내' 도는 유일한 움직임이라
      // 페이지가 정적으로 굳지 않는다.
      // ⚠ img 자체는 표적에서 뺀다 — ProjectCard 가 group-hover:scale-[1.03] 로 img 의 transform 을
      //   이미 쓰고 있어 겹치면 호버가 죽는다. 한 겹 위 홀더를 굴린다.
      // ⚠ scale 을 먼저 깔지 않으면 이동분만큼 액자 아래위에 빈틈이 생긴다.
      const frames = gsap.utils.toArray<HTMLElement>(
        '#portfolio-start div[style*="card-corner-radius"].overflow-hidden'
      )
      frames.forEach((frame) => {
        const img = frame.querySelector('img')
        const holder = img?.parentElement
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

      // ── 6. 늦게 뜬 썸네일 대응 ────────────────────────────────────────────────
      // 이미지가 나중에 로드되면 카드 높이가 바뀌어 위에서 잡은 start/end 가 전부 밀린다.
      const onLoad = () => ScrollTrigger.refresh()
      window.addEventListener('load', onLoad)
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('#portfolio-start img'))
      imgs.forEach((i) => { if (!i.complete) i.addEventListener('load', onLoad, { once: true }) })

      return () => {
        window.clearTimeout(introSafety)
        window.removeEventListener('load', onLoad)
        imgs.forEach((i) => i.removeEventListener('load', onLoad))
      }
    })

    return () => ctx.revert()
  }, [])

  return null
}
