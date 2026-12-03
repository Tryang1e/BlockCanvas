/**
 * 템플릿별 작품 그리드 재정의 — 템플릿이 '진짜로 달라 보이게' 만드는 핵심 장치.
 *
 * ── 왜 이게 필요했나 ──────────────────────────────────────────────────────────
 * 포트폴리오 지면의 8할은 작품 그리드다. 그런데 그 그리드가 모든 템플릿에서 물리적으로 같은
 * 컴포넌트(SectionContainer)라, 템플릿이 머리말·여백·서체만 바꾸는 한 무엇을 해도 "같은
 * 사이트에 머리말만 다른 것"이 된다(2026-08-12 사장님: "거의 지금 다를게없어보임").
 * 그래서 **열 수·카드 비율·[SIZE] 스팬**까지 템플릿이 정할 수 있게 열었다.
 *
 * ⚠⚠ 기본 템플릿(classic)에는 절대 쓰지 않는다 — 사장님이 못박은 경계다.
 *    이 CSS 는 각 템플릿 레이아웃의 <style> 안에서만 렌더되므로 classic 경로에는 한 줄도 안 나간다.
 *
 * ── SectionContainer 원본이 하는 일(건드리지 않고 덮어야 하는 대상) ──────────────
 *   • `#grid-{id}` 에 `--col-width` 와 `grid-auto-rows: calc(--col-width * 9/16)` 를 건다.
 *     ⚠ **ID 셀렉터(특이도 1,0,0)** 이므로 클래스만으로는 못 이긴다.
 *   • 그리드 자체는 Tailwind `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` (0,1,0).
 *   • 카드 스팬은 제목의 `[SIZE:WxH]` 를 `lg:col-span-2/3`, `row-span-2/3` 클래스로 변환 (0,1,0).
 *   • '작품 추가' 버튼은 높이를 **인라인 style** 로 `calc(--col-width * 9/16)` 박는다.
 *     ⚠ 인라인은 어떤 셀렉터보다 세므로 **!important 로만** 덮인다.
 *   • ⚠⚠ **ProjectCard 루트도 높이를 인라인으로 박는다**(ProjectCard.tsx, `9/16` 하드코딩 +
 *     제목의 `[SIZE:WxH]` 에서 읽은 세로 칸수 h). 여기서 나오는 함정이 둘이다:
 *       ① 스팬 무력화(neutralizeSpans)는 CSS 로 `grid-row: span 1` 만 되돌린다 — 카드의 인라인
 *          높이는 여전히 h칸이라 **카드가 자기 칸을 넘어 아래 카드를 덮는다**(라이브에 `[SIZE:2x2]`
 *          작품이 10건 있어 실제로 터진다).
 *       ② `ratio` 를 바꿔도 카드는 16:9 그대로라 행 높이와 어긋난다.
 *     → 둘 다 아래 `CARD` 규칙(!important)이 카드 높이를 다시 계산해 막는다.
 *
 * 여기서 쓰는 셀렉터 `#portfolio-start [id^="grid-"]:not([id^="grid-wrapper-"])` 는 (1,0,2) 라
 * 원본 (1,0,0) 을 이긴다. `:not()` 이 꼭 필요하다 — 래퍼(`#grid-wrapper-{id}`)가 컨테이너
 * 쿼리의 기준(containerType: inline-size)이라, 거기에 --col-width 를 걸면 `100cqw` 가 자기
 * 자신이 아닌 **바깥 컨테이너**를 기준으로 풀려 값이 어긋난다.
 */

/**
 * '제목을 숨긴 섹션'의 헤더 셀렉터 — 템플릿 장식을 꺼야 하는 자리.
 *
 * SectionContainer 는 방문자에게 제목이 꺼진 섹션의 `h2` 를 **아예 렌더하지 않는다**. 그런데
 * 헤더 래퍼는 그대로 남아서, 템플릿이 헤더에 걸어 둔 장식만 덩그러니 남는다 —
 * magazine 은 제목 없는 괘선 한 줄, monograph 는 액센트 룰 + 2.5rem 패딩, stack 은 5rem 빈 여백.
 * (라이브에 제목 숨긴 섹션이 8개 있다.)
 *
 * ⚠ 소유자 화면에는 h2 가 항상 렌더되므로(흐린 취소선 상태) 이 규칙은 걸리지 않는다 = 의도대로.
 *   소유자는 '여기 제목이 있고 지금 꺼져 있다'를 봐야 편집할 수 있다.
 */
export const HEADER_TITLELESS = '#portfolio-start [class~="group/header"]:not(:has(h2))'

/**
 * 텍스트 섹션(리치텍스트) 제목의 크기 상한 — **위계 역전을 막는 장치**.
 *
 * ── 왜 필요한가 ───────────────────────────────────────────────────────────────
 * 텍스트 섹션은 `prose-lg md:prose-xl` 이라 유저가 넣은 h1/h2/h3 가 넓은 화면에서
 * **56 / 36 / 30px** 로 렌더된다. 그런데 신규 템플릿들은 장 표제를 일부러 작게 잡는다
 * (아카이브 12.5px 모노 라벨 · 스택 13px · 모노그래프 19~21px · 매거진 22~28px).
 * 그래서 유저가 소개글에 제목 한 줄만 넣어도 **그 소제목이 지면의 장 표제를 3배로 눌러버린다** —
 * 실측 화면에서 아카이브의 'About'(36px 볼드 산세리프)이 '▪ RENDERED MINECRAFT BUILDS'(12.5px)
 * 위에 올라앉아, 무엇이 큰 단위이고 무엇이 그 안의 소제목인지 읽히지 않았다.
 *
 * ⚠ 유저 콘텐츠를 지우거나 바꾸지 않는다 — **크기 축척만** 템플릿의 것으로 통일한다.
 *   (기본 템플릿 classic 은 장 표제가 30~48px 이라 애초에 역전이 없다 → 이 함수를 쓰지 않는다.)
 * ⚠ 특이도: `#portfolio-start .prose h2` = (1,1,1). Tailwind Typography 는 `:where()` 로
 *   감싸 (0,1,1) 이라 !important 없이 이긴다.
 * ⚠ 유저가 에디터에서 **직접 지정한 인라인 font-size 는 그대로 이긴다** — 의도대로다
 *   (유저가 명시한 값은 템플릿이 덮지 않는다는 이 코드베이스의 기존 원칙).
 */
export function proseHeadingScale(h1: number, h2: number, h3: number): string {
  return `
    #portfolio-start .prose h1 { font-size: ${h1}px; line-height: 1.2; }
    #portfolio-start .prose h2 { font-size: ${h2}px; line-height: 1.3; }
    #portfolio-start .prose h3 { font-size: ${h3}px; line-height: 1.4; }
    #portfolio-start .prose h4 { font-size: ${Math.round(h3 * 0.9)}px; line-height: 1.45; }
  `
}

export interface TemplateGridConfig {
  /**
   * 화면 폭별 열 수(sm 640 / lg 1024 / xl 1280 / xxl 1536). lg 값이 이 템플릿의 '얼굴'이다.
   * ⚠ xl·xxl 은 선택이며, **좌측 레일처럼 폭을 먹는 장치가 있는 템플릿은 열 증가를 더 넓은
   *   폭으로 미뤄야 한다.** 매거진에서 레일(1280~)과 4열(1280~)을 같이 켰더니 1440 화면에서
   *   카드가 266px 까지 떨어졌다(실측) — 무엇을 지었는지 안 읽히는 크기다. 4열을 xxl 로 미루면
   *   같은 화면에서 372px 가 된다.
   */
  cols: { base: number; sm: number; lg: number; xl?: number; xxl?: number }
  /**
   * 카드 높이 비율(세로/가로). 0.5625(=9/16) 가 원본.
   * ⚠ 마인크래프트 스크린샷은 대개 16:9 라, 이 값을 키우면 object-cover 가 좌우를 잘라낸다.
   *   '더 크게'가 목적이면 비율이 아니라 **열 수를 줄이는 쪽**이 원본을 안 자른다.
   * ⚠ 행 높이만 바꾸면 카드가 따라오지 않는다(ProjectCard 가 16:9 를 인라인으로 박음) —
   *   아래 CARD 규칙이 카드 높이를 같이 다시 계산하므로 이 값 하나만 바꾸면 된다.
   */
  ratio?: number
  /**
   * 크리에이터가 제목에 넣은 `[SIZE:2]`·`[SIZE:3]` 스팬을 무시할지.
   * ⚠ **열이 3보다 적으면 반드시 true 여야 한다.** 2열 그리드에 col-span-3 카드가 들어오면
   *   암묵적 3번째 열이 생겨 레이아웃이 통째로 깨진다(실측으로 확인된 함정).
   * ⚠ true 로 두면 그 템플릿에서는 크리에이터가 지정한 카드 크기 의도가 무시된다 —
   *   사장님 승인 사항이다(2026-08-12: "기본 템플릿만 건들지마셈").
   */
  neutralizeSpans?: boolean
}

/** 열 N개일 때의 --col-width 수식. 간격이 (N-1)개 들어간다 */
function colWidth(n: number): string {
  return n <= 1
    ? '100cqw'
    : `calc((100cqw - ${n - 1} * var(--grid-gap, 24px)) / ${n})`
}

function block(n: number, ratio: number): string {
  return `
    grid-template-columns: repeat(${n}, minmax(0, 1fr));
    --col-width: ${colWidth(n)};
    grid-auto-rows: calc(var(--col-width) * ${ratio});
  `
}

/** 카드 한 칸 높이 — ProjectCard 의 인라인 수식과 같은 단위계(container query 픽셀) */
function rowHeight(ratio: number): string {
  return `calc(var(--col-width, 100cqw) * ${ratio})`
}

/** h칸을 차지하는 카드의 높이. 칸 사이에 간격이 (h-1)개 들어간다 */
function spanHeight(h: number, ratio: number): string {
  return h <= 1
    ? rowHeight(ratio)
    : `calc(${h} * ${rowHeight(ratio)} + ${h - 1} * var(--grid-gap, 24px))`
}

export function buildGridCss(cfg: TemplateGridConfig): string {
  const ratio = cfg.ratio ?? 9 / 16
  const { base, sm, lg, xl, xxl } = cfg.cols

  // ⚠ 열이 3보다 적은데 스팬을 살려두면 반드시 깨진다 — 설정 실수를 여기서 흡수한다.
  const neutralize = cfg.neutralizeSpans ?? Math.min(base, sm, lg, xl ?? lg, xxl ?? lg) < 3

  const GRID = '#portfolio-start [id^="grid-"]:not([id^="grid-wrapper-"])'
  // '작품 추가' 버튼(소유자 전용)은 높이를 인라인으로 박으므로 !important 로만 맞출 수 있다.
  const ADD = '#portfolio-start a[href^="/editor?section_id="]'
  // 그리드 아이템 > ProjectCard 루트. 인라인 height 를 소유한 쪽이 이 안쪽 div 다.
  const CARD = `${GRID} > div > div`

  // 원본과 같은 비율이고 스팬도 살아 있으면 카드 높이는 ProjectCard 계산 그대로가 정답이라
  // 아무것도 덮지 않는다(건드리지 않는 것이 가장 안전하다).
  const needCardHeight = neutralize || Math.abs(ratio - 9 / 16) > 1e-6

  return `
    ${GRID} { ${block(base, ratio)} }
    @media (min-width: 640px) { ${GRID} { ${block(sm, ratio)} } }
    @media (min-width: 1024px) { ${GRID} { ${block(lg, ratio)} } }
    ${xl ? `@media (min-width: 1280px) { ${GRID} { ${block(xl, ratio)} } }` : ''}
    ${xxl ? `@media (min-width: 1536px) { ${GRID} { ${block(xxl, ratio)} } }` : ''}

    /* 비율을 바꾸면 이 버튼만 16:9 로 남아 그리드에서 혼자 튄다 */
    ${ADD} { height: calc(var(--col-width, 100cqw) * ${ratio}) !important; }

    ${needCardHeight ? `
    /* ⚠⚠ 카드 높이 재계산 — ProjectCard 가 인라인으로 박은 높이를 여기서만 덮을 수 있다.
       스팬을 무력화한 템플릿에서는 카드도 반드시 한 칸으로 줄여야 한다. CSS 로 grid-row 만
       되돌리면 카드는 여전히 h칸 높이라 아래 카드를 덮어버린다. */
    ${CARD} { height: ${spanHeight(1, ratio)} !important; }
    ${neutralize ? '' : `
    ${GRID} > [class~="row-span-2"] > div { height: ${spanHeight(2, ratio)} !important; }
    ${GRID} > [class~="row-span-3"] > div { height: ${spanHeight(3, ratio)} !important; }
    `}` : ''}

    ${neutralize ? `
    /* [SIZE:WxH] 스팬 무력화 — 열이 적은 템플릿에서 레이아웃 붕괴를 막는다.
       ⚠ 클래스 토큰으로 특정한다(특이도 1,0,1 > 0,1,0). SectionContainer 는 건드리지 않는다. */
    #portfolio-start [class~="sm:col-span-2"],
    #portfolio-start [class~="lg:col-span-2"],
    #portfolio-start [class~="lg:col-span-3"] { grid-column: span 1 / span 1; }
    #portfolio-start [class~="row-span-2"],
    #portfolio-start [class~="row-span-3"] { grid-row: span 1 / span 1; }
    ` : ''}
  `
}
