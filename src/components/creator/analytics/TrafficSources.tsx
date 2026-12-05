import type { PortfolioAnalytics } from '@/lib/portfolioAnalytics'

const BAR_TONE: Record<string, string> = {
  discord: 'bg-[#5865F2]',
  search: 'bg-emerald-500',
  social: 'bg-[#FF424D]',
  internal: 'bg-neutral-800',
  direct: 'bg-neutral-400',
  external: 'bg-amber-500',
}

/**
 * 유입 경로 — "링크를 어디에 올렸을 때 사람이 오는가"에 대한 답.
 * 원본 referrer 는 저장하지 않으므로 버킷 6개가 전부다(개인정보 최소수집, lib/portfolioAnalytics 주석).
 */
export default function TrafficSources({ sources }: { sources: PortfolioAnalytics['sources'] }) {
  const top = sources[0]

  return (
    <div className="bg-white p-5 rounded-2xl border border-neutral-200 hover:border-black transition-colors shadow-[0_2px_10px_rgba(0,0,0,0.02)] h-full">
      <div className="flex items-center justify-between mb-1">
        <h2 className="text-sm font-bold text-neutral-800">유입 경로</h2>
        <span className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-300 select-none">[ TRAFFIC // SOURCE ]</span>
      </div>
      <p className="text-[11px] text-neutral-400 font-semibold mb-4">방문자가 어디를 거쳐서 왔는지</p>

      {sources.length === 0 ? (
        <p className="text-xs text-neutral-400 py-6 text-center">이 기간에 기록된 유입이 없습니다.</p>
      ) : (
        <>
          <ul className="space-y-3">
            {sources.map((s) => (
              <li key={s.key}>
                <div className="flex items-baseline justify-between gap-2 mb-1">
                  <span className="text-xs font-bold text-neutral-700">{s.label}</span>
                  <span className="shrink-0">
                    <span className="bc-stat-num text-xs text-neutral-900">{s.views.toLocaleString()}</span>
                    <span className="bc-stat-num text-[11px] text-neutral-400 ml-1.5">{Math.round(s.share * 100)}%</span>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-neutral-100 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${BAR_TONE[s.key] || 'bg-neutral-400'}`}
                    style={{ width: `${Math.max(2, s.share * 100)}%` }}
                  />
                </div>
                <p className="text-[10px] text-neutral-400 font-semibold mt-1">{s.hint}</p>
              </li>
            ))}
          </ul>
          {top && (
            <p className="text-[11px] text-neutral-500 font-semibold mt-4 pt-3 border-t border-neutral-100 leading-relaxed">
              가장 많은 유입은 <strong className="text-neutral-900">{top.label}</strong>
              ({Math.round(top.share * 100)}%)입니다.
            </p>
          )}
        </>
      )}
    </div>
  )
}
