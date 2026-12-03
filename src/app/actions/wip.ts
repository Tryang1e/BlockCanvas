'use server'

import { prisma } from '@/lib/prisma'
import { revalidatePath } from 'next/cache'
import { requireAuth } from '@/lib/server-auth'

/**
 * 새로운 WIP 작업 로그 생성
 */
export async function createWipLogAction(
  creatorName: string,
  title: string,
  description?: string,
  mediaUrl?: string,
  projectId?: string,
  customDate?: string
) {
  const authCreatorId = await requireAuth(creatorName)

  if (!title || title.trim() === '') {
    throw new Error('제목은 필수 입력 항목입니다.')
  }

  const newLog = await prisma.wipLog.create({
    data: {
      creator_id: authCreatorId,
      title: title.trim(),
      description: description ? description.trim() : null,
      media_url: mediaUrl || null,
      project_id: projectId || null,
      created_at: customDate ? new Date(customDate) : undefined,
    },
    include: {
      project: true
    }
  })

  revalidatePath(`/sites/${creatorName}`)
  return newLog
}

/**
 * 기존 WIP 작업 로그 삭제
 */
export async function deleteWipLogAction(creatorName: string, logId: string) {
  const authCreatorId = await requireAuth(creatorName)

  // 소유권 검증
  const log = await prisma.wipLog.findUnique({
    where: { id: logId }
  })

  if (!log) {
    throw new Error('로그를 찾을 수 없습니다.')
  }

  if (log.creator_id !== authCreatorId) {
    throw new Error('권한이 없습니다.')
  }

  await prisma.wipLog.delete({
    where: { id: logId }
  })

  revalidatePath(`/sites/${creatorName}`)
  return { success: true }
}

/**
 * 타임라인에서 끌어 정한 순서를 저장. orderedIds 는 화면에 보이는 순서 그대로.
 * 남의 로그 id 가 섞여 들어와도 소유자 것만 갱신한다(권한 우회 방지).
 */
export async function reorderWipLogsAction(creatorName: string, orderedIds: string[]) {
  const authCreatorId = await requireAuth(creatorName)

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return { success: true, updated: 0 }
  }

  const owned = await prisma.wipLog.findMany({
    where: { id: { in: orderedIds }, creator_id: authCreatorId },
    select: { id: true },
  })
  const ownedIds = new Set(owned.map(l => l.id))

  const updates = orderedIds
    .filter(id => ownedIds.has(id))
    .map((id, index) =>
      prisma.wipLog.update({ where: { id }, data: { sort_order: index } })
    )

  if (updates.length > 0) await prisma.$transaction(updates)

  revalidatePath(`/sites/${creatorName}`)
  return { success: true, updated: updates.length }
}

/**
 * 기존 WIP 작업 로그 수정 (날짜, 서체 테마 포함)
 */
export async function updateWipLogAction(
  creatorName: string,
  logId: string,
  title: string,
  description?: string,
  mediaUrl?: string,
  projectId?: string,
  customDate?: string
) {
  const authCreatorId = await requireAuth(creatorName)

  // 소유권 검증
  const log = await prisma.wipLog.findUnique({
    where: { id: logId }
  })

  if (!log) {
    throw new Error('로그를 찾을 수 없습니다.')
  }

  if (log.creator_id !== authCreatorId) {
    throw new Error('권한이 없습니다.')
  }

  if (!title || title.trim() === '') {
    throw new Error('제목은 필수 입력 항목입니다.')
  }

  const updatedLog = await prisma.wipLog.update({
    where: { id: logId },
    data: {
      title: title.trim(),
      description: description ? description.trim() : null,
      media_url: mediaUrl || null,
      project_id: projectId || null,
      created_at: customDate ? new Date(customDate) : undefined,
    },
    include: {
      project: true
    }
  })

  revalidatePath(`/sites/${creatorName}`)
  return updatedLog
}
