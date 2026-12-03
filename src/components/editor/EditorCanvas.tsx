'use client'

import Link from 'next/link'
import Image from 'next/image'
import PublishSettingsModal from '@/components/editor/PublishSettingsModal'
import ProjectDetailsViewer from '@/components/creator/ProjectDetailsViewer'
import { logger } from '@/lib/logger'
import { trackSessionUpload } from '@/lib/upload-tracker'
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import RichTextEditor from './RichTextEditor'
import { getProfileForPreviewAction } from '@/app/actions/profile'
import { sanitizeRichHtml } from '@/lib/sanitize-html'
import { Tweet } from 'react-tweet'
import ReactPlayer from 'react-player'
import ImageSliderView from '@/components/ui/ImageSliderView'
import SlideReorderStrip from '@/components/editor/SlideReorderStrip'
import { useHydrated } from '@/lib/client-state'
import type { EditorWidget as Widget, EditorWidgetType as WidgetType, EditorProject, EditorCategory } from '@/types/portfolio'





// Types
type Draft = {
  sessionId: string;
  projectId: string | null;
  updatedAt: number;
  previewText: string;
  widgets: Widget[];
}

// -------------------------------------------------------------
// Sidebar Sortable Miniature Map Item Component
// -------------------------------------------------------------
function SidebarSortableItem({ id, widget, idx, onDelete, onClick, isActive, onMove, isFirst, isLast }: { id: string; widget: Widget; idx: number; onDelete: () => void; onClick: () => void; isActive: boolean; onMove: (dir: -1 | 1, toEdge: boolean) => void; isFirst: boolean; isLast: boolean }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: isDragging ? 'none' : transition,
    zIndex: isDragging ? 100 : undefined,
    opacity: isDragging ? 0.35 : 1,
  }

  // Generate clean preview based on widget type
  let icon = '📝'
  let label = '텍스트'
  let labelStyle = 'bg-blue-50 text-blue-600 border-blue-100'
  let preview = '내용 없음'

  if (widget.type === 'text') {
    icon = '📝'
    label = '텍스트'
    labelStyle = 'bg-blue-50 text-blue-600 border-blue-100'
    const rawHtml = typeof widget.content === 'string' ? widget.content : ''
    const cleanText = rawHtml.replace(/<[^>]*>/g, '').trim()
    preview = cleanText ? (cleanText.substring(0, 16) + (cleanText.length > 16 ? '...' : '')) : '빈 텍스트 블록'
  } else if (widget.type === 'image_grid') {
    icon = '🖼️'
    label = '이미지'
    labelStyle = 'bg-emerald-50 text-emerald-600 border-emerald-100'
    const imagesCount = Array.isArray(widget.content) ? widget.content.length : 0
    preview = `사진 그리드 · ${imagesCount}장`
  } else if (widget.type === 'video') {
    icon = '▶'
    label = '미디어'
    labelStyle = 'bg-rose-50 text-rose-600 border-rose-100'
    preview = widget.content ? '비디오/오디오 스트리머' : '파일 업로드 대기중'
  } else if (widget.type === 'embed') {
    icon = '🔗'
    label = '임베드'
    labelStyle = 'bg-purple-50 text-purple-600 border-purple-100'
    const codeStr = typeof widget.content === 'string'
      ? widget.content
      : (widget.content && typeof widget.content === 'object' && !Array.isArray(widget.content) && widget.content.html)
        ? widget.content.html
        : ''
    if (codeStr.includes('twitter.com') || codeStr.includes('x.com')) {
      preview = 'X (트위터) 트윗 연동'
    } else if (codeStr.includes('youtube.com') || codeStr.includes('youtu.be')) {
      preview = 'YouTube 플레이어 연동'
    } else {
      preview = codeStr ? '외부 연동 프레임' : '링크/임베드 주소 입력 대기'
    }
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={onClick}
      title={isActive ? '선택된 블록 — 새 블록은 이 아래에 추가됩니다' : undefined}
      className={`group select-none flex items-center gap-1.5 py-1.5 pl-1 pr-1.5 border rounded-lg cursor-pointer transition-[box-shadow,background-color,border-color] duration-200 ease-out shadow-sm ${isDragging ? 'shadow-lg border-indigo-400 bg-indigo-50/10' : isActive ? 'bg-blue-50/60 border-blue-300 ring-2 ring-blue-500/15' : 'bg-neutral-50 hover:bg-neutral-100/80 border-neutral-200/60 hover:border-neutral-300'}`}
    >
      {/* Grab Handle */}
      <div
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing text-neutral-400 hover:text-neutral-600 px-1.5 py-2 text-xs font-black transition-colors select-none"
        onClick={(e) => e.stopPropagation()}
      >
        ⣿
      </div>

      {/* Info Core */}
      <div className="flex-1 min-w-0 text-left">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] shrink-0">{icon}</span>
          <span className={`text-[9px] font-black uppercase tracking-wider px-1 py-0.5 rounded border ${labelStyle}`}>
            {label}
          </span>
          <span className="text-[9px] text-neutral-400 font-mono font-bold">#{idx + 1}</span>
        </div>
        <p className="text-[10px] text-neutral-600 font-bold truncate leading-none mt-1">
          {preview}
        </p>
      </div>

      {/* 한 칸씩 이동 (Shift = 맨 위/맨 아래로) — 목록이 길어지면 드래그보다 이게 빠르다 */}
      <div className="flex flex-col shrink-0" onClick={(e) => e.stopPropagation()}>
        <button
          onClick={(e) => { e.stopPropagation(); onMove(-1, e.shiftKey) }}
          disabled={isFirst}
          className="px-1 leading-none text-[9px] text-neutral-400 hover:text-indigo-600 disabled:opacity-20 disabled:hover:text-neutral-400 transition-colors"
          title="위로 한 칸 (Shift+클릭 = 맨 위로)"
        >
          ▲
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onMove(1, e.shiftKey) }}
          disabled={isLast}
          className="px-1 leading-none text-[9px] text-neutral-400 hover:text-indigo-600 disabled:opacity-20 disabled:hover:text-neutral-400 transition-colors"
          title="아래로 한 칸 (Shift+클릭 = 맨 아래로)"
        >
          ▼
        </button>
      </div>

      {/* Delete button wrapper */}
      <button
        onClick={(e) => {
          e.stopPropagation()
          onDelete()
        }}
        className="opacity-0 group-hover:opacity-100 transition-opacity p-1 text-[10px] text-neutral-400 hover:text-red-500 hover:bg-red-50 rounded-md shadow-sm border border-transparent hover:border-red-100 bg-white shrink-0"
        title="이 블록 삭제"
      >
        🗑
      </button>
    </div>
  )
}

// -------------------------------------------------------------
// Sortable Wrapper Component
// -------------------------------------------------------------
function SortableWidget({ id, type, children, onDelete, isActive, onActivate }: { id: string, type: string, children: React.ReactNode, onDelete: () => void, isActive: boolean, onActivate: () => void }) {
  const [isConfirming, setIsConfirming] = useState(false)

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({ id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition: isDragging ? 'none' : transition,
    zIndex: isDragging ? 50 : undefined,
    opacity: isDragging ? 0.4 : 1,
  }

  return (
    <div
      id={`widget-card-${id}`}
      ref={setNodeRef}
      style={style}
      // 클릭/포커스한 블록이 '선택된 블록' — 새 블록은 이 아래에 생긴다.
      // 자식들이 이벤트를 멈춰도 잡히도록 캡처 단계에서 받는다.
      onPointerDownCapture={onActivate}
      onFocusCapture={onActivate}
      className={`relative flex mb-8 flex-col group focus-within:z-30 rounded-3xl transition-[box-shadow,background-color] duration-250 ease-out ${isDragging ? 'shadow-2xl' : ''}`}
    >
      {/* Drag Handle Badge - Absolute positioned on top of the border */}
      <div
        {...attributes}
        {...listeners}
        style={{ position: 'absolute', top: '-12px', left: '16px', zIndex: 10 }}
        title={isActive ? '선택된 블록 — 새 블록은 이 아래에 추가됩니다' : undefined}
        className={`cursor-move flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border shadow-[0_4px_14px_rgba(0,0,0,0.06),_0_1px_3px_rgba(0,0,0,0.02)] hover:shadow-[0_6px_20px_rgba(0,0,0,0.1)] hover:scale-[1.02] text-xs font-bold uppercase tracking-widest select-none transition-all duration-250 ease-out ${isActive ? 'border-blue-300 text-blue-600 ring-2 ring-blue-500/15' : 'border-neutral-200 text-neutral-400 hover:text-neutral-800 hover:border-neutral-300'}`}
      >
        <span className="text-[10px]">⣿</span> {type.replace('_', ' ')} BLOCK
        {isActive && <span className="text-[9px] font-black text-blue-400 normal-case tracking-normal">· 선택됨</span>}
      </div>

      {/* Delete Button - Absolute positioned on top of the border */}
      <div style={{ position: 'absolute', top: '-12px', right: '16px', zIndex: 10 }}>
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (isConfirming) {
              onDelete();
            } else {
              setIsConfirming(true);
              setTimeout(() => setIsConfirming(false), 3000);
            }
          }}
          className={`p-1.5 text-xs border rounded-lg shadow-[0_4px_14px_rgba(0,0,0,0.06),_0_1px_3px_rgba(0,0,0,0.02)] hover:scale-[1.05] transition-all duration-250 ease-out ${isConfirming ? 'text-white bg-red-500 border-red-500 font-bold px-3' : 'bg-white border-neutral-200 hover:text-red-500 hover:border-red-200 hover:shadow-[0_6px_20px_rgba(0,0,0,0.1)] text-neutral-400'}`}
          title={isConfirming ? '한 번 더 클릭하면 완전히 삭제됩니다' : '삭제하기'}
        >
          {isConfirming ? '삭제 확정' : '🗑'}
        </button>
      </div>

      <div className="w-full">
        {children}
      </div>
    </div>
  )
}

// -------------------------------------------------------------
// Image Grid Component (Local Upload)
// -------------------------------------------------------------
// 편집 중에는 "빈 칸"(= 아직 사진이 없는 자리)을 배열에 ''로 섞어 두고, 부모에게는 항상
// 채워진 URL만 내보낸다. 덕분에 저장/발행 경로(publish.ts·editor/page.tsx 등)가 받는
// 값은 예전과 똑같은 string[] 그대로다.
const LOADING_CELL = '\u0000uploading' // 실제 URL과 절대 겹치지 않는 로딩 자리 표식(화면에만 존재)

// 드래그 짐칸 구분용 MIME. 파일('Files')·사진 이동·블록 팔레트 세 종류가 같은 캔버스 위를
// 오가므로, 각 드롭 대상이 types 만 보고 "내 것인지" 즉시 판별할 수 있게 나눠 둔다.
const IMAGE_DRAG_MIME = 'application/x-bc-image'
const PALETTE_DRAG_MIME = 'application/x-bc-palette'
const hasType = (e: React.DragEvent, mime: string) => Array.from(e.dataTransfer?.types || []).includes(mime)

// 칸 수에 따라 3열/2열을 섞어 빈틈 없이 채우는 배치 규칙 (기존 로직 그대로)
function getGridFlexBasis(i: number, total: number) {
  if (total === 1) return '100%'
  const remainder = total % 3
  if (remainder === 0) return '31.5%'
  if (remainder === 2) return i >= total - 2 ? '48%' : '31.5%'
  return i >= total - 4 ? '48%' : '31.5%' // remainder === 1
}

// values 를 at 지점부터 차례로 놓는다. 그 자리가 빈 칸이면 채우고, 아니면 앞에 새 칸을 끼운다.
// → 사진 여러 장을 한 번에 놓으면 그만큼 칸이 자동으로 생기고, 미리 만들어 둔 빈 칸은 먼저 채워진다.
function placeCells(cells: string[], values: string[], at: number) {
  const next = [...cells]
  let i = Math.max(0, Math.min(at, next.length))
  for (const v of values) {
    if (next[i] === '') next[i] = v
    else next.splice(i, 0, v)
    i++
  }
  return next
}

function ImageGridWidget({ widgetId, urls, display = 'grid', onChange, onDisplayChange, onTakeImageFrom, onSelectBlock, onSplitImages }: { widgetId: string, urls: string[], display?: 'grid' | 'slider', onChange: (urls: string[]) => void, onDisplayChange: (d: 'grid' | 'slider') => void, onTakeImageFrom: (fromWidgetId: string, urlIndex: number, url: string) => void, onSelectBlock: () => void, onSplitImages: (imgUrls: string[]) => void }) {
  const [cells, setCells] = useState<string[]>(() => urls || [])
  const [progress, setProgress] = useState<{ done: number, total: number, at: number } | null>(null)
  const [dropTarget, setDropTarget] = useState<number | 'block' | null>(null)
  const [dragKind, setDragKind] = useState<'file' | 'image' | null>(null)
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [slide, setSlide] = useState(0) // 슬라이드 표시 모드에서 보고 있는 장(미리보기 ↔ 썸네일 스트립 공용)

  const cellsRef = useRef(cells)
  useLayoutEffect(() => { cellsRef.current = cells }, [cells])
  const slotInput = useRef<HTMLInputElement>(null)
  const slotAt = useRef(0)

  // 초안 복원처럼 바깥에서 값이 바뀐 경우에만 로컬 배열을 갈아끼운다.
  // (우리가 올려보낸 값이 그대로 되돌아온 것이라면 빈 칸을 그대로 유지)
  const incomingKey = JSON.stringify(urls || [])
  const [previousIncomingKey, setPreviousIncomingKey] = useState(incomingKey)
  if (incomingKey !== previousIncomingKey) {
    setPreviousIncomingKey(incomingKey)
    const incoming = urls || []
    if (cells.filter(Boolean).join('\n') !== incoming.join('\n')) setCells(incoming)
  }

  const commit = (next: string[]) => {
    cellsRef.current = next
    setCells(next)
    onChange(next.filter(Boolean))
  }

  const busy = progress !== null
  const filledIdx = cells.map((c, i) => (c ? i : -1)).filter(i => i >= 0)
  const filled = filledIdx.map(i => cells[i])
  const nextAt = () => {
    const firstEmpty = cells.indexOf('')
    return firstEmpty >= 0 ? firstEmpty : cells.length
  }

  // --- 슬라이드 표시 모드: 썸네일 스트립으로 순서 바꾸기 ---
  // 순서는 '채워진 사진'끼리만 돌리고, 그리드 전용인 빈 칸은 있던 자리에 그대로 둔다.
  const reorderFilled = (from: number, to: number) => {
    const moved = arrayMove(filled, from, to)
    const next = [...cells]
    filledIdx.forEach((cellIdx, j) => { next[cellIdx] = moved[j] })
    commit(next)
  }
  const removeFilled = (j: number) => {
    commit(cells.filter((_, i) => i !== filledIdx[j]))
    // 앞쪽 장을 지우면 보던 사진이 한 칸 당겨진다 — 그 사진을 계속 보여 준다
    setSlide(s => Math.max(0, Math.min(j < s ? s - 1 : s, filled.length - 2)))
  }

  const uploadFiles = async (input: FileList | File[] | null, at: number) => {
    const all = Array.from(input || [])
    const files = all.filter(f => f.type.startsWith('image/'))
    if (!files.length) {
      if (all.length) alert('이미지 파일만 올릴 수 있습니다.')
      return
    }

    setProgress({ done: 0, total: files.length, at })
    const uploaded: string[] = []

    for (const file of files) {
      const formData = new FormData()
      formData.append('file', file)

      try {
        const response = await fetch('/api/upload', {
          method: 'POST',
          body: formData,
        })
        if (!response.ok) {
          const errorData = await response.json().catch(() => null)
          throw new Error(errorData?.error || '이미지 업로드에 실패했습니다.')
        }
        const data = await response.json()
        if (data.url) { uploaded.push(data.url); trackSessionUpload(data.url) }
      } catch (err) {
        console.error(err)
        alert(err instanceof Error ? err.message : '이미지 업로드에 실패했습니다.')
      }
      setProgress(p => (p ? { ...p, done: p.done + 1 } : p))
    }

    setProgress(null)
    // 업로드가 도는 동안 칸이 바뀌었을 수 있으니 최신 배열(ref) 기준으로 배치한다.
    if (uploaded.length) {
      commit(placeCells(cellsRef.current, uploaded, at))
      onSelectBlock() // 사진이 들어간 블록을 선택하고 그 자리로 데려간다
    }
  }

  // "한 장씩 따로" — 올린 사진을 이 그리드에 모으지 않고 블록으로 쪼개 달라고 부모에 넘긴다
  const uploadAsSeparateBlocks = async (input: FileList | File[] | null) => {
    const all = Array.from(input || [])
    const files = all.filter(f => f.type.startsWith('image/'))
    if (!files.length) {
      if (all.length) alert('이미지 파일만 올릴 수 있습니다.')
      return
    }
    setProgress({ done: 0, total: files.length, at: 0 })
    const uploaded: string[] = []
    for (const file of files) {
      const formData = new FormData()
      formData.append('file', file)
      try {
        const response = await fetch('/api/upload', { method: 'POST', body: formData })
        if (!response.ok) {
          const errorData = await response.json().catch(() => null)
          throw new Error(errorData?.error || '이미지 업로드에 실패했습니다.')
        }
        const data = await response.json()
        if (data.url) { uploaded.push(data.url); trackSessionUpload(data.url) }
      } catch (err) {
        console.error(err)
        alert(err instanceof Error ? err.message : '이미지 업로드에 실패했습니다.')
      }
      setProgress(p => (p ? { ...p, done: p.done + 1 } : p))
    }
    setProgress(null)
    if (uploaded.length) onSplitImages(uploaded)
  }

  // --- 빈 칸(자리표시자) 조작: 저장값이 안 바뀌므로 onChange 를 부르지 않는다 ---
  const addSlot = (at?: number) => setCells(prev => {
    const next = [...prev]
    next.splice(at ?? next.length, 0, '')
    return next
  })
  const removeSlot = (idx: number) => setCells(prev => prev.filter((c, i) => !(i === idx && !c)))

  const openSlotPicker = (idx: number) => {
    slotAt.current = idx
    slotInput.current?.click()
  }

  // --- 드래그&드롭 ---
  // 받아 주는 짐은 세 가지: 로컬 파일 / 다른 이미지 블록에서 건너온 사진 / 내 블록 안 순서 변경
  const isFileDrag = (e: React.DragEvent) => hasType(e, 'Files')
  const isImageDrag = (e: React.DragEvent) => hasType(e, IMAGE_DRAG_MIME)

  // 다른 블록에서 끌어온 사진을 at 자리에 받고, 원래 블록에서는 빼 달라고 부모에 알린다.
  const adoptImage = (e: React.DragEvent, at: number) => {
    let payload: unknown = null
    try { payload = JSON.parse(e.dataTransfer.getData(IMAGE_DRAG_MIME) || 'null') } catch { /* 남의 드래그 */ }
    if (!payload || typeof payload !== 'object' || !('url' in payload) || typeof payload.url !== 'string' ||
      !('widgetId' in payload) || typeof payload.widgetId !== 'string' || payload.widgetId === widgetId ||
      !('urlIndex' in payload) || typeof payload.urlIndex !== 'number') return
    commit(placeCells(cellsRef.current, [payload.url], at))
    onTakeImageFrom(payload.widgetId, payload.urlIndex, payload.url)
  }

  const onBlockDragOver = (e: React.DragEvent) => {
    const file = isFileDrag(e)
    if (!file && !isImageDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = file ? 'copy' : 'move'
    if (!busy) { setDropTarget('block'); setDragKind(file ? 'file' : 'image') }
  }
  const onBlockDragLeave = (e: React.DragEvent) => {
    // 자식 위로 옮겨가도 dragleave 가 뜨므로, 블록 밖으로 나간 경우만 해제
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDropTarget(null); setDragKind(null)
  }
  const onBlockDrop = (e: React.DragEvent) => {
    const file = isFileDrag(e)
    if (!file && !isImageDrag(e)) return
    e.preventDefault()
    setDropTarget(null); setDragKind(null)
    if (busy) return
    onSelectBlock() // 사진을 받은 블록이 곧 선택된 블록
    if (file) { uploadFiles(e.dataTransfer.files, nextAt()); return }
    adoptImage(e, nextAt())
  }

  const onCellDragOver = (e: React.DragEvent, idx: number) => {
    const file = isFileDrag(e)
    if (!file && !isImageDrag(e) && dragFrom === null) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = file ? 'copy' : 'move'
    if (!busy) { setDropTarget(idx); setDragKind(file ? 'file' : 'image') }
  }
  const onCellDrop = (e: React.DragEvent, idx: number) => {
    const file = isFileDrag(e)
    if (!file && !isImageDrag(e) && dragFrom === null) return
    e.preventDefault()
    e.stopPropagation()
    setDropTarget(null); setDragKind(null)
    if (busy) return
    if (file) { onSelectBlock(); uploadFiles(e.dataTransfer.files, idx); return }
    if (dragFrom !== null) { // 내 블록 안 순서 변경
      if (dragFrom !== idx) commit(arrayMove(cells, dragFrom, idx))
      setDragFrom(null)
      return
    }
    onSelectBlock() // 다른 블록에서 사진을 받아 온 블록
    adoptImage(e, idx)
  }

  // 업로드 중에는 남은 장수만큼 로딩 칸을 미리 보여 준다 (실제 배치와 같은 자리에)
  const view = progress
    ? placeCells(cells, Array.from({ length: progress.total - progress.done }, () => LOADING_CELL), progress.at)
    : cells

  return (
    <div
      data-image-grid-block
      className={`relative w-full bg-white border rounded-md p-4 shadow-sm transition-colors ${dropTarget !== null ? 'border-blue-400' : 'border-neutral-200'}`}
      onDragEnter={onBlockDragOver}
      onDragOver={onBlockDragOver}
      onDragLeave={onBlockDragLeave}
      onDrop={onBlockDrop}
    >
      {/* 파일을 블록 위(칸 바깥 여백)로 끌어왔을 때의 안내 오버레이 */}
      {dropTarget === 'block' && view.length > 0 && (
        <div className="absolute inset-0 z-20 rounded-md border-2 border-blue-400 bg-blue-500/10 flex items-center justify-center pointer-events-none">
          <span className="px-4 py-2 rounded-full bg-blue-600 text-white text-xs font-bold shadow-lg">
            {dragKind === 'image'
              ? '다른 블록의 사진을 이 그리드로 옮깁니다'
              : `놓으면 ${cells.includes('') ? '비어 있는 칸부터' : '맨 뒤에'} 차례로 채워집니다`}
          </span>
        </div>
      )}

      {/* 빈 칸 클릭용 공용 파일 선택창 */}
      <input
        ref={slotInput}
        type="file"
        multiple
        accept="image/*"
        className="hidden"
        onChange={e => {
          const files = Array.from(e.target.files || [])
          e.target.value = ''
          uploadFiles(files, slotAt.current)
        }}
      />

      {view.length === 0 && (
        <div className={`flex flex-col items-center justify-center p-12 py-16 border-2 border-dashed rounded-md transition-all ${dropTarget === 'block' ? 'border-blue-400 bg-blue-50' : 'border-neutral-300'}`}>
          <label className="flex flex-col items-center cursor-pointer group/gupload">
            <span className="bg-blue-600 text-white font-bold px-6 py-2 rounded-full mb-3 shadow group-hover/gupload:scale-105 transition-transform">+ 이 그리드에 사진 담기</span>
            <span className="text-xs text-neutral-400 font-medium text-center">
              파일을 이 영역에 끌어다 놓아도 됩니다 · 여러 장이면 한 그리드 안에 칸이 나뉘어요 (로컬 드라이브 저장)
            </span>
            <input type="file" multiple accept="image/*" className="hidden" onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; uploadFiles(files, nextAt()) }} disabled={busy} />
          </label>

          {/* 한 장짜리 블록을 쭉 쌓는 방식 — 블록을 손으로 하나씩 만들 필요가 없다 */}
          <label className={`mt-5 text-[11px] font-bold text-blue-600 hover:text-blue-700 underline underline-offset-4 transition-colors ${busy ? 'opacity-40' : 'cursor-pointer'}`}>
            사진 여러 장을 ‘한 장당 블록 1개’로 나눠 올리기
            <input type="file" multiple accept="image/*" className="hidden" onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; uploadAsSeparateBlocks(files) }} disabled={busy} />
          </label>
          <button
            type="button"
            onClick={() => addSlot()}
            className="mt-2.5 text-[11px] font-bold text-neutral-400 hover:text-blue-600 underline underline-offset-4 transition-colors"
          >
            먼저 빈 칸을 만들고 한 장씩 채우기
          </button>
        </div>
      )}

      {view.length > 0 && (
        <div className="flex flex-col gap-4">
          {/* 표시 방식 토글: 그리드 격자 ↔ 좌우 슬라이드 (발행 페이지 렌더 방식 결정) */}
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black text-neutral-400 uppercase tracking-widest select-none">표시 방식</span>
            <div className="flex gap-1 bg-neutral-100 p-1 rounded-full border border-neutral-200 select-none">
              <button
                type="button"
                onClick={() => onDisplayChange('grid')}
                className={`px-3 py-1 text-[11px] font-bold rounded-full transition-all cursor-pointer ${display !== 'slider' ? 'bg-white text-blue-600 border border-neutral-200 shadow-sm' : 'text-neutral-400 hover:text-neutral-600'}`}
              >
                ▦ 그리드
              </button>
              <button
                type="button"
                onClick={() => onDisplayChange('slider')}
                className={`px-3 py-1 text-[11px] font-bold rounded-full transition-all cursor-pointer ${display === 'slider' ? 'bg-white text-blue-600 border border-neutral-200 shadow-sm' : 'text-neutral-400 hover:text-neutral-600'}`}
              >
                ▶ 슬라이드
              </button>
            </div>
          </div>

          {display === 'slider' ? (
            <div className="flex flex-col gap-3">
              {/* 발행 페이지와 동일한 슬라이더 컴포넌트로 실시간 미리보기 — 아래 썸네일 스트립과 같은 장을 본다 */}
              <ImageSliderView images={filled} height={420} index={slide} onIndexChange={setSlide} />
              <p className="text-[10px] text-neutral-400 font-medium text-center select-none">
                발행 페이지에서 좌우로 넘겨보는 슬라이드로 표시됩니다
                {cells.includes('') && ' · 빈 칸은 그리드 전용이라 여기선 숨겨집니다'}
              </p>
              <SlideReorderStrip
                images={filled}
                active={slide}
                onActiveChange={setSlide}
                onReorder={reorderFilled}
                onRemove={removeFilled}
                disabled={busy}
              />
            </div>
          ) : (
          <div className="flex flex-wrap gap-1.5 w-full">
            {view.map((cell, idx) => {
              const isLoading = cell === LOADING_CELL
              const isEmpty = cell === ''
              const isTarget = dropTarget === idx && dragFrom !== idx
              const basis = getGridFlexBasis(idx, view.length)

              return (
                <div
                  key={idx}
                  className={`relative group/gimg overflow-hidden flex-grow rounded-sm transition-all ${isTarget ? 'ring-2 ring-blue-500 ring-offset-1' : ''} ${dragFrom === idx ? 'opacity-40' : ''}`}
                  style={{ flexBasis: basis }}
                  draggable={!isLoading && !isEmpty && !busy}
                  onDragStart={e => {
                    setDragFrom(idx)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', String(idx))
                    // 다른 이미지 블록도 받을 수 있게 출처를 함께 실어 보낸다.
                    // urlIndex 는 빈 칸을 뺀 '저장값 기준' 위치 (원본 블록에서 지울 때 씀)
                    e.dataTransfer.setData(IMAGE_DRAG_MIME, JSON.stringify({
                      widgetId,
                      url: cell,
                      urlIndex: cells.slice(0, idx).filter(Boolean).length,
                    }))
                  }}
                  onDragEnd={() => { setDragFrom(null); setDropTarget(null); setDragKind(null) }}
                  onDragOver={e => onCellDragOver(e, idx)}
                  onDrop={e => onCellDrop(e, idx)}
                >
                  {isLoading ? (
                    <div className="w-full aspect-video bg-neutral-50 border border-neutral-200 rounded-sm flex flex-col items-center justify-center gap-2">
                      <div className="w-5 h-5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                      <span className="text-[10px] font-bold text-blue-500">업로드 중</span>
                    </div>
                  ) : isEmpty ? (
                    <button
                      type="button"
                      onClick={() => openSlotPicker(idx)}
                      className={`w-full aspect-video border-2 border-dashed rounded-sm flex flex-col items-center justify-center gap-1 transition-all ${isTarget ? 'border-blue-500 bg-blue-50' : 'border-neutral-300 hover:border-blue-300 hover:bg-blue-50/50'}`}
                    >
                      <span className="text-xl font-black text-neutral-300">＋</span>
                      <span className="text-[10px] font-bold text-neutral-400">{idx + 1}번 칸 · 클릭 또는 드래그</span>
                    </button>
                  ) : view.length === 1 ? (
                    <Image unoptimized width={640} height={480} src={cell} alt="Uploaded block" draggable={false} className="w-full h-auto block mx-auto" />
                  ) : (
                    <Image unoptimized width={640} height={360} src={cell} alt="Uploaded block" draggable={false} className="w-full h-full aspect-video object-cover block mx-auto transition-all duration-500 group-hover/gimg:scale-105" />
                  )}

                  {!isLoading && !busy && (
                    <>
                      <button
                        onClick={() => (isEmpty ? removeSlot(idx) : commit(cells.filter((_, i) => i !== idx)))}
                        title={isEmpty ? '빈 칸 없애기' : '사진 삭제'}
                        className={`absolute bg-red-500/90 text-white rounded-full opacity-0 group-hover/gimg:opacity-100 transition-opacity flex items-center justify-center font-bold shadow-md z-10 ${isEmpty ? 'top-1.5 right-1.5 w-6 h-6 text-[10px]' : 'top-3 right-3 w-8 h-8 text-sm'}`}
                      >
                        ✕
                      </button>
                      {!isEmpty && (
                        <button
                          onClick={() => addSlot(idx + 1)}
                          title="이 사진 뒤에 빈 칸 만들기"
                          className="absolute top-3 right-12 bg-neutral-900/70 hover:bg-blue-600 text-white w-8 h-8 rounded-full opacity-0 group-hover/gimg:opacity-100 transition-all flex items-center justify-center font-bold text-sm shadow-md z-10"
                        >
                          ＋
                        </button>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-neutral-100 mt-2">
            <p className="text-[10px] text-neutral-400 font-medium select-none">
              {display === 'slider'
                ? '파일을 블록 위로 끌어다 놓으면 슬라이드 뒤에 추가됩니다'
                : '파일을 칸 위로 끌어다 놓으면 그 자리에 · 사진끼리 끌어서 순서 변경 · 다른 이미지 블록으로도 끌어 옮길 수 있어요'}
            </p>
            <div className="flex items-center gap-3 shrink-0">
              {display !== 'slider' && (
                <button
                  type="button"
                  onClick={() => addSlot()}
                  disabled={busy}
                  className="text-xs font-bold text-neutral-400 hover:text-blue-600 disabled:opacity-40 transition-colors uppercase tracking-wide"
                >
                  ＋ 빈 칸 추가
                </button>
              )}
              <label className={`text-xs font-bold text-blue-600 hover:underline uppercase tracking-wide ${busy ? 'opacity-40' : 'cursor-pointer'}`}>
                + 사진 추가 연동
                <input type="file" multiple accept="image/*" className="hidden" onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; uploadFiles(files, nextAt()) }} disabled={busy} />
              </label>
            </div>
          </div>
        </div>
      )}

      {progress && (
        <div className="text-center py-4 text-xs font-bold text-blue-500">
          이미지 업로드 중... {progress.done}/{progress.total}
        </div>
      )}
    </div>
  )
}

// -------------------------------------------------------------
// Video / Audio Component (1GB Limit)
// -------------------------------------------------------------
function MediaWidget({ url, onChange }: { url: Widget['content'], onChange: (url: string) => void }) {
  const [uploading, setUploading] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  // Extremely safe URL normalization defensively
  const safeUrl = (() => {
    if (!url) return ''
    if (typeof url === 'object') {
      return !Array.isArray(url) ? url.url || url.html || '' : ''
    }
    if (typeof url === 'string') {
      const trimmed = url.trim()
      if (trimmed === '[object Object]') {
        return ''
      }
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed)
          return parsed.url || parsed.html || trimmed
        } catch {
          return trimmed
        }
      }
      return trimmed
    }
    return String(url)
  })()

  const [inputUrl, setInputUrl] = useState(safeUrl || '')
  const [isEditing, setIsEditing] = useState(!safeUrl)

  // Sync state if url changes externally (e.g., loaded draft)
  const [previousUrl, setPreviousUrl] = useState(safeUrl)
  if (previousUrl !== safeUrl) {
    setPreviousUrl(safeUrl)
    setInputUrl(safeUrl)
    setIsEditing(!safeUrl)
  }

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return
    const file = e.target.files[0]

    // Client Side Size Check (1GB)
    if (file.size > 1024 * 1024 * 1024) {
      setErrorMsg('용량이 1GB를 초과하는 파일은 업로드할 수 없습니다.')
      return
    }

    setErrorMsg('')
    setUploading(true)
    const formData = new FormData()
    formData.append('file', file)

    try {
      const response = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      })
      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || '업로드에 실패했습니다.')
      }
      const data = await response.json()
      if (data.url) {
        trackSessionUpload(data.url)
        onChange(data.url)
        setIsEditing(false)
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '업로드 중 오류가 발생했습니다.')
      console.error(err)
    }
    setUploading(false)
  }

  const applyUrl = () => {
    const trimmed = inputUrl.trim()
    if (!trimmed) return
    onChange(trimmed)
    setIsEditing(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      applyUrl()
    }
  }

  const handleEditStart = () => {
    setInputUrl(safeUrl)
    setIsEditing(true)
  }

  const isAudio = safeUrl && safeUrl.match(/\.(mp3|wav|ogg)$/i)
  const isExternalVideo = safeUrl && !isAudio && (
    safeUrl.includes('youtube.com') ||
    safeUrl.includes('youtu.be') ||
    safeUrl.includes('vimeo.com') ||
    safeUrl.includes('twitch.tv')
  )

  useEffect(() => {
    logger.debug('[MediaWidget] Raw URL Prop:', url)
    logger.debug('[MediaWidget] Safe Extracted URL:', safeUrl)
    logger.debug('[MediaWidget] isExternalVideo Evaluated:', isExternalVideo)
    logger.debug('[MediaWidget] isAudio Evaluated:', isAudio)
  }, [url, safeUrl, isExternalVideo, isAudio])

  return (
    <div className="w-full bg-white border border-neutral-200 rounded-md p-4 shadow-sm">
      {isEditing ? (
        <div className="w-full flex flex-col md:flex-row items-stretch gap-6 min-h-[220px]">
          {/* Left Column: Local Media File Upload */}
          <label className="flex-1 flex flex-col items-center justify-center p-6 border-2 border-dashed border-neutral-200 hover:border-red-300 rounded-xl cursor-pointer hover:bg-red-50/20 transition-all group/mupload relative">
            <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mb-3 group-hover/mupload:scale-110 transition-transform shadow-inner">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-6 h-6">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 3 3m-3-3v12" />
              </svg>
            </div>
            <span className="text-sm font-bold text-neutral-700 mb-1 group-hover/mupload:text-red-600 transition-colors">📁 로컬 미디어 파일 업로드</span>
            <span className="text-[11px] text-neutral-400 font-medium text-center leading-normal">
              MP4, WEBM, MP3 파일<br />(최대 1GB 제한)
            </span>
            <input type="file" accept="video/*,audio/*" className="hidden" onChange={handleUpload} disabled={uploading} />
          </label>

          {/* Divider */}
          <div className="flex md:flex-col items-center justify-center gap-3 py-2 md:py-0">
            <div className="h-[1px] md:h-12 w-12 md:w-[1px] bg-neutral-200" />
            <span className="text-xs font-extrabold text-neutral-400 bg-neutral-50 px-2 py-1 rounded-full border border-neutral-100 uppercase tracking-wider select-none">또는</span>
            <div className="h-[1px] md:h-12 w-12 md:w-[1px] bg-neutral-200" />
          </div>

          {/* Right Column: YouTube & Streaming Link Paste */}
          <div className="flex-1 flex flex-col justify-center p-6 bg-slate-50/50 border border-neutral-100 rounded-xl">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-6 h-6 rounded bg-rose-100 text-rose-600 flex items-center justify-center text-xs">
                ▶
              </div>
              <span className="text-sm font-bold text-neutral-700">스트리밍 주소 연동</span>
            </div>
            <p className="text-[11px] text-neutral-400 font-medium leading-normal mb-3">
              유튜브, 비메오, 트위치 등 스트리밍 주소를 입력하면 실시간 플레이어로 재생됩니다.
            </p>
            
            <div className="flex gap-2">
              <input
                type="text"
                value={inputUrl}
                onChange={e => setInputUrl(e.target.value)}
                onKeyDown={handleKeyDown}
                className="flex-1 border border-neutral-300 bg-white text-neutral-900 placeholder:text-neutral-400 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500 transition-all shadow-inner"
                placeholder="https://www.youtube.com/watch?v=..."
              />
              <button
                onClick={applyUrl}
                className="bg-red-600 text-white font-extrabold text-xs px-4 py-2 rounded-lg shadow-sm hover:bg-red-700 transition-all active:scale-95 shrink-0"
              >
                연동
              </button>
            </div>
            
            {safeUrl && (
              <button
                onClick={() => setIsEditing(false)}
                className="mt-3 text-[10px] font-bold text-neutral-400 hover:text-neutral-600 self-end transition-colors"
              >
                취소하고 돌아가기
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center w-full relative group/mprev">
          {isAudio ? (
            <audio src={safeUrl} controls className="w-full max-w-md my-6 outline-none rounded" />
          ) : isExternalVideo ? (
            <div className="w-full aspect-video rounded-lg overflow-hidden bg-black shadow-md border border-neutral-800 relative">
              <ReactPlayer src={safeUrl} width="100%" height="100%" controls />
            </div>
          ) : (
            <video src={safeUrl} controls className="w-full h-auto max-h-[800px] bg-black rounded shadow" />
          )}

          {/* Interactive Overlay when hovering over the preview */}
          <div className="absolute inset-0 z-10 hover:bg-black/5 transition-colors cursor-pointer rounded-lg" onClick={handleEditStart}>
            <div className="absolute top-3 right-3 opacity-0 group-hover/mprev:opacity-100 transition-opacity">
              <button className="bg-white/95 border border-neutral-200 text-neutral-700 text-[11px] font-extrabold px-3 py-1.5 rounded-full shadow-md hover:bg-white hover:text-red-600 transition-all flex items-center gap-1.5 active:scale-95">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-3.5 h-3.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
                </svg>
                미디어 교체 / 링크 수정
              </button>
            </div>
          </div>
        </div>
      )}

      {errorMsg && <div className="mt-2 mb-2 text-xs text-red-500 font-bold text-center">{errorMsg}</div>}

      {uploading && <div className="text-center py-4 text-xs font-bold text-red-500 animate-pulse">대용량 미디어 업로드 중... 창을 닫지 마세요.</div>}
    </div>
  )
}

// -------------------------------------------------------------
// Embed Component (iFrame)
// -------------------------------------------------------------
function EmbedWidget({ code, onChange }: { code: Widget['content'], onChange: (code: string) => void }) {
  // code가 객체로 넘어올 경우(예: { html: "..." })를 위한 방어형 복원 로직
  const safeCode = typeof code === 'string'
    ? code
    : (code && typeof code === 'object' && !Array.isArray(code) && code.html)
      ? code.html
      : ''

  const [inputCode, setInputCode] = useState(safeCode || '')
  const [isEditing, setIsEditing] = useState(!safeCode)

  const applyEmbed = () => {
    onChange(inputCode.trim())
    setIsEditing(false)
  }

  // Detect Tweet URL
  const tweetMatch = safeCode?.match(/twitter\.com\/.*\/status\/(\d+)|x\.com\/.*\/status\/(\d+)/)
  const tweetId = tweetMatch ? (tweetMatch[1] || tweetMatch[2]) : null

  // Detect general Video URL (YouTube, Vimeo, etc)
  const isVideoUrl = safeCode && !safeCode.includes('<iframe') && !tweetId && (safeCode.includes('youtube.com') || safeCode.includes('youtu.be') || safeCode.includes('vimeo.com') || safeCode.includes('twitch.tv'))

  return (
    <div className="w-full bg-white border border-neutral-200 rounded-md p-4 shadow-sm flex flex-col items-center">
      {isEditing ? (
        <div className="w-full flex flex-col gap-3">
          <h4 className="text-sm font-bold text-neutral-700 uppercase">🔗 링크 / 임베드 삽입</h4>
          <p className="text-xs text-neutral-500">X(트위터), YouTube 링크를 붙여넣거나 &lt;iframe&gt; 코드를 직접 입력하세요.</p>
          <textarea
            value={inputCode}
            onChange={e => setInputCode(e.target.value)}
            rows={3}
            className="w-full border border-neutral-300 bg-slate-50 text-neutral-900 placeholder:text-neutral-400 rounded p-3 text-sm focus:outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500 shadow-inner"
            placeholder="https://x.com/username/status/123456789 또는 유튜브 링크"
          />
          <div className="flex justify-end gap-2 mt-2">
            {safeCode && <button onClick={() => setIsEditing(false)} className="text-xs font-bold text-neutral-500 hover:text-neutral-800 py-2 px-4 transition-colors">취소</button>}
            <button onClick={applyEmbed} className="bg-purple-600 text-white font-bold text-xs py-2 px-6 rounded shadow hover:bg-purple-700 transition-colors">적용하기</button>
          </div>
        </div>
      ) : (
        <div className="w-full relative group/eprev">
          <div className="w-full flex justify-center bg-neutral-50 rounded p-4 py-6 overflow-hidden min-h-[100px]">
            {tweetId ? (
              <div className="light w-full max-w-lg flex justify-center pointer-events-none">
                <Tweet id={tweetId} />
              </div>
            ) : isVideoUrl ? (
              <div className="w-full max-w-3xl aspect-video relative pointer-events-none">
                  <ReactPlayer src={safeCode} width="100%" height="100%" controls />
              </div>
            ) : (
              <div className="w-full flex justify-center pointer-events-none" dangerouslySetInnerHTML={{ __html: typeof window !== 'undefined' ? sanitizeRichHtml(safeCode) : safeCode }} />
            )}
          </div>

          {/* Interactive Overlay to prevent accidental clicks while dragging, but allow editing */}
          <div className="absolute inset-0 z-10 hover:bg-black/5 transition-colors cursor-pointer" onClick={() => setIsEditing(true)}>
            <div className="absolute top-2 right-2 opacity-0 group-hover/eprev:opacity-100 transition-opacity">
              <button className="bg-white/90 border border-neutral-200 text-neutral-700 text-xs font-bold px-3 py-1 rounded shadow-md hover:bg-white transition-colors">
                코드/링크 수정
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// -------------------------------------------------------------
// Onboarding Creator Guide Accordion Definitions
// -------------------------------------------------------------
interface GuideAccordionItem {
  id: number
  title: string
  subtitle: string
  description: string
  icon: string
  badge: string
  renderVisual: () => React.ReactNode
}

const CursorSvg = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" className="drop-shadow-md select-none pointer-events-none">
    <path d="M4 4L12 20L15 15L20 12L4 4Z" fill="#3b82f6" stroke="#ffffff" strokeWidth="2" strokeLinejoin="round" />
  </svg>
)

const GUIDE_ACCORDIONS: GuideAccordionItem[] = [
  {
    id: 0,
    title: "1. 블록 순서 정렬",
    subtitle: "드래그 핸들(⠿)을 끌어 상하 순서를 교체합니다.",
    description: "각 블록 좌측 상단의 ⠿ 드래그 영역을 마우스로 잡고 위아래로 끌어다 놓아 순서를 스왑 정렬할 수 있습니다.",
    icon: "↕",
    badge: "Drag & Drop",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col justify-center items-center gap-5 overflow-hidden select-none">
        <div className="w-60 h-10 bg-neutral-900 border border-neutral-800 rounded-lg relative block-a-anim flex items-center px-3 shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> TEXT BLOCK
          </div>
          <div className="absolute top-[-8px] right-[10px] bg-[#18181b] border border-neutral-800 rounded p-0.5 text-[6px] text-neutral-400">
            🗑
          </div>
          <div className="text-[7px] text-neutral-500 font-mono mt-1">내용을 입력하세요...</div>
        </div>
        <div className="w-60 h-10 bg-neutral-900 border border-neutral-800 rounded-lg relative block-b-anim flex items-center px-3 shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> IMAGE BLOCK
          </div>
          <div className="absolute top-[-8px] right-[10px] bg-[#18181b] border border-neutral-800 rounded p-0.5 text-[6px] text-neutral-400">
            🗑
          </div>
          <div className="text-[7px] text-neutral-500 font-mono mt-1">🖼️ 업로드된 사진 파일</div>
        </div>
        <div className="absolute mouse-grab-anim">
          <CursorSvg />
        </div>
      </div>
    )
  },
  {
    id: 1,
    title: "2. 텍스트 블록",
    subtitle: "문단을 작성하고 내용을 편집하는 기본 영역입니다.",
    description: "자유롭게 본문 글을 작성하고 엔터를 입력하여 문단을 생성하는 에디터의 가장 본질적인 텍스트 영역입니다.",
    icon: "📝",
    badge: "Text Block",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col justify-center items-center select-none">
        <div className="w-60 bg-neutral-900/60 border border-neutral-800 rounded-lg p-3 pt-4 text-left relative shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> TEXT BLOCK
          </div>
          <div className="absolute top-[-8px] right-[10px] bg-[#18181b] border border-neutral-800 rounded p-0.5 text-[6px] text-neutral-400">
            🗑
          </div>
          <div className="text-[10px] text-neutral-300 font-mono tracking-wide min-h-[16px] flex items-center mt-1">
            <span className="typing-text-anim"></span>
            <span className="w-1.5 h-3.5 bg-indigo-500 inline-block caret-blink-anim ml-0.5" />
          </div>
          <div className="w-full h-1 bg-neutral-850 rounded-full mt-2.5 opacity-60" />
          <div className="w-4/5 h-1 bg-neutral-850 rounded-full mt-1.5 opacity-40" />
        </div>
      </div>
    )
  },
  {
    id: 2,
    title: "3. 포토 그리드",
    subtitle: "여러 이미지를 올리면 격자형 그리드로 자동 배치됩니다.",
    description: "다중 이미지 업로드 시 가로 폭과 그리드 구성을 자동 계산하여 다채로운 연출을 지원하는 미디어 갤러리입니다.",
    icon: "🖼️",
    badge: "Image Grid",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex items-center justify-center select-none">
        <div className="w-60 bg-neutral-900/60 border border-neutral-800 rounded-lg p-3 pt-4 relative shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> IMAGE GRID BLOCK
          </div>
          <div className="absolute top-[-8px] right-[10px] bg-[#18181b] border border-neutral-800 rounded p-0.5 text-[6px] text-neutral-400">
            🗑
          </div>
          <div className="flex gap-2 mt-1">
            <div className="flex-1 h-14 bg-neutral-800 border border-neutral-700/50 rounded overflow-hidden relative flex items-center justify-center img-grid-anim-1">
              <span className="text-lg opacity-45">🖼️</span>
            </div>
            <div className="flex-1 h-14 bg-neutral-800 border border-neutral-700/50 rounded overflow-hidden relative flex items-center justify-center img-grid-anim-2">
              <span className="text-lg opacity-45">🖼️</span>
            </div>
            <div className="flex-1 h-14 bg-neutral-800 border border-neutral-700/50 rounded overflow-hidden relative flex items-center justify-center img-grid-anim-3">
              <span className="text-lg opacity-45">🖼️</span>
            </div>
          </div>
          <div className="text-[8px] text-neutral-500 font-bold text-center mt-2.5 uppercase tracking-wider">
            Grid Auto Layout System
          </div>
        </div>
      </div>
    )
  },
  {
    id: 3,
    title: "4. 비디오 & 오디오",
    subtitle: "미디어 파일을 스트리밍 재생하고 타임라인을 확인합니다.",
    description: "최대 1GB 대용량 MP4, MP3 파일을 에디터 내부 스토리지에 업로드하여 다이렉트 재생 플레이어로 띄웁니다.",
    icon: "▶",
    badge: "Media Widget",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex items-center justify-center select-none">
        <div className="w-60 bg-neutral-900 border border-neutral-800 rounded-lg p-3 pt-4 flex flex-col gap-2 relative shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> VIDEO BLOCK
          </div>
          <div className="absolute top-[-8px] right-[10px] bg-[#18181b] border border-neutral-800 rounded p-0.5 text-[6px] text-neutral-400">
            🗑
          </div>
          <div className="h-16 bg-neutral-950 border border-neutral-850 rounded relative flex items-center justify-center overflow-hidden mt-1">
            <div className="w-8 h-8 rounded-full bg-red-600 flex items-center justify-center shadow-md play-btn-anim z-10">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="white" className="ml-0.5">
                <path d="M8 5V19L19 12L8 5Z" />
              </svg>
            </div>
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
          </div>
          <div className="flex items-center gap-2">
            <div className="flex-1 h-1 bg-neutral-800 rounded-full overflow-hidden">
              <div className="h-full bg-red-600 playbar-progress-anim" />
            </div>
            <span className="text-[8px] text-neutral-400 font-mono time-count-anim" />
          </div>
        </div>
      </div>
    )
  },
  {
    id: 4,
    title: "5. 외부 링크 임베드",
    subtitle: "유튜브나 트위터 링크를 붙여넣어 화면에 삽입합니다.",
    description: "URL을 삽입하면 백엔드 샌드박스 보안 처리를 거쳐 실제 반응형 플레이어로 인터랙티브하게 변환합니다.",
    icon: "🔗",
    badge: "iFrame Embed",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex items-center justify-center select-none">
        <div className="w-60 bg-neutral-900 border border-neutral-800 rounded-lg p-2.5 pt-4 flex flex-col gap-2 relative shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> EMBED BLOCK
          </div>
          <div className="absolute top-[-8px] right-[10px] bg-[#18181b] border border-neutral-800 rounded p-0.5 text-[6px] text-neutral-400">
            🗑
          </div>
          <div className="h-6 bg-neutral-950 border border-neutral-850 rounded px-2 flex items-center text-[8px] text-neutral-400 font-mono mt-1">
            <span className="embed-type-anim"></span>
            <span className="w-1 h-2.5 bg-neutral-500 inline-block caret-blink-anim ml-0.5" />
          </div>
          <div className="h-14 bg-neutral-950 border border-neutral-850 rounded relative flex items-center justify-center">
            <div className="w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full embed-spinner-anim absolute" />
            <div className="w-full h-full bg-[#1e1e24] flex flex-col items-center justify-center gap-1.5 embed-player-anim">
              <div className="w-6 h-6 rounded-full bg-red-600 flex items-center justify-center">
                <svg width="8" height="8" viewBox="0 0 24 24" fill="white" className="ml-0.5">
                  <path d="M8 5V19L19 12L8 5Z" />
                </svg>
              </div>
              <span className="text-[7px] text-neutral-400 tracking-wider font-bold">YouTube Player Connected</span>
            </div>
          </div>
        </div>
      </div>
    )
  },
  {
    id: 5,
    title: "6. 텍스트 애니메이션",
    subtitle: "글자를 드래그하여 버블 메뉴에서 화려한 효과를 입힙니다.",
    description: "글자 범위를 드래그하면 뜨는 버블 메뉴의 ✨효과에서 타이핑·스크램블·웨이브·네온·그라데이션·롤링 등 12종의 텍스트 애니메이션을 골라 입힐 수 있습니다.",
    icon: "✨",
    badge: "Text Effects",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col items-center justify-center select-none overflow-hidden">
        <div className="absolute bg-[#222] border border-neutral-800 rounded p-1 px-1.5 flex items-center gap-1.5 shadow-xl bubble-menu-anim z-10 scale-95">
          <span className="text-[8px] text-neutral-500 font-bold px-1 py-0.5 border border-neutral-850 rounded">B</span>
          <span className="text-[8px] text-neutral-500 font-bold px-1 py-0.5 border border-neutral-850 rounded">I</span>
          <span className="text-[8px] text-indigo-400 font-bold px-1.5 py-0.5 border border-indigo-900/60 bg-indigo-950/40 rounded flex items-center gap-0.5 scale-105">
            ✨ Effect
          </span>
          <span className="text-[8px] text-neutral-500 font-bold px-1 py-0.5 border border-neutral-850 rounded">🔗</span>
        </div>
        <div className="w-60 bg-neutral-900/60 border border-neutral-800 rounded p-3 text-center relative mt-4">
          <div className="text-[10px] text-white font-bold flex items-center justify-center gap-1">
            <span>Make it</span>
            <span className="relative inline-block text-indigo-300 shimmer-effect-anim">
              <div className="absolute inset-0 bg-blue-600/30 rounded highlight-sweep-anim z-0" />
              <span className="relative z-10">Creative</span>
            </span>
          </div>
        </div>
        <div className="absolute click-menu-anim z-20">
          <CursorSvg />
        </div>
      </div>
    )
  },
  {
    id: 6,
    title: "7. 버튼 스타일 링크",
    subtitle: "박스형 버튼 링크를 추가하고 스타일을 입힙니다.",
    description: "빈 줄에서 뜨는 + 메뉴의 '버튼' 또는 글자 선택 시 버블 메뉴의 버튼 아이콘으로 박스형 버튼 링크를 만듭니다. 기본·플립·리플·리퀴드·글로우·샤인 6가지 스타일과 색상·크기를 지정할 수 있습니다.",
    icon: "⬚",
    badge: "Button Links",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col items-center justify-center select-none overflow-hidden">
        <div className="absolute bg-[#222] border border-neutral-850 rounded px-2 py-1 text-[8px] font-bold text-neutral-300 hover:text-white shadow-xl btn-tooltip-anim z-10 flex items-center gap-1">
          <span>🔗 바로가기</span>
          <span className="text-blue-400 font-extrabold">[수정]</span>
        </div>
        <div className="w-40 h-8 rounded-lg flex items-center justify-center font-bold text-[9px] text-white shadow-md cursor-pointer btn-hover-anim btn-color-anim mt-3">
          📂 포트폴리오 보러가기
        </div>
        <div className="absolute click-btn-mod-anim z-20">
          <CursorSvg />
        </div>
      </div>
    )
  },
  {
    id: 7,
    title: "8. 다단 컬럼 레이아웃",
    subtitle: "빈 줄에서 플로팅 메뉴를 열고 단 분할 레이아웃을 생성합니다.",
    description: "빈 라인 좌측에 뜨는 + 버튼을 누르고 5:5, 3:3:3 등 다단 옵션을 클릭해 화면을 분할 배치할 수 있습니다.",
    icon: "▥",
    badge: "Columns Block",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col items-center justify-center select-none overflow-hidden">
        <div className="absolute left-6 w-4 h-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-full flex items-center justify-center font-bold text-[9px] float-menu-trigger-anim cursor-pointer">
          +
        </div>
        <div className="absolute bg-[#222] border border-neutral-850 rounded-lg p-1.5 flex flex-col gap-1 shadow-2xl float-menu-options-anim z-10">
          <div className="text-[7px] text-neutral-500 font-extrabold px-1 tracking-wider uppercase mb-0.5">Split Columns</div>
          <div className="flex gap-1">
            <button className="px-1.5 py-1 text-[7px] bg-indigo-950/60 border border-indigo-900 text-indigo-300 rounded font-bold">5:5</button>
            <button className="px-1.5 py-1 text-[7px] bg-neutral-900 border border-neutral-800 text-neutral-400 rounded font-bold">3:3:3</button>
            <button className="px-1.5 py-1 text-[7px] bg-neutral-900 border border-neutral-800 text-neutral-400 rounded font-bold">3:7</button>
          </div>
        </div>
        <div className="w-60 h-10 border border-transparent rounded flex items-center justify-between gap-2 px-1 relative">
          <div className="h-full rounded border border-neutral-800/80 flex items-center justify-center col-layout-split-anim">
            <span className="text-[8px] font-mono tracking-wider font-extrabold select-none">50% COLUMN</span>
          </div>
          <div className="h-full rounded border border-neutral-800/80 flex items-center justify-center col-layout-split-anim">
            <span className="text-[8px] font-mono tracking-wider font-extrabold select-none">50% COLUMN</span>
          </div>
        </div>
        <div className="absolute click-col-menu-anim z-20">
          <CursorSvg />
        </div>
      </div>
    )
  },
  {
    id: 8,
    title: "9. 아코디언 상자 (FAQ)",
    subtitle: "질문을 클릭하면 아래로 답변 상자가 부드럽게 펼쳐집니다.",
    description: "FAQ 레이아웃이나 상세 접기/펼치기 상자가 필요할 때 질문바를 클릭해 답변 상자를 확장하여 화면을 아낄 수 있습니다.",
    icon: "📂",
    badge: "FAQ Accordion",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col justify-center items-center select-none overflow-hidden">
        <div className="w-64 bg-neutral-900 border border-neutral-800 rounded-lg overflow-hidden flex flex-col">
          <div className="bg-neutral-850 p-2.5 flex items-center justify-between text-[9px] font-bold text-white border-b border-neutral-800/80 cursor-pointer">
            <span className="flex items-center gap-1.5"><span className="text-indigo-400 font-extrabold">Q.</span> 자주 묻는 질문이 들어갑니다.</span>
            <span className="text-neutral-400 arrow-rotate-anim">▼</span>
          </div>
          <div className="bg-neutral-900 text-[8px] text-neutral-400 px-2.5 leading-relaxed font-medium faq-content-expand-anim">
            <span className="text-red-400 font-extrabold mr-1">A.</span> 아코디언 본문 텍스트 내용이 부드러운 펼침 효과와 함께 실시간 노출됩니다.
          </div>
        </div>
        <div className="absolute click-faq-anim z-20">
          <CursorSvg />
        </div>
      </div>
    )
  },
  {
    id: 9,
    title: "10. 흐르는 텍스트 (마퀴)",
    subtitle: "여러 문구가 가로로 끊김 없이 흐르는 띠를 추가합니다.",
    description: "빈 줄에서 뜨는 + 메뉴의 '마퀴'를 눌러 공지·키워드 등 여러 문구가 좌우로 무한히 흐르는 텍스트 띠를 넣습니다. 흐름 속도·방향·글꼴·색상과 표시 스타일(점 구분/알약)을 설정할 수 있습니다.",
    icon: "🔁",
    badge: "Marquee",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex items-center justify-center select-none overflow-hidden">
        <style>{`
          @keyframes guide-marquee-roll { 0% { transform: translateX(0); } 100% { transform: translateX(-50%); } }
          .guide-marquee-track { display: flex; width: max-content; animation: guide-marquee-roll 7s linear infinite; }
        `}</style>
        <div className="w-64 bg-neutral-900 border border-neutral-800 rounded-lg p-3 pt-4 relative shadow-md">
          <div className="absolute top-[-8px] left-[10px] bg-[#18181b] border border-neutral-800 rounded px-1.5 py-0.5 text-[6px] font-bold text-neutral-400 shadow-sm flex items-center gap-1">
            <span>⣿</span> MARQUEE BLOCK
          </div>
          <div
            className="relative overflow-hidden mt-1"
            style={{
              WebkitMaskImage: 'linear-gradient(to right, transparent, #000 14%, #000 86%, transparent)',
              maskImage: 'linear-gradient(to right, transparent, #000 14%, #000 86%, transparent)',
            }}
          >
            <div className="guide-marquee-track gap-4 py-1.5 text-[10px] font-bold text-indigo-300 whitespace-nowrap">
              {['공지사항', 'NEW WORK', '환영합니다', 'PORTFOLIO', '업데이트', '공지사항', 'NEW WORK', '환영합니다', 'PORTFOLIO', '업데이트'].map((t, i) => (
                <span key={i} className="inline-flex items-center"><span className="opacity-30 mr-4">•</span>{t}</span>
              ))}
            </div>
          </div>
          <div className="text-[8px] text-neutral-500 font-bold text-center mt-2 uppercase tracking-wider">Infinite Scrolling Text</div>
        </div>
      </div>
    )
  },
  {
    id: 10,
    title: "11. 발행 & 공개 설정",
    subtitle: "작성을 마치면 섹션·커버·공개 여부를 정해 발행합니다.",
    description: "우측 상단 '발행하기'를 누르면 작품을 어느 섹션에 둘지, 대표 커버 이미지, 작성일, 공개/비공개를 정할 수 있습니다. '임시 저장'으로 초안을 보관했다가 나중에 이어서 작성할 수도 있습니다.",
    icon: "🚀",
    badge: "Publish",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex items-center justify-center select-none overflow-hidden">
        <style>{`
          @keyframes guide-pub-knob { 0%,40% { transform: translateX(0); } 58%,90% { transform: translateX(14px); } 100% { transform: translateX(0); } }
          @keyframes guide-pub-track { 0%,40% { background:#3f3f46; } 58%,90% { background:#4338ca; } 100% { background:#3f3f46; } }
          @keyframes guide-pub-btn { 0%,55% { transform: scale(1); box-shadow: 0 0 0 0 rgba(79,70,229,0); } 70% { transform: scale(1.05); box-shadow: 0 0 0 6px rgba(79,70,229,0.18); } 85%,100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(79,70,229,0); } }
          .guide-pub-knob { animation: guide-pub-knob 4s infinite cubic-bezier(0.65,0,0.35,1); }
          .guide-pub-track { animation: guide-pub-track 4s infinite cubic-bezier(0.65,0,0.35,1); }
          .guide-pub-btn { animation: guide-pub-btn 4s infinite cubic-bezier(0.65,0,0.35,1); }
        `}</style>
        <div className="w-60 bg-neutral-900 border border-neutral-800 rounded-lg p-3 pt-3.5 relative shadow-md flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-extrabold text-white tracking-wide">작품 발행</span>
            <span className="text-[6px] text-neutral-500 font-mono uppercase tracking-widest">Publish</span>
          </div>
          <div className="flex items-center justify-between bg-neutral-950 border border-neutral-850 rounded px-2 py-1.5">
            <span className="text-[8px] text-neutral-400 font-bold">섹션</span>
            <span className="text-[8px] text-indigo-300 font-bold">이미지 그리드 ▾</span>
          </div>
          <div className="flex items-center justify-between bg-neutral-950 border border-neutral-850 rounded px-2 py-1.5">
            <span className="text-[8px] text-neutral-400 font-bold">공개 여부</span>
            <span className="guide-pub-track inline-flex items-center w-7 h-3.5 rounded-full px-0.5">
              <span className="guide-pub-knob w-2.5 h-2.5 rounded-full bg-white shadow" />
            </span>
          </div>
          <div className="guide-pub-btn mt-0.5 h-7 rounded-md bg-indigo-600 flex items-center justify-center text-[9px] font-extrabold text-white tracking-wide">
            🚀 발행하기
          </div>
        </div>
      </div>
    )
  },
  {
    id: 11,
    title: "12. 초안 · 자동 저장",
    subtitle: "입력을 멈추면 2초 뒤 이 브라우저에 초안이 자동 저장됩니다.",
    description: "타이핑을 멈추면 2초 뒤 초안이 자동 저장되고, 상단 '초안으로 저장' 버튼으로 수동 저장도 가능합니다. 초안은 최대 5개까지 지금 쓰는 브라우저(기기)에만 보관되며 — 다른 기기에선 안 보입니다 — 5개가 가득 찬 상태에서 새 초안을 저장하려 하면 가장 오래된 초안을 삭제할지 확인창이 뜹니다(확인 전까지는 저장되지 않아요). 발행하면 해당 초안은 자동으로 정리됩니다.",
    icon: "💾",
    badge: "Auto Save",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex flex-col justify-center items-center gap-2.5 select-none overflow-hidden">
        <div className="w-60 h-8 bg-neutral-900 border border-neutral-800 rounded-lg flex items-center justify-between px-2 shadow-md shrink-0">
          <span className="text-[6px] text-neutral-500 font-mono uppercase tracking-widest">Editor Header</span>
          <div className="flex items-center gap-1.5">
            <span className="draft-save-label-anim text-[7px] font-bold bg-neutral-950 border border-neutral-800 rounded px-1.5 py-0.5" />
            <span className="draft-badge-anim text-[7px] font-bold text-blue-300 bg-blue-950/60 border border-blue-900/50 rounded-full px-1.5 py-0.5">5/5</span>
          </div>
        </div>
        <div className="w-60 bg-neutral-900 border border-neutral-800 rounded-lg p-1.5 flex flex-col gap-1 shadow-md">
          <div className="text-[6px] text-neutral-500 font-extrabold uppercase tracking-widest px-0.5">Draft List · Max 5 · This Browser Only</div>
          <div className="draft-row-new-anim h-3.5 bg-indigo-950/50 border border-indigo-900/60 rounded px-1.5 flex items-center justify-between">
            <span className="text-[6px] text-indigo-300 font-bold">방금 저장된 새 초안</span>
            <span className="text-[6px] text-indigo-400/70 font-mono font-bold">NEW</span>
          </div>
          <div className="h-3.5 bg-neutral-950 border border-neutral-800 rounded px-1.5 flex items-center">
            <span className="text-[6px] text-neutral-400 font-bold">이미지 블록 포함 초안</span>
          </div>
          <div className="draft-row-old-anim h-3.5 bg-neutral-950 border border-neutral-800 rounded px-1.5 flex items-center justify-between">
            <span className="text-[6px] text-neutral-500 font-bold">가장 오래된 초안</span>
            <span className="text-[6px] text-red-400/80 font-mono font-bold">OLD</span>
          </div>
        </div>
      </div>
    )
  },
  {
    id: 12,
    title: "13. 블록 미니맵",
    subtitle: "우측 사이드바 미니맵에서 순서 변경과 블록 점프를 합니다.",
    description: "넓은 화면(데스크톱) 전용 우측 사이드바의 미니맵에서 카드를 드래그하면 본문 블록 순서가 그대로 함께 바뀌고, 카드를 클릭하면 해당 블록 위치로 즉시 스크롤 이동하며 보라색 링으로 하이라이트됩니다.",
    icon: "🧭",
    badge: "Navigator",
    renderVisual: () => (
      <div className="w-full h-full p-4 relative flex items-center justify-center gap-3 select-none overflow-hidden">
        <div className="w-32 flex flex-col gap-1.5">
          <div className="minimap-canvas-a-anim h-9 bg-neutral-900 border border-neutral-800 rounded flex items-center px-2 shadow-md">
            <span className="text-[6px] text-neutral-500 font-mono">📝 텍스트 블록</span>
          </div>
          <div className="minimap-canvas-b-anim h-9 bg-neutral-900 border border-neutral-800 rounded flex items-center px-2 shadow-md">
            <span className="text-[6px] text-neutral-500 font-mono">🖼️ 이미지 블록</span>
          </div>
        </div>
        <div className="w-24 bg-neutral-900 border border-neutral-800 rounded-lg p-1.5 flex flex-col gap-1.5 shadow-md">
          <div className="text-[6px] text-neutral-500 font-extrabold uppercase tracking-widest">Navigator</div>
          <div className="minimap-card-a-anim h-6 bg-neutral-950 border border-neutral-800 rounded px-1.5 flex items-center gap-1">
            <span className="text-[7px]">📝</span><span className="text-[6px] text-neutral-400 font-bold">텍스트</span>
          </div>
          <div className="minimap-card-b-anim h-6 bg-neutral-950 border border-neutral-800 rounded px-1.5 flex items-center gap-1">
            <span className="text-[7px]">🖼️</span><span className="text-[6px] text-neutral-400 font-bold">이미지</span>
          </div>
        </div>
        <div className="absolute minimap-cursor-anim z-20">
          <CursorSvg />
        </div>
      </div>
    )
  }
]

// -------------------------------------------------------------
// Main Editor Canvas
// -------------------------------------------------------------
type EditorCanvasProps = {
  creatorName: string; sectionId?: string; initialProject?: EditorProject | null;
  initialWidgets?: Widget[] | null; categories?: EditorCategory[];
}

export default function EditorCanvas(props: EditorCanvasProps) {
  const hydrated = useHydrated()
  // dnd-kit and local draft storage only initialize after browser hydration.
  return hydrated ? <EditorCanvasSession key={`${props.creatorName}:${props.initialProject?.id || 'new'}`} {...props} /> : null
}

function EditorCanvasSession({ creatorName, sectionId, initialProject, initialWidgets, categories = [] }: EditorCanvasProps) {
  const [showGuide, setShowGuide] = useState(false)
  const [isGuideClosing, setIsGuideClosing] = useState(false)
  const [guideViewMode, setGuideViewMode] = useState<'drawer' | 'modal'>('drawer')
  const [activeAccordion, setActiveAccordion] = useState<number | null>(null)
  
  // Realtime Preview Simulator States
  const [showPreview, setShowPreview] = useState(false)
  const [isPreviewClosing, setIsPreviewClosing] = useState(false)
  const [profileData, setProfileData] = useState<Awaited<ReturnType<typeof getProfileForPreviewAction>>>(null)

  // Premium System Toast Notifications
  const [toasts, setToasts] = useState<{ id: string; title: string; description: string; icon?: string }[]>([])
  const [isDraggingActive, setIsDraggingActive] = useState(false)
  const [isPublishOpen, setIsPublishOpen] = useState(false)

  const showToast = (title: string, description: string, icon?: string) => {
    const newId = crypto.randomUUID()
    const newToast = { id: newId, title, description, icon }
    setToasts(prev => [newToast, ...prev].slice(0, 3)) // Max 3 items stack

    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== newId))
    }, 3500)
  }

  useEffect(() => {
    if (creatorName) {
      getProfileForPreviewAction(creatorName)
        .then((data) => {
          if (data) setProfileData(data)
        })
        .catch((err) => console.error('[Editor] Profile fetch failed:', err))
    }
  }, [creatorName])

  // 이미지 그리드 밖(에디터 여백 등)에 파일을 놓쳐 떨어뜨리면 브라우저가 그 파일로 이동해
  // 작성 중인 초안이 통째로 날아간다. 블록이 처리하지 않은 드롭은 여기서 흡수한다.
  useEffect(() => {
    const swallow = (e: DragEvent) => {
      if (e.defaultPrevented) return // 그리드 블록이 이미 받아 간 드래그
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return
      e.preventDefault()
      if (e.type === 'dragover' && e.dataTransfer) e.dataTransfer.dropEffect = 'none'
    }
    window.addEventListener('dragover', swallow)
    window.addEventListener('drop', swallow)
    return () => {
      window.removeEventListener('dragover', swallow)
      window.removeEventListener('drop', swallow)
    }
  }, [])

  const closeGuide = () => {
    setIsGuideClosing(true)
    setTimeout(() => {
      setShowGuide(false)
      setIsGuideClosing(false)
    }, 280)
  }

  const closePreview = () => {
    setIsPreviewClosing(true)
    setTimeout(() => {
      setShowPreview(false)
      setIsPreviewClosing(false)
    }, 280)
  }

  const draftsKey = `blockcanvas_drafts_v2_${creatorName}`
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [isDirty, setIsDirty] = useState(false)

  const [draftSessionId, setDraftSessionId] = useState(() => crypto.randomUUID())
  const [draftsList, setDraftsList] = useState<Draft[]>(() => {
    try {
      const saved = localStorage.getItem(draftsKey)
      const parsed: Draft[] = saved ? JSON.parse(saved) : []
      return Array.isArray(parsed) ? parsed : []
    } catch { return [] }
  })
  const [showDrafts, setShowDrafts] = useState(false)
  const [draftWarning, setDraftWarning] = useState(false)

  const [widgets, setWidgets] = useState<Widget[]>(
    initialWidgets && initialWidgets.length > 0 ? initialWidgets : [
      { id: 'start-text', type: 'text', content: '<p>나의 새로운 작품을 설명해보세요...</p>' },
    ]
  )

  // 마지막으로 클릭/포커스한 블록. 새 블록은 항상 이 블록 바로 아래에 삽입된다.
  // (아직 아무것도 안 골랐으면 예전처럼 맨 끝에 붙는다)
  const [activeWidgetId, setActiveWidgetId] = useState<string | null>(null)

  const saveToDrafts = useCallback((ignoreLimit: boolean = false) => {
    let currentDrafts: Draft[] = []
    try {
      const saved = localStorage.getItem(draftsKey)
      if (saved) currentDrafts = JSON.parse(saved)
    } catch { }

    const existingIndex = currentDrafts.findIndex(d => d.sessionId === draftSessionId)

    // Limit check for new drafts
    if (existingIndex < 0 && currentDrafts.length >= 5 && !ignoreLimit) {
      setDraftWarning(true)
      return false
    }

    // Extract preview text
    let previewText = '새로운 작품 초안'
    const firstTextWidget = widgets.find(w => w.type === 'text')
    if (firstTextWidget && typeof firstTextWidget.content === 'string') {
      const tempDiv = document.createElement('div')
      tempDiv.innerHTML = firstTextWidget.content
      previewText = tempDiv.textContent || tempDiv.innerText || previewText
      previewText = previewText.trim().substring(0, 20) + (previewText.length > 20 ? '...' : '')
    } else if (widgets.find(w => w.type === 'image_grid')) {
      previewText = '이미지 블록 포함 초안'
    } else if (widgets.find(w => w.type === 'video')) {
      previewText = '비디오 블록 포함 초안'
    } else if (widgets.find(w => w.type === 'embed')) {
      previewText = '임베드 블록 포함 초안'
    }

    const newDraft: Draft = {
      sessionId: draftSessionId,
      projectId: initialProject?.id || null,
      updatedAt: Date.now(),
      previewText,
      widgets
    }

    if (existingIndex >= 0) {
      currentDrafts[existingIndex] = newDraft
    } else {
      currentDrafts.unshift(newDraft)
    }

    currentDrafts.sort((a, b) => b.updatedAt - a.updatedAt)
    if (currentDrafts.length > 5) currentDrafts = currentDrafts.slice(0, 5)

    localStorage.setItem(draftsKey, JSON.stringify(currentDrafts))
    setDraftsList(currentDrafts)
    return true
  }, [draftSessionId, draftsKey, initialProject?.id, widgets])

  // Auto-save tracking
  useEffect(() => {
    if (!isDirty) return

    const timer = setTimeout(() => {
      saveToDrafts()
    }, 2000) // Auto-save after 2s of inactivity

    return () => clearTimeout(timer)
  }, [saveToDrafts, isDirty])

  // Prevent leaving if dirty
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isDirty])

  const handleManualSave = () => {
    const saved = saveToDrafts()
    if (!saved) return // Cancelled by user
    setSaveStatus('saving')
    setIsDirty(false)
    setTimeout(() => {
      setSaveStatus('saved')
      showToast('임시 초안 저장 완료', '방금 전 • 로컬 세션에 안전하게 백업되었습니다!', '💾')
    }, 300)
    setTimeout(() => setSaveStatus('idle'), 2000)
  }

  const loadDraft = (draft: Draft) => {
    setWidgets(draft.widgets)
    setDraftSessionId(draft.sessionId)
    setIsDirty(false)
    setShowDrafts(false)
  }

  const deleteDraft = (sessionIdToDelete: string) => {
    try {
      const saved = localStorage.getItem(draftsKey)
      if (saved) {
        let currentDrafts = JSON.parse(saved) as Draft[]
        currentDrafts = currentDrafts.filter(d => d.sessionId !== sessionIdToDelete)
        localStorage.setItem(draftsKey, JSON.stringify(currentDrafts))
        setDraftsList(currentDrafts)
        if (currentDrafts.length === 0) {
          setShowDrafts(false)
        }
      }
    } catch { }
  }

  const removeCurrentDraft = () => {
    try {
      const saved = localStorage.getItem(draftsKey)
      if (saved) {
        let currentDrafts = JSON.parse(saved) as Draft[]
        currentDrafts = currentDrafts.filter(d => d.sessionId !== draftSessionId)
        localStorage.setItem(draftsKey, JSON.stringify(currentDrafts))
        setDraftsList(currentDrafts)
      }
    } catch { }
  }

  // dnd-kit sensors
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const sidebarSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 3 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (over && active.id !== over.id) {
      setIsDirty(true)
      setWidgets((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id)
        const newIndex = items.findIndex((i) => i.id === over.id)
        return arrayMove(items, oldIndex, newIndex)
      })
    }
  }

  const handleSidebarDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (over && active.id !== over.id) {
      setIsDirty(true)
      setWidgets((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id)
        const newIndex = items.findIndex((i) => i.id === over.id)
        return arrayMove(items, oldIndex, newIndex)
      })
      showToast('레이아웃 순서 변경됨', '방금 전 • 블록 배치가 실시간으로 업데이트되었습니다!', '🧩')
    }
  }

  // 새 블록으로 시선을 옮겨 준다 (선택 아래·드롭 위치에 생기면 화면 밖일 수 있으므로)
  const focusWidget = (id: string) => {
    setTimeout(() => {
      const el = document.getElementById(`widget-card-${id}`)
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('ring-4', 'ring-blue-500/40', 'ring-offset-2')
      setTimeout(() => el.classList.remove('ring-4', 'ring-blue-500/40', 'ring-offset-2'), 1300)
    }, 60)
  }

  const addWidgetAt = (type: WidgetType, index: number) => {
    setIsDirty(true)
    const newId = crypto.randomUUID()
    const newWidget: Widget = { id: newId, type, content: type === 'text' ? '' : type === 'image_grid' ? [] : '' }
    const at = Math.max(0, Math.min(index, widgets.length))

    setWidgets(prev => {
      const i = Math.max(0, Math.min(index, prev.length))
      return [...prev.slice(0, i), newWidget, ...prev.slice(i)]
    })
    // 만들자마자 선택 상태로 — 다음 블록이 이 아래로 이어 붙는다
    setActiveWidgetId(newId)
    focusWidget(newId)

    const where = at >= widgets.length ? '맨 아래에 배치되었습니다!' : `${at + 1}번째 자리에 배치되었습니다!`
    if (type === 'text') {
      showToast('텍스트 블록 추가됨', `방금 전 • 텍스트 블록이 ${where}`, '📝')
    } else if (type === 'image_grid') {
      showToast('포토 그리드 추가됨', `방금 전 • 이미지 그리드 위젯이 ${where}`, '🖼️')
    } else if (type === 'video') {
      showToast('미디어 위젯 추가됨', `방금 전 • 비디오/오디오 위젯이 ${where}`, '▶')
    } else if (type === 'embed') {
      showToast('외부 임베드 추가됨', `방금 전 • iframe 임베드 링크가 ${where}`, '🔗')
    }
  }

  // 클릭 추가: 선택된 블록 바로 아래 (선택이 없으면 맨 끝)
  const addWidget = (type: WidgetType) => {
    const i = widgets.findIndex(w => w.id === activeWidgetId)
    addWidgetAt(type, i < 0 ? widgets.length : i + 1)
  }

  // 미니맵 한 칸 이동 (Shift = 맨 끝까지)
  const moveWidget = (id: string, dir: -1 | 1, toEdge: boolean) => {
    setWidgets(prev => {
      const i = prev.findIndex(w => w.id === id)
      if (i < 0) return prev
      const j = toEdge ? (dir < 0 ? 0 : prev.length - 1) : i + dir
      if (j < 0 || j >= prev.length || j === i) return prev
      setIsDirty(true)
      return arrayMove(prev, i, j)
    })
  }

  // 다른 이미지 블록이 이 블록의 사진을 가져갔다 → 원본에서 제거
  const takeImageFromWidget = (fromWidgetId: string, urlIndex: number, url: string) => {
    setIsDirty(true)
    setWidgets(prev => prev.map(w => {
      if (w.id !== fromWidgetId || w.type !== 'image_grid') return w
      const arr = Array.isArray(w.content) ? (w.content as string[]) : []
      // urlIndex 가 어긋났으면(그 사이 편집 등) URL 로 다시 찾는다
      const i = arr[urlIndex] === url ? urlIndex : arr.indexOf(url)
      if (i < 0) return w
      return { ...w, content: arr.filter((_, k) => k !== i) }
    }))
  }

  // 사진 여러 장을 "블록 1개당 1장"으로 쭉 만들어 넣는다 (한 장짜리 그리드를 손으로 만들던 작업 제거)
  const insertImageBlocks = (imgUrls: string[], at: number) => {
    if (!imgUrls.length) return
    setIsDirty(true)
    const stamp = crypto.randomUUID()
    const blocks: Widget[] = imgUrls.map((u, k) => ({ id: `${stamp}-${k}`, type: 'image_grid', content: [u], display: 'grid' }))
    setWidgets(prev => {
      const i = Math.max(0, Math.min(at, prev.length))
      return [...prev.slice(0, i), ...blocks, ...prev.slice(i)]
    })
    // 선택은 마지막 블록(다음 추가가 이어지도록), 시선은 첫 블록
    setActiveWidgetId(blocks[blocks.length - 1].id)
    focusWidget(blocks[0].id)
    showToast('사진 블록 자동 생성', `방금 전 • 사진 ${imgUrls.length}장이 각각 이미지 블록으로 만들어졌습니다!`, '🖼️')
  }

  const [bulkUpload, setBulkUpload] = useState<{ done: number, total: number } | null>(null)

  const uploadImagesAsBlocks = async (input: FileList | File[] | null, at: number) => {
    const all = Array.from(input || [])
    const files = all.filter(f => f.type.startsWith('image/'))
    if (!files.length) {
      if (all.length) showToast('올릴 수 없는 파일', '방금 전 • 이미지 파일만 블록으로 만들 수 있습니다.', '⚠️')
      return
    }
    setBulkUpload({ done: 0, total: files.length })
    const uploaded: string[] = []
    for (const file of files) {
      const formData = new FormData()
      formData.append('file', file)
      try {
        const response = await fetch('/api/upload', { method: 'POST', body: formData })
        if (!response.ok) {
          const errorData = await response.json().catch(() => null)
          throw new Error(errorData?.error || '이미지 업로드에 실패했습니다.')
        }
        const data = await response.json()
        if (data.url) { uploaded.push(data.url); trackSessionUpload(data.url) }
      } catch (err) {
        console.error(err)
        showToast('업로드 실패', `방금 전 • ${err instanceof Error ? err.message : '이미지 업로드에 실패했습니다.'}`, '⚠️')
      }
      setBulkUpload(p => (p ? { ...p, done: p.done + 1 } : p))
    }
    setBulkUpload(null)
    insertImageBlocks(uploaded, at)
  }

  // 이미지 블록이 "한 장씩 따로" 로 올린 결과를 받아 자기 뒤에 블록을 펼친다
  const splitImagesIntoBlocks = (widgetId: string, imgUrls: string[]) => {
    if (!imgUrls.length) return
    const i = widgets.findIndex(w => w.id === widgetId)
    if (i < 0) { insertImageBlocks(imgUrls, widgets.length); return }
    const cur = widgets[i]
    const curEmpty = !Array.isArray(cur.content) || cur.content.length === 0
    if (curEmpty) {
      // 지금 비어 있는 이 블록을 첫 장으로 쓰고 나머지를 뒤에 붙인다
      setIsDirty(true)
      setWidgets(prev => prev.map(w => (w.id === widgetId ? { ...w, content: [imgUrls[0]], display: 'grid' } : w)))
      insertImageBlocks(imgUrls.slice(1), i + 1)
      if (imgUrls.length === 1) showToast('사진 블록 자동 생성', '방금 전 • 사진 1장이 이미지 블록에 들어갔습니다!', '🖼️')
    } else {
      insertImageBlocks(imgUrls, i + 1)
    }
  }

  // --- 하단 커맨드 바/사이드바에서 블록을 끌어다 원하는 자리에 놓기 ---
  const [paletteDrag, setPaletteDrag] = useState<WidgetType | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  // 캔버스로 끌어온 이미지 파일 개수 (이미지 블록 위는 그쪽이 처리하므로 제외)
  const [fileDragCount, setFileDragCount] = useState<number | null>(null)

  const paletteDragProps = (type: WidgetType) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(PALETTE_DRAG_MIME, type)
      e.dataTransfer.setData('text/plain', type)
      e.dataTransfer.effectAllowed = 'copy'
      setPaletteDrag(type)
    },
    onDragEnd: () => { setPaletteDrag(null); setDropIndex(null) },
  })

  // 이미지 블록 위에 떨어지는 파일은 그 블록이 직접 처리한다(한 그리드에 모아 담기).
  // 캔버스는 그 밖의 자리만 맡아 "사진 1장 = 블록 1개"로 펼친다.
  const overImageBlock = (e: React.DragEvent) =>
    !!(e.target as HTMLElement)?.closest?.('[data-image-grid-block]')
  const countDraggedFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.items || []).filter(it => it.kind === 'file').length

  // 블록 카드의 위/아래 절반 중 어디에 있는지로 삽입 위치를 정한다
  const slotIndexFor = (e: React.DragEvent, i: number) => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientY < r.top + r.height / 2 ? i : i + 1
  }
  const canvasAccepts = (e: React.DragEvent) => {
    if (hasType(e, PALETTE_DRAG_MIME)) return 'palette' as const
    if (hasType(e, 'Files') && !overImageBlock(e)) return 'files' as const
    return null
  }

  const onSlotDragOver = (e: React.DragEvent, i: number) => {
    const kind = canvasAccepts(e)
    if (!kind) { if (hasType(e, 'Files')) { setDropIndex(null); setFileDragCount(null) } return }
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    setDropIndex(slotIndexFor(e, i))
    if (kind === 'files') setFileDragCount(countDraggedFiles(e))
  }
  const onSlotDrop = (e: React.DragEvent, i: number) => {
    const kind = canvasAccepts(e)
    if (!kind) return
    e.preventDefault()
    e.stopPropagation()
    const at = slotIndexFor(e, i)
    setDropIndex(null)
    setPaletteDrag(null)
    setFileDragCount(null)
    if (kind === 'files') { uploadImagesAsBlocks(e.dataTransfer.files, at); return }
    const type = (e.dataTransfer.getData(PALETTE_DRAG_MIME) || paletteDrag) as WidgetType
    if (type) addWidgetAt(type, at)
  }
  // 블록 밖 여백에 놓으면 맨 끝
  const onCanvasDragOver = (e: React.DragEvent) => {
    const kind = canvasAccepts(e)
    if (!kind) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDropIndex(widgets.length)
    if (kind === 'files') setFileDragCount(countDraggedFiles(e))
  }
  const onCanvasDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDropIndex(null)
    setFileDragCount(null)
  }
  const onCanvasDrop = (e: React.DragEvent) => {
    const kind = canvasAccepts(e)
    if (!kind) return
    e.preventDefault()
    setDropIndex(null)
    setPaletteDrag(null)
    setFileDragCount(null)
    if (kind === 'files') { uploadImagesAsBlocks(e.dataTransfer.files, widgets.length); return }
    const type = (e.dataTransfer.getData(PALETTE_DRAG_MIME) || paletteDrag) as WidgetType
    if (type) addWidgetAt(type, widgets.length)
  }

  const updateWidgetContent = (id: string, newContent: Widget['content']) => {
    setIsDirty(true)
    setWidgets(prev => prev.map(w => w.id === id ? { ...w, content: newContent } : w))
  }

  const updateWidgetDisplay = (id: string, display: 'grid' | 'slider') => {
    setIsDirty(true)
    setWidgets(prev => prev.map(w => w.id === id ? { ...w, display } : w))
  }

  const deleteWidget = (id: string) => {
    setIsDirty(true)
    // 선택된 블록을 지웠다면 바로 위 블록으로 선택을 넘긴다 (없으면 선택 해제 → 맨 끝에 추가)
    if (id === activeWidgetId) {
      const i = widgets.findIndex(w => w.id === id)
      setActiveWidgetId(i > 0 ? widgets[i - 1].id : null)
    }
    setWidgets(prev => prev.filter(w => w.id !== id))
    showToast('콘텐츠 블록 삭제됨', '방금 전 • 1개의 위젯이 화면에서 완전히 제거되었습니다!', '🗑')
  }


  return (
    <>
      <header className="h-14 border-b border-neutral-200 flex items-center justify-between px-6 bg-white shrink-0 shadow-sm z-40 relative">
        <div className="flex items-center gap-4">
          <Link href={`/creator/${creatorName}`} className="hover:opacity-80 transition-opacity flex items-center gap-2 group/logo">
            <Image 
              src="/logo_icon.png" 
              alt="BlockCanvas Icon" 
              width={32} 
              height={32} 
              className="h-8 w-auto object-contain group-hover/logo:rotate-12 transition-transform"
            />
            <Image 
              src="/logo_text.png" 
              alt="BlockCanvas" 
              width={100} 
              height={24} 
              className="h-5 w-auto object-contain"
            />
          </Link>
          <span className="text-neutral-300">|</span>
          <span className="text-xs sm:text-sm tracking-wide text-neutral-500 font-medium whitespace-nowrap">에디터 v3.0 (임베드 확장)</span>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 relative">
          {draftsList.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setShowDrafts(!showDrafts)}
                className="text-[11px] sm:text-xs font-bold text-blue-600 bg-blue-50 border border-blue-200 hover:bg-blue-100 transition-colors px-2 sm:px-3 py-1.5 rounded flex items-center gap-1"
              >
                초안 불러오기 <span className="bg-blue-200 text-blue-700 px-1.5 rounded-full text-[10px]">{draftsList.length}</span>
              </button>

              {showDrafts && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowDrafts(false)}></div>
                  <div className="absolute top-full right-0 mt-2 w-64 bg-white border border-neutral-200 shadow-xl rounded-lg overflow-hidden z-50 flex flex-col">
                    <div className="px-4 py-2 bg-neutral-50 border-b border-neutral-100 text-xs font-bold text-neutral-500">
                      최근 초안 리스트 (최대 5개)
                    </div>
                    <div className="max-h-64 overflow-y-auto">
                      {draftsList.map((draft) => {
                        const d = new Date(draft.updatedAt)
                        const timeStr = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
                        return (
                          <div
                            key={draft.sessionId}
                            className="w-full text-left px-4 py-3 border-b border-neutral-100 hover:bg-neutral-50 transition-colors group relative"
                          >
                            <button className="w-full" onClick={() => loadDraft(draft)}>
                              <div className="flex justify-between items-center mb-1">
                                <span className="text-xs font-bold text-neutral-800 group-hover:text-blue-600 transition-colors line-clamp-1 pr-24">{draft.previewText}</span>
                              </div>
                              <div className="text-[10px] text-neutral-400">
                                {draft.projectId ? '기존 게시글 수정' : '새로운 게시글 작성'}
                              </div>
                            </button>
                            <div className="absolute top-3 right-4 flex items-center gap-2">
                              <span className="text-[10px] text-neutral-400 whitespace-nowrap">{timeStr}</span>
                              <button
                                onClick={(e) => { e.stopPropagation(); deleteDraft(draft.sessionId); }}
                                className="text-neutral-300 hover:text-red-500 transition-colors p-1 rounded-full hover:bg-red-50"
                                title="초안 삭제"
                              >
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          <button
            onClick={handleManualSave}
            disabled={saveStatus === 'saving'}
            className="text-[11px] sm:text-xs font-bold text-neutral-500 bg-white border border-neutral-200 hover:bg-neutral-50 hover:text-neutral-800 transition-colors px-2 sm:px-3 py-1.5 rounded disabled:opacity-50"
          >
            {saveStatus === 'idle' ? '초안으로 저장' : saveStatus === 'saving' ? '저장 중...' : '✅ 임시 저장됨'}
          </button>

          <PublishSettingsModal
            creatorName={creatorName}
            widgets={widgets}
            sectionId={sectionId}
            initialProject={initialProject}
            categories={categories}
            isOpen={isPublishOpen}
            setIsOpen={setIsPublishOpen}
            onPublishStart={() => {
              setIsDirty(false);
              removeCurrentDraft();
            }}
          />

          <button
            onClick={() => {
              if (showGuide && !isGuideClosing) {
                closeGuide();
              } else {
                setShowGuide(true);
                setIsGuideClosing(false);
                setActiveAccordion(0);
              }
            }}
            className="text-[11px] sm:text-xs font-bold text-indigo-600 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 transition-colors px-2 sm:px-3 py-1.5 rounded flex items-center gap-1.5 shadow-sm active:scale-95 duration-200 transition-transform cursor-pointer"
          >
            ❓ 도움말 & 가이드
          </button>
        </div>
      </header>

      {/* Draft Warning Toast (Y/N prompt) */}
      {draftWarning && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-4 bg-orange-100 border border-orange-300 text-orange-800 text-sm px-6 py-4 rounded-xl shadow-2xl font-bold flex flex-col items-center gap-4">
          <span>⚠️ 가장 오래된 초안이 삭제됩니다. 진행하시겠습니까?</span>
          <div className="flex gap-3 w-full justify-center">
            <button
              onClick={() => {
                setDraftWarning(false);
                saveToDrafts(true);
                setIsDirty(false);
                setSaveStatus('saved');
                setTimeout(() => setSaveStatus('idle'), 2000)
              }}
              className="bg-orange-600 text-white px-8 py-2 rounded-md shadow hover:bg-orange-700 transition-colors"
            >
              Y (예)
            </button>
            <button
              onClick={() => setDraftWarning(false)}
              className="bg-white text-orange-600 border border-orange-300 px-8 py-2 rounded-md shadow hover:bg-orange-50 transition-colors"
            >
              N (아니오)
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden relative">
        <div className="flex-1 overflow-y-auto bg-[#fafafa] p-4 sm:p-10 flex flex-col items-center justify-start pb-64">

          <div className="w-full max-w-[850px]" onDragOver={onCanvasDragOver} onDragLeave={onCanvasDragLeave} onDrop={onCanvasDrop}>

            {widgets.length === 0 ? (
              /* 우측 사이드바는 lg 미만에서 숨겨지므로 항상 보이는 하단 커맨드 바를 안내 + 인라인 빠른 추가 */
              <div className={`w-full h-48 flex flex-col items-center justify-center gap-4 border-2 border-dashed rounded font-medium transition-colors ${paletteDrag || fileDragCount ? 'border-blue-400 bg-blue-50/60 text-blue-600' : 'border-neutral-300 text-neutral-400'}`}>
                <span>
                  {fileDragCount ? `사진 ${fileDragCount}장 → 이미지 블록 ${fileDragCount}개가 만들어집니다`
                    : paletteDrag ? '여기에 놓으면 첫 블록이 만들어집니다'
                    : '사진 파일을 끌어다 놓으면 장수만큼 이미지 블록이 만들어집니다.'}
                </span>
                <div className="flex flex-wrap justify-center gap-2.5">
                  <button onClick={() => addWidget('text')} className="px-4 py-2 bg-white border border-neutral-200 rounded-full text-xs font-bold shadow-sm hover:shadow text-neutral-600 transition-all hover:text-blue-600">
                    + 텍스트 서식
                  </button>
                  <button onClick={() => addWidget('image_grid')} className="px-4 py-2 bg-white border border-neutral-200 rounded-full text-xs font-bold shadow-sm hover:shadow text-neutral-600 transition-all hover:text-blue-600">
                    + 포토 그리드
                  </button>
                  <button onClick={() => addWidget('video')} className="px-4 py-2 bg-white border border-neutral-200 rounded-full text-xs font-bold shadow-sm hover:shadow text-neutral-600 transition-all hover:text-red-600">
                    + 비디오/오디오
                  </button>
                </div>
              </div>
            ) : (
              <DndContext id="editor-dnd-context" sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={widgets.map(w => w.id)} strategy={verticalListSortingStrategy}>
                  {widgets.map((w, i) => (
                    /* 커맨드 바에서 끌어온 블록의 착지 지점 — 카드 위/아래 절반으로 앞·뒤를 가른다 */
                    <div key={w.id} className="relative" onDragOver={e => onSlotDragOver(e, i)} onDrop={e => onSlotDrop(e, i)}>
                      {(paletteDrag || fileDragCount) && dropIndex === i && (
                        <div className="absolute -top-4 left-0 right-0 h-1 rounded-full bg-blue-500 shadow-[0_0_0_4px_rgba(59,130,246,0.18)] z-40 pointer-events-none" />
                      )}
                      {(paletteDrag || fileDragCount) && dropIndex === i + 1 && (
                        <div className="absolute -bottom-4 left-0 right-0 h-1 rounded-full bg-blue-500 shadow-[0_0_0_4px_rgba(59,130,246,0.18)] z-40 pointer-events-none" />
                      )}
                    <SortableWidget
                      id={w.id}
                      type={w.type}
                      onDelete={() => deleteWidget(w.id)}
                      isActive={w.id === activeWidgetId}
                      onActivate={() => setActiveWidgetId(w.id)}
                    >
                      {w.type === 'text' && (
                        <RichTextEditor content={w.content as string} onChange={(newContent) => updateWidgetContent(w.id, newContent)} />
                      )}
                      {w.type === 'image_grid' && (
                        <ImageGridWidget
                          widgetId={w.id}
                          urls={w.content as string[]}
                          display={w.display}
                          onChange={(newUrls) => updateWidgetContent(w.id, newUrls)}
                          onDisplayChange={(d) => updateWidgetDisplay(w.id, d)}
                          onTakeImageFrom={takeImageFromWidget}
                          onSelectBlock={() => { setActiveWidgetId(w.id); focusWidget(w.id) }}
                          onSplitImages={(imgUrls) => splitImagesIntoBlocks(w.id, imgUrls)}
                        />
                      )}
                      {w.type === 'video' && (
                        <MediaWidget url={w.content as string} onChange={(newUrl) => updateWidgetContent(w.id, newUrl)} />
                      )}
                      {w.type === 'embed' && (
                        <EmbedWidget code={w.content as string} onChange={(newCode) => updateWidgetContent(w.id, newCode)} />
                      )}
                    </SortableWidget>
                    </div>
                  ))}
                </SortableContext>
              </DndContext>
            )}

            {/* 맨 끝 착지 지점 — 하단 인라인 추가 버튼은 고정 커맨드 바에 가려 보이지 않아 제거했다 */}
            {(paletteDrag || fileDragCount) && widgets.length > 0 && (
              <div className="h-16 mt-2 flex items-center justify-center">
                <div className={`w-full h-1 rounded-full transition-colors ${dropIndex === widgets.length ? 'bg-blue-500 shadow-[0_0_0_4px_rgba(59,130,246,0.18)]' : 'bg-neutral-200'}`} />
              </div>
            )}

          </div>
        </div>

        {/* Properties Sidebar */}
        <div className="w-80 ml-0 shrink-0 bg-white border-l border-neutral-200 shadow-sm p-6 hidden lg:flex flex-col z-10 uppercase h-full overflow-y-auto">
          <h3 className="font-extrabold text-sm text-neutral-800 tracking-wider mb-8 flex items-center gap-2">
            <div className="w-2 h-2 bg-blue-500 rounded-full" /> 콘텐츠 추가
          </h3>

          <p className="text-[10px] text-neutral-400 font-semibold -mt-6 mb-4 normal-case select-none">
            눌러서 추가하거나, 끌어다 원하는 자리에 놓으세요.
          </p>

          <div className="grid grid-cols-2 gap-4 mb-6">
            <button {...paletteDragProps('image_grid')} onClick={() => addWidget('image_grid')} className="cursor-grab active:cursor-grabbing flex flex-col items-center justify-center p-6 bg-neutral-50 hover:bg-blue-50 hover:border-blue-200 border border-neutral-200 rounded-xl group transition-all">
              <span className="text-2xl mb-3 opacity-60 group-hover:opacity-100 group-hover:text-blue-600">🖼️</span>
              <span className="text-[11px] font-bold text-neutral-500 tracking-wide group-hover:text-blue-700">포토 그리드</span>
            </button>

            <button {...paletteDragProps('text')} onClick={() => addWidget('text')} className="cursor-grab active:cursor-grabbing flex flex-col items-center justify-center p-6 bg-neutral-50 hover:bg-blue-50 hover:border-blue-200 border border-neutral-200 rounded-xl group transition-all">
              <span className="text-2xl mb-3 opacity-60 group-hover:opacity-100 group-hover:text-blue-600">📝</span>
              <span className="text-[11px] font-bold text-neutral-500 tracking-wide group-hover:text-blue-700">텍스트 서식</span>
            </button>

            <button {...paletteDragProps('video')} onClick={() => addWidget('video')} className="cursor-grab active:cursor-grabbing flex flex-col items-center justify-center p-6 bg-neutral-50 hover:bg-red-50 hover:border-red-200 border border-neutral-200 rounded-xl group transition-all">
              <span className="text-2xl mb-3 opacity-60 group-hover:opacity-100 group-hover:text-red-600">▶</span>
              <span className="text-[11px] font-bold text-neutral-500 tracking-wide group-hover:text-red-700">비디오/오디오</span>
            </button>

            <button {...paletteDragProps('embed')} onClick={() => addWidget('embed')} className="cursor-grab active:cursor-grabbing flex flex-col items-center justify-center p-6 bg-neutral-50 hover:bg-purple-50 hover:border-purple-200 border border-neutral-200 rounded-xl group transition-all">
              <span className="text-2xl mb-3 opacity-60 group-hover:opacity-100 group-hover:text-purple-600">&lt;/&gt;</span>
              <span className="text-[11px] font-bold text-neutral-500 tracking-wide group-hover:text-purple-700">임베드 (Embed)</span>
            </button>
          </div>

          <div className="border-t border-neutral-100 pt-6">
            <div className="bg-red-50 p-4 rounded-xl text-xs text-red-800 leading-relaxed font-medium">
              🚨 비디오 업로드는 <strong>1GB 용량 제한</strong>이 작동 중입니다. 하드디스크 자원 관리에 유의하세요.
            </div>
          </div>

          {/* 🧩 블록 레이아웃 미니맵 (Navigator Map) */}
          <div className="mt-8 border-t border-neutral-100 pt-6 flex-1 flex flex-col min-h-0">
            <h3 className="font-extrabold text-xs text-neutral-800 tracking-wider mb-3 flex items-center justify-between">
              <span className="flex items-center gap-1.5 select-none">
                <span className="w-2.5 h-2.5 bg-indigo-500 rounded-full animate-pulse" />
                블록 레이아웃 미니맵 ({widgets.length})
              </span>
              <span className="text-[10px] text-neutral-400 font-bold uppercase tracking-wide select-none">Navigator</span>
            </h3>
            <p className="text-[10px] text-neutral-400 font-semibold mb-3 leading-normal select-none normal-case">
              클릭하면 본문 위치로 이동합니다. 순서는 카드를 끌거나 ▲▼로 옮기세요 —
              <strong className="text-neutral-500"> Shift+▲▼는 맨 위/맨 아래로 한 번에</strong> 보냅니다.
            </p>

            <div className="flex-1 overflow-y-auto max-h-[610px] pr-1 custom-scrollbar-preview">
              <DndContext
                id="sidebar-dnd-context"
                /* 블록이 많아지면 목록 끝까지 끌고 갈 수 없어서 자동 스크롤을 켠다 */
                autoScroll={{ threshold: { x: 0, y: 0.25 } }}
                sensors={sidebarSensors}
                collisionDetection={closestCenter} 
                onDragStart={() => setIsDraggingActive(true)}
                onDragEnd={(event) => {
                  handleSidebarDragEnd(event);
                  setTimeout(() => setIsDraggingActive(false), 80);
                }}
              >
                <SortableContext items={widgets.map(w => w.id)} strategy={verticalListSortingStrategy}>
                  <div className="flex flex-col gap-1.5 pb-4">
                    {widgets.map((w, idx) => (
                      <SidebarSortableItem
                        key={w.id}
                        id={w.id}
                        widget={w}
                        idx={idx}
                        onDelete={() => deleteWidget(w.id)}
                        isActive={w.id === activeWidgetId}
                        isFirst={idx === 0}
                        isLast={idx === widgets.length - 1}
                        onMove={(dir, toEdge) => moveWidget(w.id, dir, toEdge)}
                        onClick={() => {
                          if (isDraggingActive) return
                          setActiveWidgetId(w.id)
                          const element = document.getElementById(`widget-card-${w.id}`)
                          if (element) {
                            element.scrollIntoView({ behavior: 'smooth', block: 'center' })
                            element.classList.add('ring-4', 'ring-indigo-500/40', 'ring-offset-2', 'scale-[1.01]', 'shadow-2xl')
                            setTimeout(() => {
                              element.classList.remove('ring-4', 'ring-indigo-500/40', 'ring-offset-2', 'scale-[1.01]', 'shadow-2xl')
                            }, 1500)
                          }
                        }}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            </div>
          </div>
        </div>
      </div>

      {/* Onboarding Creator Guide Dual View Overlay */}
      {(showGuide || isGuideClosing) && (
        <>
          {/* Shared Scoped Animations Stylesheet */}
          <style>{`
            /* Scoped Animation Classes */
            .guide-drawer-scope .mouse-grab-anim {
              animation: mouse-grab-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .block-a-anim {
              animation: block-a-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .block-b-anim {
              animation: block-b-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .typing-text-anim::after {
              content: "";
              animation: typing-text-anim-kf 4s infinite steps(1);
            }
            .guide-drawer-scope .caret-blink-anim {
              animation: caret-blink-anim-kf 0.8s infinite step-end;
            }
            .guide-drawer-scope .img-grid-anim-1 {
              animation: img-grid-anim-1-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .img-grid-anim-2 {
              animation: img-grid-anim-2-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .img-grid-anim-3 {
              animation: img-grid-anim-3-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .play-btn-anim {
              animation: play-btn-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .playbar-progress-anim {
              animation: playbar-progress-anim-kf 4s infinite linear;
            }
            .guide-drawer-scope .time-count-anim::after {
              content: "0:00";
              animation: time-count-anim-kf 4s infinite steps(1);
            }
            .guide-drawer-scope .embed-type-anim::after {
              content: "";
              animation: embed-type-anim-kf 4s infinite steps(1);
            }
            .guide-drawer-scope .embed-spinner-anim {
              animation: embed-spinner-anim-kf 4s infinite linear;
            }
            .guide-drawer-scope .embed-player-anim {
              animation: embed-player-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .highlight-sweep-anim {
              animation: highlight-sweep-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .bubble-menu-anim {
              animation: bubble-menu-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .shimmer-effect-anim {
              animation: shimmer-effect-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .click-menu-anim {
              animation: click-menu-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .btn-hover-anim {
              animation: btn-hover-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .btn-tooltip-anim {
              animation: btn-tooltip-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .btn-color-anim {
              animation: btn-color-anim-kf 4s infinite step-end;
            }
            .guide-drawer-scope .click-btn-mod-anim {
              animation: click-btn-mod-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .float-menu-trigger-anim {
              animation: float-menu-trigger-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .float-menu-options-anim {
              animation: float-menu-options-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .col-layout-split-anim {
              animation: col-layout-split-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .click-col-menu-anim {
              animation: click-col-menu-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .arrow-rotate-anim {
              animation: arrow-rotate-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .faq-content-expand-anim {
              animation: faq-content-expand-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .click-faq-anim {
              animation: click-faq-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .draft-save-label-anim::after {
              content: "초안으로 저장";
              color: #d4d4d4; /* reduced-motion으로 애니메이션이 꺼져도 라벨이 보이도록 */
              animation: draft-save-label-anim-kf 4s infinite steps(1);
            }
            .guide-drawer-scope .draft-badge-anim {
              animation: draft-badge-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .draft-row-new-anim {
              animation: draft-row-new-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .draft-row-old-anim {
              animation: draft-row-old-anim-kf 4s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            /* 미니맵 데모는 드래그→클릭 2페이즈라 6s (디자인 브리프 4~6s 범위 내) */
            .guide-drawer-scope .minimap-canvas-a-anim {
              animation: minimap-canvas-a-anim-kf 6s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .minimap-canvas-b-anim {
              animation: minimap-canvas-b-anim-kf 6s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .minimap-card-a-anim {
              animation: minimap-card-a-anim-kf 6s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .minimap-card-b-anim {
              animation: minimap-card-b-anim-kf 6s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }
            .guide-drawer-scope .minimap-cursor-anim {
              animation: minimap-cursor-anim-kf 6s infinite cubic-bezier(0.65, 0, 0.35, 1);
            }

            /* Keyframes Declarations */
            @keyframes mouse-grab-anim-kf {
              0% { transform: translate(44px, 8px) scale(1); opacity: 0; }
              14% { transform: translate(30px, -15px) scale(1); opacity: 1; }
              24% { transform: translate(30px, -15px) scale(1); opacity: 1; }
              30% { transform: translate(30px, -15px) scale(0.86); opacity: 1; }
              48% { transform: translate(30px, 20px) scale(0.86); opacity: 1; }
              62% { transform: translate(30px, 20px) scale(1); opacity: 1; }
              80% { transform: translate(46px, 36px) scale(1); opacity: 0; }
              100% { transform: translate(46px, 36px) scale(1); opacity: 0; }
            }
            @keyframes block-a-anim-kf {
              0%, 30% { transform: translateY(0); border-color: #262626; box-shadow: none; }
              48%, 62% { transform: translateY(44px); border-color: #4f46e5; box-shadow: 0 6px 16px rgba(79, 70, 229, 0.28); }
              78%, 100% { transform: translateY(0); border-color: #262626; box-shadow: none; }
            }
            @keyframes block-b-anim-kf {
              0%, 30% { transform: translateY(0); }
              48%, 62% { transform: translateY(-44px); }
              78%, 100% { transform: translateY(0); }
            }
            @keyframes typing-text-anim-kf {
              0%, 10% { content: ""; }
              18% { content: "B"; }
              26% { content: "Bl"; }
              34% { content: "Blo"; }
              42% { content: "Bloc"; }
              50% { content: "Block"; }
              58% { content: "BlockC"; }
              66% { content: "BlockCan"; }
              74% { content: "BlockCanva"; }
              82%, 90% { content: "BlockCanvas"; }
              96%, 100% { content: ""; }
            }
            @keyframes caret-blink-anim-kf {
              0%, 100% { opacity: 1; }
              50% { opacity: 0; }
            }
            @keyframes img-grid-anim-1-kf {
              0%, 10% { opacity: 0; transform: scale(0.9); }
              20%, 85% { opacity: 1; transform: scale(1); }
              95%, 100% { opacity: 0; }
            }
            @keyframes img-grid-anim-2-kf {
              0%, 25% { opacity: 0; transform: scale(0.9); }
              35%, 85% { opacity: 1; transform: scale(1); }
              95%, 100% { opacity: 0; }
            }
            @keyframes img-grid-anim-3-kf {
              0%, 40% { opacity: 0; transform: scale(0.9); }
              50%, 85% { opacity: 1; transform: scale(1); }
              95%, 100% { opacity: 0; }
            }
            @keyframes play-btn-anim-kf {
              0%, 10% { transform: scale(1); background-color: #dc2626; }
              15%, 20% { transform: scale(0.85); }
              25%, 85% { transform: scale(1); background-color: #059669; }
              90%, 100% { transform: scale(1); background-color: #dc2626; }
            }
            @keyframes playbar-progress-anim-kf {
              0%, 20% { width: 0%; }
              80% { width: 100%; }
              90%, 100% { width: 100%; }
            }
            @keyframes time-count-anim-kf {
              0%, 20% { content: "0:00"; }
              40% { content: "0:01"; }
              60% { content: "0:02"; }
              80%, 100% { content: "0:03"; }
            }
            @keyframes embed-type-anim-kf {
              0%, 5% { content: ""; }
              20%, 90% { content: "youtu.be/craft-oriental"; }
              95%, 100% { content: ""; }
            }
            @keyframes embed-spinner-anim-kf {
              0%, 20% { opacity: 0; transform: rotate(0deg); }
              21% { opacity: 1; }
              40% { opacity: 1; transform: rotate(360deg); }
              41%, 100% { opacity: 0; }
            }
            @keyframes embed-player-anim-kf {
              0%, 40% { opacity: 0; transform: scale(0.95); }
              50%, 90% { opacity: 1; transform: scale(1); }
              95%, 100% { opacity: 0; }
            }
            @keyframes highlight-sweep-anim-kf {
              0%, 10% { width: 0%; opacity: 0; }
              25% { width: 100%; opacity: 0.3; }
              80% { width: 100%; opacity: 0.3; }
              90%, 100% { width: 0%; opacity: 0; }
            }
            @keyframes bubble-menu-anim-kf {
              0%, 20% { opacity: 0; transform: translateY(8px) scale(0.95); }
              30%, 80% { opacity: 1; transform: translateY(0) scale(1); }
              90%, 100% { opacity: 0; transform: translateY(8px) scale(0.95); }
            }
            @keyframes shimmer-effect-anim-kf {
              0%, 45% { filter: drop-shadow(0 0 0px #818cf8); color: #a5b4fc; text-shadow: none; }
              55%, 80% { filter: drop-shadow(0 0 4px #c084fc); color: #e9d5ff; text-shadow: 0 0 8px rgba(192, 132, 252, 0.8); }
              90%, 100% { filter: drop-shadow(0 0 0px #818cf8); color: #a5b4fc; text-shadow: none; }
            }
            @keyframes click-menu-anim-kf {
              0%, 10% { transform: translate(140px, 45px); opacity: 0; }
              22% { transform: translate(45px, 20px); opacity: 1; }
              35% { transform: translate(25px, -15px); opacity: 1; }
              40% { transform: translate(25px, -15px) scale(0.85); }
              45%, 80% { transform: translate(25px, -15px); opacity: 1; }
              90%, 100% { transform: translate(140px, 45px); opacity: 0; }
            }
            @keyframes btn-hover-anim-kf {
              0%, 15% { transform: scale(1); }
              25%, 35% { transform: scale(1.04); }
              40% { transform: scale(0.96); }
              45%, 80% { transform: scale(1.04); }
              90%, 100% { transform: scale(1); }
            }
            @keyframes btn-tooltip-anim-kf {
              0%, 20% { opacity: 0; transform: translateY(6px); }
              30%, 80% { opacity: 1; transform: translateY(0); }
              90%, 100% { opacity: 0; }
            }
            @keyframes btn-color-anim-kf {
              0%, 38% { background-color: #2563eb; }
              42%, 80% { background-color: #7c3aed; }
              90%, 100% { background-color: #2563eb; }
            }
            @keyframes click-btn-mod-anim-kf {
              0%, 15% { transform: translate(140px, 45px); opacity: 0; }
              25% { transform: translate(65px, 20px); opacity: 1; }
              35% { transform: translate(50px, -15px); opacity: 1; }
              40% { transform: translate(50px, -15px) scale(0.85); }
              45%, 80% { transform: translate(50px, -15px); opacity: 1; }
              90%, 100% { transform: translate(140px, 45px); opacity: 0; }
            }
            @keyframes float-menu-trigger-anim-kf {
              0%, 15% { opacity: 0; transform: scale(0.8); }
              25%, 80% { opacity: 1; transform: scale(1); }
              90%, 100% { opacity: 0; }
            }
            @keyframes float-menu-options-anim-kf {
              0%, 30% { opacity: 0; transform: translate(0, 8px) scale(0.95); }
              40%, 80% { opacity: 1; transform: translate(0, 0) scale(1); }
              90%, 100% { opacity: 0; transform: translate(0, 8px) scale(0.95); }
            }
            @keyframes col-layout-split-anim-kf {
              0%, 48% { width: 100%; border-style: none; background: transparent; color: transparent; }
              58%, 85% { width: 48%; border-style: dashed; background: rgba(255,255,255,0.02); color: #737373; }
              95%, 100% { width: 100%; border-style: none; background: transparent; color: transparent; }
            }
            @keyframes click-col-menu-anim-kf {
              0%, 15% { transform: translate(140px, 45px); opacity: 0; }
              25% { transform: translate(-80px, 0px); opacity: 1; }
              30% { transform: translate(-80px, 0px) scale(0.85); }
              42% { transform: translate(-25px, -30px); }
              48% { transform: translate(-25px, -30px) scale(0.85); }
              55%, 80% { transform: translate(-25px, -30px); opacity: 1; }
              90%, 100% { transform: translate(140px, 45px); opacity: 0; }
            }
            @keyframes arrow-rotate-anim-kf {
              0%, 25% { transform: rotate(0deg); color: #a3a3a3; }
              40%, 80% { transform: rotate(180deg); color: #818cf8; }
              90%, 100% { transform: rotate(0deg); color: #a3a3a3; }
            }
            @keyframes faq-content-expand-anim-kf {
              0%, 25% { max-height: 0; opacity: 0; padding-top: 0; padding-bottom: 0; }
              40%, 80% { max-height: 48px; opacity: 1; padding-top: 8px; padding-bottom: 8px; }
              90%, 100% { max-height: 0; opacity: 0; padding-top: 0; padding-bottom: 0; }
            }
            @keyframes click-faq-anim-kf {
              0%, 15% { transform: translate(140px, 45px); opacity: 0; }
              25% { transform: translate(90px, -20px); opacity: 1; }
              35% { transform: translate(90px, -20px) scale(0.85); }
              45%, 80% { transform: translate(90px, -20px); opacity: 1; }
              90%, 100% { transform: translate(140px, 45px); opacity: 0; }
            }
            @keyframes draft-save-label-anim-kf {
              0%, 22% { content: "초안으로 저장"; color: #d4d4d4; }
              28%, 46% { content: "저장 중..."; color: #a5b4fc; }
              52%, 90% { content: "저장됨 ✓"; color: #6ee7b7; }
              96%, 100% { content: "초안으로 저장"; color: #d4d4d4; }
            }
            @keyframes draft-badge-anim-kf {
              0%, 50% { opacity: 0; transform: scale(0.8); }
              58%, 90% { opacity: 1; transform: scale(1); }
              96%, 100% { opacity: 0; transform: scale(0.8); }
            }
            @keyframes draft-row-new-anim-kf {
              0%, 55% { opacity: 0; transform: translateY(-6px); }
              64%, 90% { opacity: 1; transform: translateY(0); }
              96%, 100% { opacity: 0; transform: translateY(-6px); }
            }
            @keyframes draft-row-old-anim-kf {
              0%, 58% { opacity: 1; transform: translateX(0); }
              70%, 90% { opacity: 0.15; transform: translateX(6px); }
              96%, 100% { opacity: 1; transform: translateX(0); }
            }
            @keyframes minimap-canvas-a-anim-kf {
              0%, 12% { transform: translateY(0); }
              28%, 86% { transform: translateY(42px); }
              94%, 100% { transform: translateY(0); }
            }
            @keyframes minimap-canvas-b-anim-kf {
              0%, 12% { transform: translateY(0); box-shadow: none; border-color: #262626; }
              28%, 48% { transform: translateY(-42px); box-shadow: none; border-color: #262626; }
              54%, 76% { transform: translateY(-42px); box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.4); border-color: #6366f1; }
              86% { transform: translateY(-42px); box-shadow: none; border-color: #262626; }
              94%, 100% { transform: translateY(0); box-shadow: none; border-color: #262626; }
            }
            @keyframes minimap-card-a-anim-kf {
              0%, 10% { transform: translateY(0); border-color: #262626; box-shadow: none; }
              14% { transform: translateY(0); border-color: #4f46e5; box-shadow: 0 4px 10px rgba(79, 70, 229, 0.3); }
              26%, 32% { transform: translateY(30px); border-color: #4f46e5; box-shadow: 0 4px 10px rgba(79, 70, 229, 0.3); }
              40%, 86% { transform: translateY(30px); border-color: #262626; box-shadow: none; }
              94%, 100% { transform: translateY(0); border-color: #262626; box-shadow: none; }
            }
            @keyframes minimap-card-b-anim-kf {
              0%, 10% { transform: translateY(0); }
              26%, 86% { transform: translateY(-30px); }
              94%, 100% { transform: translateY(0); }
            }
            @keyframes minimap-cursor-anim-kf {
              0% { transform: translate(110px, 50px); opacity: 0; }
              8% { transform: translate(64px, -12px); opacity: 1; }
              12% { transform: translate(64px, -12px) scale(0.85); }
              26% { transform: translate(64px, 18px) scale(0.85); }
              32% { transform: translate(64px, 18px) scale(1); }
              46% { transform: translate(64px, -12px); }
              52% { transform: translate(64px, -12px) scale(0.85); }
              58%, 80% { transform: translate(64px, -12px) scale(1); opacity: 1; }
              92%, 100% { transform: translate(110px, 50px); opacity: 0; }
            }

            /* Custom scrollbar to keep drawer premium */
            .custom-scrollbar {
              scrollbar-width: thin;
              scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
              overscroll-behavior-y: contain;
              -webkit-overflow-scrolling: touch;
            }
            .custom-scrollbar::-webkit-scrollbar {
              width: 5px;
              height: 5px;
            }
            .custom-scrollbar::-webkit-scrollbar-track {
              background: transparent;
            }
            .custom-scrollbar::-webkit-scrollbar-thumb {
              background: rgba(255, 255, 255, 0.16);
              border-radius: 9999px;
              transition: background-color 0.2s ease;
            }
            .custom-scrollbar::-webkit-scrollbar-thumb:hover {
              background: rgba(255, 255, 255, 0.32);
            }
            .custom-scrollbar::-webkit-scrollbar-thumb:active {
              background: rgba(255, 255, 255, 0.45);
            }
            
            /* Custom scrollbar to keep preview modal modern */
            .custom-scrollbar-preview {
              scrollbar-width: thin;
              scrollbar-color: rgba(0, 0, 0, 0.16) transparent;
              overscroll-behavior-y: contain;
              -webkit-overflow-scrolling: touch;
            }
            .custom-scrollbar-preview::-webkit-scrollbar {
              width: 6px;
              height: 6px;
            }
            .custom-scrollbar-preview::-webkit-scrollbar-track {
              background: transparent;
            }
            .custom-scrollbar-preview::-webkit-scrollbar-thumb {
              background: rgba(0, 0, 0, 0.15);
              border-radius: 9999px;
              transition: background-color 0.2s ease;
            }
            .custom-scrollbar-preview::-webkit-scrollbar-thumb:hover {
              background: rgba(0, 0, 0, 0.3);
            }
            .custom-scrollbar-preview::-webkit-scrollbar-thumb:active {
              background: rgba(0, 0, 0, 0.45);
            }
          `}</style>

          {guideViewMode === 'drawer' ? (
            /* ========================================================= */
            /* 1. SIDE DRAWER VIEW                                       */
            /* ========================================================= */
            <div data-lenis-prevent="true" className={`fixed right-0 top-0 bottom-0 w-[420px] max-w-full bg-[#0c0c0f]/95 backdrop-blur-md border-l border-neutral-800 text-neutral-100 shadow-2xl flex flex-col z-[9999] font-sans ${isGuideClosing ? 'animate-out slide-out-to-right fade-out duration-300 ease-in' : 'animate-in slide-in-from-right fade-in duration-300 ease-out'}`}>
              {/* Header */}
              <div className="p-5 border-b border-neutral-800/80 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">💡</span>
                  <div className="text-left">
                    <h3 className="font-extrabold text-xs text-white tracking-wider uppercase">
                      BLOCKCANVAS CREATOR GUIDE
                    </h3>
                    <p className="text-[9px] text-neutral-500 font-bold uppercase tracking-wider mt-0.5">
                      에디터 핵심 기능별 모션 가이드
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setGuideViewMode('modal')}
                    className="text-[9px] font-bold text-indigo-400 hover:text-white transition-colors px-2 py-1 bg-neutral-900 border border-neutral-800 rounded flex items-center gap-1 cursor-pointer"
                    title="플로팅 모달 화면으로 전환"
                  >
                    🖥️ 크게 보기
                  </button>
                  <button
                    onClick={closeGuide}
                    className="text-neutral-500 hover:text-white transition-colors p-1.5 hover:bg-neutral-900 rounded-full cursor-pointer border border-neutral-850"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"></line>
                      <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                  </button>
                </div>
              </div>

              {/* Intro tip (한눈에 보는 사용법) */}
              <div className="px-4 pt-3.5 shrink-0">
                <p className="text-[10px] text-neutral-300 leading-relaxed bg-indigo-950/25 border border-indigo-900/30 rounded-lg px-3 py-2.5">
                  아래 항목을 펼치면 <span className="text-indigo-300 font-bold">움직이는 예시</span>로 기능을 보여드려요. 핵심은 두 가지 —
                  빈 줄 왼쪽의 <span className="text-indigo-300 font-bold">＋ 메뉴</span>로 이미지·버튼·마퀴·분할 등 블록을 추가하고,
                  글자를 <span className="text-indigo-300 font-bold">드래그</span>하면 뜨는 버블 메뉴로 굵게·색상·✨효과를 입힙니다.
                  참, 입력을 멈추면 2초 뒤 <span className="text-indigo-300 font-bold">초안이 자동 저장</span>돼요(이 브라우저에 최대 5개 — 12번 항목 참고).
                </p>
              </div>

              {/* Accordion Scroll Container */}
              <div data-lenis-prevent="true" className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar guide-drawer-scope" style={{ overscrollBehaviorY: 'contain' }}>
                {GUIDE_ACCORDIONS.map((item) => {
                  const isOpen = activeAccordion === item.id
                  return (
                    <div
                      key={item.id}
                      className={`border border-neutral-850 rounded-xl overflow-hidden transition-all duration-300 bg-neutral-950/40 hover:bg-neutral-950/70 ${isOpen ? 'ring-1 ring-indigo-500/50 bg-[#111115]/95 shadow-lg border-indigo-950' : ''}`}
                    >
                      {/* Header trigger button */}
                      <button
                        onClick={() => setActiveAccordion(isOpen ? null : item.id)}
                        className="w-full text-left p-3.5 flex items-center justify-between gap-3 select-none outline-none focus:outline-none"
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-lg shrink-0 w-8 h-8 rounded-lg bg-neutral-900 flex items-center justify-center border border-neutral-800">{item.icon}</span>
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="text-[11px] font-extrabold text-white tracking-wide">
                                {item.title}
                              </h4>
                              <span className="text-[7px] bg-indigo-950/50 text-indigo-400 border border-indigo-900/40 px-1.5 py-0.5 rounded-full font-bold uppercase tracking-widest scale-90 origin-left">
                                {item.badge}
                              </span>
                            </div>
                            <p className="text-[9px] text-neutral-500 mt-0.5 font-medium line-clamp-1">
                              {item.subtitle}
                            </p>
                          </div>
                        </div>
                        <span className={`text-[8px] text-neutral-500 transition-transform duration-300 ${isOpen ? 'rotate-180 text-indigo-400' : ''}`}>
                          ▼
                        </span>
                      </button>

                      {/* Expandable Box */}
                      <div
                        className="transition-all duration-300 ease-in-out overflow-hidden"
                        style={{
                          maxHeight: isOpen ? '360px' : '0px',
                          opacity: isOpen ? 1 : 0,
                        }}
                      >
                        <div className="px-4 pb-4">
                          {/* Simulation Visual Frame (h-32 bg-[#0e0e0e]) */}
                          <div className="h-32 bg-[#0e0e10] rounded-lg overflow-hidden flex items-center justify-center border border-neutral-850 relative">
                            {isOpen && item.renderVisual()}
                          </div>
                          {/* Summary Explanations (1-2 punchy sentences) */}
                          <p className="text-[10px] text-neutral-400 mt-2 leading-relaxed font-semibold bg-neutral-950/80 p-2.5 border border-neutral-850/50 rounded-md">
                            💡 {item.description}
                          </p>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            /* ========================================================= */
            /* 2. FLOATING TWO-COLUMN MODAL VIEW                         */
            /* ========================================================= */
            <div data-lenis-prevent="true" className={`fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[850px] max-w-[95%] h-[580px] bg-[#0c0c0f]/95 backdrop-blur-md border border-neutral-800 text-neutral-100 rounded-2xl shadow-2xl flex flex-col overflow-hidden z-[9999] font-sans ${isGuideClosing ? 'animate-out zoom-out-95 fade-out duration-300 ease-in' : 'animate-in zoom-in-95 fade-in duration-300 ease-out'}`}>
              {/* Header */}
              <div className="p-5 border-b border-neutral-800/80 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">💡</span>
                  <div className="text-left">
                    <h3 className="font-extrabold text-xs text-white tracking-wider uppercase">
                      BLOCKCANVAS CREATOR GUIDE
                    </h3>
                    <p className="text-[9px] text-neutral-500 font-bold uppercase tracking-wider mt-0.5">
                      에디터 핵심 기능별 플로팅 시뮬레이션 모드
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setGuideViewMode('drawer')}
                    className="text-[9px] font-bold text-indigo-400 hover:text-white transition-colors px-2 py-1 bg-neutral-900 border border-neutral-800 rounded flex items-center gap-1 cursor-pointer"
                    title="사이드 서랍 화면으로 복귀"
                  >
                    📱 서랍으로 보기
                  </button>
                  <button
                    onClick={closeGuide}
                    className="text-neutral-500 hover:text-white transition-colors p-1.5 hover:bg-neutral-900 rounded-full cursor-pointer border border-neutral-850"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"></line>
                      <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                  </button>
                </div>
              </div>

              {/* Content Body - Two Column Layout */}
              <div className="flex-1 flex overflow-hidden guide-drawer-scope">
                {/* Left Column: List of 9 items */}
                <div data-lenis-prevent="true" className="w-[300px] border-r border-neutral-850 p-4 space-y-1.5 overflow-y-auto custom-scrollbar bg-neutral-950/20" style={{ overscrollBehaviorY: 'contain' }}>
                  {GUIDE_ACCORDIONS.map((item) => {
                    const isActive = activeAccordion === item.id
                    return (
                      <button
                        key={item.id}
                        onClick={() => setActiveAccordion(item.id)}
                        className={`w-full text-left p-3 rounded-xl flex items-center gap-3 transition-all outline-none focus:outline-none border cursor-pointer ${isActive ? 'bg-[#111115]/95 border-indigo-500/50 shadow-lg text-white ring-1 ring-indigo-500/30' : 'bg-transparent border-transparent text-neutral-400 hover:bg-neutral-900/50 hover:text-neutral-200'}`}
                      >
                        <span className={`text-base shrink-0 w-7 h-7 rounded-lg flex items-center justify-center border ${isActive ? 'bg-neutral-900 border-neutral-800 text-white' : 'bg-neutral-900/50 border-neutral-850/50 text-neutral-400'}`}>{item.icon}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11px] font-extrabold tracking-wide truncate">{item.title}</span>
                            <span className={`text-[6px] px-1 py-0.5 rounded-full font-bold uppercase shrink-0 scale-90 ${isActive ? 'bg-indigo-950/50 text-indigo-400 border border-indigo-900/40' : 'bg-neutral-900 text-neutral-500'}`}>{item.badge}</span>
                          </div>
                          <p className="text-[8px] text-neutral-500 truncate mt-0.5 font-medium">{item.subtitle}</p>
                        </div>
                      </button>
                    )
                  })}
                </div>

                {/* Right Column: Visual Simulation Card */}
                {(() => {
                  const activeItem = GUIDE_ACCORDIONS.find(a => a.id === activeAccordion) || GUIDE_ACCORDIONS[0]
                  return (
                    <div data-lenis-prevent="true" className="flex-1 p-6 flex flex-col justify-between overflow-y-auto custom-scrollbar bg-neutral-950/10 text-left" style={{ overscrollBehaviorY: 'contain' }}>
                      <div className="space-y-4">
                        {/* Title & Badge */}
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <h4 className="text-xs font-black text-white tracking-wide">{activeItem.title}</h4>
                            <p className="text-[9px] text-neutral-500 font-semibold uppercase tracking-wider mt-0.5">{activeItem.subtitle}</p>
                          </div>
                          <span className="text-[7px] bg-indigo-950/60 text-indigo-400 border border-indigo-900/50 px-2 py-1 rounded-full font-extrabold uppercase tracking-widest scale-90">{activeItem.badge}</span>
                        </div>

                        {/* Animation Simulation Frame */}
                        <div className="h-[260px] bg-[#0e0e10] rounded-xl overflow-hidden flex items-center justify-center border border-neutral-850 relative shadow-inner">
                          {activeItem.renderVisual()}
                        </div>
                      </div>

                      {/* Description Banner */}
                      <div className="bg-neutral-950/80 p-3 border border-neutral-850/50 rounded-xl flex items-start gap-2.5 mt-4">
                        <span className="text-base shrink-0 mt-0.5">💡</span>
                        <p className="text-[10px] text-neutral-300 leading-relaxed font-semibold">
                          {activeItem.description}
                        </p>
                      </div>
                    </div>
                  )
                })()}
              </div>
            </div>
          )}
        </>
      )}

      {/* 사진 → 블록 일괄 생성 진행 표시 */}
      {bulkUpload && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-[100000] bg-white border border-blue-200 shadow-[0_10px_40px_rgba(0,0,0,0.14)] rounded-2xl px-6 py-4 flex flex-col items-center gap-2 font-sans animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center gap-2.5">
            <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
            <span className="text-sm font-bold text-neutral-700">
              사진을 블록으로 만드는 중… {bulkUpload.done}/{bulkUpload.total}
            </span>
          </div>
          <div className="w-56 h-1.5 bg-neutral-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 rounded-full transition-[width] duration-200"
              style={{ width: `${Math.round((bulkUpload.done / Math.max(1, bulkUpload.total)) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Floating Bottom Command Bar */}
      {!isPublishOpen && !showPreview && (
        <div className="fixed bottom-[24px] left-1/2 -translate-x-1/2 bg-white/95 backdrop-blur border border-neutral-200/80 px-5 py-3 rounded-[28px] shadow-[0_8px_30px_rgb(0,0,0,0.12)] flex flex-col items-center gap-1.5 z-[99999] transition-all hover:shadow-[0_12px_40px_rgb(0,0,0,0.16)] font-sans select-none animate-in slide-in-from-bottom duration-300">
          <div className="flex items-center gap-2 sm:gap-3">
          <button
            {...paletteDragProps('text')}
            onClick={() => addWidget('text')}
            title="누르면 선택한 블록 아래에 · 끌어다 놓으면 그 자리에 추가됩니다"
            className="cursor-grab active:cursor-grabbing text-sm font-bold text-neutral-600 hover:text-blue-600 hover:bg-blue-50/70 transition-colors flex items-center gap-2 px-4 py-2.5 rounded-2xl"
          >
            <span className="text-lg leading-none">📝</span> <span className="hidden sm:inline">텍스트 서식</span><span className="sm:hidden">텍스트</span>
          </button>
          <button
            {...paletteDragProps('image_grid')}
            onClick={() => addWidget('image_grid')}
            title="누르면 선택한 블록 아래에 · 끌어다 놓으면 그 자리에 추가됩니다"
            className="cursor-grab active:cursor-grabbing text-sm font-bold text-neutral-600 hover:text-blue-600 hover:bg-blue-50/70 transition-colors flex items-center gap-2 px-4 py-2.5 rounded-2xl"
          >
            <span className="text-lg leading-none">🖼️</span> <span className="hidden sm:inline">포토 그리드</span><span className="sm:hidden">이미지</span>
          </button>
          <button
            {...paletteDragProps('video')}
            onClick={() => addWidget('video')}
            title="누르면 선택한 블록 아래에 · 끌어다 놓으면 그 자리에 추가됩니다"
            className="cursor-grab active:cursor-grabbing text-sm font-bold text-neutral-600 hover:text-red-600 hover:bg-red-50/70 transition-colors flex items-center gap-2 px-4 py-2.5 rounded-2xl"
          >
            <span className="text-lg leading-none">▶</span> <span className="hidden sm:inline">비디오/오디오</span><span className="sm:hidden">미디어</span>
          </button>
          <button
            {...paletteDragProps('embed')}
            onClick={() => addWidget('embed')}
            title="누르면 선택한 블록 아래에 · 끌어다 놓으면 그 자리에 추가됩니다"
            className="cursor-grab active:cursor-grabbing text-sm font-bold text-neutral-600 hover:text-purple-600 hover:bg-purple-50/70 transition-colors flex items-center gap-2 px-4 py-2.5 rounded-2xl"
          >
            <span className="text-lg leading-none">🔗</span> <span className="hidden sm:inline">외부 임베드</span><span className="sm:hidden">임베드</span>
          </button>

          <span className="h-6 w-px bg-neutral-200" />

          <button
            onClick={() => {
              setShowPreview(true);
              setIsPreviewClosing(false);
            }}
            className="text-sm font-bold text-neutral-600 hover:text-blue-600 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 transition-all flex items-center gap-2 px-4 py-2.5 rounded-2xl shadow-sm cursor-pointer active:scale-95 duration-200 transition-transform"
          >
            <span className="text-base leading-none">👁️</span> <span>미리보기</span>
          </button>

          <button
            onClick={() => {
              if (showGuide && !isGuideClosing) {
                closeGuide();
              } else {
                setShowGuide(true);
                setIsGuideClosing(false);
                setActiveAccordion(0);
              }
            }}
            className={`text-sm font-bold px-4 py-2.5 rounded-2xl transition-all flex items-center gap-2 cursor-pointer active:scale-95 duration-200 transition-transform ${showGuide ? 'bg-indigo-600 text-white shadow-sm' : 'text-indigo-600 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100'}`}
          >
            <span className="text-base leading-none">❓</span> <span>도움말</span>
          </button>
          </div>
          <p className={`text-[10px] font-semibold select-none ${fileDragCount ? 'text-blue-600' : 'text-neutral-400'}`}>
            {fileDragCount
              ? `사진 ${fileDragCount}장 → 이미지 블록 ${fileDragCount}개로 만듭니다 · 한 그리드에 모으려면 이미지 블록 위에 놓으세요`
              : paletteDrag
                ? '원하는 블록 사이에 놓으세요 — 파란 선이 들어갈 자리입니다'
                : '블록은 끌어다 놓을 수 있고, 사진 파일을 본문에 떨구면 장수만큼 이미지 블록이 만들어져요'}
          </p>
        </div>
      )}

      {/* 🖥️ Realtime Project Details Full Modal Preview */}
      {(showPreview || isPreviewClosing) && (() => {
        // 1. Convert Editor widgets to ProjectDetailsViewer widgets layout format
        const previewWidgets = widgets.map(w => {
          return {
            id: w.id,
            widget_type: w.type === 'image_grid' ? 'image' : w.type,
            content: w.type === 'text' ? { html: w.content }
                   : w.type === 'image_grid' ? { urls: w.content, display: w.display || 'grid' }
                   : w.type === 'video' ? { url: w.content }
                   : w.type === 'embed' ? { html: w.content }
                   : null
          }
        })

        // 2. Build mock/filled Project schema based on actual editor values
        const previewProject = {
          id: initialProject?.id || 'preview-project-id',
          title: initialProject?.title || cleanProjectTitle(initialProject?.title || '') || '작품 제목 미리보기',
          description: initialProject?.description || '작품 상세 설명 미리보기',
          created_at: initialProject?.created_at || new Date().toISOString(),
          creator: {
            display_name: profileData?.display_name || creatorName,
            creator_name: creatorName,
            avatar_url: profileData?.avatar_url || null,
            portfolios: profileData?.portfolios || null
          }
        }

        // Helper to safely fetch project clean title
        function cleanProjectTitle(title: string) {
          if (!title) return ''
          return title.replace(/\[SIZE:[1-3](?:x[1-3])?\]/, '').trim()
        }

        return (
          <div 
            className={`fixed inset-0 bg-[#030303]/85 backdrop-blur-xl z-[100000] flex items-center justify-center p-4 md:p-8 font-sans ${isPreviewClosing ? 'animate-out fade-out duration-300 ease-in' : 'animate-in fade-in duration-300 ease-out'}`}
            onClick={closePreview}
          >
            {/* Close Button on Top Right (floating relative) */}
            <button 
              onClick={(e) => { e.stopPropagation(); closePreview(); }}
              className="absolute top-5 right-5 z-[100020] w-9 h-9 rounded-full bg-white/70 backdrop-blur-md hover:bg-white text-neutral-500 hover:text-black border border-neutral-200/50 flex items-center justify-center shadow-lg transition-all hover:scale-105 active:scale-95 duration-200 cursor-pointer"
              title="미리보기 닫기"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>

            {/* Modal Card Structure */}
            <div 
              className={`relative w-full max-w-[1250px] h-[90vh] bg-white rounded-[28px] border border-neutral-100/50 shadow-[0_32px_64px_-15px_rgba(0,0,0,0.3),_0_0_0_1px_rgba(0,0,0,0.01)] flex flex-col overflow-hidden transition-all duration-300 ${isPreviewClosing ? 'animate-out zoom-out-95 duration-300 ease-in' : 'animate-in zoom-in-95 duration-300 ease-out'}`}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Detailed Viewer Content Scroller Container */}
              <div 
                data-lenis-prevent="true"
                className="flex-1 overflow-y-auto custom-scrollbar-preview bg-white"
                style={{ overscrollBehaviorY: 'contain' }}
              >
                <ProjectDetailsViewer 
                  project={previewProject}
                  widgets={previewWidgets}
                  creatorName={creatorName}
                  isModal={true}
                  profileData={profileData}
                />
              </div>
            </div>
          </div>
        )
      })()}

      {/* 🔔 Premium Dark-Themed Floating Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-6 right-6 z-[1000000] flex flex-col gap-2.5 max-w-[340px] w-full font-sans pointer-events-none">
          <div className="flex flex-col gap-2.5 w-full items-end">
            {toasts.map((t) => (
              <div 
                key={t.id} 
                className="pointer-events-auto bg-[#1c1c1f]/95 backdrop-blur-md border border-neutral-800 text-white p-4 rounded-2xl shadow-[0_12px_30px_rgba(0,0,0,0.5)] flex items-start gap-3.5 w-full transition-all duration-300 animate-in slide-in-from-bottom-5 fade-in ease-out hover:border-neutral-700 hover:scale-[1.01]"
              >
                {t.icon && <span className="text-base shrink-0 mt-0.5 select-none">{t.icon}</span>}
                <div className="flex-1 text-left">
                  <h4 className="font-bold text-xs text-neutral-100 tracking-tight leading-none">{t.title}</h4>
                  <p className="text-[10px] text-neutral-400 font-semibold mt-1.5 leading-snug">{t.description}</p>
                </div>
              </div>
            ))}
            
            {/* View All / Clear Decorator */}
            <div className="flex items-center gap-2 mt-1 px-1 animate-in fade-in duration-300 pointer-events-auto self-start">
              <span className="bg-neutral-800 text-neutral-300 rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-black">{toasts.length}</span>
              <button 
                onClick={() => setToasts([])} 
                className="text-[11px] font-black text-neutral-400 hover:text-white transition-colors cursor-pointer flex items-center gap-1"
              >
                전체 지우기 ↗
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
