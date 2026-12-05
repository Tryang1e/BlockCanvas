import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'

/**
 * 증감 배지. delta 는 비율(0.124 = +12.4%)이고, <b>null 이면 "비교 불가"</b>다.
 * 이전 기간이 0 인데 +100%·+∞ 같은 숫자를 지어내지 않는다(통계 화면 전체의 원칙).
 */
export default function DeltaBadge({
  delta,
  note,
  className = '',
}: {
  delta: number | null
  note?: string
  className?: string
}) {
  if (delta === null) {
    return (
      <span className={`inline-flex items-center gap-1 text-[11px] font-bold text-neutral-400 ${className}`}>
        <Minus size={11} /> 비교할 이전 기록 없음
      </span>
    )
  }

  const up = delta > 0
  const flat = Math.abs(delta) < 0.005
  const tone = flat ? 'text-neutral-500 bg-neutral-100' : up ? 'text-emerald-700 bg-emerald-50' : 'text-[#FF424D] bg-[#FF424D]/8'
  const pctText = `${up && !flat ? '+' : ''}${(delta * 100).toFixed(1)}%`

  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${tone} ${className}`}>
      {flat ? <Minus size={11} /> : up ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
      <span className="bc-stat-num">{flat ? '0.0%' : pctText}</span>
      {note && <span className="font-semibold opacity-70">{note}</span>}
    </span>
  )
}
