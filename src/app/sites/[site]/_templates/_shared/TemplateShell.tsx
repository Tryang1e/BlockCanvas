import BusinessCardContact from '@/components/creator/BusinessCardContact'
import CreatorNavbar from '@/components/layout/CreatorNavbar'
import CustomCursor from '@/components/ui/CustomCursor'
import CustomScrollbar from '@/components/ui/CustomScrollbar'
import JumpingScrollButton from '@/components/ui/JumpingScrollButton'
import DynamicBackground from '@/components/ui/backgrounds/DynamicBackground'
import { ScrollProgressProvider, ScrollProgress } from '@/components/ui/ScrollProgress'
import SmoothScroll from '@/components/ui/SmoothScroll'
import type { TemplateLayoutProps } from './types'
import type { ThemeStyle } from '@/types/portfolio'
import { safeThemeColor } from './types'

/**
 * 템플릿 공통 뼈대 — 표지와 본문만 다르고 나머지는 모든 템플릿이 똑같이 필요한 것들이다.
 *
 * 여기 모아두는 이유는 줄 수를 줄이려는 게 아니라 **빠뜨리면 크래시하는 것들이 있어서**다:
 *  ⚠ `id="content-wrapper"` 는 장식이 아니다. JumpingScrollButton 이 이 id 로 경계를 계산하며,
 *    없으면 boundaries 가 빈 배열이 되어 `activeBoundary.isLast` 에서 즉시 크래시한다.
 *    (#contact 는 BusinessCardContact, #portfolio-start 는 CreatorFooter 가 같은 식으로 참조한다)
 *  ⚠ 루트의 `overflow-x` 는 반드시 `clip` — `hidden` 을 쓰면 나머지 축이 auto 로 계산돼
 *    (computed: `hidden auto`) 이 div 자체가 스크롤 컨테이너가 되고, 안쪽 sticky/fixed 기준이
 *    통째로 어긋난다(좌측 레일이 안 붙는다). clip 은 같은 가로 넘침 차단을 하면서 스크롤
 *    컨테이너를 만들지 않는다.
 *  ⚠ 테마 파생 토큰은 classic 과 같은 식을 쓴다(디자인 언어 공유). hex 검증 게이트도 동일 —
 *    비-hex 가 들어가면 color-mix 전체가 invalid 가 되고 var() 폴백도 동작하지 않는다.
 *
 * ⚠ classic 은 이 껍데기를 쓰지 않는다(page.tsx 의 원본 JSX 그대로) — 사장님이 못박은 경계다.
 */
export default function TemplateShell({
  scopeClass,
  props,
  css,
  cover,
  children,
  director,
  contact,
  radius = '0px',
  bannerHeight,
  sheetClass = '',
}: {
  /** 루트에 붙는 템플릿 스코프 클래스(예: 'st-root'). 이 템플릿 CSS 의 진입점이 된다 */
  scopeClass: string
  props: TemplateLayoutProps
  /** 이 템플릿의 스코프 CSS. 그리드 재정의(buildGridCss)도 여기에 섞어 넣는다 */
  css: string
  /** 표지 — 본문 시트 바깥, 최상단 */
  cover: React.ReactNode
  /** 본문 시트 안쪽. 보통 <main id="portfolio-start"> 를 포함한다 */
  children: React.ReactNode
  director?: React.ReactNode
  /** Optional template-owned contact presentation; default templates stay unchanged. */
  contact?: React.ReactNode
  /** 유저가 '라운드' 를 켰을 때 적용할 반경. 템플릿 성격에 맞춰 강도를 정한다 */
  radius?: string
  /** CreatorNavbar 의 로고 흑백 반전 기준선 */
  bannerHeight?: { desktop: number; mobile: number }
  sheetClass?: string
}) {
  const {
    profile,
    session,
    viewerProfile,
    profileData,
    safeProfile,
    designConfig,
    footerTitle,
    footerSubtitle,
    recommendedCreators,
    customCursorEnabled,
    customScrollbarEnabled,
  } = props

  const displayName = profile.display_name || profile.creator_name
  const themeColor = safeThemeColor(profileData.theme_bg_color)

  return (
    <ScrollProgressProvider global>
      <SmoothScroll>
        <ScrollProgress />
        <div
          className={`${scopeClass} min-h-screen relative`}
          style={{
            overflowX: 'clip',
            '--card-corner-radius': designConfig.cardRound ? radius : '0px',
            '--section-corner-radius': designConfig.sectionRound ? radius : '0px',
            '--editor-image-corner-radius': designConfig.imageRound ? radius : '0px',
            '--grid-gap': `${designConfig.gridGap}px`,
            '--bc-theme': themeColor,
            '--bc-theme-strong': 'color-mix(in oklch, var(--bc-theme) 40%, #1E2022)',
            '--bc-theme-soft': 'color-mix(in oklch, var(--bc-theme) 16%, #FFFFFF)',
            '--bc-theme-border': 'color-mix(in oklch, var(--bc-theme) 30%, #A8A29E)',
          } as ThemeStyle}
        >
          {/* 사이트 전역 고정 배경 */}
          <div className="fixed inset-0 -z-20" style={{ backgroundColor: themeColor }} />
          <div className="fixed inset-0 -z-20 hidden dark:block bg-black/85 pointer-events-none" />
          <DynamicBackground effect={designConfig.effect} />

          <JumpingScrollButton />
          {customCursorEnabled && <CustomCursor />}
          {customScrollbarEnabled && <CustomScrollbar />}
          {director}

          <CreatorNavbar
            userName={displayName}
            userHandle={profile.creator_name}
            avatarUrl={profile.avatar_url || ''}
            viewerSession={session || undefined}
            viewerName={viewerProfile?.display_name || session || undefined}
            viewerAvatarUrl={viewerProfile?.avatar_url || ''}
            viewerRole={viewerProfile?.role || undefined}
            bannerHeight={bannerHeight}
          />

          {cover}

          {/* ⚠ 표지와 시트 사이의 '숨 쉬는 띠'(스페이서)는 만들었다가 폐기했다 — 사장님
              "몇개 더러움"(2026-08-12). 테마색이 어두우면 노출된 띠가 여백이 아니라 죽은 검은
              덩어리로 보이고, 표지 하단에 글자 띠가 있는 magazine 에서는 렌더링 오류처럼 읽혔다.
              배경(테마색 + DynamicBackground)을 드러내는 일은 하드 엣지가 아니라 **표지 하단
              마스크 페이드**로 한다(stack 20% / archive 14%). 되살리지 말 것. */}

          <div id="content-wrapper" className={`relative z-10 min-h-screen ${sheetClass}`}>
            <style dangerouslySetInnerHTML={{ __html: css }} />
            {children}
            {contact ?? <BusinessCardContact
              profileData={profileData}
              profile={safeProfile}
              footer_title={footerTitle}
              footer_subtitle={footerSubtitle}
              recommendedCreators={recommendedCreators}
            />}
          </div>
        </div>
      </SmoothScroll>
    </ScrollProgressProvider>
  )
}
