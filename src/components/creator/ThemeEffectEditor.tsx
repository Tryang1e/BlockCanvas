'use client'

import { useState, useRef, useEffect, type CSSProperties } from 'react'
import { updateThemeBgEffectAction } from '@/app/actions/profile'
import { useRouter } from 'next/navigation'
import { Sparkles, ChevronDown, Check } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { cn } from '@/lib/utils'
import Tooltip from '@/components/ui/Tooltip'

// perf: 행 단위 성능 배지 그룹 (light=⚡가벼움 / heavy·premium=🔥고사양)
const EFFECTS = [
  { group: '기본 (Default)', perf: null, items: [
    { value: 'none', label: '사용 안 함 (Effect Off)' },
  ]},
  { group: '최적화 버전 (가벼움)', perf: 'light', items: [
    { value: 'floating_blocks', label: '반투명 블록 (Floating Blocks)' },
    { value: 'retro_grid', label: '레트로 모눈종이 (Retro Grid)' },
    { value: 'moving_grid', label: '은은한 모눈종이 (Moving Grid)' },
    { value: 'css_stars', label: '반짝이는 별빛 (Twinkling Stars)' },
    { value: 'aurora', label: '오로라 그라데이션 (Aurora Glow)' },
    { value: 'mesh_gradient', label: '메시 그라데이션 (Mesh Gradient)' },
    { value: 'grain', label: '필름 그레인 (Film Grain)' },
  ]},
  { group: '고사양 버전 (화려함)', perf: 'heavy', items: [
    { value: 'flickering_grid', label: '깜빡이는 그리드 (Flickering Grid)' },
    { value: 'shooting_stars', label: '떨어지는 별똥별 (Shooting Stars)' },
    { value: 'particle_network', label: '파티클 넷 (Particle Network)' },
    { value: 'gravity_stars', label: '인터랙티브 별빛 (Gravity Stars)' },
    { value: 'fireworks', label: '불꽃놀이 (Fireworks)' },
  ]},
  { group: 'Animate UI (고급형)', perf: 'premium', items: [
    { value: 'animate_gravity_stars', label: '중력 별빛 (Gravity Stars)' },
    { value: 'animate_stars', label: '3D 우주 별빛 (3D Stars)' },
  ]}
  // 아래 효과들은 사이트와 안 맞거나(버블·그라데이션·헥사곤 등) 중복이라 선택기에서 숨김.
  // effectMap(DynamicBackground)에는 남아 있어, 이미 선택해 둔 사용자 프로필은 계속 정상 렌더된다.
  // 숨김: wavy_waves, animate_bubble, animate_fireworks, animate_gradient, animate_hexagon
]

// 미니 프리뷰 공용 keyframe — 19종 효과를 공용 keyframe 조합으로 근사 (모듈 상수, 드롭다운 루트에 1회 주입)
const FX_PREVIEW_KEYFRAMES = `
@keyframes bcFxRise { 0% { transform: translateY(10px); opacity: 0; } 20% { opacity: 0.9; } 80% { opacity: 0.5; } 100% { transform: translateY(-16px); opacity: 0; } }
@keyframes bcFxFlow { 0% { background-position: 0 0; } 100% { background-position: 16px 16px; } }
@keyframes bcFxFlowY { 0% { background-position: 0 0; } 100% { background-position: 0 16px; } }
@keyframes bcFxTwinkle { 0%, 100% { opacity: 0.15; } 50% { opacity: 1; } }
@keyframes bcFxDrift { 0%, 100% { transform: translate(-4px, 0); } 50% { transform: translate(8px, 2px); } }
@keyframes bcFxShoot { 0% { transform: translate(-12px, -8px) rotate(32deg); opacity: 0; } 15% { opacity: 1; } 45%, 100% { transform: translate(44px, 27px) rotate(32deg); opacity: 0; } }
@keyframes bcFxBob { 0%, 100% { transform: translateY(1.5px); } 50% { transform: translateY(-1.5px); } }
@keyframes bcFxBurst { 0% { transform: translate(0, 0); opacity: 0; } 12% { opacity: 1; } 70%, 100% { transform: translate(var(--tx, 8px), var(--ty, -6px)); opacity: 0; } }
@keyframes bcFxPulse { 0%, 100% { transform: scale(1); opacity: 0.9; } 50% { transform: scale(0.45); opacity: 0.55; } }
@keyframes bcFxJitter { 0% { background-position: 0 0; } 25% { background-position: 1px 2px; } 50% { background-position: 2px 0; } 75% { background-position: 0 1px; } 100% { background-position: 2px 2px; } }
@keyframes bcFxSweep { 0%, 100% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } }
`

// 효과별 CSS 캐리커처 (순수 CSS만 — 실제 캔버스/WebGL 효과의 분위기만 근사)
function EffectPreviewInner({ value }: { value: string }) {
  switch (value) {
    case 'floating_blocks':
      return (
        <>
          {[{ l: '16%', d: '0s' }, { l: '46%', d: '1s' }, { l: '72%', d: '2s' }].map(b => (
            <span key={b.l} className="absolute bottom-0 w-1.5 h-1.5 rounded-[1px] bg-white/25 border border-white/20" style={{ left: b.l, animation: `bcFxRise 3s ${b.d} infinite ease-in-out` }} />
          ))}
        </>
      )
    case 'retro_grid':
      return <span className="absolute -inset-2 origin-bottom" style={{ backgroundImage: 'linear-gradient(rgba(200,200,200,0.45) 1px, transparent 1px), linear-gradient(90deg, rgba(200,200,200,0.45) 1px, transparent 1px)', backgroundSize: '8px 8px', transform: 'perspective(60px) rotateX(50deg) scale(1.6)', animation: 'bcFxFlowY 1.6s infinite linear' }} />
    case 'moving_grid':
      return <span className="absolute inset-0" style={{ backgroundImage: 'linear-gradient(rgba(255,255,255,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.12) 1px, transparent 1px)', backgroundSize: '8px 8px', animation: 'bcFxFlow 3.2s infinite linear' }} />
    case 'css_stars':
      return (
        <>
          {[{ l: '14%', t: '30%' }, { l: '34%', t: '62%' }, { l: '52%', t: '22%' }, { l: '70%', t: '55%' }, { l: '86%', t: '32%' }].map((s, i) => (
            <span key={s.l} className="absolute w-0.5 h-0.5 rounded-full bg-white" style={{ left: s.l, top: s.t, animation: `bcFxTwinkle 2.2s ${i * 0.4}s infinite ease-in-out` }} />
          ))}
        </>
      )
    case 'aurora':
      return (
        <>
          <span className="absolute left-0 top-1 w-10 h-5 rounded-full blur-[5px] opacity-70" style={{ background: 'linear-gradient(90deg, #22d3ee, #a78bfa)', animation: 'bcFxDrift 4s infinite ease-in-out' }} />
          <span className="absolute right-0 bottom-0 w-9 h-5 rounded-full blur-[5px] opacity-60" style={{ background: 'linear-gradient(90deg, #34d399, #60a5fa)', animation: 'bcFxDrift 5s -2s infinite ease-in-out reverse' }} />
        </>
      )
    case 'mesh_gradient':
      return (
        <>
          <span className="absolute -left-2 -top-2 w-10 h-8 rounded-full blur-[6px] opacity-70" style={{ background: 'radial-gradient(circle, #ec4899, transparent 70%)', animation: 'bcFxDrift 5s infinite ease-in-out' }} />
          <span className="absolute -right-2 -bottom-2 w-10 h-8 rounded-full blur-[6px] opacity-70" style={{ background: 'radial-gradient(circle, #6366f1, transparent 70%)', animation: 'bcFxDrift 6s -3s infinite ease-in-out reverse' }} />
        </>
      )
    case 'grain':
      return <span className="absolute inset-0 opacity-60" style={{ backgroundImage: 'radial-gradient(rgba(255,255,255,0.35) 0.5px, transparent 0.6px)', backgroundSize: '3px 3px', animation: 'bcFxJitter 0.4s steps(1, end) infinite' }} />
    case 'flickering_grid':
      return (
        <>
          {[{ l: 6, t: 6, du: 0.9, d: 0 }, { l: 18, t: 18, du: 1.4, d: 0.3 }, { l: 30, t: 6, du: 1.1, d: 0.7 }, { l: 42, t: 20, du: 0.8, d: 0.2 }, { l: 52, t: 10, du: 1.6, d: 0.5 }].map(c => (
            <span key={`${c.l}-${c.t}`} className="absolute w-1.5 h-1.5 bg-indigo-300/60" style={{ left: c.l, top: c.t, animation: `bcFxTwinkle ${c.du}s ${c.d}s infinite ease-in-out` }} />
          ))}
        </>
      )
    case 'shooting_stars':
      return (
        <>
          <span className="absolute top-1 left-2 w-5 h-px bg-gradient-to-r from-white to-transparent" style={{ animation: 'bcFxShoot 2.4s infinite ease-in' }} />
          <span className="absolute top-3 left-7 w-4 h-px bg-gradient-to-r from-white/80 to-transparent" style={{ animation: 'bcFxShoot 2.4s -1.2s infinite ease-in' }} />
        </>
      )
    case 'wavy_waves':
      return (
        <>
          <span className="absolute -bottom-2 left-0 w-12 h-5 rounded-[100%] bg-cyan-400/30 blur-[3px]" style={{ animation: 'bcFxBob 2.6s infinite ease-in-out' }} />
          <span className="absolute -bottom-2 right-0 w-11 h-5 rounded-[100%] bg-blue-500/30 blur-[3px]" style={{ animation: 'bcFxBob 2.6s -1.3s infinite ease-in-out' }} />
        </>
      )
    case 'particle_network':
      return (
        <>
          <span className="absolute left-[18%] top-[36%] w-8 h-px bg-white/20 rotate-[16deg] origin-left" />
          <span className="absolute left-[42%] top-[64%] w-7 h-px bg-white/20 -rotate-[26deg] origin-left" />
          {[{ l: '16%', t: '32%', du: 2.2, d: 0 }, { l: '58%', t: '58%', du: 2.8, d: 0.6 }, { l: '82%', t: '30%', du: 2.5, d: 1.1 }].map(p => (
            <span key={p.l} className="absolute w-1 h-1 rounded-full bg-white/70" style={{ left: p.l, top: p.t, animation: `bcFxBob ${p.du}s ${p.d}s infinite ease-in-out` }} />
          ))}
        </>
      )
    case 'gravity_stars':
    case 'animate_gravity_stars':
      return (
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="relative w-8 h-6" style={{ animation: 'bcFxPulse 3s infinite ease-in-out' }}>
            <span className="absolute left-0 top-0 w-1 h-1 rounded-full bg-white/80" />
            <span className="absolute right-0 top-1 w-0.5 h-0.5 rounded-full bg-white/70" />
            <span className="absolute left-1 bottom-0 w-0.5 h-0.5 rounded-full bg-white/70" />
            <span className="absolute right-1 bottom-1 w-1 h-1 rounded-full bg-white/80" />
          </span>
        </span>
      )
    case 'fireworks':
    case 'animate_fireworks':
      return (
        <>
          {[
            { tx: '11px', ty: '-7px', c: 'bg-amber-300' },
            { tx: '-11px', ty: '-5px', c: 'bg-rose-300' },
            { tx: '7px', ty: '8px', c: 'bg-rose-300' },
            { tx: '-8px', ty: '7px', c: 'bg-amber-300' },
            { tx: '0px', ty: '-10px', c: 'bg-white' },
          ].map(d => (
            <span
              key={`${d.tx}${d.ty}`}
              className={`absolute left-1/2 top-1/2 w-1 h-1 -ml-0.5 -mt-0.5 rounded-full ${d.c}`}
              style={{ '--tx': d.tx, '--ty': d.ty, animation: 'bcFxBurst 1.8s infinite ease-out' } as CSSProperties}
            />
          ))}
        </>
      )
    case 'animate_bubble':
      return (
        <>
          {[{ l: '20%', d: '0s', s: 'w-2 h-2' }, { l: '50%', d: '1.1s', s: 'w-1.5 h-1.5' }, { l: '76%', d: '2.2s', s: 'w-2 h-2' }].map(b => (
            <span key={b.l} className={`absolute bottom-0 rounded-full border border-white/40 ${b.s}`} style={{ left: b.l, animation: `bcFxRise 3.2s ${b.d} infinite ease-in-out` }} />
          ))}
        </>
      )
    case 'animate_gradient':
      return <span className="absolute inset-0 opacity-80" style={{ backgroundImage: 'linear-gradient(115deg, #6366f1, #ec4899, #f59e0b)', backgroundSize: '250% 250%', animation: 'bcFxSweep 3.5s infinite ease-in-out' }} />
    case 'animate_hexagon':
      return <span className="absolute left-1/2 top-1/2 -ml-2 -mt-2 w-4 h-4 bg-violet-400/60" style={{ clipPath: 'polygon(50% 0%, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%)', animation: 'bcFxPulse 2.4s infinite ease-in-out' }} />
    case 'animate_stars':
      return (
        <>
          {[{ l: '18%', t: '28%', d: 0 }, { l: '44%', t: '58%', d: 0.5 }, { l: '64%', t: '24%', d: 1 }, { l: '84%', t: '50%', d: 1.5 }].map(s => (
            <span key={s.l} className="absolute w-1 h-1 rounded-full bg-white" style={{ left: s.l, top: s.t, animation: `bcFxPulse 2.6s ${s.d}s infinite ease-in-out` }} />
          ))}
        </>
      )
    case 'none':
    default:
      // 빈 스테이지 + 사선 = "효과 없음"
      return <span className="absolute inset-0" style={{ background: 'linear-gradient(135deg, transparent 47%, rgba(255,255,255,0.14) 47%, rgba(255,255,255,0.14) 53%, transparent 53%)' }} />
  }
}

// 버튼 내부라 div 대신 span(block)으로 유효 HTML 유지, 선택 시 체크는 프리뷰 위 오버레이
const EffectPreview = ({ value, active }: { value: string; active: boolean }) => (
  <span className="relative block w-16 h-9 bg-neutral-950 rounded-md overflow-hidden shrink-0 border border-white/10 pointer-events-none">
    <EffectPreviewInner value={value} />
    {active && (
      <span className="absolute inset-0 flex items-center justify-center bg-black/45">
        <Check size={12} className="text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]" />
      </span>
    )}
  </span>
)

// theme_bg_effect는 "aurora|card:round|gap:24" 같은 복합 문자열로 저장됨 — 첫 세그먼트만 효과 키.
// 복합 문자열을 그대로 쓰면 활성 표시가 안 되고, 롤백 시 effectMap에 없는 키가 전파되어 배경이 조용히 사라진다.
const parseEffectKey = (v: string | null) => (v ? v.split('|')[0] : '') || 'none'

export default function ThemeEffectEditor({
  creatorName,
  currentEffect
}: {
  creatorName: string
  currentEffect: string | null
}) {
  const [effect, setEffect] = useState(() => parseEffectKey(currentEffect))
  const [isUpdating, setIsUpdating] = useState(false)
  const [isOpen, setIsOpen] = useState(false)
  const router = useRouter()
  const dropdownRef = useRef<HTMLDivElement>(null)

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleEffectChange = async (newEffect: string) => {
    // 0ms 즉각적인 낙관적 테마 변경 이벤트 발송
    window.dispatchEvent(new CustomEvent('theme-effect-change', { detail: newEffect }))

    setEffect(newEffect)
    setIsOpen(false)
    setIsUpdating(true)
    
    try {
      await updateThemeBgEffectAction(creatorName, newEffect)
      router.refresh()
    } catch (error) {
      console.error('Failed to update theme effect:', error)
      alert('배경 애니메이션 변경 중 오류가 발생했습니다.')
      
      // 오류 발생 시 이전 테마로 안전하게 롤백 (복합 문자열에서 효과 키만 추출)
      const rollbackEffect = parseEffectKey(currentEffect)
      setEffect(rollbackEffect)
      window.dispatchEvent(new CustomEvent('theme-effect-change', { detail: rollbackEffect }))
    } finally {
      setIsUpdating(false)
    }
  }

  // Find current label to display in the button
  const currentLabel = EFFECTS.flatMap(g => g.items).find(i => i.value === effect)?.label || 'EFFECT OFF'
  const shortLabel = currentLabel.includes('(') ? currentLabel.split('(')[1].replace(')','') : currentLabel

  return (
    <div className="relative pointer-events-auto" ref={dropdownRef}>
      <Tooltip text="배경 애니메이션 효과 설정" position="top">
        <button 
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          disabled={isUpdating}
          className="flex items-center gap-2 bg-black/85 backdrop-blur-2xl px-4 py-2.5 rounded-full border-2 border-white/20 transition-all shadow-[0_12px_45px_rgba(0,0,0,0.6)] hover:border-white/30 group disabled:opacity-50 cursor-pointer hover:scale-105 active:scale-95 duration-200"
        >
          <Sparkles size={13} className={cn("text-blue-400 drop-shadow-[0_0_8px_rgba(96,165,250,0.8)]", isUpdating && "animate-pulse")} />
          <span className="text-[10px] md:text-[11px] font-mono font-black text-white tracking-widest uppercase">
            {shortLabel}
          </span>
          {isUpdating ? (
            <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin ml-1"></span>
          ) : (
            <ChevronDown size={13} className={cn("text-white/80 transition-transform", isOpen && "rotate-180")} />
          )}
        </button>
      </Tooltip>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.95 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            data-lenis-prevent="true"
            className="absolute top-full mt-2 right-0 w-[320px] max-h-[340px] overflow-y-auto overscroll-contain bg-neutral-900/95 backdrop-blur-xl border border-white/10 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.8)] rounded-2xl p-2 z-[9999] scrollbar-thin scrollbar-thumb-white/20 scrollbar-track-transparent"
          >
            <style>{FX_PREVIEW_KEYFRAMES}</style>
            <div className="px-3 pt-1.5 pb-2 text-[10px] text-neutral-500 border-b border-white/5 mb-1 select-none">
              효과는 즉시 적용되어 미리 볼 수 있어요
            </div>
            {EFFECTS.map((group, idx) => (
              <div key={group.group} className={cn("mb-2", idx === EFFECTS.length - 1 && "mb-0")}>
                <div className="px-3 py-2 text-[10px] font-bold text-neutral-400 uppercase tracking-widest select-none">
                  {group.group}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => (
                    <button
                      key={item.value}
                      onClick={() => handleEffectChange(item.value)}
                      className={cn(
                        "flex items-center gap-2 w-full text-left px-2.5 py-2 rounded-xl text-xs font-medium transition-colors",
                        effect === item.value
                          ? "bg-white/15 text-white"
                          : "text-neutral-300 hover:bg-white/5 hover:text-white"
                      )}
                    >
                      <span className="flex-1 min-w-0 flex items-center gap-1.5">
                        <span className="truncate">{item.label}</span>
                        {group.perf && (
                          <span
                            className={cn(
                              "text-[8px] font-mono font-bold shrink-0 select-none",
                              group.perf === 'light' ? 'text-emerald-400' : group.perf === 'heavy' ? 'text-red-400' : 'text-amber-400'
                            )}
                          >
                            {group.perf === 'light' ? '⚡ LIGHT' : '🔥 HEAVY'}
                          </span>
                        )}
                      </span>
                      <EffectPreview value={item.value} active={effect === item.value} />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
