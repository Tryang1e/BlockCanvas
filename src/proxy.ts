import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { handleStaleServerAction } from '@/lib/staleActionGuard'
import { nativeMapEnabled } from '@/lib/map-provider'

// Next.js 16: `middleware` 컨벤션이 deprecated 되어 `proxy`로 이관됨.
// 서브도메인({creator}.craftopia.work) → /sites/[site] 리라이트 및 레거시 경로 리다이렉트를 담당한다.
export function proxy(request: NextRequest) {
  const url = request.nextUrl
  const path = url.pathname

  // Old open tabs must not keep starting chunk reads, image generation or worker
  // jobs after the native viewer is retired. This runs before route modules.
  if ((path === '/api/map' || path.startsWith('/api/map/')) && !nativeMapEnabled()) {
    return NextResponse.json({ error: '자체 지도 서비스가 종료되었습니다. Dynmap 지도를 이용해 주세요.' }, {
      status: 410, headers: { 'Cache-Control': 'no-store' },
    })
  }
  if (process.env.MINECRAFT_LINK_ENABLED === '0' &&
    (path === '/api/minecraft' || path.startsWith('/api/minecraft/') || path === '/api/auth/minecraft' || path.startsWith('/api/auth/minecraft/'))) {
    return NextResponse.json({ error: 'BlockCanvasLink 연동이 비활성화되어 있습니다.' }, {
      status: 410, headers: { 'Cache-Control': 'no-store' },
    })
  }

  // 0. 배포 스큐 차단 — 옛 빌드의 탭이 사라진 서버 액션 ID 로 계속 POST 하면(로그 도배의 원인)
  //    "새로고침하라" 응답으로 그 탭을 되살린다. 그 탭엔 새 클라이언트 코드가 없어 서버만이 유일한 손잡이다.
  //    ⚠ Next 의 액션 핸들러보다 먼저여야 하므로 다른 모든 분기보다 앞에 둔다(자세한 배경은 lib/staleActionGuard.ts).
  const staleReload = handleStaleServerAction(request)
  if (staleReload) return staleReload

  // 1. Get hostname (Support x-forwarded-host for tunnels)
  const forwardedHost = request.headers.get('x-forwarded-host')
  const originalHost = request.headers.get('host') || ''
  let hostname = forwardedHost || originalHost
  hostname = hostname.includes(':') ? hostname.split(':')[0] : hostname

  // 2. Define root domain
  const rootDomain = 'craftopia.work'
  const isLocal = hostname.endsWith('localhost') || hostname.includes('127.0.0.1')

  // 3. Extract subdomain (Improved Robustness)
  const parts = hostname.split('.')
  let subdomain = ''

  if (isLocal) {
    // Handles test.localhost or test.localhost:3000
    if (parts.length > 1 && parts[parts.length - 1] === 'localhost') {
      subdomain = parts[0]
    }
  } else {
    // For production domains like test.craftopia.work
    // If it has 3 or more parts (sub.domain.tld), the first part is the subdomain
    if (parts.length >= 3) {
      subdomain = parts[0]
    }
  }

  // Public wiki stays outside creator-site routing. The former wiki host redirects here
  // once its DNS is pointed at this application; existing article paths are preserved.
  if (subdomain.toLowerCase() === 'wiki' && !path.startsWith('/api') && !path.startsWith('/_next') && !path.includes('.')) {
    const wikiPath = path === '/' ? '/wiki' : path === '/wiki' || path.startsWith('/wiki/') ? path : `/wiki${path}`
    if (!isLocal) return NextResponse.redirect(`https://${rootDomain}${wikiPath}${url.search}`, 308)
    const rewriteUrl = url.clone()
    rewriteUrl.pathname = wikiPath
    return NextResponse.rewrite(rewriteUrl)
  }
  if (path === '/wiki' || path.startsWith('/wiki/')) {
    if (!isLocal && subdomain && subdomain.toLowerCase() !== 'www') {
      return NextResponse.redirect(`https://${rootDomain}${path}${url.search}`)
    }
    return NextResponse.next()
  }

  // 3b. 블루프린트 갤러리 — 루트 도메인(craftopia.work/gallery) canonical 전역 공개 라우트.
  //     서브도메인({creator}.craftopia.work/gallery)으로 접근하면 루트로 리다이렉트(서브도메인/포트폴리오 게이트 우회).
  //     루트/로컬은 그대로 app/gallery 를 서빙. (공개 둘러보기는 비로그인 허용 — 액션은 각자 회원 게이트)
  if (path === '/gallery' || path.startsWith('/gallery/')) {
    const sub = subdomain.toLowerCase()
    if (!isLocal && sub && sub !== 'www') {
      return NextResponse.redirect(`https://${rootDomain}${path}${url.search}`)
    }
    return NextResponse.next()
  }

  // 4. Skip internal / system / common paths
  if (
    path.startsWith('/api') ||
    path.startsWith('/_next') ||
    path.startsWith('/sites') ||
    path.startsWith('/uploads') ||
    path.startsWith('/dynmap-proxy') || // Dynmap 자산·지도 프록시는 서브도메인 라우팅을 우회
    path === '/dynmap-controls.js' || // 같은 출처 iframe 제어 스크립트도 크리에이터 경로로 리라이트하지 않는다.
    path === '/map' || path.startsWith('/map/') || // 전체 월드 지도는 사용자 서브도메인에서도 공용 페이지로 연결
    /^\/map-wasm\/map-selector\.[a-f0-9]{64}\.wasm$/.test(path) || // 해시로 고정한 공용 WASM 코드 자산
    path === '/favicon.ico' ||
    path.startsWith('/adminpage') ||
    path === '/suspended' // 제재 안내 페이지 — 서브도메인에서도 top-level /suspended 가 그대로 노출되도록 리라이트 우회
  ) {
    return NextResponse.next()
  }

  // 4b. auth.craftopia.work → 연동 허브(/auth). (/api/* 는 위에서 이미 통과 처리됨)
  if (subdomain.toLowerCase() === 'auth') {
    // 웹 가입/로그인 흐름(이메일)은 메인 도메인에서 처리한다. auth 서브도메인은 Discord·마크
    // '연동 허브' 전용 → /login 등은 craftopia.work 로 돌려보낸다(쿼리스트링 보존).
    const mainDomainPaths = ['/login', '/forgot-password', '/reset-password', '/find-account']
    if (mainDomainPaths.some((p) => path === p || path.startsWith(p + '/'))) {
      const protocol = isLocal ? 'http' : 'https'
      const baseDomain = isLocal ? 'localhost:3000' : rootDomain
      return NextResponse.redirect(`${protocol}://${baseDomain}${path}${url.search}`)
    }
    const rewriteUrl = request.nextUrl.clone()
    rewriteUrl.pathname = '/auth'
    return NextResponse.rewrite(rewriteUrl)
  }

  // Define excluded subdomains
  const excludedSubdomains = ['www', 'api', 'admin', 'dashboard']

  // Handle /login specifically: Always redirect to main domain if on a subdomain
  if (path === '/login') {
    if (subdomain && !excludedSubdomains.includes(subdomain.toLowerCase())) {
      const protocol = isLocal ? 'http' : 'https'
      const baseDomain = isLocal ? 'localhost:3000' : rootDomain
      return NextResponse.redirect(`${protocol}://${baseDomain}/login`)
    }
    return NextResponse.next()
  }

  // Redirect /creators, /feed, or /explore accessed on a subdomain to the main domain /explore
  if (path === '/creators' || path === '/feed' || path === '/explore') {
    if (subdomain && !excludedSubdomains.includes(subdomain.toLowerCase())) {
      const protocol = isLocal ? 'http' : 'https'
      const baseDomain = isLocal ? 'localhost:3000' : rootDomain
      return NextResponse.redirect(`${protocol}://${baseDomain}/explore`)
    }
  }

  // Redirect main domain /creators and /feed to /explore
  if ((path === '/creators' || path === '/feed') && (!subdomain || excludedSubdomains.includes(subdomain.toLowerCase()))) {
    const protocol = isLocal ? 'http' : 'https'
    const baseDomain = isLocal ? 'localhost:3000' : rootDomain
    return NextResponse.redirect(`${protocol}://${baseDomain}/explore`)
  }

  // 6. Subdomain Routing Logic
  if (subdomain && !excludedSubdomains.includes(subdomain.toLowerCase())) {

    // 6a. Legacy path redirection (e.g., /creator/test/editor -> /editor)
    if (path.startsWith('/creator/')) {
      const segments = path.split('/').filter(Boolean)
      const newPath = '/' + segments.slice(2).join('/')
      return NextResponse.redirect(new URL(newPath, request.url))
    }

    // 6b. Rewrite to internal /sites/[site] folder
    const normalizedPath = path === '/' ? '' : path
    const rewriteUrl = request.nextUrl.clone()
    rewriteUrl.pathname = `/sites/${subdomain}${normalizedPath}`

    return NextResponse.rewrite(rewriteUrl)
  }

  // 7. Handle WWW or Root
  if (subdomain === 'www') {
    return NextResponse.rewrite(new URL(path, request.url))
  }

  return NextResponse.next()
}

export const config = {
  // 정적 자산은 프록시(서브도메인 리라이트) 대상에서 제외한다. 이미지 확장자만 있던 목록에
  // 폰트(otf/ttf/woff/woff2)를 추가 — 없으면 {creator}.craftopia.work/fonts/*.otf 가
  // /sites/{creator}/fonts/* 로 리라이트돼 404 나고, 비즈니스 카드의 Uni Sans 등 커스텀 폰트가
  // 서브도메인에서만 전부 폴백되던 버그가 있었다(이미지 .png 는 이미 제외돼 정상이었음).
  matcher: [
    // Explicit matches also cover native PNG tiles/atlases and Minecraft image
    // endpoints excluded by the generic static-asset matcher below.
    '/api/map/:path*',
    '/api/minecraft/:path*',
    '/api/auth/minecraft/:path*',
    // 이 5개 API는 원래도 rewrite 없이 통과하며 각 라우트가 세션/권한을 검사한다.
    // Proxy가 본문을 먼저 복제하면 스트리밍도 1GB 메모리 버퍼가 되므로 matcher 단계에서 제외.
    '/((?!api/(?:upload|schematic/upload|gallery/(?:upload|update)|world/import)/?$|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|otf|ttf|woff|woff2)$).*)',
  ],
}
