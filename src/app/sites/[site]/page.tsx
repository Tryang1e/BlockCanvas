import Image from 'next/image'
import { parseSnsSettings, type RecommendedCreator, type ThemeStyle } from '@/types/portfolio'
import Link from 'next/link'
import { cookies } from 'next/headers'
import { prisma } from '@/lib/prisma'
import type { Metadata } from 'next'
import BannerUploadButton from '@/components/creator/BannerUploadButton'
import AvatarUploadButton from '@/components/creator/AvatarUploadButton'
import DraggablePortfolio from '@/components/creator/DraggablePortfolio'
import { notFound } from 'next/navigation'
import JumpingScrollButton from '@/components/ui/JumpingScrollButton'
import BusinessCardContact from '@/components/creator/BusinessCardContact'
import HeroAnimator from '@/components/creator/HeroAnimator'
import CustomCursor from '@/components/ui/CustomCursor'
import CustomScrollbar from '@/components/ui/CustomScrollbar'
import MagneticEffect from '@/components/ui/MagneticEffect'
import { verifySession } from '@/lib/session'
import { canManagePortfolio } from '@/lib/roles'
import { getBlurPlaceholders } from '@/lib/blurPlaceholder'
import CreatorNavbar from '@/components/layout/CreatorNavbar'
import ThemeColorEditor from '@/components/creator/ThemeColorEditor'
import ThemeEffectEditor from '@/components/creator/ThemeEffectEditor'
import { PreviewLinkCard } from '@/components/ui/preview-link-card'
import DynamicBackground from '@/components/ui/backgrounds/DynamicBackground'
import { ScrollProgressProvider, ScrollProgress } from '@/components/ui/ScrollProgress'
import SmoothScroll from '@/components/ui/SmoothScroll'
import DraggablePeersBadge from '@/components/creator/DraggablePeersBadge'
import { normalizePortfolioTemplate } from '@/lib/portfolioTemplates'
import MonographLayout from './_templates/monograph/MonographLayout'
import MagazineLayout from './_templates/magazine/MagazineLayout'
import AtlasLayout from './_templates/atlas/AtlasLayout'
import ShowcaseLayout from './_templates/showcase/ShowcaseLayout'
import TemplatePreviewBar from './_templates/_shared/TemplatePreviewBar'
import PortfolioViewBeacon from '@/components/creator/PortfolioViewBeacon'

// 테마 종합 디자인 설정 파서 (효과, 카드 모서리, 섹션 모서리, 이미지 모서리, 그리드 갭)
const parseThemeDesignConfig = (themeBgEffect: string | null | undefined) => {
  let effect = 'none'
  let cardRound = false
  let sectionRound = false
  let imageRound = false
  let gridGap = 24

  if (themeBgEffect) {
    const parts = themeBgEffect.split('|')
    effect = parts[0] || 'none'
    parts.forEach(part => {
      if (part.startsWith('card:')) {
        cardRound = part.replace('card:', '') === 'round'
      }
      if (part.startsWith('section:')) {
        sectionRound = part.replace('section:', '') === 'round'
      }
      if (part.startsWith('image:')) {
        imageRound = part.replace('image:', '') === 'round'
      }
      if (part.startsWith('gap:')) {
        const val = parseInt(part.replace('gap:', ''), 10)
        if (!isNaN(val)) gridGap = val
      }
    })
  }

  return { effect, cardRound, sectionRound, imageRound, gridGap }
}

// #RGB/#RRGGBB → 상대 휘도(0~1). 밝은 테마 배경에서 히어로 텍스트를 잉크로 뒤집는 판정용 (icon.tsx와 동일 수식)
function hexLuminance(hex: string): number {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const r = parseInt(full.slice(0, 2), 16) / 255
  const g = parseInt(full.slice(2, 4), 16) / 255
  const b = parseInt(full.slice(4, 6), 16) / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ site: string }>
}): Promise<Metadata> {
  const { site } = await params
  const creator_name = site

  // 1. Fetch Creator Profile alongside their Portfolio info to build dynamic metadata
  const profile = await prisma.profile.findUnique({
    where: { creator_name },
    include: { portfolios: true }
  })

  if (!profile) {
    return {
      title: 'BlockCanvas Creator',
      description: 'BlockCanvas에서 드래그 앤 드롭으로 만드는 나만의 포트폴리오 캔버스',
    }
  }

  const nickname = profile.display_name || creator_name
  const portfolio = profile.portfolios
  const aboutText = portfolio?.about_text || portfolio?.headline || `BlockCanvas에서 창작 활동을 펼치는 ${nickname} 크리에이터의 아름다운 작품 캔버스입니다.`
  const avatarUrl = profile.avatar_url || '/default_avatar.png' // 디폴트 아바타/로고 백업

  // 디스코드 OG 봇이 상대 경로를 수집하지 못하므로, 로컬 호스트 호스트명을 지능 결합하여 전송!
  const absoluteAvatarUrl = avatarUrl.startsWith('http') 
    ? avatarUrl 
    : `http://craftopia.work${avatarUrl}`

  return {
    title: `${nickname} | BlockCanvas Portfolio`,
    description: aboutText,
    openGraph: {
      title: `${nickname} | BlockCanvas Portfolio`,
      description: aboutText,
      url: `http://${creator_name}.craftopia.work`,
      siteName: 'BlockCanvas',
      images: [
        {
          url: absoluteAvatarUrl,
          width: 800,
          height: 800,
          alt: `${nickname} 프로필`,
        },
      ],
      type: 'profile',
    },
    twitter: {
      card: 'summary_large_image',
      title: `${nickname} | BlockCanvas Portfolio`,
      description: aboutText,
      images: [absoluteAvatarUrl],
    },
  }
}

export default async function CreatorPortfolioPage({
  params,
  searchParams,
}: {
  params: Promise<{ site: string }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { site } = await params
  const creator_name = site.toLowerCase()
  const sp = await searchParams
  // 템플릿 미리보기 — 저장하지 않고 갈아끼워 보는 유일한 통로. 소유자 판정은 아래에서 한다
  // (방문자에겐 이 파라미터가 아무 효과도 없어야 한다 = 주소를 공유해도 남의 화면은 그대로).
  const previewTemplateParam = typeof sp.template === 'string' ? sp.template : undefined

  const cookieStore = await cookies()
  const sessionToken = cookieStore.get('session')?.value
  const session = verifySession(sessionToken)
  const isOwner = session === creator_name

  // 로그인한 유저 본인의 프로필 정보가 타인 포트폴리오 구경 시에도 헤더에 정상 매핑되도록 추가 쿼리 수행
  let viewerProfile = null
  if (session) {
    viewerProfile = await prisma.profile.findUnique({
      where: { creator_name: session }
    })
  }

  // 1. Fetch Creator Profile alongside their Portfolio info
  const profile = await prisma.profile.findUnique({
    where: { creator_name },
    include: { portfolios: true }
  })

  if (!profile || !canManagePortfolio(profile.role)) {
    notFound()
  }

  const hasPortfolio = !!profile.portfolios
  const isPublished = profile.portfolios?.is_published ?? true

  // If portfolio is not active or not published, handle it
  if (!hasPortfolio || (!isPublished && !isOwner)) {
    if (isOwner && !hasPortfolio) {
      // Owner trying to see their own portfolio without activating it
      return (
        <div className="min-h-screen flex items-center justify-center bg-neutral-50 flex-col gap-4">
          <h1 className="text-2xl font-bold">포트폴리오 사이트가 아직 활성화되지 않았습니다.</h1>
          <p className="text-neutral-500">대시보드에서 포트폴리오를 생성해주세요.</p>
          <Link href={`/dashboard/portfolio`} className="px-6 py-3 bg-black text-white rounded-lg font-bold hover:bg-neutral-800 transition-colors">
            대시보드로 가기
          </Link>
        </div>
      )
    } else {
      // Visitor trying to see inactive or unpublished portfolio
      return (
        <div className="min-h-screen flex items-center justify-center bg-neutral-50 flex-col gap-4">
          <h1 className="text-2xl font-bold">현재 비공개 상태인 포트폴리오입니다.</h1>
          <p className="text-neutral-500">크리에이터가 포트폴리오를 비공개 처리했거나 준비 중입니다.</p>
          <Link href="/" className="px-6 py-3 bg-neutral-200 text-neutral-800 rounded-lg font-bold hover:bg-neutral-300 transition-colors">
            메인으로 돌아가기
          </Link>
        </div>
      )
    }
  }

  // 2. Fetch Projects associated with this creator
  const projectsData = await prisma.project.findMany({
    // 방문자에겐 공개 게시물만 노출, 소유자는 비공개 포함 전체(관리·배지 표시용)
    where: { creator_id: profile.id, ...(isOwner ? {} : { is_published: true }) },
    orderBy: [
      { sort_order: 'asc' },
      { created_at: 'desc' }
    ]
  })

  // 픽셀 블러업: 카드 썸네일(로컬 /uploads 만)의 16px 플레이스홀더 data URI 를 동봉(ProjectCard 가 사용).
  const projectBlurs = await getBlurPlaceholders(projectsData.map(p => p.thumbnail_url))

  // Map Prisma projects to expected format (if needed)
  const projects = projectsData.map((p, i) => ({
    ...p,
    category: { name: p.category_id || 'Uncategorized' },
    likes_count: 0,
    blur_data_url: projectBlurs[i]
  }))

  // 3. Fetch Portfolio Sections
  const sectionsData = await prisma.portfolioSection.findMany({
    where: { creator_id: profile.id },
    orderBy: { sort_order: 'asc' }
  })

  let sections = sectionsData
  if (sections.length === 0) {
    // Automatically create a default section for the creator
    const newSection = await prisma.portfolioSection.create({
      data: {
        creator_id: profile.id,
        name: 'Main Projects',
        sort_order: 0
      }
    })
    sections = [newSection]
  }

  // 4. Fetch WIP 메이킹 로그 데이터
  // 여기서 만드는 건 '정방향(오름차순=오래된→최신)' 기준 배열이다. 화면 뒤집기는 컴포넌트가 한다.
  // ⚠ 기본 표시가 내림차순이라 이 쿼리를 desc 로 바꾸면 화면이 두 번 뒤집혀 예전과 반대로 나온다.
  // 직접 정한 순서(sort_order)가 우선이고, 아직 한 번도 안 끌었으면 전부 0이라 created_at 이 동점을 가른다.
  const wipLogs = await prisma.wipLog.findMany({
    where: { creator_id: profile.id },
    orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }],
    include: {
      project: true
    }
  })

  const portfolio = profile.portfolios

  const snsSettings = parseSnsSettings(portfolio?.sns_settings, { discord: true, twitter: true, youtube: true, instagram: true, patreon: false, recommended_creators: [] })

  // Fetch only explicitly recommended profiles
  const recommendedUsernames = snsSettings.recommended_creators || []
  let recommendedCreators: RecommendedCreator[] = []

  if (recommendedUsernames.length > 0) {
    const recommendedProfiles = await prisma.profile.findMany({
      where: {
        creator_name: { in: recommendedUsernames }
      },
      select: {
        creator_name: true,
        display_name: true,
        avatar_url: true
      }
    })

    // Sort to match the specified order in recommendedUsernames
    recommendedCreators = recommendedUsernames
      .map((username: string) => {
        const p = recommendedProfiles.find(profile => profile.creator_name === username)
        if (!p) return null
        return {
          name: p.display_name || p.creator_name,
          avatarUrl: p.avatar_url || '',
          creatorName: p.creator_name
        }
      })
      .filter((creator): creator is RecommendedCreator => creator !== null)
  }

  const profileData = {
    creator_name: profile.creator_name,
    display_name: profile.display_name,
    discord_id: profile.discord_id || '',
    headline: portfolio?.headline || '',
    about_text: portfolio?.about_text || '',
    contact_email: portfolio?.contact_email || profile.email || '',
    youtube_url: portfolio?.youtube_url || '',
    twitter_url: portfolio?.twitter_url || '',
    instagram_url: portfolio?.instagram_url || '',
    patreon_url: portfolio?.patreon_url || '',
    sns_settings: snsSettings,
    banner_url: portfolio?.banner_url || '',
    theme_bg_color: portfolio?.theme_bg_color || '#222222'
  }

  // 밝은 테마 배경(흰색·파스텔)에서는 히어로의 흰/연회색 텍스트(이메일·디스코드 등)가 배경에 묻힌다.
  // OS 다크 모드에서는 bg-black/85 오버레이가 깔리므로 dark: 변형으로 기존 밝은 텍스트를 유지한다.
  const isLightTheme = hexLuminance(
    /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(profileData.theme_bg_color || '')
      ? profileData.theme_bg_color
      : '#222222'
  ) > 0.6

  // 클라이언트 컴포넌트로 직렬화될 때 비밀번호 해시·2FA 시크릿·이메일 등 민감 필드가
  // 브라우저로 새어 나가지 않도록, BusinessCardContact가 실제 사용하는 공개 필드만 추려 전달한다.
  const safeProfile = {
    creator_name: profile.creator_name,
    display_name: profile.display_name,
    avatar_url: profile.avatar_url,
  }

  // 테마 종합 디자인 복합 설정 파싱
  const designConfig = parseThemeDesignConfig(portfolio?.theme_bg_effect)

  // 인터랙션 설정(#9): 커스텀 커서는 기존 동작 유지를 위해 기본 ON(명시적 false일 때만 끔),
  // 커스텀 스크롤바는 신규 기능이라 기본 OFF(명시적 true일 때만 켬).
  const customCursorEnabled = snsSettings.custom_cursor !== false
  const customScrollbarEnabled = snsSettings.custom_scrollbar === true

  // ── 레이아웃 템플릿 분기 ────────────────────────────────────────────────────────
  // 데이터 로딩은 위에서 이미 끝났고, 여기서 '껍데기'만 갈아끼운다.
  // 기존 유저는 Portfolio.template 기본값이 'classic' 이라 아래 원본 JSX 를 그대로 탄다
  // (이 분기 아래 코드는 한 줄도 수정하지 않았다 — 무회귀 보장의 근거).
  // normalize 를 거치므로 DB에 미등록 식별자가 들어와도 classic 으로 접혀 화면이 비지 않는다.
  const savedTemplate = normalizePortfolioTemplate(portfolio?.template)
  // ?template= 은 **소유자에게만** 먹는다. normalize 를 거치므로 임의 문자열은 classic 으로 접힌다.
  const isPreviewingTemplate = isOwner && !!previewTemplateParam
  const activeTemplate = isPreviewingTemplate
    ? normalizePortfolioTemplate(previewTemplateParam)
    : savedTemplate
  // position:fixed 라 어디에 두든 같다 — 두 분기(클래식/신규)가 공유하도록 밖에서 만든다.
  const previewBar = isPreviewingTemplate
    ? <TemplatePreviewBar active={activeTemplate} saved={savedTemplate} />
    : null

  // 방문 1건 기록(대시보드 '방문자 통계'의 홈 방문). previewBar 와 같은 이유로 분기 <b>밖</b>에서 만든다 —
  // 템플릿마다 심으면 새 템플릿을 추가할 때 조용히 빠져서 "그 템플릿 쓰는 사람만 통계가 안 잡히는" 버그가 된다.
  // 소유자 본인 방문은 아예 심지 않는다(서버에서도 한 번 더 막지만, 호출 자체를 아끼는 게 낫다).
  const viewBeacon = isOwner ? null : <PortfolioViewBeacon creatorName={creator_name} />

  if (activeTemplate !== 'classic') {
    // 신규 템플릿은 전부 같은 props 를 받는다 — 템플릿마다 목록을 복사하면 하나 추가할 때마다
    // 20줄씩 늘어나고, 한 곳만 빠뜨려도 그 템플릿에서만 조용히 값이 없는 버그가 된다.
    const templateProps = {
      creatorName: creator_name,
      isOwner,
      session,
      profile: {
        id: profile.id,
        creator_name: profile.creator_name,
        display_name: profile.display_name,
        avatar_url: profile.avatar_url,
        discord_username: profile.discord_username,
        discord_id: profile.discord_id,
      },
      viewerProfile: viewerProfile
        ? { display_name: viewerProfile.display_name, avatar_url: viewerProfile.avatar_url, role: viewerProfile.role }
        : null,
      profileData,
      safeProfile,
      snsSettings,
      designConfig,
      themeBgEffect: portfolio?.theme_bg_effect || null,
      footerTitle: portfolio?.footer_title || undefined,
      footerSubtitle: portfolio?.footer_subtitle || undefined,
      sections,
      projects,
      wipLogs,
      recommendedCreators,
      customCursorEnabled,
      customScrollbarEnabled,
    }

    // ⚠ switch + never 로 받는다. if 사슬 + fallback 이면 레지스트리에 새 템플릿을 넣고
    //   여기 한 줄을 빠뜨렸을 때 **아무 오류 없이 모노그래프가 그려진다**(조용한 오배송).
    //   아래 형태면 컴파일이 먼저 막는다.
    const body = (() => {
      switch (activeTemplate) {
        case 'showcase': return <ShowcaseLayout {...templateProps} />
        case 'atlas': return <AtlasLayout {...templateProps} initialColumns={portfolio?.atlas_grid_columns ?? 3} />
        case 'magazine': return <MagazineLayout {...templateProps} />
        case 'monograph': return <MonographLayout {...templateProps} />
        default: {
          const exhaustive: never = activeTemplate
          return exhaustive
        }
      }
    })()

    return <>{previewBar}{viewBeacon}{body}</>
  }

  return (
    <>
    {previewBar}
    {viewBeacon}
    <ScrollProgressProvider global>
      <SmoothScroll>
        <ScrollProgress />
      <div 
        className="min-h-screen text-neutral-900 font-sans relative overflow-x-hidden dark:text-neutral-50"
        style={{
          '--card-corner-radius': designConfig.cardRound ? '16px' : '0px',
          '--section-corner-radius': designConfig.sectionRound ? '16px' : '0px',
          '--editor-image-corner-radius': designConfig.imageRound ? '16px' : '0px',
          '--grid-gap': `${designConfig.gridGap}px`,
          // 크리에이터 테마 토큰: theme_bg_color 한 색에서 CSS color-mix 로 파생 팔레트를 자동 생성.
          // (JS 색상 계산 없음 — 기본값 #222222 이면 전 토큰이 뉴트럴로 수렴해 기존 룩을 해치지 않는다)
          // ⚠hex 검증 필수(icon.tsx 와 동일 게이트): 비-hex 쓰레기 값이 들어오면 color-mix 전체가
          // invalid 가 되고 이때는 소비측 var() 폴백도 동작하지 않아 액센트가 통째로 사라진다.
          // (CSS 주입 위생도 겸함 — 인라인 style 문자열에 임의 문자열을 넣지 않는다)
          '--bc-theme': /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(profileData.theme_bg_color || '')
            ? profileData.theme_bg_color
            : '#222222',
          // strong: 잉크 비중을 60%로 — 밝은 테마색(#FFFFFF·파스텔, 배경색이라 흔함)에서도
          // 텍스트/도트 액센트의 대비가 살아남는다(#222222 기본값은 여전히 잉크로 수렴 = 기존 룩 불변)
          '--bc-theme-strong': 'color-mix(in oklch, var(--bc-theme) 40%, #1E2022)', // 텍스트/액센트용 진한 변형
          '--bc-theme-soft': 'color-mix(in oklch, var(--bc-theme) 16%, #FFFFFF)', // 칩/배경 틴트
          // border: 밝은 베이스 대신 중간톤과 혼합 — 흰 테마여도 룰/스파인이 지워지지 않게
          '--bc-theme-border': 'color-mix(in oklch, var(--bc-theme) 30%, #A8A29E)', // 보더 틴트
        } as ThemeStyle}
      >
      {/* Site-wide fixed background layer */}
      <div className="fixed inset-0 -z-20 transition-colors" style={{ backgroundColor: profileData.theme_bg_color }} />
      {/* Dark mode overlay to darken the custom background for text readability */}
      <div className="fixed inset-0 -z-20 hidden dark:block bg-black/85 pointer-events-none transition-opacity" />
      <DynamicBackground effect={designConfig.effect} />
      
      {/* Navigation Buttons */}
      {/* ScrollSpyNav는 DraggablePortfolio가 visibleSections(노출 섹션만)으로 렌더하므로 여기서는 제거.
          (여기서 중복 렌더하면 숨김 섹션이 있을 때 점이 어긋나 두 줄로 겹쳐 보이는 버그가 생김) */}
      <JumpingScrollButton />

      {customCursorEnabled && <CustomCursor />}
      {customScrollbarEnabled && <CustomScrollbar />}
      <HeroAnimator />
      
      {/* Top Navbar (Fixed across the whole page) */}
      <CreatorNavbar 
        userName={profileData.display_name || profileData.creator_name}
        userHandle={profileData.creator_name}
        avatarUrl={profile.avatar_url || ''}
        viewerSession={session || undefined}
        viewerName={viewerProfile?.display_name || session || undefined}
        viewerAvatarUrl={viewerProfile?.avatar_url || ''}
        viewerRole={viewerProfile?.role || undefined}
      />

      {/* Hero Header */}
      <header className="hero-container sticky top-0 w-full flex flex-col text-white group pt-20 z-0 min-h-[600px] md:min-h-[750px] overflow-hidden">

          {/* Banner Container (Fixed Height) */}
          <div className="absolute top-0 left-0 w-full h-[450px] md:h-[600px] overflow-hidden z-0" style={{ perspective: '1000px', WebkitMaskImage: 'linear-gradient(to top, transparent, black 15%)', maskImage: 'linear-gradient(to top, transparent, black 15%)' }}>
            <Image unoptimized fill sizes="100vw" 
              src={profileData.banner_url || '/default_banner.png'} 
              alt="Banner" 
              className="hero-banner-image absolute inset-0 w-full h-full object-cover opacity-90 group-hover:opacity-80 transition-opacity" 
            />
            <div className="absolute inset-0 z-10 pointer-events-none" style={{ background: `linear-gradient(to top, ${profileData.theme_bg_color}, transparent)` }} />
          </div>

        {/* Banner Edit Buttons (Shows on Hover - Bottom Right of Banner) */}
        {isOwner && (
          <div className="absolute top-[390px] md:top-[540px] right-8 z-40 opacity-0 group-hover:opacity-100 transition-opacity">
            <BannerUploadButton creatorName={creator_name} currentBanner={profileData.banner_url} />
          </div>
        )}

        {/* SETTINGS & THEME BUTTONS (Absolute Top Right) */}
        {isOwner && (
          <div className="absolute top-20 right-8 z-30 flex flex-col gap-3 items-end">
            <MagneticEffect strength={15}>
              <Link
                href={`/dashboard/settings`}
                className="bg-white/10 hover:bg-white/20 text-white border border-white/30 px-4 py-2 rounded-full font-bold text-xs uppercase tracking-widest backdrop-blur-sm transition-all shadow-md block"
              >
                설정
              </Link>
            </MagneticEffect>
            <div className="flex items-center gap-2">
              <ThemeEffectEditor creatorName={creator_name} currentEffect={portfolio?.theme_bg_effect || null} />
              <ThemeColorEditor creatorName={creator_name} currentThemeColor={profileData.theme_bg_color} currentThemeEffect={portfolio?.theme_bg_effect || null} />
            </div>
          </div>
        )}

        {/* Content Below Banner */}
        <div className="relative z-20 text-center flex flex-col items-center mt-[250px] md:mt-[400px] w-full px-4 pb-16 pointer-events-auto">

          {/* Avatar Area */}
          <div className="hero-avatar mb-6 -mt-16 md:-mt-20 flex flex-col sm:flex-row items-center gap-6 relative justify-center">
            <MagneticEffect strength={30}>
              <div>
                {isOwner ? (
                  <AvatarUploadButton creatorName={creator_name} currentAvatar={profile.avatar_url || ''} />
                ) : (
                  <div className="w-32 h-32 md:w-40 md:h-40 rounded-full border-4 border-white shadow-xl overflow-hidden bg-neutral-200">
                    <Image unoptimized width={160} height={160} 
                      src={profile.avatar_url || '/default_avatar.png'} 
                      alt={profile.display_name || creator_name} 
                      className="w-full h-full object-cover" 
                    />
                  </div>
                )}
              </div>
            </MagneticEffect>

            {/* Recommended Creators (AvatarGroup) rendered NEXT TO the profile avatar circle with Draggable custom layout */}
            {recommendedCreators && recommendedCreators.length > 0 && (
              <DraggablePeersBadge 
                creatorName={creator_name} 
                recommendedCreators={recommendedCreators} 
                isOwner={isOwner}
                initialX={snsSettings.peers_badge_x || 0}
                initialY={snsSettings.peers_badge_y || 0}
              />
            )}
          </div>

          <h1 className={`hero-title text-4xl md:text-6xl font-extrabold tracking-tight mb-3 capitalize ${isLightTheme ? 'text-neutral-900 dark:text-white drop-shadow-sm dark:drop-shadow-md' : 'drop-shadow-md'}`}>
            {profile.display_name}
          </h1>

          <div className="hero-subtitle flex items-center gap-4 mb-6">
            <div className={`hidden sm:block h-[1px] w-8 ${isLightTheme ? 'bg-neutral-900/25 dark:bg-white/30' : 'bg-white/30'}`} />
            <p className={`text-base md:text-lg font-light tracking-wide ${isLightTheme ? 'text-neutral-700 dark:text-neutral-200' : 'text-neutral-200'}`}>{profileData.headline || 'Minecraft Level Designer'}</p>
            <div className={`hidden sm:block h-[1px] w-8 ${isLightTheme ? 'bg-neutral-900/25 dark:bg-white/30' : 'bg-white/30'}`} />
          </div>

          <div className={`hero-details text-xs md:text-sm font-medium space-y-1 mb-6 tracking-wider ${isLightTheme ? 'text-neutral-600 dark:text-neutral-400' : 'text-neutral-400'}`}>
            <p>Contact : {profileData.contact_email}</p>
            {(profile.discord_username || profile.discord_id) && <p>Discord ID : {profile.discord_username || profile.discord_id}</p>}
          </div>

          {/* SNS Buttons */}
          <div className="hero-sns flex flex-wrap justify-center gap-3 mt-4">
            {profileData.youtube_url && profileData.sns_settings.youtube === true && (
              <MagneticEffect strength={20}>
                <PreviewLinkCard href={profileData.youtube_url} asChild>
                  <Link href={profileData.youtube_url} target="_blank" className="bg-[#FF0000] hover:bg-red-600 px-5 py-2 rounded-full font-bold transition-all shadow-md text-xs tracking-wider flex items-center gap-2">
                    ▶ YouTube
                  </Link>
                </PreviewLinkCard>
              </MagneticEffect>
            )}
            {profileData.twitter_url && profileData.sns_settings.twitter === true && (
              <MagneticEffect strength={20}>
                <PreviewLinkCard href={profileData.twitter_url} asChild>
                  <Link href={profileData.twitter_url} target="_blank" className="bg-black border border-neutral-700 hover:bg-neutral-800 px-5 py-2 rounded-full font-bold transition-all shadow-md text-xs tracking-wider flex items-center gap-2 text-white">
                    🐦 X (Twitter)
                  </Link>
                </PreviewLinkCard>
              </MagneticEffect>
            )}
            {profileData.instagram_url && profileData.sns_settings.instagram === true && (
              <MagneticEffect strength={20}>
                <PreviewLinkCard href={profileData.instagram_url} asChild>
                  <Link href={profileData.instagram_url} target="_blank" className="bg-gradient-to-r from-purple-500 to-pink-500 hover:opacity-90 px-5 py-2 rounded-full font-bold transition-all shadow-md text-xs tracking-wider flex items-center gap-2 text-white">
                    📷 Instagram
                  </Link>
                </PreviewLinkCard>
              </MagneticEffect>
            )}
            {profileData.patreon_url && profileData.sns_settings.patreon === true && (
              <MagneticEffect strength={20}>
                <PreviewLinkCard href={profileData.patreon_url} asChild>
                  <Link href={profileData.patreon_url} target="_blank" className="bg-[#FF424D] hover:bg-red-500 px-5 py-2 rounded-full font-bold transition-all shadow-md text-xs tracking-wider flex items-center gap-2 text-white">
                    🧡 Patreon
                  </Link>
                </PreviewLinkCard>
              </MagneticEffect>
            )}
          </div>
        </div>
      </header>

      {/* Content wrapper that slides over the sticky header */}
      <div id="content-wrapper" className="relative z-10 w-full bg-white shadow-[0_-10px_40px_rgba(0,0,0,0.15)] min-h-screen dark:bg-neutral-900">


        {/* Animated Boundary Line */}
        <div className="w-full h-[2px] bg-neutral-100 relative overflow-hidden">
          <div
            className="absolute top-0 left-0 w-1/2 h-full bg-gradient-to-r from-transparent via-neutral-400 to-transparent opacity-80"
            style={{ animation: 'shimmerSweep 3s infinite ease-in-out' }}
          />
        </div>
        <style dangerouslySetInnerHTML={{
          __html: `
        @keyframes shimmerSweep {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(200%); }
        }
      `}} />

        {/* Main Gallery Container */}
        {/* 소개글이 없으면 위쪽 여백을 걷어낸다 — 예전엔 소개글 유무와 상관없이 mt 가 붙어
            소개글 없는 포트폴리오는 히어로 아래가 그냥 빈 칸으로 시작했다 */}
        <main id="portfolio-start" className={`w-full max-w-[2000px] mx-auto mb-24 px-4 sm:px-6 lg:px-8 scroll-mt-24 ${profileData.about_text ? 'mt-12' : 'mt-2'}`}>

          {/* About Text Section — 소개글 위아래 여백은 여기 둘이 전부다(위 mt-4 / 아래 mb-10) */}
          {profileData.about_text && (
            <div className="max-w-3xl mx-auto text-center mb-10 px-4 mt-4">
              <p className="text-neutral-500 leading-relaxed font-medium text-lg">&quot;{profileData.about_text}&quot;</p>
            </div>
          )}

          <DraggablePortfolio
            creatorId={profile.id}
            creatorName={creator_name}
            initialSections={sections}
            initialProjects={projects}
            initialWipLogs={wipLogs}
            isOwner={isOwner}
          />
        </main>
        
        <BusinessCardContact 
          profileData={profileData} 
          profile={safeProfile}
          footer_title={portfolio?.footer_title || undefined}
          footer_subtitle={portfolio?.footer_subtitle || undefined}
          recommendedCreators={recommendedCreators}
        />
      </div>
    </div>
      </SmoothScroll>
    </ScrollProgressProvider>
    </>
  )
}
