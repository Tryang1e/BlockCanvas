'use server'

import { revalidatePath } from 'next/cache'
import { tryAuth, authFailureResult } from '@/lib/server-auth'
import { claimQuestRewards, getQuestState, rerollQuest, type QuestState } from '@/lib/dailyQuest'
import type { ActionAuthFailure } from '@/lib/authResult'

/**
 * 일일 퀘스트 서버 액션 — 조회(진행도 재계산·자동 수령 포함)와 수령 재시도.
 *
 * ⚠ 인증 실패는 throw 하지 않고 결과로 돌려준다(lib/authResult). throw 하면 프로덕션 클라이언트는
 *   digest 만 받아 "세션 만료"인지 "권한 없음"인지 구분하지 못한다 — 대시보드에서 반복 관측된 문제라
 *   새 액션은 처음부터 이 규약을 따른다.
 */

export type QuestActionResult =
  | ActionAuthFailure
  | { success: true; state: QuestState; message?: string; awarded?: number; count?: number }
  | { success: false; error: string; state?: QuestState }

/** 오늘 퀘스트 스냅샷. 진행도를 다시 계산하고, 완료된 퀘스트와 확정된 상자 보상을 자동 수령한다. */
export async function getQuestStateAction(creatorName: string): Promise<QuestActionResult> {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)
  const { state } = await getQuestState(auth.creatorId)
  return { success: true, state }
}

/**
 * 보상 수령. only 를 주면 그 항목만, 없으면 받을 수 있는 것 전부('모두 받기').
 * 이중 수령은 lib/dailyQuest 의 조건부 갱신(claimed_at=null)이 막으므로 연타해도 안전하다.
 */
export async function claimQuestRewardsAction(
  creatorName: string,
  only?: { questId?: string; bonusId?: string },
): Promise<QuestActionResult> {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)

  const result = await claimQuestRewards(auth.creatorId, only)
  const { state } = await getQuestState(auth.creatorId)
  revalidatePath(`/sites/${creatorName}/dashboard`)

  if (!result.success) return { success: false, error: result.message, state }
  return { success: true, state, message: result.message, awarded: result.awarded, count: result.count }
}

/**
 * 퀘스트 1칸 다시 뽑기(유료). 실제 규칙·결제·한도는 전부 lib/dailyQuest.rerollQuest 가 판정한다 —
 * ⚠ 여기서 slot 만 받아 넘기고 <b>대상은 언제나 로그인한 본인</b>이다(auth.creatorId). 클라이언트 값은 안 믿는다.
 */
export async function rerollQuestAction(creatorName: string, slot: number): Promise<QuestActionResult> {
  const auth = await tryAuth(creatorName)
  if (!auth.ok) return authFailureResult(auth)

  const result = await rerollQuest(auth.creatorId, Math.max(0, Math.min(2, Math.floor(slot))))
  const { state } = await getQuestState(auth.creatorId)
  revalidatePath(`/sites/${creatorName}/dashboard`)

  if (!result.success) return { success: false, error: result.message, state }
  return { success: true, state, message: result.message }
}
