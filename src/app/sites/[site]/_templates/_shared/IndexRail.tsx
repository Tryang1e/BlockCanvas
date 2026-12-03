'use client'

import { useEffect, useState } from 'react'

/**
 * 좌측 고정 목차 레일 — 잡지의 러닝헤드(펼침면마다 반복되는 발행처·장 제목)를 옮긴 것.
 * 스크롤 내내 '누구의 지면인지'와 '지금 몇 장인지'가 왼쪽에 남는다.
 *
 * ⚠ 이 레일이 켜지는 폭에서는 우측 점 레일(ScrollSpyNav)을 CSS 로 숨겨야 한다 — 둘 다 섹션
 *   이동 기능이라 같이 두면 내비게이션이 두 줄로 선다(예전에 실제로 그렇게 됐던 자리다).
 *   숨김은 이 컴포넌트를 쓰는 템플릿의 스코프 CSS 가 담당한다(공유 컴포넌트는 안 건드린다).
 * ⚠ 활성 판정 rootMargin 은 ScrollSpyNav 와 **같은 값**을 쓴다. 다르면 레일이 켜지고 꺼지는
 *   폭 경계에서 화면 폭만 바꿔도 활성 섹션이 달라 보인다.
 * ⚠ 색은 전부 CSS 변수로 받는다 — 템플릿마다 팔레트가 다르므로 여기서 색을 하드코딩하면
 *   레일만 남의 옷을 입는다.
 */

const ROOT_MARGIN = '-20% 0px -60% 0px'

export default function IndexRail({
  name,
  handle,
  sections,
  vars,
}: {
  name: string
  handle: string
  /** DraggablePortfolio 의 visibleSections 와 같은 규칙으로 걸러진 목록(visibleSectionList) */
  sections: { id: string; name: string; numbered?: boolean }[]
  /** 템플릿 팔레트 변수명 */
  vars: { ink: string; soft: string; faint: string; hair: string; accent: string; tint?: string }
}) {
  const [activeId, setActiveId] = useState('')

  useEffect(() => {
    if (sections.length === 0) return
    const observer = new IntersectionObserver(
      (entries) => {
        let visible: string | null = null
        for (const e of entries) if (e.isIntersecting) visible = e.target.id
        if (visible) setActiveId(visible.replace('section-', ''))
      },
      { root: null, rootMargin: ROOT_MARGIN, threshold: 0 }
    )
    sections.forEach((s) => {
      const el = document.getElementById(`section-${s.id}`)
      if (el) observer.observe(el)
    })
    return () => observer.disconnect()
  }, [sections])

  const scrollTo = (id: string) =>
    document.getElementById(`section-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  // 지면의 CSS 카운터와 같은 규칙으로 도는 번호기. 렌더 중 한 번씩만 당겨 쓴다.
  const numberedTotal = sections.filter((s) => s.numbered !== false).length

  return (
    <div
      className="sticky"
      // 내비 높이는 반응형이라 상수로 박으면 어긋난다 — 레일이 내비 아래로 정확히 붙도록
      // 템플릿 디렉터가 실측해 --tpl-nav-h 를 채운다(없으면 72px 로 근사).
      style={{ top: 'calc(var(--tpl-nav-h, 72px) + 2rem)' }}
    >
      <div className="text-[13px] font-bold tracking-[-0.01em] leading-snug break-keep" style={{ color: `var(${vars.ink})` }}>
        {name}
      </div>
      <div className="mt-1 text-[11px] font-medium tracking-[0.06em]" style={{ color: `var(${vars.faint})` }}>
        @{handle}
      </div>

      {sections.length > 0 && (
        <>
          <div className="my-5 h-px w-full" style={{ backgroundColor: `var(${vars.hair})` }} />
          <div className="mb-2.5 text-[10px] font-bold uppercase tracking-[0.24em]" style={{ color: `var(${vars.faint})` }}>
            Index
          </div>
          <nav aria-label="섹션 목차">
            <ol className="space-y-px">
              {sections.map((s, index) => {
                const active = activeId === s.id
                // ⚠ 배열 인덱스로 번호를 매기면 안 된다 — 지면의 장 번호는 CSS 카운터라
                //   **제목이 보이는 장만** 센다. 여기서도 같은 규칙으로 세야 목차와 지면이 맞는다.
                const no = s.numbered === false ? null : sections.slice(0, index + 1).filter((section) => section.numbered !== false).length
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => scrollTo(s.id)}
                      aria-current={active ? 'true' : undefined}
                      className="group/rail w-full text-left flex items-baseline gap-2.5 py-2 pl-3 pr-2.5 -ml-3 relative rounded-md transition-colors"
                      style={{ backgroundColor: active && vars.tint ? `var(${vars.tint})` : 'transparent' }}
                    >
                      <span
                        aria-hidden
                        className="absolute left-0 top-1/2 -translate-y-1/2 w-[2px] rounded-full transition-all duration-300"
                        style={{ height: active ? '1.05rem' : '0rem', backgroundColor: `var(${vars.accent})` }}
                      />
                      <span
                        aria-hidden={no === null}
                        className="shrink-0 text-[10px] font-bold tabular-nums tracking-[0.14em]"
                        style={{ color: active ? `var(${vars.accent})` : `var(${vars.faint})` }}
                      >
                        {/* 제목을 숨긴 장은 지면에 번호가 안 붙는다 — 목차에서도 번호 대신
                            자리만 지키는 표식을 둔다(번호를 주면 그 아래 장들이 전부 밀린다) */}
                        {no === null ? '—' : String(no).padStart(2, '0')}
                      </span>
                      <span
                        className="text-[12.5px] font-medium leading-snug break-keep"
                        style={{ color: active ? `var(${vars.ink})` : `var(${vars.soft})`, opacity: active ? 1 : 0.78 }}
                      >
                        {s.name}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ol>
          </nav>
          {/* 폴리오 — 책의 쪽번호 자리 */}
          <div className="mt-5 pt-4 border-t" style={{ borderColor: `var(${vars.hair})` }}>
            <span className="text-[10px] font-bold tabular-nums tracking-[0.16em]" style={{ color: `var(${vars.faint})` }}>
              {(() => {
                // ⚠ 분모·분자 모두 '번호가 붙는 장'만 센다 — 목록의 번호와 어긋나면
                //   03 / 10 인데 목록엔 03 이 없는 상황이 된다.
                let seen = 0
                let current = 0
                for (const s of sections) {
                  if (s.numbered !== false) seen += 1
                  if (s.id === activeId) { current = s.numbered !== false ? seen : 0; break }
                }
                return `${String(current || 1).padStart(2, '0')} / ${String(numberedTotal || 1).padStart(2, '0')}`
              })()}
            </span>
          </div>
        </>
      )}
    </div>
  )
}
