import { headers } from 'next/headers'
import { prisma } from '@/lib/prisma'

// 서브도메인이 아닌(=크리에이터 사이트가 아닌) 호스트 프리픽스 — proxy.ts 의 excludedSubdomains + auth 허브.
const NON_CREATOR_SUBDOMAINS = ['www', 'api', 'admin', 'dashboard', 'auth']

/**
 * "메인으로 돌아가기" 목적지를 정한다.
 *
 * ⚠ 상대경로 '/' 를 그대로 쓰면 {creator}.craftopia.work 에서 난 404 는 **그 서브도메인 루트**로 돌아간다.
 *   그런데 포트폴리오가 없는 계정(일반 유저 대부분)은 sites/[site]/layout.tsx 가 서브도메인 루트까지
 *   notFound() 로 막기 때문에, 버튼을 눌러도 같은 404 로 되돌아오는 막다른 길이 된다
 *   (인게임 dashboard_url 링크를 비로그인 브라우저로 열었을 때의 실제 증상).
 *   → 포트폴리오가 없는 서브도메인에서만 루트 도메인(craftopia.work)으로 내보낸다.
 *     포트폴리오가 있는 서브도메인은 루트가 정상 동작하므로 기존대로 '/'.
 */
async function resolveHomeHref(): Promise<string> {
  const h = await headers()
  const rawHost = h.get('x-forwarded-host') || h.get('host') || ''
  const hostNoPort = rawHost.split(':')[0]
  if (!hostNoPort) return '/'

  const isLocal = hostNoPort.endsWith('localhost') || hostNoPort.includes('127.0.0.1')
  const parts = hostNoPort.split('.')
  // 서브도메인 추출 규칙은 proxy.ts 와 동일(로컬은 sub.localhost, 운영은 3파트 이상).
  const subdomain = isLocal
    ? (parts.length > 1 && parts[parts.length - 1] === 'localhost' ? parts[0] : '')
    : (parts.length >= 3 ? parts[0] : '')

  const sub = subdomain.toLowerCase()
  if (!sub || NON_CREATOR_SUBDOMAINS.includes(sub)) return '/'

  // 포트폴리오 유무 조회 실패(DB 오류)는 '없음'으로 취급 — 루트 도메인은 항상 살아있는 안전한 목적지다.
  let hasPortfolio = false
  try {
    const profile = await prisma.profile.findUnique({
      where: { creator_name: sub },
      select: { portfolios: { select: { creator_id: true } } },
    })
    hasPortfolio = !!profile?.portfolios
  } catch { /* 조회 실패 → 루트 도메인으로 */ }

  if (hasPortfolio) return '/'

  const proto = h.get('x-forwarded-proto') || (isLocal ? 'http' : 'https')
  // 로컬: test.localhost:3000 → localhost:3000 / 운영: youbi.craftopia.work → craftopia.work
  const apexHost = isLocal ? rawHost.split('.').slice(-1)[0] : parts.slice(-2).join('.')
  return `${proto}://${apexHost}`
}

export default async function NotFound() {
  const homeHref = await resolveHomeHref()

  return (
    <div className="min-h-screen flex items-center justify-center bg-neutral-50 flex-col gap-6">
      <div className="bg-white p-12 rounded-3xl shadow-sm border border-neutral-200 text-center max-w-md">
        <h2 className="text-4xl font-black text-neutral-900 mb-4">404</h2>
        <h3 className="text-xl font-bold text-neutral-800 mb-3">페이지를 찾을 수 없습니다</h3>
        <p className="text-neutral-500 mb-8 font-medium leading-relaxed">
          요청하신 페이지가 삭제되었거나, 잘못된 주소입니다.<br />
          URL을 다시 한번 확인해주세요.
        </p>
        {/* 목적지가 다른 오리진(루트 도메인)일 수 있어 Link 대신 일반 앵커로 전체 이동한다. */}
        <a
          href={homeHref}
          className="block w-full bg-black text-white px-6 py-4 rounded-xl font-bold tracking-wide hover:bg-neutral-800 transition-colors"
        >
          메인으로 돌아가기
        </a>
      </div>
    </div>
  )
}
