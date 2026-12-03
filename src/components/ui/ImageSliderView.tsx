'use client'

// 발행된 게시물에서 이미지 슬라이드 블록(data-type="image-slider")을 렌더하는 뷰어.
// 에디터 쪽 편집 UI(RichTextEditor의 ImageSliderNodeView)와 짝을 이룬다.
import { useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'

interface ImageSliderViewProps {
  images: string[]
  height?: number
  autoplaySeconds?: number
  onImageClick?: (index: number) => void
  // 편집 화면에서 썸네일 스트립과 미리보기를 맞물리게 하는 제어 모드(발행 페이지는 안 씀).
  // index 를 주면 그 값이 정답이 되고, 내부 상태는 쓰지 않는다.
  index?: number
  onIndexChange?: (index: number) => void
}

// 방향 인식 캐러셀 슬라이드 — custom(dir)을 AnimatePresence와 아이템 양쪽에 전달해야
// 진행 방향을 바꾼 직후에도 exit가 올바른 쪽으로 빠진다 (고정 exit prop은 낡은 방향에 갇힘).
// 에디터 쪽 슬라이드 NodeView(RichTextEditor)도 동일한 모션을 공유한다.
export const SLIDE_VARIANTS = {
  enter: (d: number) => ({ x: `${d * 100}%` }),
  center: { x: '0%' },
  exit: (d: number) => ({ x: `${d * -100}%` }),
}

export const SLIDE_TRANSITION = {
  x: { type: 'spring' as const, stiffness: 300, damping: 34 },
}

export default function ImageSliderView({
  images,
  height = 560,
  autoplaySeconds = 0,
  onImageClick,
  index: controlledIndex,
  onIndexChange,
}: ImageSliderViewProps) {
  const [ownIndex, setOwnIndex] = useState(0)
  const [dir, setDir] = useState(1)
  const touchStartX = useRef<number | null>(null)
  const count = images.length

  // 제어 모드면 바깥 값이 정답. 사진이 지워져 범위를 벗어난 값이 들어와도 마지막 장으로 물린다.
  const index = Math.min(controlledIndex ?? ownIndex, Math.max(0, count - 1))

  const go = (target: number, d: number) => {
    if (count < 2) return
    setDir(d)
    const next = ((target % count) + count) % count
    if (controlledIndex === undefined) setOwnIndex(next)
    onIndexChange?.(next)
  }

  // 자동재생 — 수동 조작(인덱스 변경) 시 타이머가 다시 시작되어 바로 넘어가 버리는 느낌을 방지
  useEffect(() => {
    if (!autoplaySeconds || count < 2) return
    const t = setInterval(() => go(index + 1, 1), autoplaySeconds * 1000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplaySeconds, count, index])

  if (count === 0) return null

  if (count === 1) {
    return (
      <Image unoptimized width={1600} height={height}
        src={images[0]}
        alt=""
        onClick={() => onImageClick?.(0)}
        className="w-full max-w-full mx-auto cursor-zoom-in shadow-sm"
        style={{ height: `${height}px`, objectFit: 'cover', objectPosition: 'center', borderRadius: 'var(--editor-image-corner-radius, 12px)' }}
      />
    )
  }

  return (
    <div
      className="relative w-full overflow-hidden group/slider shadow-sm select-none"
      style={{ height: `${height}px`, borderRadius: 'var(--editor-image-corner-radius, 12px)' }}
      onTouchStart={e => { touchStartX.current = e.touches[0].clientX }}
      onTouchEnd={e => {
        if (touchStartX.current === null) return
        const delta = e.changedTouches[0].clientX - touchStartX.current
        touchStartX.current = null
        if (Math.abs(delta) > 40) go(index + (delta < 0 ? 1 : -1), delta < 0 ? 1 : -1)
      }}
    >
      <AnimatePresence initial={false} custom={dir}>
        <motion.img
          key={`${index}-${images[index]}`}
          src={images[index]}
          alt={`슬라이드 ${index + 1}/${count}`}
          custom={dir}
          variants={SLIDE_VARIANTS}
          initial="enter"
          animate="center"
          exit="exit"
          transition={SLIDE_TRANSITION}
          onClick={() => onImageClick?.(index)}
          className="absolute inset-0 w-full h-full cursor-zoom-in"
          style={{ objectFit: 'cover', objectPosition: 'center', borderRadius: 0 }}
          draggable={false}
        />
      </AnimatePresence>

      {/* 좌우 화살표 (호버 시 강조) */}
      <button
        type="button"
        aria-label="이전 이미지"
        onClick={e => { e.stopPropagation(); go(index - 1, -1) }}
        className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/35 hover:bg-black/65 text-white flex items-center justify-center transition-all opacity-60 group-hover/slider:opacity-100 cursor-pointer z-10"
      >
        <ChevronLeft size={20} />
      </button>
      <button
        type="button"
        aria-label="다음 이미지"
        onClick={e => { e.stopPropagation(); go(index + 1, 1) }}
        className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/35 hover:bg-black/65 text-white flex items-center justify-center transition-all opacity-60 group-hover/slider:opacity-100 cursor-pointer z-10"
      >
        <ChevronRight size={20} />
      </button>

      {/* 인덱스 도트 + 카운터 */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-black/35 backdrop-blur-[2px] rounded-full px-3 py-1.5 z-10">
        {images.map((_, i) => (
          <button
            key={i}
            type="button"
            aria-label={`${i + 1}번 이미지로`}
            onClick={e => { e.stopPropagation(); go(i, i > index ? 1 : -1) }}
            className={`rounded-full transition-all cursor-pointer ${i === index ? 'w-4 h-1.5 bg-white' : 'w-1.5 h-1.5 bg-white/50 hover:bg-white/80'}`}
          />
        ))}
      </div>
      <div className="absolute top-3 right-3 bg-black/40 text-white text-[11px] font-bold rounded-full px-2.5 py-1 z-10 pointer-events-none">
        {index + 1} / {count}
      </div>
    </div>
  )
}
