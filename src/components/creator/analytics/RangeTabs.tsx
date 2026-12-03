'use client'

import { useRouter, usePathname } from 'next/navigation'
import { useTransition } from 'react'
import { RANGE_OPTIONS, type RangeDays } from '@/lib/portfolioAnalytics'

const LABEL: Record<number, string> = { 7: '지난 7일', 28: '지난 28일', 90: '지난 90일' }

/**
 * 기간 선택. 상태를 URL(?range=)에 두는 이유 — 서버에서 집계하는 화면이라 쿼리 한 번이 곧 화면이고,
 * 새로고침·뒤로가기·링크 공유가 공짜로 된다. useSearchParams 대신 현재값을 props 로 받는다
 * (그 훅을 쓰면 Suspense 경계가 없을 때 빌드가 막힌다).
 */
export default function RangeTabs({ current }: { current: RangeDays }) {
  const router = useRouter()
  const pathname = usePathname()
  const [pending, startTransition] = useTransition()

  return (
    <div
      className={`inline-flex items-center gap-0.5 p-1 rounded-xl bg-neutral-100 border border-neutral-200 transition-opacity ${pending ? 'opacity-60' : ''}`}
      role="tablist"
      aria-label="집계 기간"
    >
      {RANGE_OPTIONS.map((r) => {
        const active = r === current
        return (
          <button
            key={r}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => startTransition(() => router.push(`${pathname}?range=${r}`, { scroll: false }))}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
              active ? 'bg-white text-neutral-900 shadow-[0_1px_4px_rgba(0,0,0,0.06)]' : 'text-neutral-500 hover:text-neutral-900'
            }`}
          >
            {LABEL[r]}
          </button>
        )
      })}
    </div>
  )
}
