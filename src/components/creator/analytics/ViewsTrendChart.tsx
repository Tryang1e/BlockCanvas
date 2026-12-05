'use client'

import React from 'react'
import {
  AreaChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import type { TrendPoint } from '@/lib/portfolioAnalytics'

const DOW = ['일', '월', '화', '수', '목', '금', '토']

/** "2026-09-15" → Date(로컬). new Date(문자열) 파싱은 UTC 로 읽혀 하루 밀리므로 직접 조립한다. */
function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map((s) => parseInt(s, 10))
  return new Date(y, (m || 1) - 1, d || 1)
}

function shortLabel(day: string): string {
  const d = parseDay(day)
  return `${d.getMonth() + 1}.${d.getDate()}`
}

function fullLabel(day: string): string {
  const d = parseDay(day)
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. (${DOW[d.getDay()]})`
}

function ChartTooltip({ active, payload, split }: { active?: boolean; payload?: readonly { payload: TrendPoint }[]; split?: boolean }) {
  if (!active || !payload?.length) return null
  const p: TrendPoint = payload[0].payload
  const diff = p.views - p.prev
  return (
    <div className="rounded-xl bg-white border border-neutral-200 shadow-[0_6px_24px_rgba(0,0,0,0.10)] px-3.5 py-3 text-xs">
      <p className="font-bold text-neutral-900 mb-2">{fullLabel(p.day)}</p>
      <p className="flex items-center justify-between gap-6">
        <span className="text-neutral-500 font-semibold">조회수</span>
        <span className="bc-stat-num text-neutral-900">{p.views.toLocaleString()}회</span>
      </p>
      {split && (
        <>
          <p className="flex items-center justify-between gap-6 mt-1">
            <span className="text-neutral-400 font-semibold">└ 작품</span>
            <span className="bc-stat-num text-neutral-600">{p.project.toLocaleString()}</span>
          </p>
          <p className="flex items-center justify-between gap-6">
            <span className="text-neutral-400 font-semibold">└ 홈</span>
            <span className="bc-stat-num text-neutral-600">{p.home.toLocaleString()}</span>
          </p>
        </>
      )}
      <p className="flex items-center justify-between gap-6 mt-2 pt-2 border-t border-neutral-100">
        <span className="text-neutral-400 font-semibold">이전 기간 같은 날</span>
        <span className="bc-stat-num text-neutral-500">{p.prev.toLocaleString()}회</span>
      </p>
      {p.prev > 0 && (
        <p className={`text-[11px] font-bold mt-1 ${diff >= 0 ? 'text-emerald-600' : 'text-[#FF424D]'}`}>
          {diff >= 0 ? '▲' : '▼'} {Math.abs(diff).toLocaleString()}회
        </p>
      )}
    </div>
  )
}

/**
 * 일자별 조회수 추이 — <b>기록된 값만</b> 그린다(예전 가짜 그래프의 교훈).
 * 회색 점선은 직전 동일 기간의 같은 순번 날짜라, 선 두 개의 간격이 곧 "지난번보다 나아졌는가"다.
 */
export default function ViewsTrendChart({
  trend,
  simple = false,
  height = 256,
}: {
  trend: TrendPoint[]
  /** 대시보드 요약용 — 토글을 숨기고 '전체 + 이전 기간' 한 가지만 그린다. */
  simple?: boolean
  height?: number
}) {
  const [split, setSplit] = React.useState(false)
  const [compare, setCompare] = React.useState(true)

  // x축 눈금은 6개 안팎으로만 — 90일이면 라벨이 겹쳐 뭉개진다.
  const showSplit = split && !simple
  const tickStep = Math.max(1, Math.ceil(trend.length / 6))
  const ticks = trend.filter((_, i) => i % tickStep === 0).map((p) => p.day)
  const hasAny = trend.some((p) => p.views > 0 || p.prev > 0)

  return (
    <div>
      {!simple && (
        <div className="flex items-center justify-end gap-1.5 mb-2">
          <Toggle on={split} onClick={() => setSplit((v) => !v)}>작품·홈 나눠보기</Toggle>
          <Toggle on={compare} onClick={() => setCompare((v) => !v)}>이전 기간 비교</Toggle>
        </div>
      )}

      <div className="w-full relative" style={{ height }}>
        {!hasAny && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
            <p className="text-xs font-bold text-neutral-400 bg-white/80 px-3 py-1.5 rounded-lg">
              이 기간에 기록된 조회가 없습니다
            </p>
          </div>
        )}
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            {/* 하우스 팔레트: 잉크(#1E2022) 본선 + 시그니처 레드(#FF424D) 액센트 + CAD 그리드 톤(#E2E2D9) */}
            <defs>
              <linearGradient id="bcViewsFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#1E2022" stopOpacity={0.14} />
                <stop offset="95%" stopColor="#1E2022" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="bcProjectFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#FF424D" stopOpacity={0.18} />
                <stop offset="95%" stopColor="#FF424D" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E2D9" />
            <XAxis
              dataKey="day"
              ticks={ticks}
              tickFormatter={shortLabel}
              axisLine={false}
              tickLine={false}
              tick={{ fill: '#999', fontSize: 11 }}
              dy={8}
            />
            <YAxis
              axisLine={false}
              tickLine={false}
              tick={{ fill: '#999', fontSize: 11 }}
              dx={-6}
              allowDecimals={false}
              width={36}
            />
            <Tooltip content={<ChartTooltip split={showSplit} />} cursor={{ stroke: '#FF424D', strokeWidth: 1, strokeDasharray: '4 4' }} />

            {compare && (
              <Line
                type="monotone"
                dataKey="prev"
                stroke="#C9C9C0"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            )}

            {showSplit ? (
              <>
                <Area
                  type="monotone"
                  dataKey="project"
                  stackId="v"
                  stroke="#FF424D"
                  strokeWidth={2}
                  fill="url(#bcProjectFill)"
                  activeDot={{ r: 3.5, fill: '#FF424D', stroke: '#fff', strokeWidth: 2 }}
                />
                <Area
                  type="monotone"
                  dataKey="home"
                  stackId="v"
                  stroke="#1E2022"
                  strokeWidth={2}
                  fill="url(#bcViewsFill)"
                  activeDot={{ r: 3.5, fill: '#1E2022', stroke: '#fff', strokeWidth: 2 }}
                />
              </>
            ) : (
              <Area
                type="monotone"
                dataKey="views"
                stroke="#1E2022"
                strokeWidth={2.5}
                fill="url(#bcViewsFill)"
                activeDot={{ r: 4, fill: '#FF424D', stroke: '#fff', strokeWidth: 2 }}
              />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>

      <div className="flex flex-wrap items-center gap-3 mt-2 text-[11px] font-semibold text-neutral-400">
        {showSplit ? (
          <>
            <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-sm bg-[#FF424D]" /> 작품 조회</span>
            <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-sm bg-[#1E2022]" /> 홈 방문</span>
          </>
        ) : (
          <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-sm bg-[#1E2022]" /> 조회수</span>
        )}
        {compare && (
          <span className="inline-flex items-center gap-1.5">
            <i className="w-4 border-t border-dashed border-neutral-400" /> 이전 기간
          </span>
        )}
      </div>
    </div>
  )
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
        on ? 'bg-neutral-900 text-white border-neutral-900' : 'bg-white text-neutral-500 border-neutral-200 hover:border-neutral-400'
      }`}>
      {children}
    </button>
  )
}
