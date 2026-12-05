import type { ProfileData, PublicProfile, SnsSettings, PublicPortfolioSection, PortfolioProject, PortfolioWipLog, RecommendedCreator } from '@/types/portfolio'

/**
 * 모든 레이아웃 템플릿이 받는 공통 props.
 *
 * ⚠ 템플릿마다 목록을 복사하지 않는다 — 하나 추가할 때마다 파일마다 20줄씩 늘고, 한 곳만
 *   빠뜨려도 그 템플릿에서만 조용히 값이 없는 버그가 된다. page.tsx 가 이 한 덩어리를
 *   그대로 넘긴다.
 */
export interface TemplateLayoutProps {
  creatorName: string
  isOwner: boolean
  session: string | null
  /** 화면에 실제로 쓰는 공개 필드만 — 민감 필드(비번 해시·2FA 시크릿)는 애초에 넘기지 않는다 */
  profile: {
    id: string
    creator_name: string
    display_name: string | null
    avatar_url: string | null
    discord_username?: string | null
    discord_id?: string | null
  }
  viewerProfile: { display_name: string | null; avatar_url: string | null; role: string } | null
  profileData: ProfileData
  safeProfile: PublicProfile
  snsSettings: SnsSettings
  designConfig: {
    effect: string
    cardRound: boolean
    sectionRound: boolean
    imageRound: boolean
    gridGap: number
  }
  themeBgEffect: string | null
  footerTitle?: string
  footerSubtitle?: string
  sections: PublicPortfolioSection[]
  projects: PortfolioProject[]
  wipLogs: PortfolioWipLog[]
  recommendedCreators: RecommendedCreator[]
  // ⚠ isLightTheme 은 여기에 없다 — classic 히어로 전용 판정이라 신규 템플릿은 쓰지 않는다.
  //   (템플릿은 각자 자기 지면색을 정하므로 크리에이터 테마색의 밝기를 따를 이유가 없다)
  customCursorEnabled: boolean
  customScrollbarEnabled: boolean
}

/**
 * ⚠⚠ **Peers 배지(DraggablePeersBadge)를 표지에 놓을 때의 규칙** — 여기 한 곳에 적어 둔다.
 *   (원래 StackLayout 주석에 있었는데 2026-08-31 stack·archive 를 폐기하면서 옮겼다.
 *    남은 템플릿들이 "StackLayout 주석에 상세"로 참조하고 있었으므로 지식이 같이 사라지면 안 된다.)
 *
 * ① 배지는 `sm:absolute left-[calc(50%+95px)] top-[20%]` 를 **자기 클래스에 하드코딩**하고,
 *    소유자가 드래그해 저장한 좌표를 transform 으로 그 위에 더한다. 즉 기준이 **가장 가까운
 *    positioned 조상의 박스**다. 작은 박스(판권 블록 등) 안에 넣으면 그 박스의 20% 지점이 기준이
 *    되어 표지 밖으로 잘린다. → **표지(header) 직계로 둘 것.**
 *
 * ② ⚠⚠ **`hidden sm:block` 을 절대 쓰지 말 것.** 두 가지가 동시에 터진다:
 *      · 모바일에서 Peers 가 통째로 사라진다(classic 은 모바일에서도 보인다).
 *      · 더 나쁜 것 — 배지는 `display:none` 이어도 마운트되고, 자기 rect(전부 0)가 히어로 밖인지
 *        검사해 '밖이면 위치를 0,0 으로 되돌리고 **소유자면 DB까지 초기화**'한다.
 *        즉 소유자가 좁은 화면으로 자기 사이트를 한 번 열면 저장해 둔 배지 위치가 조용히 날아갔다.
 *    → 숨기는 대신 **좁은 화면에서는 표지 안 정해진 자리에 놓는다**(래퍼가 실제 크기를 가져야
 *      위 자가치유가 오작동하지 않는다). 배지 자신도 sm 미만에서는 저장 좌표를 무시하고 0,0 으로
 *      두므로(isCompact) 자리가 밀리지 않는다.
 */

/** hex 검증 게이트 — 비-hex 가 들어가면 color-mix 전체가 invalid 가 되고 var() 폴백도 안 먹는다 */
export function safeThemeColor(value: string | null | undefined): string {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value || '') ? (value as string) : '#222222'
}

/** 상대 휘도(WCAG). classic(page.tsx 의 hexLuminance)과 **같은 수식**이어야 판정이 갈리지 않는다 */
export function relativeLuminance(hex: string): number {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const ch = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

/** 두 색의 명암비(WCAG). 1~21 */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/**
 * 지면색 위에서 **더 잘 읽히는 잉크**를 고른다.
 *
 * ⚠⚠ 휘도 임계값(예: `> 0.6`)으로 가르면 안 된다 — 중간 밝기 테마에서 오판한다.
 *   실측: 중간 회색 `#808080` 은 휘도 0.216 이라 '어두움'으로 분류되어 밝은 잉크를 받는데,
 *   그 조합의 명암비는 3.3:1 로 본문에 못 쓴다(어두운 잉크로 가면 4.6:1 로 더 낫다).
 *   그래서 **두 잉크를 실제로 대 보고 이기는 쪽**을 쓴다. 어떤 테마색이 와도 최선이 나온다.
 * ⚠ 여기서 고른 `onDark` 가 액센트·스크림 같은 파생 결정의 기준이 된다 — 잉크와 따로 판정하면
 *   '밝은 지면인데 액센트만 어두운 쪽 규칙' 같은 엇갈림이 생긴다.
 */
export function readableInk(paper: string): { ink: string; onDark: boolean; contrast: number } {
  const LIGHT = '#EDEDEA'
  const DARK = '#17181A'
  const onLightInk = contrastRatio(paper, LIGHT)
  const onDarkInk = contrastRatio(paper, DARK)
  return onLightInk >= onDarkInk
    ? { ink: LIGHT, onDark: true, contrast: onLightInk }
    : { ink: DARK, onDark: false, contrast: onDarkInk }
}

/** 표지에 얹는 '작품 수' — 소유자 화면의 비공개 작품을 빼야 방문자와 같은 수가 보인다 */
export function countPublished(projects: PortfolioProject[]): number {
  return (projects || []).filter((p) => p?.is_published !== false).length
}

/** SNS 링크 목록 — 설정에서 켠 것 + 주소가 있는 것만 */
export function buildSnsLinks(
  profileData: { youtube_url?: unknown; twitter_url?: unknown; instagram_url?: unknown; patreon_url?: unknown },
  snsSettings: Pick<SnsSettings, 'youtube' | 'twitter' | 'instagram' | 'patreon'>,
) {
  return [
    { key: 'youtube', href: profileData.youtube_url, on: snsSettings.youtube === true, label: 'YouTube' },
    { key: 'twitter', href: profileData.twitter_url, on: snsSettings.twitter === true, label: 'X' },
    { key: 'instagram', href: profileData.instagram_url, on: snsSettings.instagram === true, label: 'Instagram' },
    { key: 'patreon', href: profileData.patreon_url, on: snsSettings.patreon === true, label: 'Patreon' },
  ].filter((s): s is typeof s & { href: string } => typeof s.href === 'string' && s.href.length > 0 && s.on)
}

/**
 * 목차·레일에 쓰는 섹션 목록.
 * ⚠ DraggablePortfolio 의 visibleSections 와 **같은 규칙**이어야 한다 — 다르면 방문자 화면에서
 *   목차에는 있는데 지면에는 없는 장이 생긴다.
 */
export function visibleSectionList(sections: PublicPortfolioSection[], isOwner: boolean) {
  return (sections || [])
    .filter((s) => isOwner || s.is_visible !== false)
    .map((s) => ({
      id: String(s.id),
      name: s.name || '이름 없는 섹션',
      /**
       * 이 섹션이 지면에서 **장 번호를 받는가**.
       *
       * ⚠⚠ 본문 장 번호는 CSS 카운터라 **렌더된 h2 만** 센다. SectionContainer 는 방문자에게
       *   제목이 꺼진 섹션의 h2 를 아예 렌더하지 않고(소유자에게는 취소선 상태로 렌더한다),
       *   그래서 같은 조건을 여기서 그대로 복제해야 목차와 지면의 번호가 일치한다.
       *   복제를 빠뜨렸을 때 실제로 벌어진 일: 라이브 etnv(매거진)는 첫 섹션 'About' 의 제목이
       *   꺼져 있어서 지면은 'Rendered Minecraft Builds' 를 01 로 세는데 목차는 그것을 02 로 세,
       *   **목차의 모든 항목이 한 칸씩 밀렸다**(02 를 눌러 01 이라 적힌 장에 도착한다).
       * ⚠ isOwner 를 타는 것도 의도대로다 — 소유자 화면에는 h2 가 살아 있어 카운터가 그것까지
       *   세므로, 소유자와 방문자의 번호가 서로 다르다. 목차도 같이 갈려야 각 화면 안에서 맞는다.
       */
      numbered: isOwner || s.show_title !== false,
    }))
}
