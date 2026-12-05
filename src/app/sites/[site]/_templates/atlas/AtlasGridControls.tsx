'use client'

import { useEffect, useOptimistic, useRef, useState, useTransition, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { updateAtlasColumnsAction } from '@/app/actions/atlas'
import { ATLAS_GRID_COLUMN_OPTIONS, normalizeAtlasGridColumns, type AtlasGridColumns } from '@/lib/atlasSettings'
import AtlasStoryMotion from './AtlasStoryMotion'

/** The creator's saved layout is shared by every visitor; no browser override. */
export default function AtlasGridControls({ creatorName, initialColumns = 3, isOwner, children }: {
  creatorName: string
  initialColumns?: number
  isOwner: boolean
  children: ReactNode
}) {
  const collection = useRef<HTMLDivElement>(null)
  const savedColumns = normalizeAtlasGridColumns(initialColumns)
  const [columns, setColumns] = useOptimistic(savedColumns)
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const router = useRouter()

  useEffect(() => {
    const element = collection.current
    if (!element) return
    let frame = 0
    let previousWidth = -1
    let previousHeight = -1
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const { width, height } = entry.contentRect
      if (width === previousWidth && height === previousHeight) return
      previousWidth = width
      previousHeight = height
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => ScrollTrigger.refresh())
    })
    observer.observe(element)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [])

  const selectColumns = (nextColumns: AtlasGridColumns) => {
    if (isPending || nextColumns === savedColumns) return
    setError('')
    startTransition(async () => {
      setColumns(nextColumns)
      try {
        const result = await updateAtlasColumnsAction(creatorName, nextColumns)
        if (!result.success) { setError(result.error || '열 수를 저장하지 못했습니다. 다시 시도해 주세요.'); return }
        router.refresh()
      } catch {
        setError('열 수를 저장하지 못했습니다. 다시 시도해 주세요.')
      }
    })
  }

  return (
    <div ref={collection} className="at-collection-layout" data-at-columns={columns}>
      {isOwner && <div className="at-grid-settings" id="atlas-layout-settings" data-at-edit-action>
        <div className="at-grid-settings-heading"><strong>게시글 열 수</strong><span>저장하면 모든 방문자에게 적용됩니다.</span></div>
        <div className="at-grid-controls" role="group" aria-label="데스크톱 작품 열 수">
          <span>넓은 화면</span>
          {ATLAS_GRID_COLUMN_OPTIONS.map(choice => <button key={choice} type="button" aria-pressed={columns === choice} disabled={isPending} onClick={() => selectColumns(choice)}>{choice}열</button>)}
          <span role="status">{isPending ? '저장 중…' : '태블릿 2열 · 모바일 1열'}</span>
        </div>
        {error && <p className="at-grid-error" role="alert">{error}</p>}
      </div>}
      <AtlasStoryMotion layoutKey={columns} isOwner={isOwner}>{children}</AtlasStoryMotion>
    </div>
  )
}
