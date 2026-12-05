import { headers } from 'next/headers'

/**
 * 서버 액션용 공개 오리진 — 리다이렉트 주소와 세션 쿠키 도메인의 기준.
 * (actions/auth.ts 의 getDynamicConfig 를 옮긴 것. 동작은 그대로다.)
 */
export async function getActionOrigin() {
  const h = await headers()
  const host = h.get('host') || 'craftopia.work'
  const isLocal = host.includes('localhost') || host.includes('127.0.0.1')
  const protocol = h.get('x-forwarded-proto') === 'https' ? 'https' : 'http'

  return {
    isLocal,
    protocol,
    baseDomain: isLocal ? 'localhost:3000' : 'craftopia.work',
    // 터널 개발 환경(craftopia.work)에서는 서브도메인 간 세션 공유를 위해 쿠키 도메인을 '.craftopia.work'로 설정하고, 순수 localhost인 경우에만 도메인을 생략합니다.
    cookieDomain: isLocal ? undefined : '.craftopia.work',
  }
}

/**
 * 연동 허브(auth.<base>) 절대 URL. localhost 는 서브도메인 분리 없이 /auth 경로 그대로다
 * (publicUrl.authHubOrigin 과 동일 규칙). query 는 '?' 없이 넘긴다.
 */
export function authHubUrlFor(o: { protocol: string; baseDomain: string; isLocal: boolean }, query = ''): string {
  const qs = query ? `?${query}` : ''
  return o.isLocal ? `${o.protocol}://${o.baseDomain}/auth${qs}` : `${o.protocol}://auth.${o.baseDomain}/${qs}`
}
