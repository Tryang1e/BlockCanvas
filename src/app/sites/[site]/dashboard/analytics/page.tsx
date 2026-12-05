import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/server-auth'
import { redirect } from 'next/navigation'
import Link from '@/components/dashboard/CreatorSiteLink'
import { headers } from 'next/headers'
import { adminCreatorHref } from '@/lib/adminUserLinks'
import { ArrowLeft } from 'lucide-react'
import PortfolioAnalyticsView from '@/components/creator/analytics/PortfolioAnalyticsView'
import { getPortfolioAnalytics, normalizeRange } from '@/lib/portfolioAnalytics'
import { canManagePortfolio } from '@/lib/roles'

export const dynamic = 'force-dynamic'

/**
 * 방문자 통계 '자세히 보기'. 대시보드 첫 화면은 요약 카드 한 장만 두고, 들여다보는 화면은 여기로 뺐다
 * (유입 경로·요일별 시간대·작품 순위·기간 선택). 기간은 ?range= 로 URL 에 남아 공유·새로고침이 된다.
 */
export default async function PortfolioAnalyticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ site: string }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { site } = await params
  let creator_name = site
  try {
    creator_name = decodeURIComponent(site)
  } catch {}

  try {
    await requireAuth(creator_name)
  } catch {
    return redirect('/login')
  }

  const profile = await prisma.profile.findUnique({
    where: { creator_name },
    select: { id: true, role: true },
  })
  // 포트폴리오가 없는 역할(user·lite)은 볼 통계 자체가 없다 — 대시보드로 돌려보낸다.
  if (!profile || !canManagePortfolio(profile.role)) {
    const requestHeaders = await headers()
    const host = requestHeaders.get('x-forwarded-host') || requestHeaders.get('host')
    const protocol = requestHeaders.get('x-forwarded-proto') === 'https' ? 'https' : 'http'
    return redirect(adminCreatorHref(creator_name, 'dashboard', host ? `${protocol}://${host}` : ''))
  }

  const range = normalizeRange((await searchParams)?.range)
  const analytics = await getPortfolioAnalytics(creator_name, profile.id, range)

  return (
    <div className="animate-in fade-in zoom-in-95 duration-500 max-w-6xl">
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-400 hover:text-black mb-4 transition-colors group"
      >
        <ArrowLeft size={13} className="group-hover:-translate-x-0.5 transition-transform" />
        대시보드로
      </Link>
      <PortfolioAnalyticsView analytics={analytics} />
    </div>
  )
}
