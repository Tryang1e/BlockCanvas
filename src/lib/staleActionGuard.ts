import { readFileSync } from 'node:fs'
import path from 'node:path'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { verifySession } from '@/lib/session'

/**
 * 배포 스큐(옛 탭) **서버측** 강제 새로고침 — proxy 에서 부른다.
 *
 * 왜 서버측이어야 하는가:
 *   서버 액션 ID 는 빌드마다 재해시되므로, 배포 전에 열어둔 탭은 사라진 옛 ID 로 POST 를 계속 쏘고
 *   서버 로그가 `Failed to find Server Action` 으로 도배된다. 그런데 그 탭이 돌리는 자바스크립트는
 *   **옛 빌드의 것**이라, 새 빌드에 넣은 클라이언트 자가복구(src/lib/deploySkew.ts)가 거기선 존재하지 않는다.
 *   ⚠ 그래서 재빌드·재배포를 반복해도 그 탭은 절대 낫지 않는다(오히려 더 멀어진다). 이미 스큐된 탭에
 *   손댈 수 있는 코드는 서버뿐 — 여기서 옛 클라이언트가 **이미 이해하는 응답**으로 새로고침을 시킨다.
 *
 * 어떻게:
 *   `x-action-redirect: <현재 URL>;replace` + 비-RSC 바디로 응답하면, 옛 클라이언트의 서버 액션 리듀서는
 *   외부 리다이렉트로 보고 flight 데이터가 없으므로 completeHardNavigation() → location.replace(같은 URL)
 *   = 전체 새로고침을 한다(next/dist/client/.../server-action-reducer.js 실측).
 *   ⚠ `x-nextjs-action-not-found` 헤더는 절대 함께 보내면 안 된다 — 클라이언트가 그 헤더를 먼저 보고
 *     UnrecognizedActionError 를 던져버려(=지금 증상) 새로고침 경로에 도달하지 못한다.
 *     그래서 Next 의 액션 핸들러에 닿기 전에 proxy 에서 가로채 우리가 직접 응답해야 한다.
 *
 * ⚠ 무한 새로고침 방지: 강제 새로고침에는 쿠키(60초)를 심고, 그 쿠키를 들고 또 오면 가로채지 않는다.
 *   (새로고침해도 옛 HTML 이 오는 캐시 사고 같은 상황에서 새로고침 루프로 서버를 때리지 않게 하는 안전장치)
 */

const RELOAD_COOKIE = 'bc_stale_reload'
const RELOAD_COOLDOWN_SEC = 60

const IS_PROD = process.env.NODE_ENV === 'production'
let actionIdCache: Set<string> | null | undefined // undefined=미시도, null=읽기 실패(가로채지 않음)

/**
 * 현재 빌드가 아는 서버 액션 ID 전체.
 *  • 프로덕션: 빌드 산출물이라 프로세스 수명 동안 불변 → 1회만 읽고 캐시.
 *  • 개발: HMR 로 계속 갱신되므로 캐시하지 않는다(옛 스냅샷으로 멀쩡한 액션을 오탐하지 않게).
 * 실패하면 null → fail-open(정상 액션을 절대 막지 않는다).
 */
function getKnownActionIds(): Set<string> | null {
  if (IS_PROD && actionIdCache !== undefined) return actionIdCache
  const distDir = process.env.NEXT_DIST_DIR || '.next'
  // 개발 서버는 산출물이 <dist>/dev/ 아래에 한 단계 더 들어간다(실측) — 두 위치를 모두 시도.
  const candidates = [
    path.join(process.cwd(), distDir, 'server', 'server-reference-manifest.json'),
    path.join(process.cwd(), distDir, 'dev', 'server', 'server-reference-manifest.json'),
  ]
  let ids: Set<string> | null = null
  for (const file of candidates) {
    try {
      // turbopackIgnore: 경로가 동적(NEXT_DIST_DIR·cwd)이라 번들러가 매칭 파일을 정적 추적해
      // 프로젝트 전체를 훑는 과대 패턴 경고를 낸다(statusCardPack.loadIaFontAssets 과 같은 처방).
      const manifest = JSON.parse(readFileSync(/* turbopackIgnore: true */ file, 'utf8')) as {
        node?: Record<string, unknown>
        edge?: Record<string, unknown>
      }
      const found = new Set([...Object.keys(manifest.node || {}), ...Object.keys(manifest.edge || {})])
      if (found.size > 0) {
        ids = found // 0개면 잘못 읽은 것 — 가로채지 않는다
        break
      }
    } catch {
      // 다음 후보 시도
    }
  }
  // 못 읽으면 가로채기가 조용히 꺼진다 — 그 상태를 로그로 드러낸다(프로덕션에선 빌드 산출물이라 항상 있어야 정상).
  if (!ids && actionIdCache === undefined) {
    console.warn('[stale-action] server-reference-manifest 를 읽지 못해 배포 스큐 가로채기가 비활성화됩니다.')
  }
  actionIdCache = ids
  return ids
}

/**
 * 옛 빌드의 서버 액션 호출이면 "새로고침하라" 응답을 돌려준다. 아니면 null(=평소 흐름 그대로).
 */
export function handleStaleServerAction(request: NextRequest): NextResponse | null {
  if (request.method !== 'POST') return null
  const actionId = request.headers.get('next-action')
  if (!actionId) return null

  const known = getKnownActionIds()
  if (!known || known.has(actionId)) return null // 매니페스트를 못 읽었거나 정상 액션 → 통과

  // 쿨다운 중(방금 강제 새로고침한 브라우저)이면 다시 시키지 않는다 — 루프 방지.
  if (request.cookies.get(RELOAD_COOKIE)) return null

  const url = request.nextUrl
  const who = verifySessionQuiet(request.cookies.get('session')?.value)
  console.warn(
    `[stale-action] 옛 빌드의 탭이 사라진 액션을 호출 — 강제 새로고침 지시. ` +
      `user=${who ?? '(비로그인)'} path=${url.pathname} action=${actionId}`
  )

  // 보던 주소 그대로 다시 연다(리라이트 전 원본 경로 + 쿼리).
  const target = `${url.pathname}${url.search}`
  const res = new NextResponse(null, {
    status: 200,
    headers: {
      // ⚠ RSC(text/x-component)가 아니어야 한다 — 리다이렉트 헤더와 함께라야 새로고침 경로로 간다.
      'content-type': 'text/plain; charset=utf-8',
      'x-action-redirect': `${target};replace`,
      'cache-control': 'no-store',
    },
  })
  res.cookies.set(RELOAD_COOKIE, String(Date.now()), {
    path: '/',
    maxAge: RELOAD_COOLDOWN_SEC,
    httpOnly: true,
    sameSite: 'lax',
  })
  return res
}

/** 로그용 사용자 식별 — 세션 비밀키 미설정 등으로 던져도 가로채기 자체는 계속되게 감싼다. */
function verifySessionQuiet(token: string | undefined): string | null {
  try {
    return verifySession(token)
  } catch {
    return null
  }
}
