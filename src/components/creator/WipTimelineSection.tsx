'use client'

import React, { useState, useEffect, useRef } from 'react'
import Image from 'next/image'
import { useHydrated } from '@/lib/client-state'
import type { PortfolioProject, PortfolioWipLog, PublicPortfolioSection } from '@/types/portfolio'
import { createPortal } from 'react-dom'
import { Plus, Trash2, Edit2, X, ChevronDown, ChevronLeft, ChevronRight, LayoutGrid, List } from 'lucide-react'
import { createWipLogAction, deleteWipLogAction, updateWipLogAction, reorderWipLogsAction } from '@/app/actions/wip'
import { updateSectionContentAction } from '@/app/actions/section'
import { handleSessionExpired } from '@/components/ui/session-expired'
import AtlasWipTimeline from './AtlasWipTimeline'
import ShowcaseWipTimeline from '@/app/sites/[site]/_templates/showcase/ShowcaseWipTimeline'
import WipDialogFrame from './WipDialogFrame'

interface WipTimelineSectionProps {
  section: Pick<PublicPortfolioSection, 'id' | 'name'> & Partial<PublicPortfolioSection>
  wipLogs: PortfolioWipLog[]
  projects: (Pick<PortfolioProject, 'id' | 'title' | 'thumbnail_url'> & Partial<PortfolioProject>)[]
  isOwner?: boolean
  creatorName: string
  onOpenProject?: (projectId: string) => void
  variant?: 'default' | 'atlas'
  /** Use the editorial journal while retaining the shared log actions and editor. */
  showcase?: boolean
}

// Optimistic entries have no persisted creator/update metadata until the action returns.
type TimelineLog = Omit<PortfolioWipLog, 'creator_id' | 'updated_at'>

// [SIZE:WxH] 또는 [SIZE:W] 제거용 클렌저 (Connected Project 옵션용)
const cleanProjectTitle = (title: string) => {
  if (!title) return ''
  return title.replace(/\[SIZE:[1-3](?:x[1-3])?\]/, '').trim()
}

// 섹션 content 복합 설정 파서 — layout | dir | title 을 한 문자열에 보관한다.
// ⚠ 구분자가 '|' 와 ':' 라 제목은 반드시 encodeURIComponent 로 감싼다(제목에 |,: 가 들어가면 파서가 깨짐).
// ⚠ 예전 값에 남아 있는 accordion:* 은 무시한다(아코디언 기능 제거됨). 파싱만 조용히 흘려보낸다.
type WipDir = 'asc' | 'desc'
type WipLayout = 'horizontal' | 'vertical'

// Match the existing page query after edits, including manually ordered records.
const orderAtlasLogs = <T extends { sort_order?: number; created_at: string | Date }>(items: T[]) =>
  [...items].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)
    || new Date(a.created_at).getTime() - new Date(b.created_at).getTime())

const parseSectionConfig = (content?: string | null) => {
  let layout: WipLayout = 'horizontal'
  let dir: WipDir = 'desc'
  let title = ''

  if (content) {
    content.split('|').forEach(part => {
      if (part.startsWith('layout:')) {
        const val = part.slice('layout:'.length)
        if (val === 'horizontal' || val === 'vertical') layout = val
      }
      if (part.startsWith('dir:')) {
        const val = part.slice('dir:'.length)
        if (val === 'asc' || val === 'desc') dir = val
      }
      if (part.startsWith('title:')) {
        try { title = decodeURIComponent(part.slice('title:'.length)) } catch { /* 깨진 값은 무시 */ }
      }
    })
  }

  return { layout, dir, title }
}

const serializeSectionConfig = (layout: WipLayout, dir: WipDir, title: string) => {
  return `layout:${layout}|dir:${dir}|title:${encodeURIComponent(title || '')}`
}

export default function WipTimelineSection({
  section,
  wipLogs = [],
  projects = [],
  isOwner = false,
  creatorName,
  onOpenProject,
  variant = 'default',
  showcase = false,
}: WipTimelineSectionProps) {
  const isAtlas = variant === 'atlas'
  const isShowcase = showcase && !isAtlas
  const designedTimeline = isAtlas || isShowcase
  const rootRef = useRef<HTMLDivElement>(null)
  const [modalTheme, setModalTheme] = useState<React.CSSProperties>({})
  const [logs, setLogs] = useState<TimelineLog[]>(wipLogs)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const mounted = useHydrated()
  const [editingLogId, setEditingLogId] = useState<string | null>(null)
  const [isReordering, setIsReordering] = useState(false)

  const openModal = () => {
    if (isAtlas && rootRef.current) {
      const theme = getComputedStyle(rootRef.current)
      const variables = ['--at-paper', '--at-ink', '--at-muted', '--at-line', '--at-accent', '--card-corner-radius']
      setModalTheme(Object.fromEntries(variables.map(key => [key, theme.getPropertyValue(key)])) as React.CSSProperties)
    }
    setIsModalOpen(true)
  }
  const closeModal = () => { setIsModalOpen(false); setEditingLogId(null) }

  // 레이아웃 모드 상태 ('horizontal' = 가로형 슬라이더, 'vertical' = 세로형 미니멀 리스트)
  const [layoutMode, setLayoutMode] = useState<WipLayout>(() => parseSectionConfig(section.content).layout)
  // 표시 방향 — 직접 정한 순서를 그대로 볼지(asc) 뒤집어 볼지(desc)
  const [sortDir, setSortDir] = useState<WipDir>(() => parseSectionConfig(section.content).dir)
  // 섹션 이름과 분리된 타임라인 전용 제목
  const [headingTitle, setHeadingTitle] = useState(() => parseSectionConfig(section.content).title)
  const [isEditingHeading, setIsEditingHeading] = useState(false)
  const [headingDraft, setHeadingDraft] = useState('')

  // 카드 끌어 순서 바꾸기
  const [dragId, setDragId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)

  // 물리 슬라이더 터치/드래그 인터랙션 제어 Refs
  const sliderRef = useRef<HTMLDivElement>(null)
  const isDown = useRef(false)
  const startX = useRef(0)
  const scrollLeftState = useRef(0)
  const velocity = useRef(0)
  const rafId = useRef<number | null>(null)
  const lastTime = useRef(0)
  const lastX = useRef(0)

  const handleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('a')) return
    isDown.current = true
    startX.current = e.pageX - (sliderRef.current?.offsetLeft || 0)
    scrollLeftState.current = sliderRef.current?.scrollLeft || 0
    lastX.current = e.pageX
    lastTime.current = Date.now()
    velocity.current = 0
    if (rafId.current) cancelAnimationFrame(rafId.current)
  }

  const handleMouseLeave = () => {
    isDown.current = false
    if (velocity.current !== 0) applyInertia()
  }

  const handleMouseUp = () => {
    isDown.current = false
    if (velocity.current !== 0) applyInertia()
  }

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDown.current || !sliderRef.current) return
    e.preventDefault()
    const x = e.pageX - sliderRef.current.offsetLeft
    const walk = (x - startX.current) * 1.5
    sliderRef.current.scrollLeft = scrollLeftState.current - walk

    const now = Date.now()
    const dt = now - lastTime.current
    const dx = e.pageX - lastX.current
    if (dt > 0) {
      velocity.current = -dx / dt
    }
    lastX.current = e.pageX
    lastTime.current = now
  }

  const applyInertia = () => {
    if (!sliderRef.current) return
    sliderRef.current.scrollLeft += velocity.current * 16
    velocity.current *= 0.92
    if (Math.abs(velocity.current) > 0.05) {
      rafId.current = requestAnimationFrame(applyInertia)
    }
  }

  const handleArrowClick = (direction: 'prev' | 'next') => {
    if (!sliderRef.current) return
    if (rafId.current) cancelAnimationFrame(rafId.current)
    const cardWidth = 340
    const scrollAmount = direction === 'prev' ? -cardWidth : cardWidth
    sliderRef.current.scrollTo({
      left: sliderRef.current.scrollLeft + scrollAmount,
      behavior: 'smooth'
    })
  }

  const [previousConfig, setPreviousConfig] = useState({ id: section.id, content: section.content })
  if (previousConfig.id !== section.id || previousConfig.content !== section.content) {
    setPreviousConfig({ id: section.id, content: section.content })
    const config = parseSectionConfig(section.content)
    setLayoutMode(config.layout)
    setSortDir(config.dir)
    setHeadingTitle(config.title)
  }

  useEffect(() => {
    return () => {
      if (rafId.current) cancelAnimationFrame(rafId.current)
    }
  }, [section.id, section.content])

  // 설정 3종은 한 문자열에 같이 들어가므로 저장은 언제나 셋 다 실어 보낸다
  const persistConfig = async (next: { layout?: WipLayout, dir?: WipDir, title?: string }) => {
    if (!isOwner) return
    try {
      const serialized = serializeSectionConfig(
        next.layout ?? layoutMode,
        next.dir ?? sortDir,
        next.title ?? headingTitle,
      )
      handleSessionExpired(await updateSectionContentAction(section.id, serialized, creatorName))
    } catch (e) {
      console.error('Failed to persist WIP section config:', e)
    }
  }

  const handleLayoutModeChange = (mode: WipLayout) => {
    setLayoutMode(mode)
    persistConfig({ layout: mode })
  }

  const handleSortDirChange = (dir: WipDir) => {
    setSortDir(dir)
    persistConfig({ dir })
  }

  const saveHeading = () => {
    const next = headingDraft.trim().slice(0, 60)
    setHeadingTitle(next)
    setIsEditingHeading(false)
    persistConfig({ title: next })
  }

  // 화면 순서. logs 는 서버가 '정방향(오래된→최신)'으로 준 배열이고, 내림차순이면 뒤집어 보여 준다.
  // 기본값이 desc 라 아무 설정도 안 한 포트폴리오는 예전과 같은 최신순으로 보인다.
  const orderedLogs = sortDir === 'desc' ? [...logs].reverse() : logs

  // 끌어 놓기로 순서 바꾸기 — 화면 순서를 그대로 저장한다(내림차순이면 되돌려서 저장)
  const handleCardDrop = async (targetId: string, sourceId = dragId) => {
    if (!isOwner || !sourceId || sourceId === targetId || isReordering) { setDragId(null); setDragOverId(null); return }

    const view = [...orderedLogs]
    const from = view.findIndex(l => l.id === sourceId)
    const to = view.findIndex(l => l.id === targetId)
    setDragId(null)
    setDragOverId(null)
    if (from < 0 || to < 0) return

    const [moved] = view.splice(from, 1)
    view.splice(to, 0, moved)

    // 저장은 언제나 '정방향(asc)' 기준 — 화면이 뒤집힌 상태면 되돌려서 보낸다
    const stored = sortDir === 'desc' ? [...view].reverse() : view
    const previousLogs = logs
    setLogs(designedTimeline ? stored.map((log, index) => ({ ...log, sort_order: index })) : stored)
    setIsReordering(true)

    try {
      await reorderWipLogsAction(creatorName, stored.map(l => l.id))
    } catch (e) {
      console.error('Failed to save WIP order:', e)
      setLogs(previousLogs)
      alert('순서 저장에 실패했습니다.')
    } finally {
      setIsReordering(false)
    }
  }

  // Form State
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [mediaUrl, setMediaUrl] = useState('')
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [customDate, setCustomDate] = useState(() => {
    if (typeof window !== 'undefined') {
      return new Date().toISOString().split('T')[0]
    }
    return ''
  })
  const [endDate, setEndDate] = useState('') // 종료 날짜 추가
  const [fontStyle, setFontStyle] = useState<'sans' | 'serif' | 'mono'>('sans')

  // 설명 및 기간 메타 데이터 파서 [RANGE:YYYY-MM-DD][FONT:sans]본문내용...
  const parseDescriptionAndMeta = (desc: string | null) => {
    const result: { text: string; fontClass: string; style?: React.CSSProperties; endDate: string } = { text: '', fontClass: 'font-sans', endDate: '' }
    if (!desc) return result

    let currentStr = desc
    
    // 1. [RANGE:YYYY-MM-DD] 디코딩
    if (currentStr.startsWith('[RANGE:')) {
      const closingBracketIndex = currentStr.indexOf(']')
      if (closingBracketIndex !== -1) {
        result.endDate = currentStr.substring(7, closingBracketIndex)
        currentStr = currentStr.substring(closingBracketIndex + 1)
      }
    }

    // 2. [FONT:fontType] 디코딩
    if (currentStr.startsWith('[FONT:')) {
      const closingBracketIndex = currentStr.indexOf(']')
      if (closingBracketIndex !== -1) {
        const fontType = currentStr.substring(6, closingBracketIndex)
        const text = currentStr.substring(closingBracketIndex + 1)
        result.text = text

        if (fontType === 'serif') {
          result.fontClass = 'font-serif'
          result.style = { fontFamily: "'Nanum Myeongjo', serif" }
        } else if (fontType === 'mono') {
          result.fontClass = 'font-mono text-[12px] tracking-wide font-medium'
        } else {
          result.fontClass = 'font-sans font-medium'
        }
        return result
      }
    }

    result.text = currentStr
    return result
  }

  const handleEditClick = (log: TimelineLog) => {
    setEditingLogId(log.id)
    setTitle(log.title)
    const metaConfig = parseDescriptionAndMeta(log.description)
    setDescription(metaConfig.text)
    setEndDate(metaConfig.endDate || '')
    
    if (log.description && log.description.includes('[FONT:')) {
      const match = log.description.match(/\[FONT:(sans|serif|mono)\]/)
      if (match) {
        const font = match[1]
        setFontStyle(font === 'serif' || font === 'mono' ? font : 'sans')
      } else {
        setFontStyle('sans')
      }
    } else {
      setFontStyle('sans')
    }
    setMediaUrl(log.media_url || '')
    setSelectedProjectId(log.project_id || '')
    if (log.created_at) {
      const d = new Date(log.created_at)
      setCustomDate(d.toISOString().split('T')[0])
    } else {
      setCustomDate(new Date().toISOString().split('T')[0])
    }
    openModal()
  }

  const handleCreateLog = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return

    setIsSubmitting(true)
    
    // RANGE 정보와 FONT 정보를 규격 프리픽스로 병합 인코딩
    const rangePrefix = endDate ? `[RANGE:${endDate}]` : ''
    const encodedDescription = `${rangePrefix}[FONT:${fontStyle}]${description.trim()}`
    
    const targetDate = customDate ? new Date(customDate) : new Date()

    if (editingLogId) {
      const linkedProject = projects.find(p => p.id === selectedProjectId)
      const previousLogs = [...logs]
      setLogs(prev => {
        const next = prev.map(log => log.id === editingLogId ? {
          ...log,
          title: title.trim(),
          description: encodedDescription,
          media_url: mediaUrl.trim() || null,
          project_id: selectedProjectId || null,
          project: linkedProject ? { ...linkedProject, category_id: linkedProject.category_id ?? null } : null,
          created_at: targetDate
        } : log)
        return designedTimeline ? orderAtlasLogs(next) : next
      })
      setIsModalOpen(false)

      try {
        const updated = await updateWipLogAction(
          creatorName,
          editingLogId,
          title.trim(),
          encodedDescription,
          mediaUrl.trim() || undefined,
          selectedProjectId || undefined,
          customDate || undefined
        )
        setLogs(prev => {
          const next = prev.map(log => log.id === editingLogId ? updated : log)
          return designedTimeline ? orderAtlasLogs(next) : next
        })
      } catch (error) {
        console.error('Failed to update WIP log:', error)
        alert('로그 수정 중 오류가 발생했습니다.')
        setLogs(previousLogs)
      } finally {
        setIsSubmitting(false)
        setEditingLogId(null)
      }
    } else {
      const tempId = 'temp-' + Date.now()
      const linkedProject = projects.find(p => p.id === selectedProjectId)
      const optimisticLog = {
        id: tempId,
        title: title.trim(),
        description: encodedDescription,
        media_url: mediaUrl.trim() || null,
        project_id: selectedProjectId || null,
        project: linkedProject ? { ...linkedProject, category_id: linkedProject.category_id ?? null } : null,
        created_at: targetDate,
        sort_order: 0
      }
      setLogs(prev => designedTimeline ? orderAtlasLogs([...prev, optimisticLog]) : [optimisticLog, ...prev])
      setIsModalOpen(false)

      try {
        const realLog = await createWipLogAction(
          creatorName,
          optimisticLog.title,
          optimisticLog.description,
          optimisticLog.media_url || undefined,
          optimisticLog.project_id || undefined,
          customDate || undefined
        )
        setLogs(prev => {
          const next = prev.map(log => log.id === tempId ? realLog : log)
          return designedTimeline ? orderAtlasLogs(next) : next
        })
      } catch (error) {
        console.error('Failed to create WIP log:', error)
        alert('로그 저장 중 오류가 발생했습니다.')
        setLogs(prev => prev.filter(log => log.id !== tempId))
      } finally {
        setIsSubmitting(false)
      }
    }

    setTitle('')
    setDescription('')
    setMediaUrl('')
    setSelectedProjectId('')
    setCustomDate(new Date().toISOString().split('T')[0])
    setEndDate('')
    setFontStyle('sans')
    setEditingLogId(null)
  }

  const handleDeleteLog = async (logId: string) => {
    if (!confirm('이 작업 로그를 삭제하시겠습니까?')) return
    const previousLogs = [...logs]
    setLogs(prev => prev.filter(log => log.id !== logId))
    try {
      await deleteWipLogAction(creatorName, logId)
    } catch (error) {
      console.error('Failed to delete WIP log:', error)
      alert('로그 삭제 중 오류가 발생했습니다.')
      setLogs(previousLogs)
    }
  }

  // 날짜 포맷터 (단일 날짜 혹은 기간 지원)
  const formatPeriod = (startDateInput: string | Date, endDateStr?: string) => {
    const formatSingle = (dateInput: string | Date) => {
      const d = new Date(dateInput)
      return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
    }
    
    const startFormatted = formatSingle(startDateInput)
    if (endDateStr) {
      const endD = new Date(endDateStr)
      const endFormatted = `${endD.getFullYear()}.${String(endD.getMonth() + 1).padStart(2, '0')}.${String(endD.getDate()).padStart(2, '0')}`
      return `${startFormatted} ~ ${endFormatted}`
    }
    return startFormatted
  }

  const TimelinePresentation = isShowcase ? ShowcaseWipTimeline : AtlasWipTimeline

  // data-wip-timeline 은 순수 표식이다(스타일·동작 없음). 레이아웃 템플릿이 어두운 지면에서
  // 이 영역만 정확히 되칠할 수 있도록 두는 것으로, 클래스 토큰(text-neutral-950 등)으로
  // 더듬어 찾으면 같은 토큰을 쓰는 카드 내부·툴팁까지 휩쓸려 흰 글씨가 흰 카드에 얹힌다.
  return (
    <div ref={rootRef} data-wip-timeline={designedTimeline ? undefined : true} data-wip-theme={isAtlas ? 'atlas' : undefined} data-sc-journal-host={isShowcase ? true : undefined} className={isShowcase ? 'sc-journal-host w-full min-w-0' : isAtlas ? 'at-wip-host w-full min-w-0' : 'w-full max-w-6xl mx-auto px-6 py-20 relative bg-transparent'}>
      {designedTimeline ? <TimelinePresentation
        showHeading={section.show_title !== false || isOwner}
        entries={orderedLogs.map(log => {
          const meta = parseDescriptionAndMeta(log.description)
          return { id: log.id, title: log.title, period: formatPeriod(log.created_at, meta.endDate),
            description: meta.text, fontClass: meta.fontClass, fontStyle: meta.style,
            mediaUrl: log.media_url, projectId: log.project ? log.project_id : undefined,
            projectTitle: log.project ? cleanProjectTitle(log.project.title) : undefined }
        })}
        heading={headingTitle}
        layout={layoutMode}
        direction={sortDir}
        isOwner={isOwner}
        busy={isSubmitting || isReordering}
        onLayoutChange={handleLayoutModeChange}
        onDirectionChange={handleSortDirChange}
        onHeadingChange={next => { setHeadingTitle(next); void persistConfig({ title: next }) }}
        onAdd={() => {
          setEditingLogId(null); setTitle(''); setDescription(''); setMediaUrl(''); setSelectedProjectId('')
          setCustomDate(new Date().toISOString().split('T')[0]); setEndDate(''); setFontStyle('sans'); openModal()
        }}
        onEdit={id => { const log = logs.find(item => item.id === id); if (log) handleEditClick(log) }}
        onDelete={id => { void handleDeleteLog(id) }}
        onMove={(id, targetId) => { void handleCardDrop(targetId, id) }}
        onOpenProject={onOpenProject}
      /> : <>
      {/* 절제된 미니멀리즘 헤더 */}
      <div className="relative flex flex-col md:flex-row md:items-end justify-between gap-6 mb-16 pb-6 border-b-2 border-[color:var(--bc-theme-border,#b3b3b3)] dark:border-neutral-700 z-10">
        <div className="min-w-0">
          {/* 제목은 섹션 이름과 분리 — 비워 두면 '작업 타임라인' */}
          {isEditingHeading ? (
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={headingDraft}
                onChange={e => setHeadingDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') { e.preventDefault(); saveHeading() }
                  if (e.key === 'Escape') setIsEditingHeading(false)
                }}
                maxLength={60}
                placeholder="작업 타임라인"
                className="text-3xl font-bold tracking-tight bg-transparent border-b-2 border-neutral-400 dark:border-neutral-600 focus:border-neutral-950 dark:focus:border-neutral-100 outline-none text-neutral-950 dark:text-neutral-50 w-full max-w-md"
              />
              <button type="button" onClick={saveHeading} className="text-[11px] font-black px-3 py-1.5 rounded-md bg-neutral-950 dark:bg-neutral-100 text-white dark:text-neutral-950 shrink-0">
                저장
              </button>
              <button type="button" onClick={() => setIsEditingHeading(false)} className="text-[11px] font-bold px-2 py-1.5 text-neutral-500 shrink-0">
                취소
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 group/heading">
              <h2 className="text-3xl font-bold tracking-tight text-neutral-950 dark:text-neutral-5 font-sans">
                {headingTitle || '작업 타임라인'}
              </h2>
              {isOwner && (
                <button
                  type="button"
                  title="타임라인 제목 바꾸기"
                  onClick={() => { setHeadingDraft(headingTitle); setIsEditingHeading(true) }}
                  className="opacity-0 group-hover/heading:opacity-100 transition-opacity p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <Edit2 size={14} />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-4">
          {/* 극도로 슬림하고 눈에 잘 띄는 스위처 */}
          <div className="flex bg-neutral-200 dark:bg-neutral-800 p-0.5 rounded-lg border border-neutral-300 dark:border-neutral-700">
            <button
              type="button"
              title="가로 카드 보기"
              onClick={() => handleLayoutModeChange('horizontal')}
              className={`p-1.5 rounded-md transition-all flex items-center justify-center cursor-pointer border-0 ${
                layoutMode === 'horizontal'
                  ? 'bg-neutral-950 dark:bg-neutral-100 text-white dark:text-neutral-950 shadow-md scale-102 font-bold'
                  : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 bg-transparent'
              }`}
            >
              <LayoutGrid size={14} />
            </button>
            <button
              type="button"
              title="세로 목록 보기"
              onClick={() => handleLayoutModeChange('vertical')}
              className={`p-1.5 rounded-md transition-all flex items-center justify-center cursor-pointer border-0 ${
                layoutMode === 'vertical'
                  ? 'bg-neutral-950 dark:bg-neutral-100 text-white dark:text-neutral-950 shadow-md scale-102 font-bold'
                  : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 bg-transparent'
              }`}
            >
              <List size={14} />
            </button>
          </div>

          {/* 표시 순서 — 직접 정한 순서를 정방향/역방향 중 어느 쪽으로 볼지 */}
          <div title="카드를 보여줄 방향입니다. 순서 자체는 카드를 끌어서 바꿉니다." className="flex bg-neutral-200 dark:bg-neutral-800 p-0.5 rounded-lg border border-neutral-300 dark:border-neutral-700">
            <button
              type="button"
              onClick={() => handleSortDirChange('asc')}
              className={`px-3 py-1.5 text-[10px] font-black tracking-wide rounded-md transition-all cursor-pointer border-0 ${
                sortDir === 'asc'
                  ? 'bg-neutral-950 dark:bg-neutral-100 text-white dark:text-neutral-950 shadow-md'
                  : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 bg-transparent'
              }`}
            >
              오름차순 ↑
            </button>
            <button
              type="button"
              onClick={() => handleSortDirChange('desc')}
              className={`px-3 py-1.5 text-[10px] font-black tracking-wide rounded-md transition-all cursor-pointer border-0 ${
                sortDir === 'desc'
                  ? 'bg-neutral-950 dark:bg-neutral-100 text-white dark:text-neutral-950 shadow-md'
                  : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 bg-transparent'
              }`}
            >
              내림차순 ↓
            </button>
          </div>

          {isOwner && (
            <button
              type="button"
              title="새 작업 기록 추가"
              onClick={() => setIsModalOpen(true)}
              className="flex items-center gap-2 px-6 py-3 text-[13px] font-bold border-2 border-neutral-950 dark:border-neutral-100 bg-neutral-950 dark:bg-neutral-100 hover:bg-neutral-850 dark:hover:bg-white text-white dark:text-neutral-950 rounded-lg transition-all cursor-pointer shadow-[0_4px_16px_rgba(0,0,0,0.15)] active:scale-95"
            >
              <Plus size={15} strokeWidth={3} />
              기록 추가
            </button>
          )}
        </div>
      </div>

      {logs.length === 0 ? (
        isOwner ? (
          /* 처음 쓰는 사용자를 위한 안내형 빈 상태 — 이 기능이 무엇이고 어떻게 시작하는지 알려준다. */
          <div className="text-center py-16 px-6 border-2 border-dashed border-neutral-300 dark:border-neutral-800 rounded-2xl bg-white dark:bg-neutral-900/10 z-10 shadow-sm max-w-2xl mx-auto">
            <div className="w-12 h-12 mx-auto mb-4 rounded-2xl bg-neutral-100 dark:bg-neutral-800 flex items-center justify-center">
              <List size={22} className="text-neutral-500" />
            </div>
            <h3 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">작업 과정을 기록해보세요</h3>
            <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400 leading-relaxed">
              스케치 → 시행착오 → 완성까지, 작업 과정을 시간순으로 남기면<br className="hidden sm:inline" />
              방문자가 결과물뿐 아니라 &lsquo;어떻게 만들었는지&rsquo;까지 볼 수 있어요.
            </p>
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-neutral-950 dark:bg-neutral-100 text-white dark:text-neutral-950 text-sm font-bold hover:bg-neutral-800 dark:hover:bg-white transition-colors"
            >
              <Plus size={16} strokeWidth={3} /> 첫 기록 추가하기
            </button>
            <p className="mt-4 text-[11px] text-neutral-400">예) &ldquo;7/12 렌더링 60fps로 최적화&rdquo; · &ldquo;성벽 구조 스케치&rdquo;</p>
          </div>
        ) : (
          <div className="text-center py-16 border-2 border-dashed border-neutral-300 dark:border-neutral-850 rounded-xl bg-white dark:bg-neutral-900/10 z-10">
            <p className="text-sm text-neutral-400">아직 기록된 작업 과정이 없습니다.</p>
          </div>
        )
      ) : (
        <div className="w-full relative z-10">
          {layoutMode === 'horizontal' ? (
            <>
              <div 
                ref={sliderRef}
                onMouseDown={handleMouseDown}
                onMouseLeave={handleMouseLeave}
                onMouseUp={handleMouseUp}
                onMouseMove={handleMouseMove}
                className="flex items-start gap-8 overflow-x-auto no-scrollbar cursor-grab active:cursor-grabbing pb-6 pt-1 px-1"
                style={{ 
                  scrollbarWidth: 'none', 
                  msOverflowStyle: 'none',
                  scrollBehavior: 'smooth'
                }}
              >
                {orderedLogs.map((log) => {
                  const metaConfig = parseDescriptionAndMeta(log.description)
                  return (
                    <div
                      key={log.id}
                      onDragOver={e => { if (dragId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOverId(log.id) } }}
                      onDrop={e => { if (dragId) { e.preventDefault(); handleCardDrop(log.id) } }}
                      className={`w-[290px] md:w-[340px] shrink-0 relative flex flex-col justify-between bg-white dark:bg-[#0e0e0e] border-2 border-neutral-350 dark:border-neutral-800 shadow-[0_4px_20px_rgba(0,0,0,0.04)] hover:shadow-[0_8px_30px_rgba(0,0,0,0.08)] rounded-2xl p-6 transition-all duration-300 hover:border-neutral-950 dark:hover:border-neutral-100 group/card ${
                        dragOverId === log.id && dragId !== log.id ? 'ring-2 ring-blue-500 ring-offset-2' : ''
                      } ${dragId === log.id ? 'opacity-40' : ''}`}
                    >
                      {/* 선명하게 눈에 띄는 탑 바 */}
                      <div className="flex items-center justify-between mb-4 border-b border-neutral-100 dark:border-neutral-900 pb-2 shrink-0">
                        <span className="text-[12.5px] font-mono tracking-wider text-neutral-600 dark:text-neutral-350 font-extrabold">
                          {formatPeriod(log.created_at, metaConfig.endDate)}
                        </span>
                        {isOwner && (
                          <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                            <button
                              type="button"
                              title="수정"
                              onClick={() => handleEditClick(log)}
                              className="opacity-0 group-hover/card:opacity-100 transition-opacity text-neutral-500 hover:text-black dark:text-neutral-400 dark:hover:text-white p-1 cursor-pointer rounded"
                            >
                              <Edit2 size={11} />
                            </button>
                            <button
                              type="button"
                              title="삭제"
                              onClick={() => handleDeleteLog(log.id)}
                              className="opacity-0 group-hover/card:opacity-100 transition-opacity text-neutral-500 hover:text-red-600 p-1 cursor-pointer rounded"
                            >
                              <Trash2 size={11} />
                            </button>
                            <span
                              draggable
                              title="끌어서 순서 바꾸기"
                              onDragStart={e => {
                                setDragId(log.id)
                                e.dataTransfer.effectAllowed = 'move'
                                e.dataTransfer.setData('text/plain', log.id)
                                isDown.current = false // 슬라이더 관성 스크롤과 겹치지 않게
                              }}
                              onDragEnd={() => { setDragId(null); setDragOverId(null) }}
                              className="cursor-grab active:cursor-grabbing text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 text-sm font-black px-1 select-none transition-colors"
                            >
                              ⣿
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="relative shrink-0">
                        <h3 className="text-[17px] sm:text-[18px] font-black text-neutral-950 dark:text-white leading-snug tracking-tight">
                          {log.title}
                        </h3>
                      </div>

                      {/* 내용은 항상 함께 보여 준다(아코디언 제거) */}
                      <div className="mt-3.5">
                        {metaConfig.text && (
                          <p
                            className={`text-[13.5px] md:text-[15px] text-neutral-800 dark:text-neutral-200 leading-relaxed whitespace-pre-wrap ${metaConfig.fontClass}`}
                            style={metaConfig.style}
                          >
                            {metaConfig.text}
                          </p>
                        )}

                        {log.media_url && (
                          <div 
                            className="mt-4 overflow-hidden border border-neutral-200 dark:border-neutral-800 max-h-[140px] w-full bg-neutral-100 dark:bg-neutral-900/80 rounded-xl"
                          >
                            <Image width={480} height={300} unoptimized
                              src={log.media_url}
                              alt="WIP Attachment"
                              className="w-full h-full object-cover max-h-[140px] transition-transform duration-500 group-hover/card:scale-[1.02]"
                              draggable={false}
                              onError={(e) => {
                                (e.target as HTMLElement).style.display = 'none'
                              }}
                            />
                          </div>
                        )}

                        {/* 연결된 작품이 있을 때만 풋터를 만든다 — 예전엔 '기록' 글자 하나 때문에
                            빈 줄과 구분선이 항상 붙어 카드 아래가 떠 보였다(수정·삭제는 상단 바로 이동) */}
                        {log.project && (
                          <div className="mt-4 pt-3 border-t border-neutral-100 dark:border-neutral-900" onClick={e => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => log.project && onOpenProject?.(log.project.id)}
                              className="inline-flex items-center gap-1 text-[11.5px] font-mono tracking-wider text-neutral-950 hover:text-blue-600 dark:text-neutral-50 dark:hover:text-blue-400 transition-colors cursor-pointer uppercase font-black bg-transparent border-0 underline decoration-2"
                            >
                              작품 보기
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* 미니멀 제어 단추 */}
              <div className="flex justify-center gap-2.5 mt-6">
                <button 
                  type="button" 
                  onClick={() => handleArrowClick('prev')}
                  className="p-2.5 border-2 border-neutral-350 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-800 dark:text-neutral-200 transition-all rounded-lg cursor-pointer flex items-center justify-center active:scale-95 shadow-sm"
                >
                  <ChevronLeft size={16} strokeWidth={2.5} />
                </button>
                <button 
                  type="button" 
                  onClick={() => handleArrowClick('next')}
                  className="p-2.5 border-2 border-neutral-350 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-800 dark:text-neutral-200 transition-all rounded-lg cursor-pointer flex items-center justify-center active:scale-95 shadow-sm"
                >
                  <ChevronRight size={16} strokeWidth={2.5} />
                </button>
              </div>
            </>
          ) : (
            
            /* 세로형 리스트 모드 - 칼처럼 뚜렷하고 선명한 타임라인 */
            <div className="relative border-l-2 border-[color:var(--bc-theme-border,#a3a3a3)] dark:border-neutral-700 ml-4 md:ml-6 space-y-10 py-2">
              {orderedLogs.map((log) => {
                const metaConfig = parseDescriptionAndMeta(log.description)
                return (
                  <div
                    key={log.id}
                    onDragOver={e => { if (dragId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOverId(log.id) } }}
                    onDrop={e => { if (dragId) { e.preventDefault(); handleCardDrop(log.id) } }}
                    className={`relative pl-6 md:pl-10 group/item ${dragId === log.id ? 'opacity-40' : ''}`}
                  >
                    {/* 단정하고 얇으며 고대비인 노드 포인트 */}
                    <div
                      className="absolute -left-[7px] top-4.5 w-3 h-3 rounded-full bg-[color:var(--bc-theme-strong,#0a0a0a)] dark:bg-neutral-100 border-2 border-white dark:border-[#0a0a0a] transition-all duration-300 group-hover/item:scale-110 shadow-sm"
                    />

                    {/* 세로형 미니멀리스트 갤러리 카드 */}
                    <div
                      className={`relative bg-white dark:bg-[#0e0e0e] border-2 border-neutral-350 dark:border-neutral-800 shadow-[0_4px_20px_rgba(0,0,0,0.03)] rounded-2xl p-6 transition-all duration-300 hover:border-neutral-950 dark:hover:border-neutral-100 ${
                        dragOverId === log.id && dragId !== log.id ? 'ring-2 ring-blue-500 ring-offset-2' : ''
                      }`}
                    >

                      <div className="flex items-center justify-between mb-4 border-b border-neutral-100 dark:border-neutral-900 pb-2 shrink-0">
                        <div className="flex items-center gap-3">
                          <span className="text-[12.5px] font-mono tracking-wider text-neutral-600 dark:text-neutral-350 font-extrabold">
                            {formatPeriod(log.created_at, metaConfig.endDate)}
                          </span>
                          <span className="text-[10px] font-mono text-neutral-300 dark:text-neutral-700">|</span>
                          <span className="text-[11px] font-mono text-neutral-600 dark:text-neutral-400 uppercase font-black tracking-wider">
                            작업 기록
                          </span>
                        </div>
                        {isOwner && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              title="수정"
                              onClick={() => handleEditClick(log)}
                              className="opacity-0 group-hover/item:opacity-100 transition-opacity text-neutral-500 hover:text-black dark:text-neutral-400 dark:hover:text-white p-1 cursor-pointer rounded"
                            >
                              <Edit2 size={11} />
                            </button>
                            <button
                              type="button"
                              title="삭제"
                              onClick={() => handleDeleteLog(log.id)}
                              className="opacity-0 group-hover/item:opacity-100 transition-opacity text-neutral-500 hover:text-red-600 p-1 cursor-pointer rounded"
                            >
                              <Trash2 size={11} />
                            </button>
                            <span
                              draggable
                              title="끌어서 순서 바꾸기"
                              onDragStart={e => {
                                setDragId(log.id)
                                e.dataTransfer.effectAllowed = 'move'
                                e.dataTransfer.setData('text/plain', log.id)
                              }}
                              onDragEnd={() => { setDragId(null); setDragOverId(null) }}
                              className="cursor-grab active:cursor-grabbing text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 text-sm font-black px-1 select-none transition-colors"
                            >
                              ⣿
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="relative shrink-0">
                        <h3 className="text-[16px] md:text-[18px] font-black text-neutral-950 dark:text-white leading-snug tracking-tight">
                          {log.title}
                        </h3>
                      </div>

                      {/* 내용은 항상 함께 보여 준다(아코디언 제거) */}
                      <div className="mt-3.5">
                        {metaConfig.text && (
                          <p
                            className={`text-[13.5px] md:text-[15px] text-neutral-800 dark:text-neutral-200 leading-relaxed whitespace-pre-wrap ${metaConfig.fontClass}`}
                            style={metaConfig.style}
                          >
                            {metaConfig.text}
                          </p>
                        )}

                        {log.media_url && (
                          <div 
                            className="mt-4 overflow-hidden border border-neutral-200 dark:border-neutral-855 max-h-[300px] max-w-[480px] bg-neutral-50 dark:bg-neutral-900/40 rounded-xl"
                          >
                            <Image width={480} height={300} unoptimized
                              src={log.media_url}
                              alt="WIP Attachment"
                              className="w-full h-full object-cover max-h-[300px] transition-transform duration-500 hover:scale-[1.01]"
                              draggable={false}
                              onError={(e) => {
                                (e.target as HTMLElement).style.display = 'none'
                              }}
                            />
                          </div>
                        )}

                        {/* 연결된 작품이 있을 때만 풋터 (수정·삭제는 상단 바로 이동) */}
                        {log.project && (
                          <div className="mt-4 pt-3 border-t border-neutral-100 dark:border-neutral-900" onClick={e => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => log.project && onOpenProject?.(log.project.id)}
                              className="inline-flex items-center gap-1.5 text-[11.5px] font-mono tracking-wider text-neutral-950 hover:text-blue-600 dark:text-neutral-50 dark:hover:text-blue-400 transition-colors cursor-pointer uppercase font-black bg-transparent border-0 underline decoration-2"
                            >
                              작품 보기
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      </>}
      {/* Reuse existing fields and actions; Atlas provides its own dialog surface. */}
      {isModalOpen && mounted && typeof window !== 'undefined' && createPortal(
        <WipDialogFrame atlas={isAtlas} theme={modalTheme} onClose={closeModal} labelledBy={`wip-dialog-title-${section.id}`}>
            <div className="at-wip-modal-header flex items-center justify-between border-b border-neutral-850 px-5 py-3.5 shrink-0 bg-[#181818]">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-neutral-400" />
                <h3 id={`wip-dialog-title-${section.id}`} className="text-sm font-black text-neutral-100 tracking-tight">
                  {editingLogId ? '작업 기록 수정' : '새 작업 기록'}
                </h3>
              </div>
              <button
                type="button"
                aria-label="작업 기록 창 닫기"
                onClick={() => {
                  setIsModalOpen(false)
                  setEditingLogId(null)
                }}
                className="text-neutral-500 hover:text-neutral-350 transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreateLog} className="at-wip-form flex-1 overflow-y-auto p-5 space-y-4 bg-[#181818] no-scrollbar">
              {/* 처음 쓰는 사용자를 위한 한 줄 안내 — 무엇을·어떻게 채우는지 */}
              <p className="text-[12px] text-neutral-400 leading-relaxed -mt-1">
                작업 과정을 한 건씩 기록하는 카드예요. <span className="text-neutral-200 font-bold">제목만 있으면 저장</span>되고, 나머지는 모두 선택이에요.
              </p>
              <div>
                <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                  제목 (최대 50자)
                </label>
                <input
                  type="text"
                  aria-label="기록 제목"
                  data-wip-autofocus={isAtlas ? true : undefined}
                  autoFocus={isAtlas}
                  required
                  maxLength={50}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="예) 렌더링을 60fps로 최적화"
                  className="w-full px-3 py-2.5 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 transition-colors text-neutral-200 placeholder-neutral-600 font-sans font-medium"
                />
              </div>

              <div>
                <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                  상세 내용 (선택)
                </label>
                <textarea
                  aria-label="상세 내용"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="스케치, 시행착오, 돌파구 등을 자유롭게 적어보세요…"
                  className="w-full px-3 py-2.5 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 transition-colors text-neutral-200 h-24 resize-none placeholder-neutral-600 font-sans leading-relaxed font-medium"
                />
              </div>

              {/* 시작 날짜 & 종료 날짜 기간 설정 그리드 */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                    시작 날짜
                  </label>
                  <input
                    type="date"
                    aria-label="시작 날짜"
                    required
                    value={customDate}
                    onChange={(e) => setCustomDate(e.target.value)}
                    className="w-full px-3 py-2 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 text-neutral-200 font-mono font-bold"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                    종료 날짜 (선택)
                  </label>
                  <input
                    type="date"
                    aria-label="종료 날짜"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full px-3 py-2 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 text-neutral-200 font-mono font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                    글꼴
                  </label>
                  <select
                    aria-label="글꼴"
                    value={fontStyle}
                    onChange={(e) => { const font = e.target.value; setFontStyle(font === 'serif' || font === 'mono' ? font : 'sans') }}
                    className="w-full px-3 py-2 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 text-neutral-200 cursor-pointer font-bold"
                  >
                    <option value="sans">고딕 (Sans)</option>
                    <option value="serif">명조 (Serif)</option>
                    <option value="mono">모노 (Mono)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                  이미지 링크 (선택)
                </label>
                <input
                  type="url"
                  aria-label="이미지 링크"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder="https://example.com/sketch.png"
                  className="w-full px-3 py-2.5 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 transition-colors text-neutral-200 placeholder-neutral-600 font-sans font-medium"
                />
              </div>

              <div>
                <label className="block text-[12px] font-bold text-neutral-200 tracking-tight mb-2">
                  연결할 프로젝트 (선택)
                </label>
                <div className="relative w-full">
                  <select
                    aria-label="연결할 프로젝트"
                    value={selectedProjectId}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    className="w-full px-3 py-2.5 pr-10 bg-[#222] border border-neutral-800 rounded-lg text-xs focus:outline-none focus:border-neutral-600 text-neutral-200 cursor-pointer font-sans appearance-none font-medium"
                  >
                    <option value="" className="bg-[#181818] text-neutral-400">없음</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id} className="bg-[#181818] text-neutral-200">
                        {cleanProjectTitle(p.title)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={12} className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
                </div>
              </div>

              <div className="at-wip-modal-footer flex justify-end gap-2.5 pt-4 border-t border-neutral-855 bg-[#181818]">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false)
                    setEditingLogId(null)
                  }}
                  className="px-4 py-2 text-[12px] font-bold text-neutral-400 hover:text-neutral-250 transition-colors"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2.5 text-[12px] font-bold bg-neutral-200 hover:bg-white text-neutral-900 rounded-lg transition-colors disabled:opacity-50"
                >
                  {isSubmitting ? '저장 중…' : '저장'}
                </button>
              </div>
            </form>
        </WipDialogFrame>,
        document.body
      )}
    </div>
  )
}
