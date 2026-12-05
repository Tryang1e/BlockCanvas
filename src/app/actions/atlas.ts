'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/server-auth'
import { isAtlasGridColumns, type AtlasGridColumns } from '@/lib/atlasSettings'

export async function updateAtlasColumnsAction(
  creatorName: string,
  columns: unknown,
): Promise<{ success: true; columns: AtlasGridColumns } | { success: false; error: string }> {
  if (typeof creatorName !== 'string' || !creatorName.trim()) {
    return { success: false, error: '포트폴리오를 찾을 수 없습니다.' }
  }

  const handle = creatorName.trim().toLowerCase()
  let creatorId: string
  try {
    creatorId = await requireAuth(handle)
  } catch {
    return { success: false, error: '편집 권한을 확인할 수 없습니다. 소유자 계정으로 다시 로그인해 주세요.' }
  }

  if (!isAtlasGridColumns(columns)) {
    return { success: false, error: '작품 열 수는 2열, 3열, 4열 중에서 선택해 주세요.' }
  }

  try {
    // A dedicated field avoids overwriting another template's design settings.
    await prisma.portfolio.update({
      where: { creator_id: creatorId },
      data: { atlas_grid_columns: columns },
      select: { creator_id: true },
    })
  } catch {
    return { success: false, error: '열 수를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.' }
  }

  revalidatePath(`/sites/${encodeURIComponent(handle)}`)
  return { success: true, columns }
}
