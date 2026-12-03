'use server'

import { prisma } from '@/lib/prisma'
import { cookies } from 'next/headers'
import { verifySession } from '@/lib/session'
import { recordPortfolioView } from '@/lib/portfolioAnalytics'

/**
 * 조회 기록 — 카운터(Project.view_count)와 원장(PortfolioView) 두 곳에 남긴다.
 *
 *  - 카운터: 누적 조회수. 탐방 정렬·갤러리 등 기존 화면이 그대로 쓴다(무회귀).
 *  - 원장  : 일자별 추이·유입경로·시간대. 카운터로는 절대 복원할 수 없는 것들(lib/portfolioAnalytics).
 *
 * ⚠ referrer 는 <b>반드시 클라이언트가 document.referrer 로 넘겨줘야</b> 한다. 서버 액션 안에서
 *   headers().get('referer') 를 읽으면 '이 액션을 호출한 우리 페이지'가 나와서 전부 내부 유입이 된다.
 */

/** 본인이 자기 페이지를 여는 건 세지 않는다 — 편집하며 새로고침한 횟수가 통계를 덮으면 그래프가 거짓말이 된다. */
async function isSelfView(creatorName: string | null | undefined): Promise<boolean> {
  if (!creatorName) return false
  const session = verifySession((await cookies()).get('session')?.value)
  return !!session && session === creatorName.toLowerCase()
}

export async function incrementProjectViewCount(projectId: string, referrer?: string) {
  try {
    // 같은 브라우저의 중복 조회는 카운트하지 않는다 (단일 쿠키에 최근 조회 목록 보관, 24시간).
    const cookieStore = await cookies()
    const raw = cookieStore.get('viewed_projects')?.value || ''
    const viewed = raw ? raw.split(',') : []
    if (viewed.includes(projectId)) {
      return
    }

    // 작성자 판정용으로 먼저 읽는다. 원장에 creator_name 을 비정규화해 두는 값이기도 하다.
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { creator: { select: { creator_name: true } } },
    })
    // 존재하지 않는 projectId(에디터의 미저장 초안 등)는 조용히 넘어간다.
    if (!project) return
    const creatorName = project.creator.creator_name
    if (await isSelfView(creatorName)) return

    // update 가 아니라 updateMany — 방금 읽은 사이에 글이 지워졌어도 P2025 로 터지지 않고 0건으로 넘어간다.
    await prisma.project.updateMany({
      where: { id: projectId },
      data: {
        view_count: { increment: 1 }
      }
    })

    await recordPortfolioView({ creatorName, kind: 'project', projectId, referrer })

    const updated = [projectId, ...viewed].slice(0, 50)
    cookieStore.set('viewed_projects', updated.join(','), {
      maxAge: 60 * 60 * 24,
      httpOnly: true,
      sameSite: 'lax',
      path: '/'
    })
  } catch (err) {
    console.error('Failed to increment view count:', err)
  }
}

/**
 * 포트폴리오 첫 화면 방문 기록. 작품 조회수(Project.view_count)와 섞이지 않게 원장에만 남긴다
 * (kind='home') — 그래야 "작품은 안 눌렸지만 사람은 왔다"가 구분된다.
 */
export async function recordPortfolioHomeView(creatorName: string, referrer?: string) {
  try {
    const handle = (creatorName || '').toLowerCase()
    if (!handle) return

    const cookieStore = await cookies()
    const raw = cookieStore.get('viewed_sites')?.value || ''
    const viewed = raw ? raw.split(',') : []
    if (viewed.includes(handle)) return
    if (await isSelfView(handle)) return

    // 실재하는 크리에이터인지 확인 — 액션은 아무나 호출할 수 있어서, 없는 핸들로 원장을 불릴 수 있다.
    const exists = await prisma.profile.findUnique({ where: { creator_name: handle }, select: { id: true } })
    if (!exists) return

    await recordPortfolioView({ creatorName: handle, kind: 'home', referrer })

    const updated = [handle, ...viewed].slice(0, 50)
    cookieStore.set('viewed_sites', updated.join(','), {
      maxAge: 60 * 60 * 24,
      httpOnly: true,
      sameSite: 'lax',
      path: '/'
    })
  } catch (err) {
    console.error('Failed to record portfolio visit:', err)
  }
}
