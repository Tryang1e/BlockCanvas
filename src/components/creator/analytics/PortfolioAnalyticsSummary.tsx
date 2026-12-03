import Link from '@/components/dashboard/CreatorSiteLink'
import { ArrowRight, Info } from 'lucide-react'
import ViewsTrendChart from './ViewsTrendChart'
import DeltaBadge from './DeltaBadge'
import type { PortfolioAnalytics } from '@/lib/portfolioAnalytics'

/** "2026-09-15" → "2026. 9. 15." (문자열 키를 Date 로 파싱하면 UTC 로 읽혀 하루 밀린다). */
function formatDay(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map((v) => parseInt(v, 10))
  return `${y}. ${m}. ${d}.`
}

/**
 * 대시보드 첫 화면에 얹는 <b>요약</b>. 한 장에 "지난 28일 얼마나 봤나 + 흐름" 까지만 담는다.
 * 유입 경로·시간대·작품별 순위처럼 들여다봐야 하는 것들은 전부 '자세히 보기'(/dashboard/analytics)로 보낸다 —
 * 대시보드를 여는 목적은 분석이 아니라 확인이라서, 여기서 다 보여주면 아무것도 안 읽힌다.
 */
export default function PortfolioAnalyticsSummary({ analytics }: { analytics: PortfolioAnalytics }) {
  const { totals, lifetime, realtime } = analytics
  const noHistory = analytics.firstDay === null
  const topSource = analytics.sources[0]

  return (
    <div className="bg-white p-6 rounded-2xl border border-neutral-200 shadow-[0_2px_10px_rgba(0,0,0,0.02)]">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-1.5 select-none">
            [ DASHBOARD // ANALYTICS ]
          </p>
          <h2 className="text-xl font-black text-neutral-900 tracking-tight">
            방문자 통계<span className="text-[#FF424D]">.</span>
          </h2>
          <p className="text-xs text-neutral-500 font-medium mt-0.5">
            {formatDay(analytics.startDay)} ~ {formatDay(analytics.endDay)} · 지난 28일
          </p>
        </div>
        <Link
          href="/dashboard/analytics"
          className="inline-flex min-h-11 items-center gap-1.5 px-3.5 py-2 rounded-lg bg-neutral-900 text-white text-xs font-bold hover:bg-neutral-700 focus-visible:bg-neutral-700 transition-colors motion-reduce:transition-none shrink-0"
        >
          자세히 보기
          <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>

      {noHistory && (
        <div className="flex items-start gap-2 mb-5 p-3.5 rounded-xl bg-[#F7F5EF] border border-neutral-200/70">
          <Info size={14} className="text-neutral-500 shrink-0 mt-0.5" />
          <p className="text-[11px] text-neutral-600 font-semibold leading-relaxed">
            일자별 기록이 이제 막 시작됐습니다. 지금부터 들어오는 방문이 쌓여 내일부터 그래프가 그려집니다.
            {lifetime.views > 0 && ` 그 이전 조회는 누적 조회수 ${lifetime.views.toLocaleString()}회에 합산돼 있습니다.`}
          </p>
        </div>
      )}

      <p className="text-neutral-900 leading-none">
        <span className="bc-stat-num text-4xl">{totals.views.toLocaleString()}</span>
        <span className="text-base font-bold ml-1.5">회</span>
      </p>
      <div className="flex flex-wrap items-center gap-2 mt-2.5">
        <DeltaBadge delta={totals.delta} />
        <span className="text-[11px] font-bold text-neutral-400">
          이전 28일 {totals.prevViews.toLocaleString()}회
        </span>
      </div>

      <div className="mt-5">
        <ViewsTrendChart trend={analytics.trend} simple height={176} />
      </div>

      {/* 요약 지표 3개 — 나머지는 자세히 보기에서 */}
      <div className="grid grid-cols-3 gap-3 mt-5 pt-5 border-t border-neutral-100">
        <div>
          <p className="text-[10px] font-bold text-neutral-400 truncate">최근 24시간</p>
          <p className="bc-stat-num text-lg text-neutral-900 mt-0.5 leading-none">{realtime.last24h.toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold text-neutral-400 truncate">누적 조회수</p>
          <p className="bc-stat-num text-lg text-neutral-900 mt-0.5 leading-none">{lifetime.views.toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] font-bold text-neutral-400 truncate">주요 유입</p>
          <p className="text-sm font-bold text-neutral-900 mt-1 leading-none truncate">
            {topSource ? `${topSource.label} ${Math.round(topSource.share * 100)}%` : '기록 없음'}
          </p>
        </div>
      </div>
    </div>
  )
}
