'use client'

import React, { useEffect, useRef } from 'react'
import { useHydrated, useMediaQuery } from '@/lib/client-state'
import { motion, useMotionValue } from 'framer-motion'
import AvatarGroup, { type AvatarGroupItem } from '@/components/ui/AvatarGroup'
import { updatePeersBadgePositionAction } from '@/app/actions/profile'

export default function DraggablePeersBadge({
  creatorName,
  recommendedCreators,
  isOwner = false,
  initialX = 0,
  initialY = 0
}: {
  creatorName: string
  recommendedCreators: AvatarGroupItem[]
  isOwner?: boolean
  initialX?: number
  initialY?: number
}) {
  const isMounted = useHydrated()
  const x = useMotionValue(initialX)
  const y = useMotionValue(initialY)
  const wrapRef = useRef<HTMLDivElement>(null)
  // 드래그 가둠틀 = 히어로 <header>. 마운트 뒤 채워 넣어도 framer-motion 은 드래그 시작 시점에 읽는다.
  const boundsRef = useRef<HTMLElement | null>(null)

  // ⚠ 저장된 좌표는 sm 이상에서 'absolute' 로 띄웠을 때를 전제로 찍힌 값이다.
  //    sm 미만에서는 배지가 일반 흐름(static)이라 같은 값을 먹이면 제자리에서 그만큼 밀려나
  //    다른 요소 위로 튀어나온다(실측: 375px 화면에서 아래로 203px 밀림). 좁은 화면은 0,0 고정.
  const isCompact = useMediaQuery('(max-width: 639px)')

  // 1. 컴포넌트 마운트 및 초기 좌표 동기화
  useEffect(() => {
    x.set(isCompact ? 0 : initialX)
    y.set(isCompact ? 0 : initialY)
  }, [initialX, initialY, isCompact, x, y])

  // 1-b. ⚠ 히어로 <header> 는 overflow-hidden 이다. 저장된 좌표가 그 밖으로 나가 있으면
  //      배지가 통째로 잘려 "기능이 사라진 것처럼" 보이고, 안 보이니 더블클릭 리셋도 불가능하다.
  //      (실측: tryangle 이 x=556,y=566 으로 저장돼 있어 히어로 밖으로 밀려나 있었음)
  //      → 로드 시 완전히 화면 밖이면 스스로 제자리로 되돌린다. 살짝 걸친 배치는 존중한다.
  useEffect(() => {
    if (!isMounted) return
    const el = wrapRef.current
    if (!el) return
    const host = el.closest('header') as HTMLElement | null
    boundsRef.current = host
    if (!host) return

    // ⚠ rAF 를 쓰면 안 된다 — 백그라운드 탭에서는 콜백이 아예 안 돌아 치유가 영영 미뤄진다.
    //    레이아웃이 자리 잡을 짧은 지연만 주고 타이머로 잰다.
    const timer = setTimeout(() => {
      const b = el.getBoundingClientRect()
      const h = host.getBoundingClientRect()
      const fullyOutside =
        b.bottom <= h.top + 8 || b.top >= h.bottom - 8 ||
        b.right <= h.left + 8 || b.left >= h.right - 8
      if (!fullyOutside) return
      x.set(0)
      y.set(0)
      // ⚠ framer-motion 은 스타일을 rAF 프레임 루프에서 흘려 보낸다 — 백그라운드 탭처럼 rAF 가
      //    멈춘 상태에서는 x.set(0) 이 DOM 에 반영되지 않아 배지가 계속 안 보인다.
      //    같은 결과를 직접 써 둔다(다음 프레임에 모션이 덮어써도 값이 같아 무해).
      el.style.transform = 'none'
      // 주인이 볼 때만 DB까지 정리한다(방문자 화면에서는 표시만 바로잡음)
      if (isOwner) updatePeersBadgePositionAction(creatorName, 0, 0).catch(() => { })
    }, 120)
    return () => clearTimeout(timer)
  }, [isMounted, isOwner, creatorName, x, y])

  // 2. 드래그가 끝났을 때 위치를 DB에 영구 저장
  const handleDragEnd = async () => {
    if (!isOwner) return
    const currentX = x.get()
    const currentY = y.get()
    
    try {
      await updatePeersBadgePositionAction(creatorName, currentX, currentY)
    } catch (e) {
      console.error('Failed to save peers badge position:', e)
    }
  }

  // 3. 더블 클릭 시 원점으로 복구하고 DB에서도 리셋
  const handleDoubleClick = async () => {
    if (!isOwner) return
    const { animate } = await import('framer-motion')
    animate(x, 0, { type: 'spring', stiffness: 200, damping: 20 })
    animate(y, 0, { type: 'spring', stiffness: 200, damping: 20 })

    try {
      await updatePeersBadgePositionAction(creatorName, 0, 0)
    } catch (e) {
      console.error('Failed to reset peers badge position:', e)
    }
  }

  if (!isMounted) {
    // SSR 시점의 레이아웃 어긋남 방지를 위해 서버에서 온 초기 좌표를 스타일로 적용
    return (
      <div 
        className="sm:absolute sm:left-[calc(50%+95px)] top-[20%] flex items-center gap-2.5 px-4 py-2.5 bg-black/45 backdrop-blur-2xl rounded-full border border-white/25 shadow-[0_4px_25px_rgba(0,0,0,0.35)] select-none"
        style={{ transform: `translate(${initialX}px, ${initialY}px)` }}
      >
        <span className="text-[10px] font-black text-neutral-350 uppercase tracking-widest font-mono">Peers</span>
        <div className="h-3.5 w-[1px] bg-white/25" />
        <AvatarGroup items={recommendedCreators} />
      </div>
    )
  }

  return (
    <motion.div
      ref={wrapRef}
      // 좁은 화면에선 일반 흐름에 놓이므로 끌어 옮기는 것 자체를 막는다(끌면 레이아웃이 밀림)
      drag={isOwner && !isCompact}
      // 히어로 밖으로는 못 나가게 가둔다 — 나가면 overflow-hidden 에 잘려 영영 안 보인다
      dragConstraints={boundsRef as React.RefObject<HTMLElement>}
      dragMomentum={false}
      dragElastic={0.08}
      onDragEnd={handleDragEnd}
      onDoubleClick={handleDoubleClick}
      style={{ x, y }}
      className={`sm:absolute sm:left-[calc(50%+95px)] top-[20%] flex items-center gap-2.5 px-4 py-2.5 bg-black/45 backdrop-blur-2xl rounded-full border border-white/25 shadow-[0_4px_25px_rgba(0,0,0,0.35)] transition-[border-color,background-color] duration-300 select-none z-[999] ${
        isOwner 
          ? 'cursor-grab active:cursor-grabbing hover:border-blue-500/50 hover:bg-black/65 hover:shadow-[0_8px_30px_rgba(59,130,246,0.15)]' 
          : 'cursor-default'
      }`}
      title={isOwner ? "드래그하여 원하는 위치에 배치해보세요! (더블 클릭 시 원래 자리로 리셋)" : undefined}
      whileDrag={isOwner ? { scale: 1.03, boxShadow: '0 8px 30px rgba(59, 130, 246, 0.25)' } : undefined}
    >
      <span className="text-[10px] font-black text-neutral-350 uppercase tracking-widest font-mono pointer-events-none">Peers</span>
      <div className="h-3.5 w-[1px] bg-white/25 pointer-events-none" />
      <div className="pointer-events-none">
        <AvatarGroup items={recommendedCreators} />
      </div>
    </motion.div>
  )
}
