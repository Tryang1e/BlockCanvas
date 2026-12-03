import Link from '@/components/dashboard/CreatorSiteLink'
import type { PortfolioAnalytics } from '@/lib/portfolioAnalytics'
import DeltaBadge from './DeltaBadge'

/**
 * 실시간(최근 48시간) 패널. 막대 하나가 1시간이고, 맨 오른쪽 칸은 <b>진행 중인 시간</b>이라 아직 덜 찼다.
 * 그래서 마지막 칸만 색을 달리해 "이건 아직 완성된 값이 아니다"를 눈으로 알린다.
 */
export default function RealtimeStrip({ realtime }: { realtime: PortfolioAnalytics['realtime'] }) {
  const { hours, last24h, prev24h, last48h, top } = realtime
  const peak = Math.max(1, ...hours.map((h) => h.views))
  const delta = prev24h > 0 ? (last24h - prev24h) / prev24h : null

  return (
    // 그리드 칸을 꽉 채우되(옆 칸이 더 길다) 아래쪽이 빈 채로 남지 않도록, 목록을 mt-auto 로 바닥에 붙인다.
    <div className="bg-white p-5 rounded-2xl border border-neutral-200 hover:border-black transition-colors shadow-[0_2px_10px_rgba(0,0,0,0.02)] h-full flex flex-col">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-bold text-neutral-800 flex items-center gap-2">
          <span className="relative flex w-2 h-2">
            <span className="absolute inline-flex w-full h-full rounded-full bg-[#FF424D] opacity-60 animate-ping" />
            <span className="relative inline-flex w-2 h-2 rounded-full bg-[#FF424D]" />
          </span>
          실시간
        </h2>
        <span className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-300 select-none">[ LIVE // 48H ]</span>
      </div>

      <p className="text-neutral-900 leading-none">
        <span className="bc-stat-num text-3xl">{last48h.toLocaleString()}</span>
        <span className="text-sm font-bold ml-1">회</span>
      </p>
      <p className="text-[11px] font-bold text-neutral-400 mt-1.5">최근 48시간 조회수</p>

      {/* 시간별 막대 — 왼쪽 24칸은 '그저께', 오른쪽 24칸이 '어제~지금' */}
      <div className="flex items-end gap-[2px] h-16 mt-4" aria-hidden="true">
        {hours.map((h, i) => {
          const ratio = h.views / peak
          const height = h.views === 0 ? 2 : Math.max(3, Math.round(ratio * 60))
          const tone = h.isNow ? 'bg-[#FF424D]' : i >= 24 ? 'bg-neutral-800' : 'bg-neutral-300'
          return (
            <span
              key={i}
              title={`${h.label} · ${h.views.toLocaleString()}회${h.isNow ? ' (집계 중)' : ''}`}
              className={`flex-1 rounded-[1px] ${tone} ${h.views === 0 ? 'opacity-40' : ''}`}
              style={{ height }}
            />
          )
        })}
      </div>
      <div className="flex items-center justify-between text-[10px] font-semibold text-neutral-400 mt-1.5">
        <span>48시간 전</span>
        <span>24시간 전</span>
        <span className="text-[#FF424D]">현재</span>
      </div>

      <div className="flex items-baseline gap-2 mt-4 pt-4 border-t border-neutral-100">
        <p className="text-neutral-900 leading-none">
          <span className="bc-stat-num text-lg">{last24h.toLocaleString()}</span>
          <span className="text-xs font-bold ml-1">회</span>
        </p>
        <span className="text-[11px] font-bold text-neutral-400">최근 24시간</span>
        <DeltaBadge delta={delta} className="ml-auto" />
      </div>

      {top.length > 0 && (
        <div className="mt-auto pt-4 border-t border-neutral-100">
          <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-2 select-none">[ NOW // TRENDING ]</p>
          <ul className="space-y-1.5">
            {top.map((w, i) => (
              <li key={w.id}>
                <Link href={`/project/${w.id}`} className="flex items-center gap-2.5 group">
                  <span className={`bc-stat-num w-3 text-[11px] shrink-0 ${i === 0 ? 'text-[#FF424D]' : 'text-neutral-400'}`}>{i + 1}</span>
                  <span className="text-xs text-neutral-600 truncate flex-1 group-hover:text-neutral-900 transition-colors">{w.title}</span>
                  <span className="bc-stat-num text-[11px] text-neutral-700 shrink-0">{w.views.toLocaleString()}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
