import { Fragment } from 'react'

const DOW = ['월', '화', '수', '목', '금', '토', '일']
const BANDS = ['00~03', '03~06', '06~09', '09~12', '12~15', '15~18', '18~21', '21~24']

/**
 * 방문이 몰리는 요일·시간대(KST). 기간 전체를 요일×3시간 칸으로 접어서 본다.
 *
 * 이걸 넣은 이유: 누적 조회수는 "얼마나 봤나"만 알려주고 <b>언제 올려야 하나</b>는 알려주지 않는다.
 * 작품 공개·디스코드 공유 시각을 정하는 데 실제로 쓰이는 건 이 표다.
 */
export default function VisitHeatmap({ heatmap, peak }: { heatmap: number[][]; peak: number }) {
  const total = heatmap.flat().reduce((a, b) => a + b, 0)

  // 최고 칸 찾기 — 표만 던져두면 읽는 사람이 눈으로 스캔해야 한다. 결론을 한 줄로 먼저 준다.
  let bestD = -1
  let bestB = -1
  heatmap.forEach((row, d) =>
    row.forEach((v, b) => {
      if (v > 0 && v === peak && bestD < 0) {
        bestD = d
        bestB = b
      }
    }),
  )

  return (
    <div className="bg-white p-5 rounded-2xl border border-neutral-200 hover:border-black transition-colors shadow-[0_2px_10px_rgba(0,0,0,0.02)] h-full">
      <div className="flex items-center justify-between mb-1">
        <h2 className="text-sm font-bold text-neutral-800">방문이 몰리는 시간</h2>
        <span className="text-[9px] font-mono font-bold tracking-widest uppercase text-neutral-300 select-none">[ WHEN // KST ]</span>
      </div>
      <p className="text-[11px] text-neutral-400 font-semibold mb-4">요일 × 3시간 단위 (한국 시간)</p>

      {total === 0 ? (
        <p className="text-xs text-neutral-400 py-6 text-center">이 기간에 기록된 방문이 없습니다.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <div className="min-w-[320px]">
              <div className="grid grid-cols-[22px_repeat(8,1fr)] gap-1">
                <span />
                {BANDS.map((b) => (
                  <span key={b} className="text-[9px] font-mono font-bold text-neutral-300 text-center select-none">
                    {b.slice(0, 2)}
                  </span>
                ))}
                {heatmap.map((row, d) => (
                  // 라벨 칸 + 8칸이 같은 그리드의 형제여야 줄이 맞는다 → Fragment 로 묶되 key 는 여기에 준다
                  <Fragment key={d}>
                    <span className="text-[10px] font-bold text-neutral-400 flex items-center select-none">
                      {DOW[d]}
                    </span>
                    {row.map((v, b) => {
                      const ratio = peak > 0 ? v / peak : 0
                      return (
                        <span
                          key={`${d}-${b}`}
                          title={`${DOW[d]}요일 ${BANDS[b]}시 · ${v.toLocaleString()}회`}
                          className="h-6 rounded-[4px] border border-neutral-100"
                          style={{
                            backgroundColor: v === 0 ? '#F7F7F4' : `rgba(255, 66, 77, ${0.12 + ratio * 0.88})`,
                          }}
                        />
                      )
                    })}
                  </Fragment>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 mt-3">
            <span className="text-[10px] font-semibold text-neutral-400">적음</span>
            {[0, 0.25, 0.5, 0.75, 1].map((r) => (
              <span
                key={r}
                className="w-4 h-2.5 rounded-[3px] border border-neutral-100"
                style={{ backgroundColor: r === 0 ? '#F7F7F4' : `rgba(255, 66, 77, ${0.12 + r * 0.88})` }}
              />
            ))}
            <span className="text-[10px] font-semibold text-neutral-400">많음</span>
          </div>

          {bestD >= 0 && (
            <p className="text-[11px] text-neutral-500 font-semibold mt-4 pt-3 border-t border-neutral-100 leading-relaxed">
              가장 붐비는 때는 <strong className="text-neutral-900">{DOW[bestD]}요일 {BANDS[bestB]}시</strong>입니다.
              새 작품을 올리거나 링크를 공유하기 좋은 시간대예요.
            </p>
          )}
        </>
      )}
    </div>
  )
}
