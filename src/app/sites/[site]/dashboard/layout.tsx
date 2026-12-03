import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import CreatorSiteLink from '@/components/dashboard/CreatorSiteLink'
import { LayoutDashboard, FolderKanban, Settings, UserCircle, Link as LinkIcon, Globe, Activity, Mail, Boxes, ShoppingBag, Crown, ArrowUpRight } from 'lucide-react'
import Image from 'next/image'

import UserSidebar from '@/components/layout/UserSidebar'
import DashboardNavLink from '@/components/dashboard/DashboardNavLink'
import DashboardMobileNav from '@/components/dashboard/DashboardMobileNav'
import styles from '@/components/dashboard/DashboardShell.module.css'
import { prisma } from '@/lib/prisma'
import { sessionProfile as currentSessionProfile } from '@/lib/server-auth'
import { isAdminPanelAccess, canManagePortfolio } from '@/lib/roles'
import { getModerationState } from '@/lib/moderation'
import PrivacyConsentModal from '@/components/dashboard/PrivacyConsentModal'
import { PRIVACY_POLICY_VERSION } from '@/lib/privacy-policy'
import SubscriptionExpiryModal from '@/components/dashboard/SubscriptionExpiryModal'
import { subscriptionDaysLeft } from '@/lib/subscription'
import { isPatreonOAuthConfigured } from '@/lib/patreonOAuth'

/**
 * OAuth 중앙화(dashboard/page.tsx·connections 와 동일 규칙): auth.<base> 기준 절대경로.
 * 만료 임박 모달의 'Patreon 지금 반영'(재연결) 시작 URL 을 만드는 데 쓴다.
 */
async function authHostUrl(path: string): Promise<string> {
  const h = await headers()
  const host = h.get('x-forwarded-host') || h.get('host') || 'craftopia.work'
  const isLocal = host.includes('localhost') || host.includes('127.0.0.1')
  const proto = !isLocal || h.get('x-forwarded-proto') === 'https' ? 'https' : 'http'
  const base = isLocal ? host : host.split('.').slice(-2).join('.')
  const authHost = isLocal ? host : `auth.${base}`
  return `${proto}://${authHost}${path}`
}

function UnreadDot() {
  return <span className={styles.unreadDot}><span className="sr-only">읽지 않은 알림 있음</span></span>
}

function PortfolioLink() {
  return (
    <CreatorSiteLink href="/" portfolioRoot className={styles.portfolioLink}>
      <span>내 포트폴리오 보기</span>
      <ArrowUpRight size={16} aria-hidden="true" />
    </CreatorSiteLink>
  )
}

// 같은 서버 메뉴를 데스크톱과 모바일에 전달해 역할별 항목이 누락되지 않게 한다.
function DashboardMenu({ portfolioEnabled, adminAccess, hasUnread }: {
  portfolioEnabled: boolean
  adminAccess: boolean
  hasUnread: boolean
}) {
  const groups = [
    {
      label: portfolioEnabled ? '작업 공간' : '내 활동',
      items: [
        { href: '/dashboard', label: '대시보드 홈', icon: LayoutDashboard },
        ...(portfolioEnabled ? [
          { href: '/dashboard/projects', label: '게시물 관리', icon: FolderKanban },
          { href: '/dashboard/portfolio', label: '포트폴리오 관리', icon: Globe },
        ] : []),
        { href: '/dashboard/messages', label: '메시지 보관함', icon: Mail },
        { href: '/dashboard/activity', label: '내 활동 로그', icon: Activity },
      ],
    },
    {
      label: '계정 및 서비스',
      items: [
        ...(portfolioEnabled ? [{ href: '/dashboard/settings', label: '프로필 및 설정', icon: UserCircle }] : []),
        { href: '/dashboard/account', label: '계정 및 보안', icon: Settings },
        { href: '/dashboard/connections', label: '외부 계정 연동', icon: LinkIcon },
        { href: '/dashboard/shop', label: '상점', icon: ShoppingBag },
        { href: '/minecraft', label: '건축 서버 대시보드', icon: Boxes },
      ],
    },
    ...(adminAccess ? [{
      label: '운영',
      items: [{ href: '/adminpage', label: '어드민 페이지', icon: Crown }],
    }] : []),
  ]

  return (
    <>
      {groups.map((group) => (
        <div key={group.label} className={styles.navGroup}>
          <h2 className={styles.groupLabel}>{group.label}</h2>
          <div className={styles.navItems}>
            {group.items.map(({ href, label, icon: Icon }) => (
              <DashboardNavLink key={href} href={href} exact={href === '/dashboard'} className={styles.navLink} activeClassName={styles.navActive} inactiveClassName={styles.navIdle}>
                <Icon size={18} aria-hidden="true" />
                <span>{label}</span>
                {href === '/dashboard/messages' && hasUnread && <UnreadDot />}
              </DashboardNavLink>
            ))}
          </div>
        </div>
      ))}
    </>
  )
}

export default async function DashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ site: string }>
}) {
  const { site } = await params
  const creator_name = site.toLowerCase()
  
  const authenticatedProfile = await currentSessionProfile()
  const session = authenticatedProfile?.creator_name ?? null

  let isAuthorized = false
  let sessionProfile = null

  if (session === creator_name) {
    isAuthorized = true
  } else if (session) {
    sessionProfile = authenticatedProfile
    if (isAdminPanelAccess(sessionProfile?.role)) {
      isAuthorized = true
    }
  }

  if (!isAuthorized) {
    redirect(`/`)
  }

  const isOwner = session === creator_name
  const profile = isOwner ? authenticatedProfile : await prisma.profile.findUnique({
    where: { creator_name }
  })

  const currentUser = isOwner ? profile : sessionProfile

  // 구독 만료 임박(≤3일) 고지 — 본인 대시보드에서만, 모든 구독자(코인·Patreon) 대상.
  //   개인정보 재동의 모달(하드 게이트)이 떠 있는 동안엔 겹치지 않게 보류한다.
  const subDaysLeft = subscriptionDaysLeft(profile?.subscription_until)
  const consentOk = profile?.privacy_consent_version === PRIVACY_POLICY_VERSION
  const showExpiry = isOwner && consentOk && subDaysLeft >= 1 && subDaysLeft <= 3
  // Patreon 연동자면 '지금 반영'(재연결) 시작 URL 을 함께 넘긴다(OAuth 미설정이면 링크 없이 안내만).
  const patreonReflectUrl =
    showExpiry && profile?.patreon_user_id && isPatreonOAuthConfigured()
      ? await authHostUrl('/api/auth/patreon/start')
      : null

  // 제재 게이트: 로그인한 본인(세션 유저)이 이용정지/차단 상태면 안내 페이지로.
  if (currentUser && getModerationState(currentUser).isBlocked) {
    redirect('/suspended')
  }

  let hasUnread = false

  if (currentUser) {
    const [unreadReceivedCount, unreadRepliesCount, unreadNotifications] = await Promise.all([
      !canManagePortfolio(currentUser.role) ? 0 : prisma.contactMessage.count({
        where: {
          creator_id: currentUser.id,
          is_read: false,
          NOT: [
            { message: { startsWith: '[고객센터]' } },
            { message: { startsWith: '[의견 보내기]' } }
          ]
        }
      }),

      prisma.contactMessage.count({
        where: {
          creator: { role: 'admin' },
          reply: { not: null },
          reply_read: false,
          OR: [
            { sender_name: currentUser.creator_name },
            ...(currentUser.email ? [{ email: currentUser.email }] : [])
          ]
        }
      }),

      // 관리자 공지/DM 등 개인 알림함 미읽음
      prisma.notification.count({
        where: { recipient_id: currentUser.id, is_read: false }
      }),
    ])

    hasUnread = unreadReceivedCount > 0 || unreadRepliesCount > 0 || unreadNotifications > 0
  }

  const portfolioEnabled = canManagePortfolio(profile?.role)
  const menuProps = {
    portfolioEnabled,
    adminAccess: isAdminPanelAccess(currentUser?.role),
    hasUnread: isOwner && hasUnread,
  }
  const shortcuts = [
    { href: '/dashboard', label: '홈', icon: LayoutDashboard },
    portfolioEnabled
      ? { href: '/dashboard/projects', label: '게시물', icon: FolderKanban }
      : { href: '/dashboard/account', label: '계정', icon: Settings },
    { href: '/dashboard/messages', label: '메시지', icon: Mail },
  ]

  return (
    <div className={`${styles.shell} font-sans`}>
      <a href="#dashboard-content" className={styles.skipLink}>본문으로 건너뛰기</a>
      {isOwner && profile?.privacy_consent_version !== PRIVACY_POLICY_VERSION && (
        <PrivacyConsentModal
          creatorName={creator_name}
          previouslyConsented={!!profile?.privacy_consented}
        />
      )}
      {showExpiry && profile?.subscription_until && (
        <SubscriptionExpiryModal
          creatorName={creator_name}
          daysLeft={subDaysLeft}
          untilIso={profile.subscription_until.toISOString()}
          hasPatreon={!!profile.patreon_user_id}
          patreonReflectUrl={patreonReflectUrl}
        />
      )}
      <aside className={styles.sidebar} aria-label="대시보드 사이드바">
        <Link href="/" className={styles.brand} aria-label="BlockCanvas 홈">
          <Image src="/logo_icon.png" alt="" width={24} height={24} className="object-contain" />
          <Image src="/logo_text.png" alt="BLOCK CANVAS" width={133} height={16} className="h-4 w-auto object-contain" />
        </Link>
        <nav className={styles.sidebarNavigation} aria-label="대시보드 메뉴">
          <DashboardMenu {...menuProps} />
        </nav>
        {portfolioEnabled && <div className={styles.portfolioFooter}><PortfolioLink /></div>}
      </aside>

      <main className={styles.main}>
        <header className={styles.header}>
          <Link href="/" className={styles.mobileBrand} aria-label="BlockCanvas 홈">
            <Image src="/logo_icon.png" alt="" width={22} height={22} className="object-contain" />
            <Image src="/logo_text.png" alt="BLOCK CANVAS" width={116} height={14} className="h-3.5 w-auto object-contain" />
          </Link>
          <div className={styles.workspace}>
            <span className={styles.workspaceLabel}>대시보드</span>
            <span className={styles.workspaceName}>@{creator_name}</span>
            {!isOwner && <span className={styles.contextBadge}>다른 사용자 화면</span>}
          </div>
          <UserSidebar
            userName={currentUser?.display_name || currentUser?.creator_name || creator_name}
            userHandle={currentUser?.creator_name || creator_name}
            avatarUrl={currentUser?.avatar_url || ''}
            isOwner={isOwner}
            userRole={currentUser?.role || 'user'}
          />
        </header>

        <div id="dashboard-content" tabIndex={-1} className={styles.content}>
          {children}
        </div>
      </main>

      <DashboardMobileNav
        workspaceName={`@${creator_name}${!isOwner ? ' · 다른 사용자 화면' : ''}`}
        shortcutHrefs={shortcuts.map(({ href }) => href)}
        shortcuts={shortcuts.map(({ href, label, icon: Icon }) => (
          <DashboardNavLink key={href} href={href} exact={href === '/dashboard'} className={styles.mobileLink} activeClassName={styles.mobileActive} inactiveClassName={styles.mobileIdle}>
            <Icon size={20} aria-hidden="true" />
            <span>{label}</span>
            {href === '/dashboard/messages' && menuProps.hasUnread && <UnreadDot />}
          </DashboardNavLink>
        ))}
      >
        <DashboardMenu {...menuProps} />
        {portfolioEnabled && <PortfolioLink />}
      </DashboardMobileNav>
    </div>
  )
}
