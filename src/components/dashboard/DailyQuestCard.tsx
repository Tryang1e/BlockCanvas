'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { Flame, Gift, Snowflake, Coins, Check, Clock, Wrench, Dices } from 'lucide-react'
import { claimQuestRewardsAction, getQuestStateAction, rerollQuestAction } from '@/app/actions/quests'
import { handleSessionExpired, SessionExpiredDialog } from '@/components/ui/session-expired'
import type { QuestState } from '@/lib/dailyQuest'

/**
 * 건축 대시보드 상단 '오늘의 일일 퀘스트' 카드.
 *
 * 서버가 그린 스냅샷(initialState)으로 시작해, 수령/새로고침/자동갱신 때 서버 액션으로 갱신한다.
 * 진행도 계산·연속·상자 규칙은 전부 서버(lib/dailyQuest)에 있고 여기선 그리기만 한다 —
 * 규칙을 클라이언트에 복제하면 인게임 GUI·디스코드 봇과 표시가 어긋난다.
 *
 * 자동 갱신(2026-09-11): 인게임에서 블록을 놓는 동안 대시보드를 열어두면 손으로 새로고침을 눌러야 진행도가
 * 움직였다. 이제 <b>탭이 보이는 동안에만</b> 주기적으로, 그리고 다른 탭에 갔다 돌아오면 즉시 다시 읽는다.
 *  ⚠ 숨은 탭에서도 폴링하면 세션이 만료되는 순간 보지도 않는 화면에서 '세션 만료' 다이얼로그가 튀어오른다
 *    (그리고 아무도 안 보는 화면 때문에 DB 를 계속 두드린다) → visibilitychange 로 반드시 멈춘다.
 *  ⚠ 세션이 끊기면 폴링 자체를 접는다 — 안 그러면 만료된 세션으로 60초마다 같은 다이얼로그를 다시 띄운다.
 */

/** 자동 갱신 주기(ms). 인게임 실시간 보고가 수십 초 단위라 그보다 촘촘할 이유가 없다. */
const POLL_MS = 60000

const WEEKDAY = ['월', '화', '수', '목', '금', '토', '일']

export default function DailyQuestCard({
  creatorName,
  initialState,
}: {
  creatorName: string
  initialState: QuestState
}) {
  const [state, setState] = useState<QuestState>(initialState)
  const [pending, startTransition] = useTransition()
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null)

  // 자정 카운트다운 — 서버/클라 시각차로 인한 하이드레이션 불일치를 피하려고 마운트 뒤에만 그린다.
  const [remain, setRemain] = useState<string | null>(null)
  useEffect(() => {
    const tick = () => {
      const ms = new Date(state.resetAtIso).getTime() - Date.now()
      if (ms <= 0) {
        setRemain('곧 갱신')
        return
      }
      const h = Math.floor(ms / 3600000)
      const m = Math.floor((ms % 3600000) / 60000)
      setRemain(`${h}시간 ${m}분 뒤 갱신`)
    }
    tick()
    const id = setInterval(tick, 30000)
    return () => clearInterval(id)
  }, [state.resetAtIso])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(id)
  }, [toast])

  const doneToday = useMemo(() => state.quests.filter((q) => q.completed).length, [state.quests])
  const claimableBonuses = state.bonuses.filter((b) => b.claimable)

  // 세션이 끊긴 뒤에는 자동 갱신을 접는다(만료 다이얼로그 반복 방지). 수동 버튼은 그대로 쓸 수 있다.
  const autoStopped = useRef(false)
  // ⚠ 수령/리롤이 진행 중일 때 자동 갱신이 끼어들면, 늦게 도착한 '수령 전' 스냅샷이 수령 결과를 덮어써
  //   방금 받은 보상이 안 받은 것처럼 되돌아 보인다. 진행 중이면 이번 틱은 거른다(다음 틱에 어차피 읽는다).
  const busy = useRef(false)
  useEffect(() => {
    busy.current = pending
  }, [pending])

  const refresh = useCallback(
    (auto = false) => {
      startTransition(async () => {
        const res = await getQuestStateAction(creatorName)
        if (handleSessionExpired(res)) {
          if (auto) autoStopped.current = true
          return
        }
        if ('state' in res && res.state) setState(res.state)
      })
    },
    [creatorName],
  )

  // 탭이 보이는 동안에만 주기 갱신 + 돌아온 순간 즉시 한 번. 숨으면 타이머를 아예 없앤다.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null
    const stop = () => {
      if (timer) clearInterval(timer)
      timer = null
    }
    const start = () => {
      stop()
      if (autoStopped.current) return
      timer = setInterval(() => {
        // 탭이 숨은 사이 브라우저가 타이머를 붙잡고 있었을 수 있다 → 매 틱마다 다시 확인한다.
        if (document.visibilityState !== 'visible' || autoStopped.current || busy.current) return
        refresh(true)
      }, POLL_MS)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        if (!autoStopped.current && !busy.current) refresh(true) // 돌아오자마자 최신값 — 폴링 주기를 기다리지 않는다
        start()

      } else {
        stop()
      }
    }
    if (document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  const claim = (only?: { questId?: string; bonusId?: string }) => {
    startTransition(async () => {
      const res = await claimQuestRewardsAction(creatorName, only)
      if (handleSessionExpired(res)) return
      if ('state' in res && res.state) setState(res.state)
      if (res.success) setToast({ ok: true, text: res.message ?? '보상을 받았습니다.' })
      else if ('error' in res) setToast({ ok: false, text: res.error })
    })
  }

  // 1칸 다시 뽑기(유료). ⚠ 되돌릴 수 없고 코인이 나가므로 한 번 확인받는다 — 진행도도 0 으로 돌아간다.
  const reroll = (slot: number, title: string) => {
    if (!window.confirm(`"${title}" 을(를) ${state.rerollCoin.toLocaleString()} 코인 내고 다른 퀘스트로 바꿉니다.
지금까지의 진행도는 사라집니다. 계속할까요?`)) return
    startTransition(async () => {
      const res = await rerollQuestAction(creatorName, slot)
      if (handleSessionExpired(res)) return
      if ('state' in res && res.state) setState(res.state)
      if (res.success) setToast({ ok: true, text: res.message ?? '퀘스트를 다시 뽑았습니다.' })
      else if ('error' in res) setToast({ ok: false, text: res.error })
    })
  }

  // 미연동/비활성 — 카드를 아예 숨기지 않고 왜 못 하는지 한 줄로 알려준다.
  if (!state.enabled) {
    if (state.reason === 'disabled') return null // 운영자가 일퀘를 껐다 → 아무것도 안 보이는 게 맞다
    return (
      <div className="bg-white p-5 rounded-2xl border border-neutral-200">
        <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-2 select-none">[ QUEST // DAILY ]</p>
        <p className="text-sm font-bold text-neutral-800 mb-1">일일 퀘스트를 이용하려면 마인크래프트 계정 연동이 필요해요</p>
        <p className="text-xs text-neutral-500">보상 코인이 인게임 계좌로 지급되기 때문입니다.</p>
      </div>
    )
  }

  return (
    <div className="bg-white rounded-2xl border border-neutral-200 shadow-[0_2px_10px_rgba(0,0,0,0.02)] overflow-hidden">
      <SessionExpiredDialog />

      {/* 헤더 — 연속 배지 + 오늘의 블록 + 갱신까지 남은 시간 */}
      <div className="px-5 pt-5 pb-4 border-b border-neutral-100">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-1.5 select-none">[ QUEST // DAILY ]</p>
            <h2 className="text-lg font-black text-neutral-900 tracking-tight">
              오늘의 퀘스트<span className="text-[#FF424D]">.</span>
              <span className="ml-2 bc-stat-num text-sm text-neutral-500">{doneToday}/{state.quests.length}</span>
            </h2>
            <p className="text-[11px] text-neutral-400 font-semibold mt-1 flex items-center gap-1">
              <Clock size={11} /> {remain ?? ' '}
            </p>
            <p className="text-[11px] text-neutral-500 mt-2 break-keep">
              완료 보상과 일일·주간 보너스는 자동으로 수령됩니다. 서버 연결 상태에 따라 코인 반영이 늦어질 수 있어요.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {state.freezeRemaining > 0 && (
              <span
                title={`연속이 끊길 뻔하면 자동으로 하루를 메워줍니다 (이번 주 ${state.freezeRemaining}회 남음)`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 border border-sky-200 text-sky-700 text-[11px] font-bold"
              >
                <Snowflake size={12} /> {state.freezeRemaining}
              </span>
            )}
            <span
              title={`최고 기록 ${state.streakBest}일`}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-black border ${
                state.streak > 0 ? 'bg-orange-50 border-orange-200 text-orange-600' : 'bg-neutral-50 border-neutral-200 text-neutral-400'
              }`}
            >
              <Flame size={13} /> <span className="bc-stat-num">{state.streak}</span>일
            </span>
          </div>
        </div>
      </div>

      {/* 퀘스트 3종 */}
      <ul className="divide-y divide-neutral-100">
        {state.quests.map((q) => {
          const pct = q.target > 0 ? Math.min(100, Math.round((q.progress / q.target) * 100)) : 0
          return (
            <li key={q.id} className="px-5 py-3.5 flex items-center gap-3">
              <span className="text-lg leading-none shrink-0 select-none" aria-hidden>{q.icon}</span>
              <div className="min-w-0 flex-1">
                {/* 좁은 화면에선 자르지 않고 줄바꿈한다 — 제목이 곧 '오늘 뭘 해야 하는가'라, 잘리면 카드가 무의미해진다.
                    break-keep 은 한국어를 단어 중간에서 끊지 않게 한다. */}
                <p className={`text-sm font-bold break-keep ${q.completed ? 'text-neutral-400 line-through' : 'text-neutral-800'}`}>{q.title}</p>
                {/* 진행 숫자는 제목이 아니라 '막대' 옆에 둔다 — 제목과 같은 줄에 두면 제목이 줄바꿈될 때
                    "블록 200개 / 200/200개 / 놓기" 처럼 문장 사이에 숫자가 끼어든다. */}
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1.5 flex-1 rounded-full bg-neutral-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-[width] duration-500 ${q.completed ? 'bg-emerald-500' : 'bg-neutral-900'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="bc-stat-num text-[11px] text-neutral-500 shrink-0">
                    {q.progress.toLocaleString()}/{q.target.toLocaleString()}{q.unit}
                  </span>
                </div>
                <p className="text-[11px] text-neutral-400 mt-1 break-keep">{q.hint}</p>
              </div>

              <div className="shrink-0 w-[74px] sm:w-[86px] text-right">
                {q.claimed ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600"><Check size={12} /> 수령완료</span>
                ) : q.claimable ? (
                  <button
                    onClick={() => claim({ questId: q.id })}
                    disabled={pending}
                    title={`${q.coin.toLocaleString()} 코인 수령 재시도`}
                    className="min-h-11 min-w-11 px-3 py-1.5 rounded-lg bg-black text-white text-xs font-bold hover:bg-neutral-800 focus-visible:bg-neutral-800 disabled:opacity-50 transition-colors motion-reduce:transition-none"
                  >
                    재시도
                  </button>
                ) : (
                  <span className="bc-stat-num text-[11px] text-neutral-400">+{q.coin.toLocaleString()}</span>
                )}
                {/* 다시 뽑기 — 아직 못 깬 칸에만. 완료·수령한 칸은 서버가 거절하므로 버튼 자체를 안 그린다. */}
                {!q.completed && !q.claimed && state.rerollCoin > 0 && state.rerollLeft > 0 && (
                  <button
                    onClick={() => reroll(q.slot, q.title)}
                    disabled={pending}
                    title={`${state.rerollCoin.toLocaleString()} 코인으로 다른 퀘스트 뽑기 (오늘 ${state.rerollLeft}회 남음)`}
                    className="mt-1.5 min-h-11 w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md border border-neutral-300 text-xs font-bold text-neutral-700 hover:bg-neutral-100 focus-visible:bg-neutral-100 disabled:opacity-50 transition-colors motion-reduce:transition-none"
                  >
                    <Dices size={11} /> {state.rerollCoin.toLocaleString()}
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      {/* 주간 진행 — 월~일 7칸 */}
      <div className="px-5 py-4 border-t border-neutral-100 bg-neutral-50/60">
        <div className="flex items-center justify-between mb-2">
          <p className="text-[11px] font-bold text-neutral-600">
            주간 보너스 <span className="bc-stat-num text-neutral-900">{state.weeklyDoneDays.length}</span>
            <span className="text-neutral-400"> / {state.weeklyTargetDays}일</span>
            {state.weeklyTargetDays < state.weeklyBaseTargetDays && (
              <span className="ml-1.5 text-[10px] font-semibold text-sky-600">점검 반영 (원래 {state.weeklyBaseTargetDays}일)</span>
            )}
          </p>
          <span className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-300 select-none">[ WEEK // {state.weekKey} ]</span>
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {state.weekDays.map((d, i) => {
            const done = state.weeklyDoneDays.includes(d)
            const isToday = d === state.dayKey
            // 점검/장애로 서버가 닫혀 있던 날 — 연속에도, 주간 목표에도 안 세는 날이다.
            const excused = !done && state.excusedDays.includes(d)
            return (
              <div
                key={d}
                title={excused ? `${d} · 서버 점검/장애일 (연속·주간 목표에서 제외)` : d}
                className={`h-8 rounded-lg border flex items-center justify-center text-[11px] font-bold transition-colors ${
                  done
                    ? 'bg-emerald-500 border-emerald-500 text-white'
                    : excused
                      ? 'bg-sky-50 border-sky-200 text-sky-500'
                      : isToday
                        ? 'bg-white border-neutral-900 text-neutral-900'
                        : 'bg-white border-neutral-200 text-neutral-300'
                }`}
              >
                {done ? <Check size={13} /> : excused ? <Wrench size={12} /> : WEEKDAY[i]}
              </div>
            )
          })}
        </div>
        {state.excusedDays.length > 0 && (
          <p className="mt-2 text-[11px] font-semibold text-sky-600 flex items-center gap-1">
            <Wrench size={11} className="shrink-0" />
            서버 점검·장애가 있던 날은 연속이 끊기지 않고, 주간 목표에서도 빠집니다.
          </p>
        )}
      </div>

      {/* 자동 수령 후 남은 상자와 보상의 수령 재시도 */}
      {(claimableBonuses.length > 0 || state.claimableCoin > 0) && (
        <div className="px-5 py-4 border-t border-neutral-100">
          <p className="mb-3 text-[11px] text-neutral-500 break-keep">
            아직 수령하지 못한 보상이 남아 있어요. 수령을 다시 시도할 수 있으며, 코인 적립 한도는 그대로 적용됩니다.
          </p>
          {claimableBonuses.map((b) => (
            <div key={b.id} className="flex items-start gap-2 mb-2 last:mb-0">
              <Gift size={14} className="text-[#FF424D] shrink-0 mt-0.5" />
              <p className="text-xs font-bold text-neutral-700 flex-1 min-w-0 break-keep">
                {b.label}
                {b.kind === 'daily' && b.streak > 1 && <span className="ml-1 text-[11px] font-semibold text-orange-500">연속 {b.streak}일 보너스 포함</span>}
              </p>
              <span className="bc-stat-num text-xs text-neutral-900">+{b.coin.toLocaleString()}</span>
            </div>
          ))}

          <button
            onClick={() => claim()}
            disabled={pending || state.claimableCoin <= 0}
            className="mt-3 min-h-11 w-full py-2.5 rounded-xl bg-[#FF424D] text-white text-sm font-black hover:bg-[#e13a44] disabled:bg-neutral-200 disabled:text-neutral-400 transition-colors inline-flex items-center justify-center gap-1.5"
          >
            <Coins size={15} />
            {state.claimableCoin > 0 ? `${state.claimableCoin.toLocaleString()} 코인 수령 재시도` : '남은 보상 없음'}
          </button>
        </div>
      )}

      {state.boostPercent > 0 && (
        <p className="px-5 pb-4 -mt-1 text-[11px] font-semibold text-violet-600">구독 부스트 +{state.boostPercent}% 가 적용된 금액입니다.</p>
      )}

      {toast && (
        <div className={`px-5 py-2.5 text-xs font-bold ${toast.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
          {toast.text}
        </div>
      )}

      {/* 자동 갱신이 있어도 수동 버튼은 남긴다 — '지금 당장' 확인하고 싶을 때가 있고, 자동이 멈춘 상태(세션 만료)의 탈출구다. */}
      <button
        onClick={() => refresh()}
        disabled={pending}
        className="min-h-11 w-full px-3 py-2 text-xs font-bold text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:bg-neutral-50 border-t border-neutral-100 transition-colors motion-reduce:transition-none disabled:opacity-50"
      >
        {pending ? '갱신 중…' : '진행도 새로고침 (평소엔 자동으로 갱신됩니다)'}
      </button>

    </div>
  )
}
