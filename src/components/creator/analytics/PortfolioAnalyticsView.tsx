import Link from '@/components/dashboard/CreatorSiteLink'
import { Activity, Info } from 'lucide-react'
import ViewsTrendChart from './ViewsTrendChart'
import RangeTabs from './RangeTabs'
import RealtimeStrip from './RealtimeStrip'
import TrafficSources from './TrafficSources'
import VisitHeatmap from './VisitHeatmap'
import DeltaBadge from './DeltaBadge'
import type { PortfolioAnalytics, RangeDays } from '@/lib/portfolioAnalytics'

const RANGE_LABEL: Record<RangeDays, string> = { 7: '지난 7일', 28: '지난 28일', 90: '지난 90일' }

/** "2026-09-15" → "2026. 9. 15." (문자열 키를 Date 로 파싱하면 UTC 로 읽혀 하루 밀린다). */
function formatDay(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map((v) => parseInt(v, 10))
  return `${y}. ${m}. ${d}.`
}

/**
 * 방문자 통계 화면 전체. 집계(서버)와 그리기(여기)를 갈라놓은 이유는 둘이 따로 검증 가능해야 해서다 —
 * 로컬에서는 세션 쿠키 도메인(.craftopia.work) 때문에 대시보드에 로그인할 수 없어서, 이 컴포넌트에
 * 합성 데이터를 먹여 화면만 따로 띄워보는 방식으로 레이아웃을 확인한다.
 */
export default function PortfolioAnalyticsView({ analytics }: { analytics: PortfolioAnalytics }) {
  const { totals, lifetime, realtime, range } = analytics
  const rangeLabel = RANGE_LABEL[range]

  // 집계는 배포 시점부터 쌓인다 → 그 전 구간이 0 으로 깔리는 걸 화면이 스스로 설명해야 한다.
  const noHistory = analytics.firstDay === null
  const partialHistory = !noHistory && (analytics.firstDay as string) > analytics.startDay

  return (
    <div className="animate-in fade-in zoom-in-95 duration-500">
      {/* 헤더 — 제목 + 기간 선택 */}
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <p className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-2 select-none">
            [ DASHBOARD // ANALYTICS ]
          </p>
          <h1 className="text-2xl font-black text-neutral-900 tracking-tight mb-1">
            방문자 통계<span className="text-[#FF424D]">.</span>
          </h1>
          <p className="text-sm text-neutral-500 font-medium">
            {formatDay(analytics.startDay)} ~ {formatDay(analytics.endDay)} · 한국 시간 기준
          </p>
        </div>
        <RangeTabs current={range} />
      </div>

      {(noHistory || partialHistory) && (
        <div className="flex items-start gap-2.5 mb-6 p-4 rounded-2xl bg-[#F7F5EF] border border-neutral-200/70">
          <Info size={15} className="text-neutral-500 shrink-0 mt-0.5" />
          <p className="text-xs text-neutral-600 font-semibold leading-relaxed">
            {noHistory ? (
              <>
                일자별 기록이 <strong className="text-neutral-900">이제 막 시작</strong>됐습니다. 지금부터 들어오는 방문이
                날짜·유입 경로·시간대까지 쌓이고, 내일부터 그래프가 그려집니다.
              </>
            ) : (
              <>
                일자별 기록은 <strong className="text-neutral-900">{formatDay(analytics.firstDay as string)}</strong>부터
                쌓였습니다. 그 이전 구간이 0인 건 방문이 없었다는 뜻이 아니라 <strong className="text-neutral-900">기록이 없다</strong>는 뜻이에요.
              </>
            )}
            {lifetime.views > 0 && (
              <> 그 이전 조회는 아래 <strong className="text-neutral-900">누적 조회수 {lifetime.views.toLocaleString()}회</strong>에 합산돼 있습니다.</>
            )}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-5">
        {/* 메인 — 헤드라인 + 스탯 + 일자별 추이 */}
        <div className="lg:col-span-2 bg-white p-6 rounded-2xl border border-neutral-200 hover:border-black transition-colors shadow-[0_2px_10px_rgba(0,0,0,0.02)]">
          <h2 className="text-lg md:text-xl font-black text-neutral-900 tracking-tight text-center leading-snug">
            {rangeLabel} 동안 포트폴리오 조회수가{' '}
            <span className="bc-stat-num text-[#FF424D]">{totals.views.toLocaleString()}</span>회입니다
          </h2>
          <div className="flex items-center justify-center gap-2 mt-2.5 mb-6">
            <DeltaBadge delta={totals.delta} />
            <span className="text-[11px] font-bold text-neutral-400">
              이전 {range}일 {totals.prevViews.toLocaleString()}회
            </span>
          </div>

          {/* 스탯 타일 — 기간값 2 + 누적 1 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-6">
            <StatTile mono="VIEWS // RANGE" label="기간 조회수" value={totals.views.toLocaleString()}
              sub={`작품 ${totals.project.toLocaleString()} · 홈 ${totals.home.toLocaleString()}`} />
            <StatTile mono="VIEWS // DAILY" label="하루 평균" value={totals.dailyAvg.toLocaleString()}
              sub={totals.best ? `최고 ${formatDay(totals.best.day)} ${totals.best.views.toLocaleString()}회` : '기록 없음'} />
            <StatTile mono="VIEWS // TOTAL" label="누적 조회수" value={lifetime.views.toLocaleString()}
              sub={`작품 ${lifetime.works}개 · 공개 ${lifetime.published}개`} accent />
          </div>

          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-neutral-800 flex items-center gap-2">
              <Activity size={15} className="text-[#FF424D]" /> 일자별 조회수
            </h3>
            <span className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-300 select-none">
              [ TREND // {range}D ]
            </span>
          </div>
          <ViewsTrendChart trend={analytics.trend} />
        </div>

        <RealtimeStrip realtime={realtime} />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-5">
        <TrafficSources sources={analytics.sources} />
        <VisitHeatmap heatmap={analytics.heatmap} peak={analytics.heatmapPeak} />
      </div>

      {/* 기간 내 인기 작품 */}
      <div className="bg-white p-5 rounded-2xl border border-neutral-200 hover:border-black transition-colors shadow-[0_2px_10px_rgba(0,0,0,0.02)]">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-sm font-bold text-neutral-800">{rangeLabel}의 인기 작품</h2>
          <span className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-300 select-none">[ TOP // WORKS ]</span>
        </div>
        <p className="text-[11px] text-neutral-400 font-semibold mb-4">누적이 아니라 이 기간에 실제로 열린 횟수</p>

        {analytics.topWorks.length === 0 ? (
          <p className="text-xs text-neutral-400 py-6 text-center">이 기간에 열린 작품이 없습니다.</p>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {analytics.topWorks.map((w, i) => {
              const diff = w.views - w.prevViews
              return (
                <li key={w.id}>
                  <Link href={`/project/${w.id}`} className="flex items-center gap-3 py-2.5 group">
                    <span className={`bc-stat-num w-4 text-[11px] shrink-0 ${i === 0 ? 'text-[#FF424D]' : 'text-neutral-500'}`}>
                      {i + 1}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-neutral-700 truncate group-hover:text-neutral-900 transition-colors">
                        {w.title}
                        {!w.isPublished && !w.missing && <span className="ml-1.5 text-[10px] text-neutral-400">(비공개)</span>}
                      </span>
                      <span className="block mt-1 h-1 rounded-full bg-neutral-100 overflow-hidden max-w-xs">
                        <span
                          className={`block h-full rounded-full ${i === 0 ? 'bg-[#FF424D]' : 'bg-neutral-800'}`}
                          style={{ width: `${Math.max(2, w.share * 100)}%` }}
                        />
                      </span>
                    </span>
                    <span className="text-right shrink-0">
                      <span className="bc-stat-num block text-sm text-neutral-900">{w.views.toLocaleString()}</span>
                      <span className={`block text-[10px] font-bold ${diff > 0 ? 'text-emerald-600' : diff < 0 ? 'text-[#FF424D]' : 'text-neutral-300'}`}>
                        {diff === 0 ? '변동 없음' : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toLocaleString()}`}
                      </span>
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <p className="text-[11px] text-neutral-400 mt-5 leading-relaxed">
        ※ 같은 브라우저의 재방문은 24시간 동안 1회로 셉니다. 본인이 자기 포트폴리오를 연 것은 집계되지 않습니다.
        방문자를 식별하는 정보(IP·접속 기기 등)는 저장하지 않기 때문에 &apos;순 방문자 수&apos;는 제공하지 않습니다.
      </p>
    </div>
  )
}

/** 통계 타일 — 큰 숫자 하나 + 보조 한 줄. accent 는 누적값(성격이 다른 값)에만. */
function StatTile({
  mono,
  label,
  value,
  sub,
  accent = false,
}: {
  mono: string
  label: string
  value: string
  sub?: string
  accent?: boolean
}) {
  return (
    <div className={`px-4 py-3.5 rounded-xl border transition-colors ${accent ? 'bg-neutral-900 border-neutral-900 text-white' : 'bg-white border-neutral-200 hover:border-black'}`}>
      <p className={`text-[9px] font-mono font-bold tracking-widest uppercase truncate select-none ${accent ? 'text-white/40' : 'text-neutral-400'}`}>
        {mono}
      </p>
      <p className={`bc-stat-num text-2xl mt-1.5 leading-none ${accent ? 'text-white' : 'text-neutral-900'}`}>{value}</p>
      <p className={`text-[11px] font-bold mt-1.5 truncate ${accent ? 'text-white/60' : 'text-neutral-500'}`}>{label}</p>
      {sub && <p className={`text-[10px] font-semibold mt-0.5 truncate ${accent ? 'text-white/40' : 'text-neutral-400'}`}>{sub}</p>}
    </div>
  )
}
