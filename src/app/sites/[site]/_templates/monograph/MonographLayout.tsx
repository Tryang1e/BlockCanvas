import Image from 'next/image'
import Link from 'next/link'
import BannerUploadButton from '@/components/creator/BannerUploadButton'
import AvatarUploadButton from '@/components/creator/AvatarUploadButton'
import DraggablePortfolio from '@/components/creator/DraggablePortfolio'
import DraggablePeersBadge from '@/components/creator/DraggablePeersBadge'
import ThemeColorEditor from '@/components/creator/ThemeColorEditor'
import ThemeEffectEditor from '@/components/creator/ThemeEffectEditor'
import { PreviewLinkCard } from '@/components/ui/preview-link-card'
import MagneticEffect from '@/components/ui/MagneticEffect'
import TemplateShell from '../_shared/TemplateShell'
import MonographDirector from './MonographDirector'
import { buildGridCss, proseHeadingScale, HEADER_TITLELESS } from '../_shared/templateGrid'
import { buildSnsLinks, countPublished, readableInk, safeThemeColor, type TemplateLayoutProps } from '../_shared/types'

/**
 * 모노그래프 — 도록(圖錄).
 *
 * ── 왜 이 방향인가 ─────────────────────────────────────────────────────────────
 * 이 사이트에 올라오는 것은 결국 '상상의 건축을 찍은 사진'이다. 그래서 이 템플릿의 원칙은
 * **더하지 않는 것**이다.
 *
 *   ① 표지는 전면 사진. 글자는 아주 작고 정확하게 왼쪽 아래 판권 블록에만 앉는다.
 *      (이전 버전의 font-weight 200 · 9rem 짜리 거대 얇은 표제는 어느 템플릿 사이트에나 있는
 *       문법이라 '우리 것'이 되지 못했다. 크기를 절반으로 줄이고 웨이트를 되찾았다.)
 *   ② 작품 그리드는 **전폭**이다. 바깥 여백을 그리드 간격과 같은 값으로만 두어, 지면 전체가
 *      하나의 도판 모듈로 읽힌다.
 *   ③ 액자를 없앤다 — 보더 0, 그림자 0. 마인크래프트 스크린샷은 이미 경계가 분명해서
 *      테두리를 두르면 액자 안에 액자를 넣는 꼴이 된다.
 *   ④ 크리에이터 테마색은 장 표제 위 짧은 룰 딱 한 곳에만 쓴다. 색을 아껴야 의미가 생긴다.
 *
 * ── 이전 버전에서 걷어낸 것과 그 이유 ────────────────────────────────────────────
 *   • 적층(退) 연출(지나간 카드를 blur 5px / opacity 0.3 으로 물림) — **포트폴리오에서 작품을
 *     흐리게 만드는 연출은 하면 안 된다**. 스크롤을 조금만 멈춰도 방금 본 작품이 뭉개진다.
 *   • ScrollFillText 속표지("SELECTED WORKS" 윤곽선 대문자) — 템플릿 클리셰라 개성이 0이고,
 *     한 화면(78vh)을 통째로 먹으면서 작품은 한 장도 안 보여준다.
 *   • 판권면 마퀴 띠(장 제목이 흐르는 띠) — 정보가 아니라 소음이었다.
 *
 * ⚠ 2026-08-12: 사장님이 **기본 템플릿(classic)을 제외하고 그리드 재정의를 허용**했다
 *   ("기본 템플릿만 건들지마셈"). 그래서 이 템플릿은 전폭 + **2열 대형 도판**으로 간다.
 *   열을 줄이면 `[SIZE:3]` 카드가 암묵적 열을 만들어 깨지므로 스팬 무력화가 함께 켜져야
 *   한다(buildGridCss 가 자동으로 처리한다).
 * ⚠ 비율은 원본 16:9 를 유지한다 — '크게'는 열 수로 얻는다.
 *
 * ⚠ 2026-08-16: **자체 껍데기를 버리고 TemplateShell 로 옮겼다.** 그전까지 이 템플릿만 루트·배경·
 *   내비·푸터를 따로 들고 있었고 props 인터페이스도 types.ts 와 따로 복사돼 있어서, 공통 prop 을
 *   하나 추가하면 **여기만 조용히 안 받는** 구조였다. 화면은 그대로다(Shell 이 같은 마크업을 낸다).
 */
export default function MonographLayout(props: TemplateLayoutProps) {
  const {
    creatorName, isOwner, profile, profileData, snsSettings,
    themeBgEffect, sections, projects, wipLogs, recommendedCreators,
  } = props

  const displayName = profile.display_name || profile.creator_name
  const themeColor = safeThemeColor(profileData.theme_bg_color)
  const snsLinks = buildSnsLinks(profileData, snsSettings)

  // 표제는 표지 사진 위에 얹히므로 긴 이름은 한 단계 줄인다(두 줄로 접히면 판권 블록이 무너진다)
  const nameLen = displayName.length
  const nameMax = nameLen > 18 ? 2.6 : nameLen > 12 ? 3.4 : 4.6

  // 표지의 '도록 정보' — 고정 문구 대신 이 사람이 실제로 가진 수치를 얹는다.
  // ⚠ projects 는 소유자 화면에서 비공개 작품까지 포함하므로 방문자와 같은 수를 보이도록 걸러 센다.
  const publishedCount = countPublished(projects)

  // ── 지면색 = 크리에이터의 배경 테마 설정 ────────────────────────────────────────
  // ⚠ 2026-08-31 사장님 지시로 바뀐 지점이다. 예전에는 배경 설정과 무관하게 #0A0A0B 로
  //   고정(검은 갤러리)이었는데, 이제 **테마 배경색이 그대로 지면이 된다** = TemplateShell 이
  //   깔아 둔 전역 배경(themeColor)과 본문 시트가 같은 색이라 지면이 하나로 이어져 보인다.
  // ⚠⚠ 그래서 잉크를 고정할 수 없다 — 흰 테마인 크리에이터에게 밝은 잉크를 그대로 주면
  //   '흰 종이에 흰 글씨'가 된다(예전 '검은 종이에 검은 글씨' 사고의 정확한 대칭).
  //   readableInk 가 두 잉크를 실제로 대 보고 이기는 쪽을 준다(중간 밝기 테마까지 안전).
  // ⚠ 아래 CSS 는 거의 전부 --mg-ink / --mg-paper 의 color-mix 로 짜여 있어, 이 두 값만
  //   뒤집으면 파생 토큰·되칠 규칙이 **양방향으로 함께 따라온다**(그래서 규칙을 안 늘려도 된다).
  const paper = themeColor
  const { ink, onDark } = readableInk(paper)

  const css = `
    /* ══ 색 — 지면은 크리에이터의 배경 테마색 ════════════════════════════
       도판이 놓이는 '벽'을 크리에이터가 직접 고른다. 어두운 테마면 미술관의 검은 벽이,
       밝은 테마면 화집의 흰 지면이 된다 — 어느 쪽이든 도판이 주인공인 구조는 같다.
       ⚠ 잉크는 서버에서 계산해 넣는다(readableInk). CSS 만으로는 지면 밝기를 알 수 없다.
       ⚠ :root.dark 변형은 두지 않는다 — 이 사이트는 라이트 전용이다(ThemeProvider 가
         마운트마다 'dark' 클래스를 제거한다). */
    .mg-root {
      --mg-paper: ${paper};
      --mg-ink: ${ink};
      --mg-ink-soft: color-mix(in oklch, var(--mg-ink) 62%, var(--mg-paper));
      --mg-hair: color-mix(in oklch, var(--mg-ink) 20%, var(--mg-paper));
      /* 액센트 = 지면색을 같은 계열로 밀어 올린(또는 내린) 색.
         ⚠ 테마색을 그대로 쓰면 안 된다 — 이제 지면이 곧 테마색이라 **액센트가 지면에
           녹아 사라진다**(장 표제 위 룰이 통째로 안 보인다). 밝은 지면에서는 어둡게,
           어두운 지면에서는 밝게 밀어야 같은 색상 계열을 유지하면서 눈에 걸린다. */
      --mg-accent: color-mix(in oklch, var(--bc-theme, #222222) ${onDark ? '45%, #FFFFFF' : '55%, #000000'});
    }

    /* ⚠⚠ 공유 컴포넌트가 **밝은 지면을 전제로 색을 박아 둔** 곳들을 되돌린다.
       ⚠ 아래 규칙들의 주석은 전부 '검은 지면' 기준으로 쓰여 있는데, 그건 이 규칙이 생긴
         이유(2026-08-12 지면을 검게 만들면서 터진 사고들)를 적어 둔 것이다. 규칙 자체는
         전부 var(--mg-ink)/var(--mg-paper)/color-mix 로만 짜여 있어 **지면이 밝든 어둡든
         양방향으로 옳게 동작한다** — 2026-08-31 지면이 테마색을 따르게 바뀐 뒤에도
         규칙을 하나도 늘리지 않아도 됐던 이유가 이것이다. 새 규칙을 더할 때도 같은 원칙을
         지킬 것(절대 색을 직접 박지 말 것).
       ① 텍스트 섹션(리치텍스트)은 Tailwind Typography 라 색이 CSS 변수로 들어간다 →
          변수를 갈아끼우는 게 가장 확실하다(선택자 싸움이 없다).
       ⚠ 크리에이터가 에디터에서 **직접 지정한 글자색은 인라인이라 그대로 이긴다** —
         이건 의도대로다(유저가 정한 값은 템플릿이 덮지 않는다). 다만 어두운 색을
         골라 둔 유저는 이 템플릿에서 안 읽힐 수 있다는 뜻이기도 하다. */
    #portfolio-start .prose {
      color: var(--mg-ink);
      --tw-prose-body: var(--mg-ink);
      --tw-prose-headings: var(--mg-ink);
      --tw-prose-bold: var(--mg-ink);
      --tw-prose-quotes: var(--mg-ink);
      --tw-prose-lead: var(--mg-ink-soft);
      --tw-prose-links: var(--mg-accent);
      --tw-prose-bullets: var(--mg-hair);
      --tw-prose-hr: var(--mg-hair);
      --tw-prose-quote-borders: var(--mg-hair);
      --tw-prose-captions: var(--mg-ink-soft);
      --tw-prose-code: var(--mg-ink);
      --tw-prose-th-borders: var(--mg-hair);
      --tw-prose-td-borders: var(--mg-hair);
    }
    /* ② 점선 빈 상자(작품 추가·비디오 추가)는 bg-neutral-50/bg-white 라 검은 지면에
       흰 상자가 된다. 둘 다 '아직 없는 자리'를 뜻하므로 같은 문법으로 되돌린다.
       ⚠ 드롭존 오버레이(파란 점선)는 제외해야 하므로 border-dashed 전체가 아니라
         실제 두 요소(추가 링크 / 추가 버튼)만 특정한다. */
    #portfolio-start a[href^="/editor?section_id="] > div,
    #portfolio-start button[class~="border-dashed"] {
      background: transparent;
      border-color: color-mix(in oklch, var(--mg-ink) 28%, transparent);
      color: var(--mg-ink-soft);
    }
    #portfolio-start button[class~="border-dashed"] [class~="text-neutral-800"] { color: var(--mg-ink); }
    #portfolio-start button[class~="border-dashed"] [class~="text-neutral-400"] { color: var(--mg-ink-soft); }

    /* ③ WIP 타임라인 — 이 지면에서 **실제로 사라지던** 콘텐츠였다. 제목이 text-neutral-950
       하드코딩이라 검은 종이 위에서 안 보인다(라이브에 wip_timeline 섹션이 3개 있다).
       ⚠ 되칠은 반드시 [data-wip-timeline] 안으로 한정한다 — 같은 토큰(text-neutral-950)이
         **흰 카드 안**에도 21곳 쓰여서, 전역으로 뒤집으면 흰 카드에 흰 글씨가 된다.
       ⚠ 카드(bg-white)는 일부러 흰색으로 둔다. 도록의 색인 카드처럼 읽히고, 카드를 어둡게
         바꾸려면 그 안의 글자색을 전부 다시 칠해야 해서 위험 대비 얻는 게 없다.
       ⚠ h2·input 으로 한정 = 지면 위에 맨몸으로 놓인 둘(타임라인 제목·제목 편집칸)뿐이다.
         카드 안의 같은 토큰은 h3·button 이라 안 걸린다(= 흰 카드 안전). */
    #portfolio-start [data-wip-timeline] h2[class~="text-neutral-950"],
    #portfolio-start [data-wip-timeline] input[class~="text-neutral-950"] { color: var(--mg-ink); }
    /* 보기·정렬 토글: 회색 칩(bg-neutral-200)이 검은 지면에서 뭉갠다 → 어두운 칩으로 */
    #portfolio-start [data-wip-timeline] [class~="bg-neutral-200"] {
      background-color: color-mix(in oklch, var(--mg-ink) 12%, var(--mg-paper));
      border-color: var(--mg-hair);
    }
    #portfolio-start [data-wip-timeline] [class~="bg-neutral-200"] [class~="text-neutral-500"] {
      color: var(--mg-ink-soft);
    }
    /* 선택된 칩·버튼은 bg-neutral-950 이라 검은 지면에 검은 덩어리가 된다 → 명암 반전 */
    #portfolio-start [data-wip-timeline] [class~="bg-neutral-950"] {
      background-color: var(--mg-ink);
      border-color: var(--mg-ink);
      color: var(--mg-paper);
    }
    /* 헤더 아래 구분선(테마 보더)은 검은 지면에서 너무 어둡다 */
    #portfolio-start [data-wip-timeline] [class~="border-b-2"] { border-color: var(--mg-hair); }

    /* ④ 명함 푸터(#contact) — 지면 끝에 **흰 화면 120vh** 가 통째로 붙던 자리다.
       ⚠⚠ 처음엔 '지면만 검게 하고 흰 명함은 그대로 둔다'로 짰다가 실측으로 폐기했다.
         #contact 안의 진한 글자 7개가 **전부 지면 위에 맨몸으로 놓여 있고**(흰 면이 보호해 주는
         글자는 하나도 없다), 더 결정적으로 **명함 카드는 접힌 상태에서 bg-white/5 = 거의 투명**
         이라 같은 글자가 상태에 따라 '검은 지면 위'와 '흰 카드 위'를 오간다. 한쪽에 맞추면
         반드시 다른 쪽이 깨진다 → **푸터 전체를 어둡게** 가는 것만이 상태와 무관하게 성립한다.
       ⚠ 접힌 상태의 점선 카드는 토큰이 bg-white/5 (≠ bg-white)라 아래 규칙에 안 걸린다 =
         의도대로 투명한 플레이스홀더로 남는다.
       ⚠ 장식(.ghost-card-1/2, .bg-grid)은 GSAP 이 잡는 클래스라 이름이 안정적이다. */
    #contact {
      background-color: var(--mg-paper);
      border-color: var(--mg-hair);
      color: var(--mg-ink);
    }
    #contact [class~="bg-white"],
    #contact [class~="ghost-card-1"],
    #contact [class~="ghost-card-2"],
    #contact [class~="bg-grid"],
    #contact [class~="bg-neutral-100"] {
      background-color: color-mix(in oklch, var(--mg-ink) 6%, var(--mg-paper));
      border-color: var(--mg-hair);
      box-shadow: none;
    }
    /* 밝은 지면을 전제로 박아 둔 잉크를 되돌린다.
       ⚠ reveal-text 는 임의값(text-[#312B3B])을 쓰는 표제라 색 토큰으로는 못 잡는다 —
         GSAP 이 쓰는 클래스라 이름은 안정적이다. */
    #contact [class~="text-neutral-900"],
    #contact [class~="text-neutral-800"],
    #contact [class~="reveal-text"] { color: var(--mg-ink); }
    #contact [class~="text-neutral-600"],
    #contact [class~="text-neutral-500"],
    #contact [class~="text-neutral-400"] { color: var(--mg-ink-soft); }
    /* 접힌 명함의 6px 점선(border-neutral-800)은 검은 지면에서 사라진다 */
    #contact [class~="border-neutral-800"] { border-color: var(--mg-hair); }

    /* ⚠⚠ 지면은 **완전 불투명**이어야 한다. 배경 효과를 살리겠다고 92% 반투명으로
       뒀다가 즉시 되돌렸다(2026-08-12 사장님 "모노그래프 오류남").
       floating_blocks 는 흰 둥근 사각형(rounded-2xl, 80~120px)이 떠다니는 효과라,
       8% 만 비쳐도 검은 지면 위에 **커다란 둥근 얼룩**으로 번진다. '은은한 조명'이
       아니라 렌더링 오류로 보인다.
       ⚠ 교훈: **본문 시트를 반투명으로 만들어 배경 효과를 비추는 방법은 쓰지 말 것.**
         효과가 19종이나 되고(블록·별·격자·불꽃…) 어떤 것이 깔릴지 템플릿이 알 수 없다. */
    .mg-sheet {
      background-color: var(--mg-paper);
      color: var(--mg-ink);
    }

    /* ══ 배경 효과 — 표지에서만 보이고, 지면이 올라오면 덮인다 ══════════════
       ── 왜 이렇게 하나 ─────────────────────────────────────────────────────
       예전엔 이 템플릿에서 배경 효과가 **어디에도 안 보였다**. 시트가 완전 불투명이고
       표지는 전면 사진(100svh)이라 드러나는 구간이 0 이었기 때문이다. 그렇다고 시트를
       반투명으로 만드는 길은 이미 막혀 있다 — 2026-08-12 에 92% 로 해 봤다가 사장님이
       "모노그래프 오류남" 으로 반려했다(floating_blocks 의 흰 둥근 사각형이 지면 위에
       커다란 얼룩으로 번졌다). **작품이 깔린 지면에 효과를 비추면 안 된다**는 것이 결론이었다.

       → 그래서 지면은 손대지 않고 **효과를 표지 쪽으로 옮긴다**. 효과 루트의 z 만 올리면
         표지 사진 위에 얹히고, 스크롤해서 불투명한 시트(z-10)가 올라오면 아래에서부터
         자연스럽게 덮여 사라진다. **작품 근처에는 절대 도달하지 않는다.**
       ⭐ JS 가 한 줄도 필요 없다 — 가려짐이 순수 페인트 순서라 스크롤 이벤트·GSAP 이 없고,
         따라서 어떤 이유로도 '효과가 작품 위에 남는' 실패가 구조적으로 불가능하다.

       ── 층위(이 숫자들이 서로 맞물려 있다) ──────────────────────────────────
         테마색 배경 -z-20  <  **효과 z-5**  <  표지 스크림 z-10 · 표지 글자 z-20
                                            <  본문 시트(#content-wrapper) z-10
       ⚠ .mg-cover 는 position:relative + z-index:auto 라 **스택 컨텍스트를 만들지 않는다.**
         그래서 표지 안의 z-10/z-20 은 루트 스택에 그대로 참여하고, 효과(z-5)는 사진 위 ·
         스크림과 글자 아래에 정확히 낀다. (표지에 z-index 를 주면 이 배치가 통째로 깨진다.)
       ⚠ 시트와 스크림이 둘 다 z-10 이지만 시트가 DOM 뒤라 위에 온다 = 덮는 쪽이 시트다.

       ⚠ 셀렉터: 효과 19종이 전부 루트를 'fixed inset-0 overflow-hidden pointer-events-none z-[-1]'
         로 쓴다(실측). 공유 컴포넌트에 표식을 심지 않으려고 클래스 토큰 조합으로만 특정한다.
         TemplateShell 의 배경 div 들은 -z-20 이라 이 조합에 안 걸린다.
       ⚠ opacity 0.5 는 사진 위에 얹히기 때문이다 — 사진은 이미 정보가 많아서, 100% 로 두면
         효과가 분위기가 아니라 잡음이 된다. */
    .mg-root [class~="fixed"][class~="inset-0"][class~="z-[-1]"] {
      z-index: 5;
      opacity: 0.5;
    }

    /* ⚠ 소유자 아바타 크기 강제 — AvatarUploadButton 은 공유 편집 컴포넌트라 소스를
       건드리지 않는다. 그런데 자기 크기를 w-32 h-32 md:w-40 md:h-40(최대 160px)로
       하드코딩하고 border-4 + shadow-2xl 까지 달고 있어서, **방문자는 28px 인데
       소유자만 160px** 로 떠 판권 블록을 통째로 밀어낸다(2026-08-12 실측).
       ⚠ 셀렉터 특이도가 (0,2,0) 이라 Tailwind 단일 클래스(0,1,0)인 w-32/md:w-40 을
         미디어쿼리와 무관하게 이긴다 — !important 불필요.
       ⚠ 클래스 토큰 하나에 매이지 않도록 구조 셀렉터를 같이 건다(래퍼 div > 크기 div).
         방문자 마크업은 img 라 걸리지 않는다. */
    .mg-avatar [class~="w-32"],
    .mg-avatar > div > div {
      width: 32px;
      height: 32px;
      border-width: 1px;
      box-shadow: none;
    }

    /* ══ 여는 글 ═══════════════════════════════════════════════════════════
       도록의 서문. 라벨(작게·굵게·넓은 자간)과 본문(크게·얇게)의 대비로만 만든다.
       ⚠ 유저가 리치텍스트에서 고른 폰트는 인라인 style 이라 계속 이긴다(원칙 유지). */
    .mg-label {
      font-size: 10px; font-weight: 700;
      letter-spacing: 0.26em; text-transform: uppercase;
      color: var(--mg-ink-soft);
    }
    .mg-foreword-text {
      font-weight: 300;
      font-size: clamp(1.05rem, 1.5vw, 1.4rem);
      line-height: 1.85;
      letter-spacing: -0.011em;
      max-width: 58ch; /* 읽기 좋은 한 줄 길이는 글자 수로 정한다 — px 로 잡으면 화면마다 달라진다 */
      color: var(--mg-ink);
      white-space: pre-line;
    }

    /* ══ 전폭 도판 ════════════════════════════════════════════════════════
       바깥 여백을 그리드 간격과 같은 값으로 둔다 — 그래야 지면 전체가 하나의
       도판 모듈로 읽힌다(가장자리만 어중간하게 넓으면 '중앙 정렬한 웹페이지'로 보인다).
       ⚠ 초광폭 모니터에서 무한히 늘어나면 카드가 900px 을 넘어 우스워지므로 상한만 둔다. */
    #portfolio-start {
      max-width: 2560px;
      margin-left: auto;
      margin-right: auto;
      padding-left: var(--grid-gap, 24px);
      padding-right: var(--grid-gap, 24px);

      /* 글자용 안쪽 여백 — **도판은 지면 끝까지 흐르지만 글자는 한 줄로 선다**.
         미술 도록의 규칙 그대로다(도판은 재단선까지, 캡션은 판면 안으로).
         표지 판권 블록·여는 글이 쓰는 px-6/sm:px-10/lg:px-14 와 **같은 값에 도달**하도록
         #portfolio-start 가 이미 먹은 --grid-gap 만큼을 빼서 상쇄한다. 이 뺄셈이 없으면
         크리에이터가 그리드 간격을 키울수록 장 표제만 오른쪽으로 밀려 축이 어긋난다.
         max() 는 간격이 여백보다 클 때 음수 패딩이 되는 것을 막는다. */
      --mg-gutter: max(0.5rem, calc(1.5rem - var(--grid-gap, 24px)));
    }
    @media (min-width: 640px) {
      #portfolio-start { --mg-gutter: max(0.5rem, calc(2.5rem - var(--grid-gap, 24px))); }
    }
    @media (min-width: 1024px) {
      #portfolio-start { --mg-gutter: max(0.5rem, calc(3.5rem - var(--grid-gap, 24px))); }
    }
    /* ⚠⚠ 우측 점 레일(ScrollSpyNav)을 이 템플릿에서는 **끈다**.
       레일은 화면 오른쪽 끝 32~56px 구간에 고정으로 떠 있는데, 이 템플릿은 도판을
       --grid-gap(기본 24px)까지 흘려 보내므로 **점이 작품 위에 그대로 올라탄다**(1440 실측
       32px 겹침). 게다가 레일은 활성 섹션 이름을 **호버 없이 상시** 검은 말풍선으로 띄워서
       겹침이 상시 노출된다.
       ⚠ 여백을 내주는 해법(오른쪽 padding 확보)도 만들어 봤지만 되돌렸다 — 이 템플릿의
         정체성이 '재단선까지 흐르는 전폭 도판'이라, 내비 때문에 그걸 포기하면 템플릿을 고른
         이유 자체가 사라진다. **작품이 우선이다.**
       ⚠ 섹션 이동 수단은 남는다 — TemplateShell 의 JumpingScrollButton 이 [id^="section-"] 을
         전부 경계로 잡아 장 단위로 넘겨 준다(레일과 같은 일을 한다).
       ⚠ 공유 컴포넌트에 표식을 심지 않으려고 클래스 토큰 조합으로만 특정한다(ScrollSpyNav
         루트만 갖는 조합: 우측 고정 + z-100 + 세로 배치). magazine 이 쓰는 것과 같은 셀렉터다. */
    .mg-root [class~="z-[100]"][class~="right-4"][class~="flex-col"] { display: none; }

    /* ══ 장(章) = 도판 묶음 ════════════════════════════════════════════════
       ⚠⚠ 검은 지면에서는 '여백만으로 끊기'가 통하지 않는다(2026-08-12 사장님: "배경이
       전체 검은색으로나옴"). 흰 종이에서 7rem 여백은 미니멀로 읽히지만, 검은 지면에서는
       그냥 **아무것도 없는 구간**이 된다(실측: 시트 5506px 중 1600px 이상이 구조 없는 공백).
       → 여백을 줄이고 **전폭 헤어라인으로 장을 끊는다**. */
    #portfolio-start [id^="section-"] {
      margin-top: 4.5rem;
      padding-top: 2.5rem;
      border-top: 1px solid var(--mg-hair);
    }
    #portfolio-start [id^="section-"]:first-child {
      margin-top: 0;
      padding-top: 0;
      border-top: 0;
    }
    @media (max-width: 768px) {
      #portfolio-start [id^="section-"] { margin-top: 3rem; padding-top: 1.75rem; }
    }

    /* ⚠ 셀렉터는 반드시 헤더 래퍼로 한정한다. [id^="section-"] h2 로 잡으면 텍스트
       섹션 본문에 유저가 넣은 리치텍스트 h2 까지 집는다(실측으로 걸린 적 있음).
       ⚠ 가운데 정렬 금지(2026-08-12 사장님 지적: "전반적으로 가운데 정렬되어있는데 거슬림").
         전폭 도판이라 지면이 2000px 을 넘는데, 그 한가운데 15px 라벨이 떠 있으면
         표제가 미아가 되고 페이지 전체가 '가운데로 모인' 인상이 된다. */
    #portfolio-start [class~="group/header"] {
      position: relative;
      justify-content: flex-start;
      padding-top: 2.5rem;
      padding-left: var(--mg-gutter);
      margin-bottom: 3rem !important;
    }
    /* 표제 위 테마색 짧은 룰 — 이 지면에서 테마색을 쓰는 유일한 자리.
       Director 가 섹션 진입에 맞춰 --mg-rule 을 0→1 로 굴린다(가상 요소는 직접
       애니메이트할 수 없으므로 부모의 커스텀 속성을 굴린다).
       ⚠ 절대 배치된 요소의 기준은 조상의 **패딩 박스**라 left:0 은 패딩을 무시한다.
         그래서 제목과 같은 --mg-gutter 를 직접 넣어야 룰과 글자의 왼쪽 끝이 맞는다.
       ⚠ transform-origin 이 왼쪽이어야 룰이 '왼쪽에서 그어진다'로 읽힌다. */
    #portfolio-start [class~="group/header"]::before {
      content: '';
      position: absolute;
      top: 0;
      left: var(--mg-gutter);
      width: 36px;
      height: 2px;
      background: var(--mg-accent);
      transform: scaleX(var(--mg-rule, 1));
      transform-origin: left center;
    }
    /* 제목을 숨긴 섹션에서는 이 룰이 '무엇의 표제도 아닌 색 막대'로 남는다 — 장식을 끈다 */
    ${HEADER_TITLELESS} { padding-top: 0; margin-bottom: 0 !important; }
    ${HEADER_TITLELESS}::before { display: none; }
    /* ⚠ 어두운 지면에서는 라벨을 밝은 종이에서보다 **크고 밝게** 가야 한다.
       15px + ink-soft(중간회색) 는 흰 종이에서 '절제'였지만 검은 지면에서는 그냥 안 보인다.
       대비는 이미 6:1 로 기준을 넘겼는데도 '아무것도 없다'로 읽혔다 —
       검정 위의 가독성은 대비 수치가 아니라 **획의 굵기와 크기**가 좌우한다. */
    #portfolio-start [class~="group/header"] h2 {
      font-size: 19px;
      font-weight: 600;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: color-mix(in oklch, var(--mg-ink) 88%, var(--mg-paper));
      line-height: 1.45;
    }
    @media (min-width: 1024px) {
      #portfolio-start [class~="group/header"] h2 { font-size: 21px; }
    }
    /* 기존 테마색 블록 틱은 이 문법에 어울리지 않는다 — 위 룰이 그 역할을 대신한다 */
    #portfolio-start [class~="group/header"] h2 > span[aria-hidden] { display: none; }

    /* ══ 액자를 없앤다 ═════════════════════════════════════════════════════
       ⚠ 이 요소에는 CSS 전환을 걸지 않는다 — SectionContainer 가 transition-all
         duration-500 을 걸어 두는데, 그대로 두면 Director 의 스크럽 transform 이 매
         프레임 CSS 전환과 싸운다(값이 튀고 뭉갠다). */
    #portfolio-start div[style*="card-corner-radius"].overflow-hidden {
      border: none !important;
      box-shadow: none !important;
      background-color: transparent;
      transition: none;
    }

    /* 호버에서는 사진을 아주 살짝만 밝힌다. 들어올리거나 확대하지 않는다.
       ⚠ 스크림은 반드시 **검정 고정**이다. --mg-ink 를 쓰면 지면이 어두워진 지금
       잉크가 밝은 색이라 도판을 '밝히는' 막이 되어 사진이 뿌옇게 뜬다(정반대 효과). */
    #portfolio-start div[style*="card-corner-radius"].overflow-hidden::after {
      content: '';
      position: absolute;
      inset: 0;
      background: #000;
      opacity: 0.22;
      pointer-events: none;
      transition: opacity 0.6s cubic-bezier(0.22, 1, 0.36, 1);
      z-index: 20;
    }
    #portfolio-start div[style*="card-corner-radius"].overflow-hidden:hover::after { opacity: 0; }

    /* ── 도판 그리드 재정의 ─────────────────────────────────────────────
       2열 대형. classic(3열)과 첫눈에 갈리는 지점이자, 이 템플릿이 '도록'인 이유다. */
    ${buildGridCss({ cols: { base: 1, sm: 2, lg: 2 } })}

    /* 장 표제가 19~21px 인 지면 — 유저 소제목은 그 위 한 단만 높게 둔다 */
    ${proseHeadingScale(32, 25, 20)}
  `

  /* ── 표지 ────────────────────────────────────────────────────────────────
     전면 사진 위에 판권 블록 하나. 아바타를 크게 띄우지 않는 이유는 이 페이지의
     주인공이 '사람'이 아니라 '작품'이기 때문이다 — 프로필 페이지가 아니라 작품집의
     속표지가 되도록 한다. */
  const cover = (
    <header className="mg-cover relative w-full h-[100svh] overflow-hidden group">
      <Image unoptimized fill sizes="100vw"
        src={profileData.banner_url || '/default_banner.png'}
        alt=""
        className="mg-cover-image absolute inset-0 w-full h-full object-cover"
      />
      {/* 사진을 죽이지 않는 최소한의 스크림 — 아래쪽에만, 그것도 부드럽게 */}
      <div className="absolute inset-0 z-10 pointer-events-none bg-gradient-to-t from-black/75 via-black/10 to-black/25" />

      {isOwner && (
        <div className="absolute top-24 right-5 md:right-8 z-30 flex flex-col gap-3 items-end">
          <Link
            href="/dashboard/settings"
            className="text-white/80 hover:text-white text-[10px] font-semibold uppercase tracking-[0.2em] border-b border-white/30 hover:border-white pb-0.5 transition-colors"
          >
            설정
          </Link>
          <div className="flex items-center gap-2">
            <ThemeEffectEditor creatorName={creatorName} currentEffect={themeBgEffect} />
            <ThemeColorEditor creatorName={creatorName} currentThemeColor={themeColor} currentThemeEffect={themeBgEffect} />
          </div>
          <div className="opacity-0 group-hover:opacity-100 transition-opacity">
            <BannerUploadButton creatorName={creatorName} currentBanner={profileData.banner_url || ''} />
          </div>
        </div>
      )}

      {/* ⚠ DraggablePeersBadge 는 자기 클래스에 `sm:absolute left-[calc(50%+95px)] top-[20%]` 를
          하드코딩하고 거기에 소유자가 드래그해 저장한 좌표를 transform 으로 더한다. 즉
          **가장 가까운 positioned 조상의 박스**가 기준이다. 판권 블록(하단의 작은 박스)
          안에 넣으면 그 박스의 20% + 저장 오프셋이 되어 표지 밖으로 잘린다. 표지 직계로 둔다.
          ⚠⚠ `hidden sm:block` 금지 — 모바일에서 Peers 가 사라질 뿐 아니라, 숨겨진 배지가
            자기 rect(0)를 '히어로 밖'으로 오판해 **소유자의 저장된 배지 위치를 DB에서 지운다**
            (_shared/types.ts 의 Peers 배지 규칙에 상세). 좁은 화면에서는 판권 블록과 겹치지 않는 위쪽에 놓는다. */}
      {recommendedCreators && recommendedCreators.length > 0 && (
        <div className="absolute left-5 top-24 z-20 sm:static sm:left-auto sm:top-auto sm:z-auto">
          <DraggablePeersBadge
            creatorName={creatorName}
            recommendedCreators={recommendedCreators}
            isOwner={isOwner}
            initialX={snsSettings.peers_badge_x || 0}
            initialY={snsSettings.peers_badge_y || 0}
          />
        </div>
      )}

      <div className="mg-cover-inner absolute inset-x-0 bottom-0 z-20 px-6 sm:px-10 lg:px-14 pb-10 md:pb-14">
        <div className="mx-auto max-w-[2560px] flex flex-col md:flex-row md:items-end md:justify-between gap-8">

          {/* 판권 블록 — 도록 속표지의 문법: 발행처 → 룰 → 표제 → 부제 → 저자 */}
          <div className="min-w-0">
            <div className="mg-imprint text-[10px] md:text-[11px] font-bold uppercase tracking-[0.3em] text-white/60">
              BlockCanvas
            </div>
            <div className="mg-cover-rule mt-3 mb-4 h-px w-8 bg-white/45 origin-left" aria-hidden />
            {/* ⚠ 마스크(overflow:hidden) 래퍼가 반드시 있어야 '인쇄물이 아래에서 드러나는'
                연출이 된다. 래퍼 없이 h1 만 yPercent 로 올리면 표지 밖으로 삐져나가 잘린다.
                padding/margin 짝은 디센더(g·y·ㅇ 받침) 잘림 방지용 — leading 이 바짝 붙어
                있어 마스크가 글자를 물어뜯는다. */}
            <div className="mg-title-mask overflow-hidden" style={{ paddingBottom: '0.14em', marginBottom: '-0.14em' }}>
              <h1
                className="mg-title text-white break-keep"
                style={{
                  fontWeight: 600,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.02,
                  fontSize: `clamp(2rem, 5vw, ${nameMax}rem)`,
                }}
              >
                {displayName}
              </h1>
            </div>
            <div className="mg-cover-sub mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="mg-avatar flex items-center gap-2.5 shrink-0">
                {isOwner ? (
                  <AvatarUploadButton creatorName={creatorName} currentAvatar={profile.avatar_url || ''} />
                ) : (
                  <Image unoptimized width={28} height={28}
                    src={profile.avatar_url || '/default_avatar.png'}
                    alt=""
                    className="w-7 h-7 rounded-full object-cover"
                  />
                )}
                <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-white/85">
                  @{profile.creator_name}
                </span>
              </span>
              <span className="hidden sm:block w-6 h-px bg-white/25" aria-hidden />
              <span className="text-[11px] font-medium uppercase tracking-[0.16em] text-white/65 break-keep">
                {profileData.headline || 'Minecraft Level Designer'}
              </span>
            </div>
          </div>

          {/* 도록 정보 — 수치와 링크. 오른쪽 아래에 작게 정렬해 사진의 무게를 깨지 않는다 */}
          <div className="mg-cover-meta shrink-0 md:text-right">
            {publishedCount > 0 && (
              <div className="text-[11px] font-medium uppercase tracking-[0.2em] text-white/55">
                {publishedCount} Works
              </div>
            )}
            {snsLinks.length > 0 && (
              <div className="mt-3 flex flex-wrap md:justify-end items-center gap-4">
                {snsLinks.map((s) => (
                  // 자석 효과는 아주 약하게(6). 이 표지에서 커서에 반응하는 곳은 여기뿐이라
                  // 세게 걸면 절제된 지면에서 이 링크들만 혼자 까분다.
                  <MagneticEffect key={s.key} strength={6}>
                    <PreviewLinkCard href={s.href} asChild>
                      <Link
                        href={s.href}
                        target="_blank"
                        className="text-[11px] font-medium uppercase tracking-[0.16em] text-white/70 hover:text-white border-b border-transparent hover:border-white/60 transition-colors"
                      >
                        {s.label}
                      </Link>
                    </PreviewLinkCard>
                  </MagneticEffect>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  )

  return (
    <TemplateShell
      scopeClass="mg-root"
      props={props}
      css={css}
      radius="2px"
      sheetClass="mg-sheet"
      // 100svh 표지의 정확한 기준선은 뷰포트 높이지만, 공유 컴포넌트에 prop 을 더하지
      // 않기로 했으므로 기존 prop 으로 근사한다(로고 반전 시점만 살짝 어긋난다).
      bannerHeight={{ desktop: 900, mobile: 780 }}
      director={<MonographDirector />}
      cover={cover}
    >
      {/* ⚠ 여는 글 컨테이너는 도판(#portfolio-start)과 같은 max-width 를 쓴다 — 다르면
          초광폭에서 여는 글과 도판의 왼쪽 기준선이 어긋나 지면이 '가운데로 모인' 인상이 된다. */}
      {profileData.about_text && (
        <div className="mx-auto w-full max-w-[2560px] px-6 sm:px-10 lg:px-14">
          <section className="mg-foreword pt-24 md:pt-32 grid grid-cols-1 md:grid-cols-12 gap-y-5 gap-x-10">
            <div className="md:col-span-3 lg:col-span-2">
              <div className="mg-label">Foreword</div>
            </div>
            <div className="md:col-span-9 lg:col-span-8">
              <p className="mg-foreword-text">{profileData.about_text}</p>
            </div>
          </section>
        </div>
      )}

      {/* 전폭 도판 — 위 CSS 가 max-width/padding 을 직접 정한다(컨테이너로 감싸지 않는다) */}
      <main id="portfolio-start" className="w-full pt-24 md:pt-32 pb-32 scroll-mt-28">
        <DraggablePortfolio
          creatorId={profile.id}
          creatorName={creatorName}
          initialSections={sections}
          initialProjects={projects}
          initialWipLogs={wipLogs}
          isOwner={isOwner}
        />
      </main>
    </TemplateShell>
  )
}
