'use client'

import { useEffect, useRef } from 'react'
import { recordPortfolioHomeView } from '@/app/actions/project'

/**
 * 포트폴리오 첫 화면 방문 1건을 기록하는 보이지 않는 조각.
 *
 * 왜 클라이언트인가: (1) 유입 경로는 document.referrer 로만 알 수 있고(서버 액션의 Referer 헤더는
 * 우리 페이지 자신이다), (2) RSC 본문에서 직접 쓰면 프리페치·봇 크롤·렌더 재시도까지 방문으로 세어진다.
 *
 * StrictMode 이중 마운트 방어는 ref 로 한다 — 서버의 24시간 쿠키가 최종 방어선이지만,
 * 같은 틱에 두 번 날리면 둘 다 쿠키가 없는 상태로 통과한다.
 */
export default function PortfolioViewBeacon({ creatorName }: { creatorName: string }) {
  const fired = useRef(false)

  useEffect(() => {
    if (fired.current || !creatorName) return
    fired.current = true
    recordPortfolioHomeView(creatorName, typeof document !== 'undefined' ? document.referrer : '')
  }, [creatorName])

  return null
}
