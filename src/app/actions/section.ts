'use server'

// ⚠ 인증 실패는 throw 하지 않고 authFailureResult() 로 돌려준다 —
//   throw 하면 프로덕션 클라이언트는 digest 만 받아 "세션 만료"와 "권한 없음"을 구분할 수 없고,
//   편집 화면은 원인 불명의 "저장 실패" 문구밖에 띄우지 못한다(2026-08-20 로그의 Unauthorized Access 폭주).
//   호출부는 handleSessionExpired(res)(components/ui/session-expired)로 재로그인을 유도한다.

import { prisma } from '@/lib/prisma'
import { revalidatePath } from 'next/cache'
import { tryAuth, authFailureResult } from '@/lib/server-auth'

export async function createSectionAction(creatorId: string, name: string, sectionType: string = 'image_grid', content: string = '', creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId
  if (authCreatorId !== creatorId) return authFailureResult({ reason: 'forbidden' })

  const maxOrderSection = await prisma.portfolioSection.findFirst({
    where: { creator_id: creatorId },
    orderBy: { sort_order: 'desc' },
    select: { sort_order: true }
  })

  const newOrder = maxOrderSection ? maxOrderSection.sort_order + 1 : 0

  const newSection = await prisma.portfolioSection.create({
    data: {
      creator_id: creatorId,
      name,
      section_type: sectionType,
      content,
      sort_order: newOrder
    }
  })

  revalidatePath(`/sites/${creatorName}`)
  return { success: true, section: newSection }
}

export async function updateSectionOrderAction(sectionIds: string[], creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId

  const promises = sectionIds.map((id, index) => 
    prisma.portfolioSection.updateMany({
      where: { id, creator_id: authCreatorId },
      data: { sort_order: index }
    })
  )

  await Promise.all(promises)

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

export async function updateSectionTitleVisibilityAction(sectionId: string, showTitle: boolean, creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId
  try {
    await prisma.portfolioSection.updateMany({
      where: { id: sectionId, creator_id: authCreatorId },
      data: { show_title: showTitle }
    })
  } catch (error) {
    console.error('Update Section Title Visibility Error:', error)
    return { success: false }
  }

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

export async function updateSectionVisibilityAction(sectionId: string, is_visible: boolean, creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId
  try {
    await prisma.portfolioSection.updateMany({
      where: { id: sectionId, creator_id: authCreatorId },
      data: { is_visible }
    })
  } catch (error) {
    console.error('Update Section Visibility Error:', error)
    return { success: false }
  }

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

export async function deleteSectionAction(sectionId: string, creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId
  // deleteMany to enforce creator_id ownership
  await prisma.portfolioSection.deleteMany({
    where: { id: sectionId, creator_id: authCreatorId }
  })

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

export async function updateSectionNameAction(sectionId: string, name: string, creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId
  await prisma.portfolioSection.updateMany({
    where: { id: sectionId, creator_id: authCreatorId },
    data: { name }
  })

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

export async function updateSectionContentAction(
  sectionId: string,
  content: string,
  creatorName: string,
  contentWidth?: number | null
) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId

  const data: { content: string; content_width?: number | null } = { content }
  // 폭 값이 명시적으로 전달된 경우에만 갱신(undefined는 미변경). 안전 범위로 클램프.
  if (contentWidth !== undefined) {
    data.content_width =
      contentWidth === null ? null : Math.max(480, Math.min(1880, Math.round(contentWidth)))
  }

  await prisma.portfolioSection.updateMany({
    where: { id: sectionId, creator_id: authCreatorId },
    data
  })

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

export async function updateSectionAnimationAction(sectionId: string, animation_type: string, creatorName: string) {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const authCreatorId = auth.creatorId
  await prisma.portfolioSection.updateMany({
    where: { id: sectionId, creator_id: authCreatorId },
    data: { animation_type }
  })

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}
