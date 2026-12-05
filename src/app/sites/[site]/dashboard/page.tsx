import { prisma } from '@/lib/prisma'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { resolveViewProfile } from '@/lib/server-auth'
import { getQuestState } from '@/lib/dailyQuest'
import { recordDashboardVisit } from '@/lib/questActivity'
import DailyQuestCard from '@/components/dashboard/DailyQuestCard'
import PortfolioAnalyticsSummary from '@/components/creator/analytics/PortfolioAnalyticsSummary'
import { getPortfolioAnalytics } from '@/lib/portfolioAnalytics'
import PatreonSubscribeCard from '@/components/dashboard/PatreonSubscribeCard'
import { isPatreonOAuthConfigured } from '@/lib/patreonOAuth'
import { isOfficialOrAbove, canManagePortfolio } from '@/lib/roles'
import { Activity, ShieldCheck, ShieldAlert, Mail, Calendar, User, ArrowRight, Sparkles } from 'lucide-react'
import Link from '@/components/dashboard/CreatorSiteLink'
import DashboardOverviewIntro from '@/components/dashboard/DashboardOverviewIntro'
import styles from '@/components/dashboard/DashboardOverview.module.css'

/**
 * OAuth 중앙화(connections/page.tsx 와 동일 규칙): Patreon 연결/재동기화 시작 URL 을
 * 단일 auth 호스트(auth.<base>) 기준 절대경로로 만든다(redirect_uri 1개 공유).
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

export default async function DashboardOverviewPage({
  params,
}: {
  params: Promise<{ site: string }>
}) {
  const { site } = await params
  // 이 페이지는 개인정보 조회와 방문 퀘스트 기록을 수행하므로 레이아웃과 별도로 검증한다.
  const access = await resolveViewProfile(site).catch(() => redirect('/'))
  const creator_name = access.profile.creator_name

  // Authorization already loaded this profile; avoid fetching it and every work again.
  const profile = access.profile

  // Patreon 구독 CTA 노출 여부 — 미설정(CLIENT_ID/SECRET 없음)이거나 official 이상(공식·매니저·관리자)이면 숨긴다.
  //   official+ 는 이미 크리에이터 권한을 보유해 구독 CTA 가 무의미. user·creator 에게만 노출.
  //   patreonLoginUrl 이 null 이면 카드 자체를 렌더하지 않는다(연결/재동기화 공용 시작 URL).
  const patreonLoginUrl =
    isPatreonOAuthConfigured() && !isOfficialOrAbove(profile.role)
      ? await authHostUrl('/api/auth/patreon/start')
      : null

  // 일일 퀘스트 카드 — <b>본인 대시보드에서만</b> 그린다. 이 레이아웃은 관리자가 남의 대시보드를 열람할 수
  //   있게 열려 있는데(layout.tsx), 남의 화면에서 배정을 유발하거나 '받기' 버튼을 띄우면 곤란하다.
  //   (실제 수령은 서버 액션의 tryAuth 가 다시 막지만, 애초에 보여주지 않는 게 맞다.)
  const isOwner = !access.readOnly
  // ⚠ 순서 주의 — 방문 기록을 <b>getQuestState 보다 먼저</b> 해야 '대시보드 열어보기' 퀘스트가
  //   지금 이 화면에서 바로 1/1 로 보인다. 뒤에 두면 새로고침해야 반영된다(연속일수 때 겪은 것과 같은 계열).
  if (isOwner) await recordDashboardVisit(profile.id)
  const questState = isOwner ? (await getQuestState(profile.id)).state : null

  // 포트폴리오 없는 역할(user·lite 라이트 구독)은 개인화된 USER 대시보드를 렌더
  if (!canManagePortfolio(profile.role)) {
    const activityCount = await prisma.creatorLog.count({
      where: { creator_name }
    })

    return (
      <div className={styles.overview}>
        <DashboardOverviewIntro name={profile.display_name || creator_name} role={profile.role} readOnly={access.readOnly} />

        {questState && (
          <div className="mb-8">
            <DailyQuestCard creatorName={creator_name} initialState={questState} />
          </div>
        )}

        {/* Quick Stats Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
          {/* Card 1: Activity Log Count */}
          <div className="bg-white p-6 rounded-2xl border border-neutral-200 shadow-[0_2px_10px_rgba(0,0,0,0.02)] flex items-center justify-between gap-3">
            <div>
              <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-1.5 select-none">[ LOG // ACTIVITY ]</p>
              <h3 className="text-neutral-500 text-sm font-bold tracking-tight mb-1">내 활동 로그 기록</h3>
              {/* 숫자만 bc-stat-num(숫자/라틴 전용) — 한글 단위는 스팬 밖 */}
              <p className="text-neutral-900 leading-none">
                <span className="bc-stat-num text-3xl">{activityCount.toLocaleString()}</span>
                <span className="text-base font-bold ml-1">개</span>
              </p>
              <Link
                href={`/dashboard/activity`}
                className={styles.cardLink}
              >
                상세 기록 보기 <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
            <div className="p-4 bg-neutral-50 rounded-2xl border border-neutral-100 text-neutral-500">
              <Activity size={28} />
            </div>
          </div>

          {/* Card 2: 2FA Authentication Status — 성공/경고 시맨틱 컬러 유지 */}
          <div className="bg-white p-6 rounded-2xl border border-neutral-200 shadow-[0_2px_10px_rgba(0,0,0,0.02)] flex items-center justify-between gap-3">
            <div>
              <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-1.5 select-none">[ SECURITY // 2FA ]</p>
              <h3 className="text-neutral-500 text-sm font-bold tracking-tight mb-1">2단계 인증 (2FA)</h3>
              <div className="flex items-center gap-2 mt-1">
                <span className={`text-xl font-black ${profile.two_factor_enabled ? 'text-emerald-600' : 'text-amber-500'}`}>
                  {profile.two_factor_enabled ? '보안 활성화됨' : '비활성화 상태'}
                </span>
              </div>
              <Link
                href={`/dashboard/account`}
                className={styles.cardLink}
              >
                설정 및 변경하기 <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
            <div className={`p-4 rounded-2xl border ${profile.two_factor_enabled ? 'bg-emerald-50 border-emerald-100 text-emerald-600' : 'bg-amber-50 border-amber-100 text-amber-500'}`}>
              {profile.two_factor_enabled ? <ShieldCheck size={28} /> : <ShieldAlert size={28} />}
            </div>
          </div>
        </div>

        {/* Detailed Info Section */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Account Profile Details */}
          <div className="bg-white p-5 sm:p-7 rounded-2xl border border-neutral-200 shadow-[0_2px_10px_rgba(0,0,0,0.02)] lg:col-span-2 min-w-0">
            <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-2 select-none">[ PROFILE // SUMMARY ]</p>
            <h2 className="text-xl font-bold mb-6 tracking-tight text-neutral-900 flex items-center gap-2">
              <User size={20} className="text-neutral-400" />
              내 계정
            </h2>
            <div className="space-y-4">
              <div className="dashboard-account-row flex items-center justify-between py-3 border-b border-neutral-100">
                <div className="flex items-center gap-2">
                  <User size={16} className="text-neutral-400" />
                  <span className="text-sm font-bold text-neutral-500">닉네임 / 핸들</span>
                </div>
                <span className="text-sm font-semibold text-neutral-800">
                  {profile.display_name || '-'} (@{profile.creator_name})
                </span>
              </div>

              <div className="dashboard-account-row flex items-center justify-between py-3 border-b border-neutral-100">
                <div className="flex items-center gap-2">
                  <Mail size={16} className="text-neutral-400" />
                  <span className="text-sm font-bold text-neutral-500">가입 이메일</span>
                </div>
                <span className="text-sm font-semibold text-neutral-800">{profile.email || '-'}</span>
              </div>

              <div className="dashboard-account-row flex items-center justify-between py-3">
                <div className="flex items-center gap-2">
                  <Calendar size={16} className="text-neutral-400" />
                  <span className="text-sm font-bold text-neutral-500">가입 일자</span>
                </div>
                <span className="text-sm font-semibold text-neutral-800">
                  {new Date(profile.created_at).toLocaleDateString('ko-KR', {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                  })}
                </span>
              </div>
            </div>
          </div>

          {/* Upgrade Callout — 웜 칩 배경(#F1EFE8 계열) */}
          <div className="bg-[#F7F5EF] p-8 rounded-2xl border border-neutral-200/60 shadow-[0_2px_10px_rgba(0,0,0,0.01)] flex flex-col justify-between">
            <div>
              <div className="w-10 h-10 rounded-xl bg-neutral-900 text-white flex items-center justify-center mb-4">
                <Sparkles size={18} />
              </div>
              <h2 className="text-lg font-bold mb-3 tracking-tight text-neutral-900">
                포트폴리오를 시작해 보세요<span className="text-[#FF424D]">.</span>
              </h2>
              <p className="text-sm text-neutral-500 leading-relaxed font-medium">
                <strong>크리에이터 멤버십</strong>에서는 작품을 소개하는 포트폴리오 페이지를 만들 수 있어요. <br /><br />
                일반 계정과 라이트 멤버십에는 포트폴리오가 포함되지 않아요.
              </p>
            </div>
            <div className="mt-6 pt-4 border-t border-neutral-200/60 space-y-3">
              {patreonLoginUrl && (
                <PatreonSubscribeCard patreonLoginUrl={patreonLoginUrl} />
              )}
              <p className="text-[11px] text-neutral-400 font-semibold leading-relaxed">
                💡 그 밖의 권한 문의는 관리자 고객센터로 메일 주시기 바랍니다.
              </p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ── 크리에이터 대시보드: 방문자 통계 <b>요약</b> ────────────────────────────────
  // 여기 그래프는 전부 PortfolioView 원장에 실제로 기록된 값이다
  // (예전 '주간 조회수 추이'는 누적 조회수를 요일별로 임의 분배한 그림이라 읽을 수가 없었다).
  // 기간 선택·유입 경로·시간대·작품 순위는 /dashboard/analytics 로 분리했다 — 첫 화면은 확인용이다.
  const analytics = await getPortfolioAnalytics(creator_name, profile.id, 28)

  if (analytics.lifetime.works === 0) {
    return (
      <div className={styles.overview}>
        <DashboardOverviewIntro name={profile.display_name || creator_name} role={profile.role} readOnly={access.readOnly} />
        {questState && (
          <div className="mb-6">
            <DailyQuestCard creatorName={creator_name} initialState={questState} />
          </div>
        )}
        {patreonLoginUrl && (
          <div className="mb-6">
            <PatreonSubscribeCard patreonLoginUrl={patreonLoginUrl} />
          </div>
        )}
        {/* 빈 상태 — CAD 그리드 모티프 + 첫 작품 등록 안내 */}
        <div className="relative overflow-hidden bg-white p-10 rounded-2xl border border-neutral-200 text-center">
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{
              backgroundImage:
                'linear-gradient(to right, #E2E2D94D 1px, transparent 1px), linear-gradient(to bottom, #E2E2D94D 1px, transparent 1px)',
              backgroundSize: '40px 40px',
            }}
          />
          <div className="relative">
            <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-3 select-none">
              [ WORKS // EMPTY ]
            </p>
            <p className="text-base font-bold text-neutral-900 mb-1">아직 등록된 작품이 없어요</p>
            <p className="text-xs text-neutral-500 mb-6 leading-relaxed">
              첫 작품을 올리면 이곳에서 일자별 조회 흐름·유입 경로·인기 작품을 한눈에 볼 수 있어요.
            </p>
            <Link
              href={`/dashboard/projects`}
              className={styles.primaryAction}
            >
              첫 작품 등록하기
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.overview}>
      <DashboardOverviewIntro name={profile.display_name || creator_name} role={profile.role} readOnly={access.readOnly} />
      <div className={questState || patreonLoginUrl ? styles.creatorColumns : undefined}>
        <PortfolioAnalyticsSummary analytics={analytics} />
        {(questState || patreonLoginUrl) && (
          <aside className={styles.creatorAside} aria-label="오늘의 활동">
            {questState && <DailyQuestCard creatorName={creator_name} initialState={questState} />}
            {patreonLoginUrl && <PatreonSubscribeCard patreonLoginUrl={patreonLoginUrl} />}
          </aside>
        )}
      </div>
    </div>
  )
}
