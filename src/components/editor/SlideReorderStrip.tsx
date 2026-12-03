'use client'

// 이미지 슬라이드 순서를 바꾸는 썸네일 필름스트립(편집 전용).
// 본문 에디터의 슬라이드 블록(RichTextEditor의 ImageSliderNodeView)과 이미지 블록의
// '슬라이드' 표시 모드(EditorCanvas의 ImageGridWidget)가 같은 조작감을 쓰도록 한 곳에 모았다.
// 순서를 바꾸는 길은 셋 — 끌어다 놓기(여러 칸 한 번에) · ‹ › 버튼(터치·한 칸씩) · Shift+←/→(키보드).
import Image from 'next/image'
import { useEffect, useId, useRef, useState } from 'react'

// 드래그 짐칸 구분용 MIME.
// ⚠ text/plain·text/html 은 절대 싣지 않는다 — 본문 에디터(ProseMirror) 안에서 드롭되면
// ProseMirror가 그 둘을 붙여넣기로 해석해 슬라이드 옆에 엉뚱한 텍스트가 박힌다.
// 우리 MIME 하나뿐이면 ProseMirror는 그 드롭을 조용히 흘려보낸다(parseFromClipboard → null).
const SLIDE_DRAG_MIME = 'application/x-bc-slide'

interface SlideReorderStripProps {
  images: string[]
  active: number
  onActiveChange: (index: number) => void
  onReorder: (from: number, to: number) => void
  onRemove?: (index: number) => void
  disabled?: boolean
  hint?: string
}

export default function SlideReorderStrip({
  images,
  active,
  onActiveChange,
  onReorder,
  onRemove,
  disabled = false,
  hint = '썸네일을 끌어다 놓으면 순서가 바뀝니다 · 클릭하면 그 슬라이드로 이동',
}: SlideReorderStripProps) {
  const stripId = useId()
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [marker, setMarker] = useState<number | null>(null) // 삽입선이 들어갈 자리(0 ~ images.length)
  const scroller = useRef<HTMLDivElement>(null)
  const thumbs = useRef<(HTMLDivElement | null)[]>([])
  const focusWanted = useRef<number | null>(null)

  // 키보드로 옮긴 뒤엔 포커스가 옮겨간 썸네일을 따라가야 연달아 누를 수 있다
  useEffect(() => {
    const want = focusWanted.current
    if (want === null) return
    focusWanted.current = null
    thumbs.current[want]?.focus()
  })

  const count = images.length
  const idx = count === 0 ? 0 : Math.min(Math.max(active, 0), count - 1)

  // 우리 드래그인지 판별: types 만 본다(dragover 중에는 브라우저가 getData 를 막는다).
  // 다른 스트립에서 건너온 드래그는 우리 dragFrom 이 비어 있으므로 자연히 걸러진다.
  const mine = (e: React.DragEvent) =>
    dragFrom !== null && Array.from(e.dataTransfer?.types || []).includes(SLIDE_DRAG_MIME)

  // 스트립이 화면보다 길 때, 끌고 가장자리에 가면 알아서 따라 감긴다
  const autoScroll = (clientX: number) => {
    const el = scroller.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (clientX < r.left + 56) el.scrollLeft -= 18
    else if (clientX > r.right - 56) el.scrollLeft += 18
  }

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= count) return
    onReorder(from, to)
    onActiveChange(to)
  }

  const onThumbDragOver = (e: React.DragEvent, i: number) => {
    if (!mine(e)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    const r = e.currentTarget.getBoundingClientRect()
    setMarker(e.clientX > r.left + r.width / 2 ? i + 1 : i) // 썸네일 오른쪽 절반이면 그 뒤로
    autoScroll(e.clientX)
  }

  const onStripDragOver = (e: React.DragEvent) => {
    if (!mine(e)) return
    e.preventDefault() // 썸네일 사이 여백이나 꼬리 빈 자리에 놓으면 맨 뒤로
    e.dataTransfer.dropEffect = 'move'
    setMarker(count)
    autoScroll(e.clientX)
  }

  const onDrop = (e: React.DragEvent) => {
    if (!mine(e)) return
    e.preventDefault()
    e.stopPropagation()
    const from = dragFrom as number
    const at = marker
    setDragFrom(null)
    setMarker(null)
    if (at === null) return
    move(from, at > from ? at - 1 : at) // 끌어낸 칸이 빠지면 뒤쪽 자리는 한 칸 당겨진다
  }

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onActiveChange(i)
      return
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const target = i + (e.key === 'ArrowLeft' ? -1 : 1)
    if (target < 0 || target >= count) return
    e.preventDefault()
    if (e.shiftKey) move(i, target) // Shift 를 쥐면 포커스가 아니라 슬라이드가 움직인다
    else onActiveChange(target)
    focusWanted.current = target
  }

  if (count === 0) return null

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={scroller}
        className="flex gap-2 overflow-x-auto overflow-y-hidden px-1 py-1 select-none"
        onDragOver={onStripDragOver}
        onDrop={onDrop}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMarker(null) }}
      >
        {images.map((url, i) => (
          <div key={`${i}-${url}`} className="relative shrink-0">
            {/* 삽입선 — 놓았을 때 이 사진이 들어갈 자리 */}
            {marker === i && <span className="absolute -left-1 top-0 bottom-0 w-[3px] rounded-full bg-blue-500 z-20" />}
            {marker === count && i === count - 1 && (
              <span className="absolute -right-1 top-0 bottom-0 w-[3px] rounded-full bg-blue-500 z-20" />
            )}

            <div
              ref={el => { thumbs.current[i] = el }}
              role="button"
              tabIndex={0}
              aria-label={`${i + 1}번 슬라이드${i === idx ? ' (현재)' : ''}`}
              aria-current={i === idx}
              title="끌어서 순서 변경 · 클릭하면 이 슬라이드로 이동"
              draggable={!disabled}
              onClick={() => onActiveChange(i)}
              onKeyDown={e => onKeyDown(e, i)}
              onDragStart={e => {
                if (disabled) return
                setDragFrom(i)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData(SLIDE_DRAG_MIME, JSON.stringify({ stripId, from: i }))
              }}
              onDragEnd={() => { setDragFrom(null); setMarker(null) }}
              onDragOver={e => onThumbDragOver(e, i)}
              onDrop={onDrop}
              className={`group/slidethumb relative h-[68px] w-[104px] rounded-lg overflow-hidden border-2 transition-all outline-none ${
                disabled ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
              } ${dragFrom === i ? 'opacity-40' : ''} ${
                i === idx
                  ? 'border-blue-500 ring-2 ring-blue-200'
                  : 'border-neutral-200 hover:border-blue-300 focus-visible:border-blue-400 focus-visible:ring-2 focus-visible:ring-blue-200'
              }`}
            >
              <Image unoptimized width={104} height={68} src={url} alt="" draggable={false} className="w-full h-full object-cover pointer-events-none" />

              {/* 순번 — 몇 번째 슬라이드인지가 이 UI의 핵심이라 늘 보여 준다 */}
              <span className="absolute top-1 left-1 min-w-[16px] h-4 px-1 rounded bg-black/55 text-white text-[10px] font-black flex items-center justify-center pointer-events-none">
                {i + 1}
              </span>

              {!disabled && onRemove && (
                <button
                  type="button"
                  title="이 슬라이드 삭제"
                  onClick={e => { e.stopPropagation(); onRemove(i) }}
                  className="absolute top-1 right-1 w-[18px] h-[18px] rounded-full bg-red-500/90 hover:bg-red-600 text-white text-[10px] font-bold flex items-center justify-center opacity-0 group-hover/slidethumb:opacity-100 focus:opacity-100 transition-opacity z-10 [@media(hover:none)]:opacity-100"
                >
                  ✕
                </button>
              )}

              {/* 한 칸씩 밀기 — 터치 기기엔 끌어다 놓기(HTML5 DnD)가 없어 여기가 유일한 길이다.
                  그래서 호버가 없는 기기에서는 [@media(hover:none)] 로 버튼을 늘 띄워 둔다. */}
              {!disabled && count > 1 && (
                <div
                  className="absolute inset-x-0 bottom-0 flex justify-between px-1 pb-1 opacity-0 group-hover/slidethumb:opacity-100 focus-within:opacity-100 transition-opacity z-10 [@media(hover:none)]:opacity-100"
                >
                  <button
                    type="button"
                    title="한 칸 앞으로"
                    disabled={i === 0}
                    onClick={e => { e.stopPropagation(); move(i, i - 1) }}
                    className="w-[18px] h-[18px] rounded bg-black/60 hover:bg-blue-600 disabled:opacity-0 text-white text-[10px] font-bold flex items-center justify-center transition-colors"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    title="한 칸 뒤로"
                    disabled={i === count - 1}
                    onClick={e => { e.stopPropagation(); move(i, i + 1) }}
                    className="w-[18px] h-[18px] rounded bg-black/60 hover:bg-blue-600 disabled:opacity-0 text-white text-[10px] font-bold flex items-center justify-center transition-colors"
                  >
                    ›
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {hint && (
        <p className="text-[10px] text-neutral-400 font-medium px-1 select-none">
          {hint}
          {count > 1 && ' · ‹ › 버튼은 한 칸씩 · 키보드는 Shift+←/→'}
        </p>
      )}
    </div>
  )
}
