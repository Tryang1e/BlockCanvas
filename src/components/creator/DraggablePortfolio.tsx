'use client'

import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  DragStartEvent,
  DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { createSectionAction, updateSectionOrderAction, updateSectionNameAction, deleteSectionAction, updateSectionContentAction } from '@/app/actions/section'
import { updateProjectOrderAction, createSimpleVideoProjectAction } from '@/app/actions/projects'
import SectionContainer from './SectionContainer'
import { SessionExpiredDialog, handleSessionExpired } from '@/components/ui/session-expired'
import ProjectCard from './ProjectCard'
import RichTextEditor from '@/components/editor/RichTextEditor'
import ScrollSpyNav from './ScrollSpyNav'
import SectionReorderModal from './SectionReorderModal'
import PortfolioStructureEditor from './PortfolioStructureEditor'
import ShowcasePostTools from '@/app/sites/[site]/_templates/showcase/ShowcasePostTools'
import { usePathname, useRouter } from 'next/navigation'
import { creatorSitePath } from '@/lib/creatorSitePath'
import { Fragment, useState, useEffect, useMemo, useRef } from 'react'
import { safeStorage } from '@/lib/storage'
import { useHydrated } from '@/lib/client-state'
import type { PortfolioWipLog } from '@/types/portfolio'
import { canContainProjects, projectsRequiringPublicConsent } from '@/lib/portfolioStructure'

interface Section {
  id: string
  name: string
  section_type?: string
  content?: string | null
  sort_order: number
  is_visible?: boolean
  show_title?: boolean
  content_width?: number | null
}

// 텍스트 섹션 본문 폭(px) 조절 상수 — 렌더/액션과 값 정합 유지
const TEXT_WIDTH_MIN = 480
const TEXT_WIDTH_MAX = 1880 // 사이트 본문 최대 가용폭(≈전체 폭). 이 이상은 컨테이너에서 자연 클램프
const TEXT_WIDTH_DEFAULT = 1280 // = Tailwind max-w-7xl (레거시 기본값과 동일)

// 가이드 데모용 커서 액터 — 파란 화살표 + 흰 스트로크(EditorCanvas CursorSvg 모티프)
function GuideCursor({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      className={className}
      style={{ filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.35))' }}
      aria-hidden="true"
    >
      <path d="M5 3l14 8-6.2 1.6L9.5 19 5 3z" fill="#3b82f6" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  )
}

// 편집 모달에서 본문 캔버스의 좌우 경계선을 드래그해 폭을 실시간으로 늘리고 줄이는 래퍼
function TextWidthCanvas({
  width,
  onWidthChange,
  children,
  showIntro = false,
  onIntroInterrupt,
}: {
  width: number
  onWidthChange: (w: number) => void
  children: React.ReactNode
  /** 첫 오픈 1회 가이드 — 그립 바 펄스 + 안내 배지 (부모가 3초 뒤 꺼줌) */
  showIntro?: boolean
  /** 인트로 중 실제 드래그가 시작되면 즉시 인트로를 끝내기 위한 콜백 */
  onIntroInterrupt?: () => void
}) {
  // 드래그 시작점을 상태에 담아 ref 없이 처리(리렌더 안전)
  const [drag, setDrag] = useState<{ side: 'left' | 'right'; startX: number; startW: number } | null>(null)

  const beginDrag = (side: 'left' | 'right') => (e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    onIntroInterrupt?.()
    setDrag({ side, startX: e.clientX, startW: width })
  }

  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - drag.startX
      // 캔버스는 가운데 정렬 → 한쪽 경계가 커서를 그대로 따라가도록 폭 변화량은 dx의 2배
      const delta = (drag.side === 'right' ? dx : -dx) * 2
      let next = Math.round((drag.startW + delta) / 10) * 10 // 10px 스냅
      next = Math.max(TEXT_WIDTH_MIN, Math.min(TEXT_WIDTH_MAX, next))
      onWidthChange(next)
    }
    const onUp = () => setDrag(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [drag, onWidthChange])

  // 그립을 스크롤 뷰포트(모달의 overflow-y-auto 영역)의 세로 중앙에 맞춰 이동시켜, 본문이 길어져도
  // 항상 보이고 스크롤을 따라오게 한다. (position:sticky 는 요소의 자연 위치가 이미 inset 선 위쪽이면
  // 발동하지 않아 여기서는 JS로 직접 추종한다 — 예전 sticky 방식이 안 먹던 근본 원인.)
  const rootRef = useRef<HTMLDivElement>(null)
  const [gripY, setGripY] = useState(240)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    // 가장 가까운 세로 스크롤 조상 찾기
    let sc: HTMLElement | null = root.parentElement
    while (sc) {
      const oy = getComputedStyle(sc).overflowY
      if (oy === 'auto' || oy === 'scroll') break
      sc = sc.parentElement
    }
    const update = () => {
      const el = rootRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const centerY = sc ? sc.getBoundingClientRect().top + sc.clientHeight / 2 : window.innerHeight / 2
      // 캔버스 기준 y로 변환 후 그립이 캔버스를 벗어나지 않도록 클램프
      setGripY(Math.max(52, Math.min(r.height - 52, centerY - r.top)))
    }
    update()
    const scrollTarget: Window | HTMLElement = sc ?? window
    scrollTarget.addEventListener('scroll', update, { passive: true } as AddEventListenerOptions)
    window.addEventListener('resize', update)
    const ro = new ResizeObserver(update)
    ro.observe(root)
    return () => {
      scrollTarget.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      ro.disconnect()
    }
  }, [])

  const atMax = width >= TEXT_WIDTH_MAX
  // 인트로는 안내만 할 뿐 조작을 막지 않는다 — 드래그가 시작되면 즉시 평상 모드
  const introOn = showIntro && !drag
  const active = introOn || !!drag
  // 히트 영역 = 캔버스 전체 높이(어디서든 잡기 가능). 시각 그립만 gripY(스크롤 추종)로 이동.
  const handleBase =
    'absolute top-0 bottom-0 z-30 hidden lg:block w-7 cursor-ew-resize group/whandle touch-none select-none'
  // 그립 = 알약 + ‹ › 좌우 화살표(가로 리사이즈 표식). 기본 흰색, 호버·드래그 시 브랜드 블루 — 좌/우 완전 동일.
  const grip = (
    <div
      className={`absolute left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center w-5 h-20 rounded-full shadow-md ring-1 transition-colors ${
        active
          ? 'bg-blue-500 ring-blue-500'
          : 'bg-white ring-neutral-300 group-hover/whandle:bg-blue-500 group-hover/whandle:ring-blue-500'
      } ${introOn ? 'animate-[bc-width-grip-pulse_1.5s_ease-out_2]' : ''}`}
      style={{ top: gripY }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={active ? 'text-white' : 'text-neutral-500 group-hover/whandle:text-white'}
      >
        <polyline points="9 6 4 12 9 18" />
        <polyline points="15 6 20 12 15 18" />
      </svg>
    </div>
  )

  return (
    <div ref={rootRef} className="relative mx-auto w-full" style={{ maxWidth: `${width}px` }}>
      {/* 좌측 경계 드래그 핸들(히트=전체 높이 / 그립=스크롤 추종, gripY) */}
      <div className={`${handleBase} -left-7`} onPointerDown={beginDrag('left')} title="드래그해서 본문 폭 조절">
        {grip}
      </div>
      {/* 우측 경계 드래그 핸들 */}
      <div className={`${handleBase} -right-7`} onPointerDown={beginDrag('right')} title="드래그해서 본문 폭 조절">
        {grip}
      </div>

      {/* 첫 오픈 1회 안내 배지 — 드래그 중 배지와 동일 룩, pointer-events 없음(조작 방해 금지) */}
      {introOn && (
        <div className="hidden lg:block absolute -top-3 left-1/2 -translate-x-1/2 z-40 px-2.5 py-1 rounded-full bg-neutral-900 text-white text-[11px] font-bold shadow-lg pointer-events-none whitespace-nowrap">
          현재 {atMax ? '전체 폭' : `${width}px`} — 경계선을 드래그해보세요
        </div>
      )}

      {/* 드래그 중 실시간 폭 뱃지 */}
      {drag && (
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 z-40 px-2.5 py-1 rounded-full bg-neutral-900 text-white text-[11px] font-bold shadow-lg pointer-events-none whitespace-nowrap">
          {atMax ? '전체 폭' : `${width}px`}
        </div>
      )}

      {children}
    </div>
  )
}

interface Project {
  id: string
  title: string
  thumbnail_url: string | null
  category?: { name: string } | null
  likes_count?: number
  section_id: string | null
  sort_order: number
  is_published?: boolean
}

interface DraggablePortfolioProps {
  creatorId: string
  creatorName: string
  initialSections: Section[]
  initialProjects: Project[]
  initialWipLogs?: PortfolioWipLog[]
  isOwner?: boolean
  enhancedManagement?: boolean
  showcase?: boolean
  showcaseProjectCount?: number
}

export default function DraggablePortfolio({
  creatorId,
  creatorName,
  initialSections,
  initialProjects,
  initialWipLogs = [],
  isOwner = false,
  enhancedManagement = false,
  showcase = false,
  showcaseProjectCount = 0,
}: DraggablePortfolioProps) {
  // Normalize projects (assign null section_id to the first section if any exists, else 'default')
  // 게시글은 이미지 그리드/영상 슬라이더에서만 렌더되므로, 첫 '게시글 표시형' 섹션을 우선한다
  // (첫 섹션이 텍스트/타임라인이면 섹션 삭제로 고아가 된 게시글이 화면에서 증발하는 문제 방지)
  const defaultSectionId = enhancedManagement
    ? initialSections.find(canContainProjects)?.id || null
    : initialSections.find(s => ['image_grid', 'video_slider'].includes(s.section_type || ''))?.id || initialSections[0]?.id || 'default'

  const [sections, setSections] = useState<Section[]>(initialSections)
  const [projects, setProjects] = useState<Project[]>(
    initialProjects.map(p => ({
      ...p,
      section_id: p.section_id || defaultSectionId
    })).sort((a, b) => a.sort_order - b.sort_order)
  )

  const [previousSections, setPreviousSections] = useState(initialSections)
  if (previousSections !== initialSections) {
    setPreviousSections(initialSections)
    setSections(initialSections)
  }

  const [previousProjects, setPreviousProjects] = useState({ initialProjects, defaultSectionId })
  if (previousProjects.initialProjects !== initialProjects || previousProjects.defaultSectionId !== defaultSectionId) {
    setPreviousProjects({ initialProjects, defaultSectionId })
    setProjects(
      initialProjects.map(p => ({
        ...p,
        section_id: p.section_id || defaultSectionId
      })).sort((a, b) => a.sort_order - b.sort_order)
    )
  }

  const [activeId, setActiveId] = useState<string | null>(null)
  const [activeType, setActiveType] = useState<'Section' | 'Project' | null>(null)
  const portfolioRoot = useRef<HTMLDivElement>(null)
  const [visitorPreview, setVisitorPreview] = useState(false)
  const canEdit = isOwner && !visitorPreview
  useEffect(() => {
    if (!enhancedManagement || !isOwner) return
    const motionRoot = portfolioRoot.current?.closest<HTMLElement>('.at-card-motion')
    if (!motionRoot) return
    const syncPreview = () => setVisitorPreview(motionRoot.dataset.atPreview === 'true')
    syncPreview()
    motionRoot.addEventListener('atlas-preview-change', syncPreview)
    return () => motionRoot.removeEventListener('atlas-preview-change', syncPreview)
  }, [enhancedManagement, isOwner])
  const structureBusyRef = useRef(false)
  const [isDragSaving, setIsDragSaving] = useState(false)

  const beforeStructureChange = async () => {
    // Legacy unassigned posts follow the first section only in memory. Fix their current
    // destination before reordering sections so a new first section cannot adopt them.
    const unassignedIds = new Set(initialProjects.filter(project => !project.section_id).map(project => project.id))
    const destinations = new Set(sections.filter(canContainProjects).map(section => section.id))
    const updates = projects.filter(project => unassignedIds.has(project.id) && project.section_id && destinations.has(project.section_id)).map(({ id, section_id, sort_order }) => ({ id, section_id, sort_order }))
    if (!updates.length) return
    const result = await updateProjectOrderAction(updates, creatorName)
    if (!result.success) throw new Error('기존 게시글의 섹션을 저장하지 못했습니다. 다시 시도해 주세요.')
  }

  const router = useRouter()
  const pathname = usePathname()
  const hydrated = useHydrated()

  // Section Creation Modal State
  const [isSectionModalOpen, setIsSectionModalOpen] = useState(false)
  const [newSectionName, setNewSectionName] = useState('')
  const [newSectionType, setNewSectionType] = useState('image_grid')
  const [newSectionContent, setNewSectionContent] = useState('')
  const [isCreatingSection, setIsCreatingSection] = useState(false)

  // Section Reorder Modal State
  const [isSectionReorderModalOpen, setIsSectionReorderModalOpen] = useState(false)
  const [managementRequest, setManagementRequest] = useState<{
    sectionId?: string; view: 'sections' | 'projects' | 'create'; token: number
  }>()

  // Video Project Creation Modal State
  const [isVideoModalOpen, setIsVideoModalOpen] = useState(false)
  const [videoTargetSectionId, setVideoTargetSectionId] = useState('')
  const [newVideoTitle, setNewVideoTitle] = useState('')
  const [newVideoUrl, setNewVideoUrl] = useState('')
  const [isCreatingVideo, setIsCreatingVideo] = useState(false)

  // Edit Text Section Modal State
  const [isEditTextModalOpen, setIsEditTextModalOpen] = useState(false)
  const [editTextTargetSectionId, setEditTextTargetSectionId] = useState('')
  const [editTextTitle, setEditTextTitle] = useState('')
  const [editTextContent, setEditTextContent] = useState('')
  const [editTextWidth, setEditTextWidth] = useState(TEXT_WIDTH_DEFAULT)
  const [isEditingText, setIsEditingText] = useState(false)

  // Rename Section Modal State
  const [renameModalOpen, setRenameModalOpen] = useState(false)
  const [sectionToRename, setSectionToRename] = useState<{ id: string, name: string } | null>(null)
  const [isRenaming, setIsRenaming] = useState(false)

  // Delete Section Modal State
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [sectionToDelete, setSectionToDelete] = useState<string | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  // 정렬 가이드 배너 접힘 상태 — SSR 하이드레이션 안전하게 펼침으로 그리고, 마운트 후 저장값으로 보정
  const [sortGuideOverride, setSortGuideCollapsed] = useState<boolean | null>(null)
  const sortGuideCollapsed = sortGuideOverride ?? (showcase || (hydrated && safeStorage.getItem('guide-seen:portfolio-sort') === '1'))

  // 드래그 결과 마이크로 토스트 — 침묵 스냅백/침묵 저장을 말로 바꿔준다 (2.5s 자동 소멸)
  const [toast, setToast] = useState<{ id: number; msg: string } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showToast = (msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ id: Date.now(), msg })
    toastTimerRef.current = setTimeout(() => setToast(null), 2500)
  }
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  // 본문 폭 조절 첫 오픈 가이드 — 텍스트 편집 모달을 처음 열 때 1회만 3초 플래시
  const [showWidthIntro, setShowWidthIntro] = useState(false)
  const widthIntroTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const endWidthIntro = () => {
    if (widthIntroTimerRef.current) {
      clearTimeout(widthIntroTimerRef.current)
      widthIntroTimerRef.current = null
    }
    setShowWidthIntro(false)
    safeStorage.setItem('guide-seen:width-drag', '1')
  }
  useEffect(() => () => {
    if (widthIntroTimerRef.current) clearTimeout(widthIntroTimerRef.current)
  }, [])

  const openTextSection = (section: Section) => {
    setEditTextTargetSectionId(section.id)
    setEditTextTitle(section.name)
    setEditTextContent(section.content || '')
    setEditTextWidth(section.content_width || TEXT_WIDTH_DEFAULT)
    setIsEditTextModalOpen(true)
    // The width handles are desktop-only; keep the first-use guide until they can be seen.
    if (
      !safeStorage.getItem('guide-seen:width-drag') &&
      typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches
    ) {
      setShowWidthIntro(true)
      if (widthIntroTimerRef.current) clearTimeout(widthIntroTimerRef.current)
      widthIntroTimerRef.current = setTimeout(endWidthIntro, 3000)
    }
  }

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5, // Prevents accidental drag when clicking
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  const handleAddSection = async () => {
    if (!newSectionName.trim()) {
      alert('섹션 이름을 입력해주세요.')
      return
    }

    setIsCreatingSection(true)
    try {
      const res = await createSectionAction(creatorId, newSectionName, newSectionType, newSectionContent, creatorName)
      if (handleSessionExpired(res)) return
      if (res.success && res.section) {
        setSections([...sections, res.section])
        setIsSectionModalOpen(false)
        setNewSectionName('')
        setNewSectionType('image_grid')
        setNewSectionContent('')
      }
    } catch {
      alert('섹션 추가에 실패했습니다.')
    } finally {
      setIsCreatingSection(false)
    }
  }

  const handleAddVideoProject = async () => {
    if (!newVideoUrl.trim() || !newVideoTitle.trim()) {
      alert('제목과 유튜브 링크를 모두 입력해주세요.')
      return
    }

    setIsCreatingVideo(true)
    try {
      const res = await createSimpleVideoProjectAction(creatorId, newVideoTitle, newVideoUrl, videoTargetSectionId, creatorName)
      if (res.success && res.project) {
        setProjects([...projects, res.project])
        setIsVideoModalOpen(false)
        setNewVideoTitle('')
        setNewVideoUrl('')
        setVideoTargetSectionId('')
      }
    } catch {
      alert('비디오 프로젝트 추가에 실패했습니다.')
    } finally {
      setIsCreatingVideo(false)
    }
  }

  const handleRenameSubmit = async () => {
    if (!sectionToRename || !sectionToRename.name.trim()) return

    setIsRenaming(true)
    try {
      const res = await updateSectionNameAction(sectionToRename.id, sectionToRename.name, creatorName)
      if (handleSessionExpired(res)) return
      if (res.success) {
        setSections(sections.map(s => s.id === sectionToRename.id ? { ...s, name: sectionToRename.name } : s))
        setRenameModalOpen(false)
        setSectionToRename(null)
      }
    } catch {
      alert('이름 변경에 실패했습니다.')
    } finally {
      setIsRenaming(false)
    }
  }

  const handleDeleteSubmit = async () => {
    if (!sectionToDelete) return

    setIsDeleting(true)
    try {
      const res = await deleteSectionAction(sectionToDelete, creatorName)
      if (handleSessionExpired(res)) return
      if (res.success) {
        // 게시글 표시형(이미지 그리드/영상 슬라이더) 섹션을 우선 배정 — 렌더 정규화(defaultSectionId)와 동일 규칙
        const remaining = sections.filter(s => s.id !== sectionToDelete)
        const targetSection =
          remaining.find(s => ['image_grid', 'video_slider'].includes(s.section_type || ''))?.id ||
          remaining[0]?.id ||
          'default'
        setProjects(projects.map(p => p.section_id === sectionToDelete ? { ...p, section_id: targetSection } : p))
        setSections(sections.filter(s => s.id !== sectionToDelete))
        setDeleteModalOpen(false)
        setSectionToDelete(null)
      }
    } catch {
      alert('섹션 삭제에 실패했습니다.')
    } finally {
      setIsDeleting(false)
    }
  }

  const handleEditTextSection = async () => {
    if (!editTextContent.trim()) {
      alert('본문 내용을 입력해주세요.')
      return
    }

    setIsEditingText(true)
    try {
      // 기본폭이면 null로 저장 → 렌더가 max-w-7xl(rem) 유지(레거시 시맨틱 보존, 불필요한 rem→px 전환 방지)
      const widthToSave = editTextWidth === TEXT_WIDTH_DEFAULT ? null : editTextWidth
      const resContent = await updateSectionContentAction(editTextTargetSectionId, editTextContent, creatorName, widthToSave)
      const resName = await updateSectionNameAction(editTextTargetSectionId, editTextTitle, creatorName)

      if (handleSessionExpired(resContent) || handleSessionExpired(resName)) return
      if (resContent.success && resName.success) {
        setSections(sections.map(s => s.id === editTextTargetSectionId ? { ...s, content: editTextContent, name: editTextTitle, content_width: widthToSave } : s))
        setIsEditTextModalOpen(false)
        setEditTextContent('')
        setEditTextTitle('')
        setEditTextTargetSectionId('')
      }
    } catch {
      alert('본문 수정에 실패했습니다.')
    } finally {
      setIsEditingText(false)
    }
  }

  const handleOpenProject = (projectId: string) => {
    // 2. Next.js의 Parallel/Intercepting Routes 기능을 100% 활용하도록 네이티브 라우팅 수행!
    // 이는 @modal/(.)project/[project_id] 경로를 트리거하며, 중복 렌더링 방지 및 URL 동기화를 완벽히 해결합니다.
    router.push(creatorSitePath(`/project/${encodeURIComponent(projectId)}`, pathname), { scroll: false })
  }

  // Escape key to close section modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isSectionModalOpen) {
        setIsSectionModalOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isSectionModalOpen])


  const handleDragStart = (event: DragStartEvent) => {
    if (!canEdit) return
    if (enhancedManagement && structureBusyRef.current) return
    const { active } = event
    setActiveId(active.id as string)
    setActiveType(active.data.current?.type as 'Section' | 'Project')
  }

  // 섹션 간 이동 신뢰성을 위해 드래그 '중' 실시간 이동(리플로우)은 하지 않는다.
  // → 영상 슬라이더/타임라인 등 여러 종류의 섹션을 가로질러도 레이아웃이 출렁이지 않아
  //   먼 섹션까지 안정적으로 드롭할 수 있다.
  // 같은 섹션 내 순서 미리보기는 SortableContext가 자동 처리하고,
  // 실제 이동/저장은 handleDragEnd가 단일 책임으로 수행한다.
  const handleDragOver = () => {}

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveId(null)
    setActiveType(null)
    if (!canEdit || (enhancedManagement && structureBusyRef.current)) return

    const { active, over } = event
    if (!over) return

    const activeId = active.id
    const overId = over.id

    const isActiveSection = active.data.current?.type === 'Section'
    if (isActiveSection) {
      if (activeId === overId) return
      
      const activeIndex = sections.findIndex((s) => s.id === activeId)
      const overIndex = sections.findIndex((s) => s.id === overId)
      if (enhancedManagement && (activeIndex < 0 || overIndex < 0)) return
      const newSections = arrayMove(sections, activeIndex, overIndex)

      if (enhancedManagement) {
        structureBusyRef.current = true
        setIsDragSaving(true)
        try {
          await beforeStructureChange()
          const res = await updateSectionOrderAction(newSections.map(s => s.id), creatorName)
          if (handleSessionExpired(res)) return
          if (!res.success) throw new Error('Section order was not saved')
          setSections(newSections.map((section, sort_order) => ({ ...section, sort_order })))
          showToast('섹션 순서 저장됨')
        } catch (error) {
          console.error(error)
          showToast('일부 순서가 저장되었을 수 있어요. 실제 상태를 다시 불러옵니다.')
          router.refresh()
        } finally {
          structureBusyRef.current = false
          setIsDragSaving(false)
        }
        return
      }
      
      setSections(newSections)
      // Save to DB outside of the state updater — 토스트는 실제 저장 결과를 따라간다(거짓 성공 방지)
      updateSectionOrderAction(newSections.map(s => s.id), creatorName)
        .then((res) => {
          if (handleSessionExpired(res)) return
          showToast(res.success ? '섹션 순서 저장됨' : '순서 저장에 실패했어요 — 잠시 후 다시 시도해주세요')
        })
        .catch((err) => { console.error(err); showToast('순서 저장에 실패했어요 — 잠시 후 다시 시도해주세요') })
      return
    }

    const isActiveProject = active.data.current?.type === 'Project'
    if (isActiveProject) {
      if (activeId === overId) return

      // 상태 객체를 직접 변형하지 않도록 얕은 복제 후 작업한다.
      const base: Project[] = projects.map(p => ({ ...p }))
      const activeProject = base.find(p => p.id === activeId)
      if (!activeProject) return

      // 드롭 대상으로부터 목표 섹션을 직접 도출한다.
      //  - 다른 게시글 위에 드롭 → 그 게시글의 섹션
      //  - 섹션(빈 영역/헤더) 위에 드롭 → 그 섹션
      //  - 그 외 → 현재(원래) 섹션 유지
      const originalSectionId = activeProject.section_id as string
      const overProject = base.find(p => p.id === overId)
      const overIsSection = sections.some(s => s.id === overId)
      const targetSectionId = overProject
        ? (overProject.section_id as string)
        : (overIsSection ? (overId as string) : originalSectionId)

      // 다른 섹션으로의 이동은 게시글을 표시하는 섹션(이미지 그리드·영상 슬라이더)으로만 허용한다.
      // (타임라인/텍스트 섹션은 게시글을 표시하지 않으므로 드롭 대상 아님 → 원위치 유지)
      // 같은 섹션 내 순서 변경은 섹션 종류와 무관하게 허용.
      const PROJECT_SECTION_TYPES = ['image_grid', 'video_slider']
      const targetSection = sections.find(s => s.id === targetSectionId)
      if (enhancedManagement && (!targetSection || !canContainProjects(targetSection))) {
        showToast('게시글을 표시할 수 있는 섹션을 선택해주세요')
        return
      }
      if (targetSectionId !== originalSectionId && !PROJECT_SECTION_TYPES.includes(targetSection?.section_type || (enhancedManagement ? 'image_grid' : ''))) {
        // 침묵 스냅백 해소 — 왜 안 옮겨졌는지 말해준다
        showToast('이미지 그리드·영상 슬라이더 섹션으로만 옮길 수 있어요')
        return
      }

      if (enhancedManagement && projectsRequiringPublicConsent(projects, [activeProject.id], sections, targetSection)) {
        showToast('공개 섹션으로의 이동은 게시글 배치에서 확인한 뒤 진행해주세요')
        setManagementRequest({ sectionId: originalSectionId, view: 'projects', token: Date.now() })
        return
      }
      activeProject.section_id = targetSectionId

      // 섹션 순서대로 그룹화하여 전역 배열을 재구성한다(섹션 간 순서 뒤섞임/유실 방지).
      const orderedSectionIds = sections.map(s => s.id)
      for (const p of base) {
        const sid = (p.section_id as string)
        if (!orderedSectionIds.includes(sid)) orderedSectionIds.push(sid)
      }

      const rebuilt: Project[] = []
      for (const sId of orderedSectionIds) {
        let items = base.filter(p => p.section_id === sId)
        if (sId === targetSectionId) {
          if (overProject) {
            const ai = items.findIndex(p => p.id === activeId)
            const oi = items.findIndex(p => p.id === overId)
            if (ai !== -1 && oi !== -1 && ai !== oi) items = arrayMove(items, ai, oi)
          } else {
            // 섹션 빈 영역에 드롭: 해당 섹션 맨 뒤로 배치
            items = [...items.filter(p => p.id !== activeId), activeProject]
          }
        }
        rebuilt.push(...items)
      }

      if (!enhancedManagement) setProjects(rebuilt)

      // 섹션별 sort_order 재계산 후 영속화
      const updates = rebuilt.filter(p => !enhancedManagement || p.section_id === originalSectionId || p.section_id === targetSectionId).map((p) => {
        const sectionProjects = rebuilt.filter(sp => sp.section_id === p.section_id)
        return {
          id: p.id,
          section_id: p.section_id,
          sort_order: sectionProjects.findIndex(sp => sp.id === p.id)
        }
      })

      const movedAcross = targetSectionId !== originalSectionId
      if (enhancedManagement) {
        structureBusyRef.current = true
        setIsDragSaving(true)
        try {
          const res = await updateProjectOrderAction(updates, creatorName)
          if (handleSessionExpired(res)) return
          if (!res.success) throw new Error('Project order was not saved')
          const positions = new Map(updates.map(update => [update.id, update.sort_order]))
          setProjects(rebuilt.map(project => positions.has(project.id) ? { ...project, sort_order: positions.get(project.id)! } : project))
          showToast(movedAcross ? '게시글을 옮겼어요 · 자동 저장됨' : '게시글 순서 저장됨')
        } catch (error) {
          console.error(error)
          showToast('일부 이동이 저장되었을 수 있어요. 실제 상태를 다시 불러옵니다.')
          router.refresh()
        } finally {
          structureBusyRef.current = false
          setIsDragSaving(false)
        }
        return
      }
      updateProjectOrderAction(updates, creatorName)
        .then(() => { if (movedAcross) showToast('게시글을 옮겼어요 · 자동 저장됨') })
        .catch((err) => { console.error(err); showToast('이동 저장에 실패했어요 — 잠시 후 다시 시도해주세요') })
    }
  }

  // Globally disable text selection while dragging to prevent native auto-scroll conflicts
  useEffect(() => {
    if (activeId) {
      document.body.style.userSelect = 'none'
      document.body.style.webkitUserSelect = 'none'
      document.body.classList.add('select-none')
    } else {
      document.body.style.userSelect = ''
      document.body.style.webkitUserSelect = ''
      document.body.classList.remove('select-none')
    }
    return () => {
      document.body.style.userSelect = ''
      document.body.style.webkitUserSelect = ''
      document.body.classList.remove('select-none')
    }
  }, [activeId])

  const visibleSections = sections.filter(s => canEdit || s.is_visible !== false)
  const displayedProjects = enhancedManagement && !canEdit ? projects.filter(project => project.is_published !== false) : projects
  const visibleSectionIds = useMemo(() => visibleSections.map(s => s.id), [visibleSections])
  const showcaseWorkStart = showcase ? visibleSections.find(canContainProjects)?.id : undefined

  return (
    <div ref={portfolioRoot} className="w-full relative" data-portfolio-management={enhancedManagement ? 'atlas' : undefined}>
      {enhancedManagement && visibleSections.length > 1 && <nav className="at-chapters" aria-label="포트폴리오 섹션">{visibleSections.map(section => <a key={section.id} href={`#section-${section.id}`}>{section.name} <span aria-hidden="true">↗</span></a>)}</nav>}
      <ScrollSpyNav sections={visibleSections} />

      {canEdit && enhancedManagement && (
        <PortfolioStructureEditor
          creatorId={creatorId}
          creatorName={creatorName}
          sections={sections}
          projects={projects}
          onSectionsChange={setSections}
          onProjectsChange={setProjects}
          onEditText={openTextSection}
          request={managementRequest}
          beforeStructureChange={beforeStructureChange}
          onBusyChange={busy => { structureBusyRef.current = busy }}
          disabled={isDragSaving}
        />
      )}
      
      {canEdit && showcase && <ShowcasePostTools creatorName={creatorName} sections={sections} onCreateSection={() => {
        setNewSectionName('작품')
        setNewSectionType('image_grid')
        setNewSectionContent('')
        setIsSectionModalOpen(true)
      }} />}

      {isOwner && !enhancedManagement && (
        <div className={`flex justify-end mb-6 gap-3 relative z-[100] ${showcase ? 'sc-post-layout-actions' : ''}`}>
          <div className="relative">
            <button
              onClick={() => setIsSectionReorderModalOpen(!isSectionReorderModalOpen)}
              className="bg-white text-neutral-800 border border-neutral-300 px-5 py-2 rounded-full text-sm font-bold shadow-sm hover:bg-neutral-50 hover:border-black transition-colors flex items-center gap-2"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
              섹션 순서 관리            </button>
            {isSectionReorderModalOpen && (
              <div className="absolute top-full right-0 mt-3 z-[100]">
                <SectionReorderModal
                  sections={sections}
                  onClose={() => setIsSectionReorderModalOpen(false)}
                  onSave={async (newSections) => {
                    setSections(newSections)
                    const res = await updateSectionOrderAction(newSections.map(s => s.id), creatorName)
                    if (handleSessionExpired(res)) return
                    showToast(res.success ? '섹션 순서 저장됨' : '순서 저장에 실패했어요 — 잠시 후 다시 시도해주세요')
                  }}
                />
              </div>
            )}
          </div>
          <button
            onClick={() => setIsSectionModalOpen(true)}
            className="bg-black text-white px-6 py-2 rounded-full text-sm font-bold shadow hover:bg-neutral-800 transition-colors flex items-center gap-2"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            섹션 추가
          </button>
        </div>
      )}

      <DndContext
        id="portfolio-dnd-context"
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        autoScroll={{
          // ⚠ threshold 는 px 이 아니라 '컨테이너 크기 대비 비율'이다(dnd-kit 기본 0.2).
          //   예전엔 100(=10000%)이 들어가 있어서 화면 전체가 상단 스크롤 존으로 판정됐고,
          //   → 드래그를 잡는 순간 무조건 위로 끌려 올라갔다(아래로는 영영 안 내려감).
          threshold: { x: 0, y: 0.15 }, // 화면 높이의 15% (≈ 상하단 100px대) 안에서만 구동
          acceleration: 2.0,            // 스크롤 가속 최적화
        }}
      >
        {/* 💡 섹션 위치 및 순서 변경 관리 가이드라인 — 미니 데모 2종 + 접기(1회성 영속) */}
        {isOwner && !enhancedManagement && sortGuideCollapsed && (
          <div className="mb-8 flex justify-start animate-in fade-in duration-300">
            <button
              type="button"
              onClick={() => {
                setSortGuideCollapsed(false)
                safeStorage.removeItem('guide-seen:portfolio-sort')
              }}
              className="inline-flex items-center gap-2 bg-blue-50/45 dark:bg-blue-950/15 border border-blue-200/50 dark:border-blue-800/40 text-[11px] font-bold text-neutral-600 dark:text-neutral-300 hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-300 rounded-full px-4 py-1.5 transition-colors"
            >
              <span className="text-sm leading-none">💡</span>
              정렬 가이드 보기
            </button>
          </div>
        )}
        {isOwner && !enhancedManagement && !sortGuideCollapsed && (
          <div className="relative mb-8 bg-blue-50/45 dark:bg-blue-950/15 border border-blue-200/50 dark:border-blue-800/40 rounded-xl p-4 pr-10 flex flex-col md:flex-row gap-4 text-left items-start animate-in fade-in duration-300 bc-sort-guide-scope">
            {/* 데모 전용 keyframes — 스코프 클래스로 격리, 전역 reduced-motion 킬스위치가 자동 무력화 */}
            <style>{`
              .bc-sort-guide-scope .bc-sort-bar-a-anim { animation: bc-sort-bar-a 5s infinite ease-in-out; }
              .bc-sort-guide-scope .bc-sort-bar-b-anim { animation: bc-sort-bar-b 5s infinite ease-in-out; }
              .bc-sort-guide-scope .bc-move-card-anim { animation: bc-move-card 7s infinite ease-in-out; }
              .bc-sort-guide-scope .bc-move-cursor-anim { animation: bc-move-cursor 7s infinite ease-in-out; }
              .bc-sort-guide-scope .bc-move-reject-anim { animation: bc-move-reject 7s infinite ease-in-out; }
              .bc-sort-guide-scope .bc-move-accept-anim { animation: bc-move-accept 7s infinite ease-in-out; }

              /* 데모1: ⠿ 바가 들려서(scale+shadow) 아랫줄과 교차 스왑 */
              @keyframes bc-sort-bar-a {
                0%, 12% { transform: translateY(0) scale(1); box-shadow: none; z-index: 2; }
                20% { transform: translateY(0) scale(1.04); box-shadow: 0 4px 10px rgba(0,0,0,0.16); z-index: 2; }
                48% { transform: translateY(24px) scale(1.04); box-shadow: 0 4px 10px rgba(0,0,0,0.16); z-index: 2; }
                58%, 90% { transform: translateY(24px) scale(1); box-shadow: none; z-index: 2; }
                100% { transform: translateY(0) scale(1); z-index: 2; }
              }
              @keyframes bc-sort-bar-b {
                0%, 24% { transform: translateY(0); }
                48%, 90% { transform: translateY(-24px); }
                100% { transform: translateY(0); }
              }

              /* 데모2: 카드가 TEXT 프레임에서 거부(🚫) → GRID 프레임에 수락(파란 점선) 후 정착 */
              @keyframes bc-move-card {
                0%, 12% { transform: translate(0, 0) scale(1); box-shadow: none; }
                18% { transform: translate(0, -4px) scale(1.08); box-shadow: 0 4px 8px rgba(0,0,0,0.18); }
                36%, 50% { transform: translate(58px, -4px) scale(1.08); box-shadow: 0 4px 8px rgba(0,0,0,0.18); }
                66% { transform: translate(0, -4px) scale(1.08); box-shadow: 0 4px 8px rgba(0,0,0,0.18); }
                74%, 100% { transform: translate(0, 0) scale(1); box-shadow: none; }
              }
              @keyframes bc-move-cursor {
                0%, 8% { transform: translate(0, 0) scale(1); opacity: 0; }
                12% { transform: translate(0, 0) scale(1); opacity: 1; }
                18% { transform: translate(0, -4px) scale(0.85); opacity: 1; }
                36%, 50% { transform: translate(58px, -4px) scale(0.85); opacity: 1; }
                66% { transform: translate(0, -4px) scale(0.85); opacity: 1; }
                74% { transform: translate(0, 0) scale(1); opacity: 1; }
                82%, 100% { transform: translate(0, 0) scale(1); opacity: 0; }
              }
              @keyframes bc-move-reject {
                0%, 34% { opacity: 0; transform: scale(0.9); }
                40%, 46% { opacity: 1; transform: scale(1.05); }
                50% { opacity: 1; transform: scale(1); }
                58%, 100% { opacity: 0; transform: scale(0.9); }
              }
              @keyframes bc-move-accept {
                0%, 62% { opacity: 0; }
                68%, 76% { opacity: 1; }
                84%, 100% { opacity: 0; }
              }
            `}</style>

            {/* 접기 버튼 — 접힘은 safeStorage로 영속(1회성 가이드) */}
            <button
              type="button"
              onClick={() => {
                setSortGuideCollapsed(true)
                safeStorage.setItem('guide-seen:portfolio-sort', '1')
              }}
              className="absolute top-2.5 right-2.5 p-1.5 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-blue-100/60 dark:hover:bg-blue-900/30 rounded-full transition-colors"
              title="가이드 접기"
              aria-label="정렬 가이드 접기"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
            </button>

            <div className="flex gap-3.5 items-start flex-1 min-w-0">
              <span className="text-xl shrink-0 mt-0.5">💡</span>
              <div>
                <h4 className="text-xs font-bold text-neutral-800 dark:text-neutral-200 uppercase tracking-wide">
                  섹션 &amp; 게시글 정렬 가이드
                </h4>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1.5 leading-relaxed font-medium">
                  <strong className="text-neutral-700 dark:text-neutral-300">섹션 순서</strong> — 섹션 헤더의 ⠿ 핸들을 잡고 위아래로 드래그하면 순서가 바뀌어 저장됩니다. &quot;섹션 순서 관리&quot; 버튼으로 한 번에 정리할 수도 있습니다.
                  <br />
                  <strong className="text-neutral-700 dark:text-neutral-300">게시글 이동</strong> — 작품 카드를 드래그해 순서를 바꾸거나 다른 섹션으로 옮길 수 있습니다. (이미지 그리드·영상 슬라이더 섹션끼리만 이동됩니다.)
                  <br />
                  <strong className="text-neutral-700 dark:text-neutral-300">관리 도구</strong> — 섹션 제목에 마우스를 올리면 관리 도구(제목·공개·애니메이션·이름·삭제)가 나타납니다.
                </p>
              </div>
            </div>

            {/* 미니 데모 스테이지 2종 (모바일 숨김) */}
            <div className="hidden md:flex gap-3 shrink-0 self-center">
              {/* 데모1: 섹션 순서 스왑 */}
              <div className="w-36">
                <div className="h-20 bg-white/60 dark:bg-neutral-900/40 border border-blue-200/50 dark:border-blue-800/40 rounded-lg flex flex-col items-center justify-center gap-1.5 overflow-hidden px-3">
                  <div className="relative w-full flex items-center gap-1.5 h-[18px] px-1.5 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded shadow-sm bc-sort-bar-a-anim">
                    <span className="text-[8px] text-blue-500 leading-none select-none">⠿</span>
                    <div className="h-1.5 flex-1 bg-blue-200/80 dark:bg-blue-800/60 rounded-full" />
                  </div>
                  <div className="relative w-full flex items-center gap-1.5 h-[18px] px-1.5 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded shadow-sm bc-sort-bar-b-anim">
                    <span className="text-[8px] text-neutral-300 leading-none select-none">⠿</span>
                    <div className="h-1.5 flex-1 bg-neutral-200 dark:bg-neutral-700 rounded-full" />
                  </div>
                </div>
                <div className="text-[7px] font-mono font-black uppercase tracking-widest text-blue-400/90 text-center mt-1">섹션 순서</div>
              </div>
              {/* 데모2: 게시글 이동(거부 → 수락) */}
              <div className="w-36">
                <div className="relative h-20 bg-white/60 dark:bg-neutral-900/40 border border-blue-200/50 dark:border-blue-800/40 rounded-lg flex items-center justify-center gap-2.5 overflow-hidden">
                  {/* GRID 프레임(수락 대상) */}
                  <div className="relative w-[52px] h-[46px] rounded-md border border-blue-300/70 bg-blue-50/50 dark:bg-blue-950/30">
                    <span className="absolute top-0.5 left-1 text-[6px] font-mono font-black tracking-widest text-blue-400">GRID</span>
                    {/* 실제 드롭존 isOver 오버레이 미러(bg-blue-50/50 + 파란 점선) */}
                    <div className="absolute inset-0 rounded-md bg-blue-100/60 border-2 border-dashed border-blue-400 bc-move-accept-anim" style={{ opacity: 0 }} />
                    {/* 이동하는 카드 */}
                    <div className="absolute left-2 bottom-1.5 w-8 h-5 rounded-sm bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-600 shadow-sm bc-move-card-anim z-10 flex items-center justify-center">
                      <span className="text-[7px] leading-none select-none">🖼️</span>
                    </div>
                    {/* 커서 액터 */}
                    <div className="absolute left-8 bottom-0 z-30 bc-move-cursor-anim" style={{ opacity: 0 }}>
                      <GuideCursor />
                    </div>
                  </div>
                  {/* TEXT 프레임(거부 대상) */}
                  <div className="relative w-[52px] h-[46px] rounded-md border border-purple-300/70 bg-purple-50/50 dark:bg-purple-950/30">
                    <span className="absolute top-0.5 left-1 text-[6px] font-mono font-black tracking-widest text-purple-400">TEXT</span>
                    {/* z-20 — 이동 카드(z-10)가 거부 표시를 가리지 않도록 위에 그린다 */}
                    <div className="absolute inset-0 rounded-md border-2 border-dashed border-red-400 bg-red-50/40 flex items-center justify-center z-20 bc-move-reject-anim" style={{ opacity: 0 }}>
                      <span className="text-[10px] leading-none select-none">🚫</span>
                    </div>
                  </div>
                </div>
                <div className="text-[7px] font-mono font-black uppercase tracking-widest text-blue-400/90 text-center mt-1">게시글 이동</div>
              </div>
            </div>
          </div>
        )}

        {/* 간격은 SectionContainer 의 mb 가 단일 소유 — 여기에 space-y 를 또 주면
            마진 상쇄로 둘 중 큰 값만 먹혀 "줄였는데 안 줄어드는" 착시가 생긴다 */}
        <div>
          <SortableContext items={visibleSectionIds} strategy={verticalListSortingStrategy}>
            {visibleSections.map((section) => (
              <Fragment key={section.id}>
              {section.id === showcaseWorkStart && <header className="sc-work-heading">
                <h2 className="sc-works-title">Selected <em>works.</em></h2>
                <span className="sc-work-count">{String(showcaseProjectCount).padStart(2, '0')} projects <i aria-hidden="true">↘</i></span>
                <i className="sc-work-heading-rule" data-sc-rule aria-hidden="true" />
              </header>}
              <SectionContainer
                section={section}
                projects={displayedProjects.filter(p => p.section_id === section.id)}
                allProjects={displayedProjects}
                wipLogs={initialWipLogs}
                onOpenProject={handleOpenProject}
                creatorName={creatorName}
                isOwner={canEdit}
                atlasMotion={enhancedManagement}
                showcase={showcase}
                globalIsDragging={!!activeId}
                onManage={canEdit && enhancedManagement ? () => {
                  if (structureBusyRef.current) return
                  setManagementRequest({ sectionId: section.id, view: 'sections', token: Date.now() })
                } : undefined}
                onRename={() => {
                  setSectionToRename({ id: section.id, name: section.name })
                  setRenameModalOpen(true)
                }}
                onDelete={() => {
                  if (sections.length <= 1) {
                    alert('마지막 남은 섹션은 삭제할 수 없습니다.')
                    return
                  }
                  setSectionToDelete(section.id)
                  setDeleteModalOpen(true)
                }}
                onAddVideoProject={(sectionId) => {
                  setVideoTargetSectionId(sectionId)
                  setIsVideoModalOpen(true)
                }}
                onEditText={() => openTextSection(section)}
              />
              </Fragment>
            ))}
          </SortableContext>
        </div>

        <DragOverlay>
          {activeId && activeType === 'Section' ? (
            <div className="bg-neutral-100 p-4 rounded-lg border border-neutral-300 opacity-80 h-32 flex items-center justify-center font-bold">
              {sections.find(s => s.id === activeId)?.name}
            </div>
          ) : null}
          {activeId && activeType === 'Project' ? (
            <div className="opacity-80 scale-105 transition-transform origin-center">
              <ProjectCard project={projects.find(p => p.id === activeId)!} creatorName={creatorName} isOverlay />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* Section Creation Modal */}
      {isSectionModalOpen && (
        <div onClick={(e) => { if (e.target === e.currentTarget) setIsSectionModalOpen(false) }} className="fixed inset-0 bg-neutral-950/60 z-[100] flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-300 section-modal-scope">
          {/* Scoped CSS Keyframe Animations for Section Previews */}
          <style>{`
            /* 이미지 그리드: 업로드 파일 낙하(phase A) → [SIZE:2x1] 확장 레이아웃(phase B) 크로스페이드 */
            .section-modal-scope .grid-drop-1-anim { animation: grid-drop-kf 6s infinite ease-in-out both; }
            .section-modal-scope .grid-drop-2-anim { animation: grid-drop-kf 6s infinite ease-in-out 0.18s both; }
            .section-modal-scope .grid-drop-3-anim { animation: grid-drop-kf 6s infinite ease-in-out 0.36s both; }
            .section-modal-scope .grid-drop-4-anim { animation: grid-drop-kf 6s infinite ease-in-out 0.54s both; }
            .section-modal-scope .grid-drop-5-anim { animation: grid-drop-kf 6s infinite ease-in-out 0.72s both; }
            .section-modal-scope .grid-drop-6-anim { animation: grid-drop-kf 6s infinite ease-in-out 0.9s both; }
            .section-modal-scope .grid-phase-b-anim { animation: grid-featured-kf 6s infinite ease-in-out; }
            .section-modal-scope .grid-size-chip-anim { animation: size-chip-kf 6s infinite ease-in-out; }
            /* 영상 슬라이더: 자동 롤링이 아닌 사용자가 미는 수동 스크롤임을 스크럽-정지-스크럽 모션으로 전달 */
            .section-modal-scope .slider-track-anim { animation: slider-scrub-kf 8s infinite ease-in-out; }
            .section-modal-scope .slider-cursor-anim { animation: slider-cursor-kf 8s infinite ease-in-out both; }
            /* 텍스트 단락: 라인 성장 → 서식 하이라이트 → FAQ 아코디언 → 본문 폭 breathing 8s 스토리 */
            .section-modal-scope .text-line-1-anim { animation: text-line-kf 8s infinite ease-in-out both; transform-origin: left center; }
            .section-modal-scope .text-line-2-anim { animation: text-line-kf 8s infinite ease-in-out 0.35s both; transform-origin: left center; }
            .section-modal-scope .text-line-3-anim { animation: text-line-kf 8s infinite ease-in-out 0.7s both; transform-origin: left center; }
            .section-modal-scope .text-highlight-anim { animation: text-highlight-kf 8s infinite ease-in-out; transform-origin: left center; }
            .section-modal-scope .text-acc-chevron-anim { animation: text-acc-chevron-kf 8s infinite ease-in-out; }
            .section-modal-scope .text-acc-body-anim { animation: text-acc-body-kf 8s infinite ease-in-out; }
            .section-modal-scope .text-card-width-anim { animation: text-card-width-kf 8s infinite ease-in-out; }
            .section-modal-scope .text-grip-anim { animation: text-grip-kf 8s infinite ease-in-out; }
            .section-modal-scope .text-badge-anim { animation: text-badge-kf 8s infinite ease-in-out; }
            .section-modal-scope .timeline-track-grow {
              animation: timeline-path-grow 4s infinite ease-in-out;
            }
            .section-modal-scope .timeline-node-anim {
              animation: timeline-node-pulse 2s infinite ease-in-out;
            }
            .section-modal-scope .timeline-card-1-anim {
              animation: timeline-card-pop 4s infinite ease-in-out 0.3s both;
            }
            .section-modal-scope .timeline-card-2-anim {
              animation: timeline-card-pop 4s infinite ease-in-out 1s both;
            }

            @keyframes grid-drop-kf {
              0% { opacity: 0; transform: translateY(-10px) scale(0.92); }
              8% { opacity: 1; transform: translateY(0) scale(1); }
              54% { opacity: 1; transform: translateY(0) scale(1); }
              60%, 100% { opacity: 0; transform: translateY(0) scale(1); }
            }
            @keyframes grid-featured-kf {
              0%, 58% { opacity: 0; }
              66%, 90% { opacity: 1; }
              97%, 100% { opacity: 0; }
            }
            @keyframes size-chip-kf {
              0%, 64% { opacity: 0; transform: scale(0.8); }
              70%, 88% { opacity: 1; transform: scale(1); }
              94%, 100% { opacity: 0; transform: scale(1); }
            }
            @keyframes slider-scrub-kf {
              0%, 14% { transform: translateX(0); }
              28%, 48% { transform: translateX(-140px); }
              62%, 84% { transform: translateX(-280px); }
              96%, 100% { transform: translateX(0); }
            }
            @keyframes slider-cursor-kf {
              0%, 10% { opacity: 0; transform: translate(40px, 6px) scale(1); }
              14% { opacity: 1; transform: translate(40px, 6px) scale(0.85); }
              28% { opacity: 1; transform: translate(-100px, 6px) scale(0.85); }
              36%, 46% { opacity: 1; transform: translate(-100px, 6px) scale(1); }
              50% { opacity: 1; transform: translate(-100px, 6px) scale(0.85); }
              62% { opacity: 1; transform: translate(-240px, 6px) scale(0.85); }
              68% { opacity: 1; transform: translate(-240px, 6px) scale(1); }
              76%, 100% { opacity: 0; transform: translate(-240px, 6px) scale(1); }
            }
            @keyframes text-line-kf {
              0% { transform: scaleX(0); opacity: 0.3; }
              9% { transform: scaleX(1); opacity: 1; }
              96% { transform: scaleX(1); opacity: 1; }
              100% { transform: scaleX(0); opacity: 0.3; }
            }
            @keyframes text-highlight-kf {
              0%, 26% { opacity: 0; transform: scaleX(0); }
              36% { opacity: 1; transform: scaleX(1); }
              90% { opacity: 1; transform: scaleX(1); }
              96%, 100% { opacity: 0; transform: scaleX(1); }
            }
            @keyframes text-acc-chevron-kf {
              0%, 42% { transform: rotate(0deg); color: #a3a3a3; }
              50%, 86% { transform: rotate(180deg); color: #8b5cf6; }
              94%, 100% { transform: rotate(0deg); color: #a3a3a3; }
            }
            @keyframes text-acc-body-kf {
              0%, 42% { max-height: 0px; opacity: 0; }
              52%, 86% { max-height: 14px; opacity: 1; }
              94%, 100% { max-height: 0px; opacity: 0; }
            }
            @keyframes text-card-width-kf {
              0%, 55% { width: 78%; }
              66% { width: 100%; }
              78% { width: 88%; }
              92%, 100% { width: 78%; }
            }
            @keyframes text-grip-kf {
              0%, 55% { opacity: 0; }
              60%, 90% { opacity: 1; }
              96%, 100% { opacity: 0; }
            }
            @keyframes text-badge-kf {
              0%, 58% { opacity: 0; transform: translate(-50%, 3px); }
              64%, 86% { opacity: 1; transform: translate(-50%, 0); }
              92%, 100% { opacity: 0; transform: translate(-50%, 0); }
            }
            @keyframes timeline-path-grow {
              0%, 10% { height: 0%; }
              90%, 100% { height: 100%; }
            }
            @keyframes timeline-node-pulse {
              0%, 100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.3); }
              50% { transform: scale(1.15); box-shadow: 0 0 0 6px rgba(245, 158, 11, 0); }
            }
            @keyframes timeline-card-pop {
              /* 실제 기록은 사라지지 않으므로 사이클 내내 유지, 루프 리셋 직전에만 짧게 페이드 */
              0%, 8% { opacity: 0; transform: translateX(8px); }
              18%, 96% { opacity: 1; transform: translateX(0); }
              100% { opacity: 0; transform: translateX(0); }
            }

            /* 모션 최소화: 전역 킬스위치(duration 0.001ms)+fill both 조합이 '최종 프레임(투명)'에
               멈춰 프리뷰가 통째로 빈 화면이 되는 것을 방지 — 애니메이션을 끊고 기본 상태(정지 화면)로 */
            @media (prefers-reduced-motion: reduce) {
              .section-modal-scope [class*="-anim"],
              .section-modal-scope .timeline-track-grow {
                animation: none !important;
              }
              /* 기본 opacity-0인 보조 요소는 정지 화면에서도 보이게 승격(그립·배지·하이라이트·수락 오버레이 제외 가능) */
              .section-modal-scope .text-grip-anim,
              .section-modal-scope .text-highlight-anim {
                opacity: 1 !important;
              }
            }
          `}</style>

          <div className="bg-white/95 border border-neutral-200 text-neutral-800 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.12)] w-full max-w-[850px] md:h-[580px] flex flex-col md:flex-row overflow-hidden animate-in zoom-in-95 duration-300 backdrop-blur-xl">
            
            {/* Left Column: Form & Configuration */}
            <div data-lenis-prevent="true" className="w-full md:w-[380px] border-b md:border-b-0 md:border-r border-neutral-200/80 p-6 flex flex-col justify-between overflow-y-auto custom-scrollbar bg-neutral-50/40 shrink-0">
              <div className="space-y-6">
                {/* Header */}
                <div className="text-left">
                  <div className="flex items-center gap-2">
                    <span className="text-lg">💡</span>
                    <h3 className="font-extrabold text-xs text-neutral-800 tracking-wider uppercase">
                      BLOCKCANVAS CREATOR SECTION
                    </h3>
                  </div>
                  <p className="text-[10px] text-neutral-500 font-bold uppercase tracking-wider mt-1">
                    새로운 포트폴리오 섹션 레이아웃 추가
                  </p>
                </div>

                {/* Section Type Choices */}
                <div>
                  <label className="block text-[10px] font-black text-neutral-500 uppercase tracking-widest mb-2.5">섹션 레이아웃 선택</label>
                  <div className="grid grid-cols-2 gap-2.5">
                    {/* Image Grid */}
                    <button
                       type="button"
                       onClick={() => setNewSectionType('image_grid')}
                       className={`flex items-center gap-3 p-3.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
                         newSectionType === 'image_grid'
                           ? 'border-blue-500 bg-blue-50/70 text-blue-700 shadow-[0_4px_14px_rgba(59,130,246,0.08)] font-bold'
                           : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-800 shadow-sm'
                       }`}
                    >
                      <span className="text-xl shrink-0">🖼️</span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold">이미지 그리드</div>
                        <p className={`text-[9px] font-semibold mt-0.5 truncate ${newSectionType === 'image_grid' ? 'text-blue-500/80' : 'text-neutral-400'}`}>갤러리 격자</p>
                      </div>
                    </button>

                    {/* Video Slider */}
                    <button
                       type="button"
                       onClick={() => setNewSectionType('video_slider')}
                       className={`flex items-center gap-3 p-3.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
                         newSectionType === 'video_slider'
                           ? 'border-red-500 bg-red-50/70 text-red-700 shadow-[0_4px_14px_rgba(244,63,94,0.08)] font-bold'
                           : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-800 shadow-sm'
                       }`}
                    >
                      <span className="text-xl shrink-0">▶️</span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold">영상 슬라이더</div>
                        <p className={`text-[9px] font-semibold mt-0.5 truncate ${newSectionType === 'video_slider' ? 'text-red-500/80' : 'text-neutral-400'}`}>가로 롤링</p>
                      </div>
                    </button>

                    {/* Text block */}
                    <button
                       type="button"
                       onClick={() => setNewSectionType('text')}
                       className={`flex items-center gap-3 p-3.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
                         newSectionType === 'text'
                           ? 'border-purple-500 bg-purple-50/70 text-purple-700 shadow-[0_4px_14px_rgba(139,92,246,0.08)] font-bold'
                           : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-800 shadow-sm'
                       }`}
                    >
                      <span className="text-xl shrink-0">📝</span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold">텍스트 단락</div>
                        <p className={`text-[9px] font-semibold mt-0.5 truncate ${newSectionType === 'text' ? 'text-purple-500/80' : 'text-neutral-400'}`}>자유 캔버스</p>
                      </div>
                    </button>

                    {/* WIP Timeline */}
                    <button
                       type="button"
                       onClick={() => setNewSectionType('wip_timeline')}
                       className={`flex items-center gap-3 p-3.5 rounded-xl border text-left transition-all active:scale-[0.98] ${
                         newSectionType === 'wip_timeline'
                           ? 'border-amber-500 bg-amber-50/70 text-amber-700 shadow-[0_4px_14px_rgba(245,158,11,0.08)] font-bold'
                           : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-800 shadow-sm'
                       }`}
                    >
                      <span className="text-xl shrink-0">⏱️</span>
                      <div className="min-w-0">
                        <div className="text-xs font-bold">WIP 타임라인</div>
                        <p className={`text-[9px] font-semibold mt-0.5 truncate ${newSectionType === 'wip_timeline' ? 'text-amber-600/85' : 'text-neutral-400'}`}>히스토리 피드</p>
                      </div>
                    </button>
                  </div>
                </div>

                {/* Section Name Input */}
                <div className="text-left">
                  <label className="block text-[10px] font-black text-neutral-500 uppercase tracking-widest mb-2.5">섹션 이름</label>
                  <input
                    type="text"
                    value={newSectionName}
                    onChange={(e) => setNewSectionName(e.target.value)}
                    placeholder="예: 3D 모델링 작업물"
                    className="w-full bg-neutral-50 border border-neutral-200 text-neutral-800 rounded-xl focus:bg-white focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600/20 transition-all font-medium py-3 px-4 shadow-sm text-xs outline-none font-semibold"
                    autoFocus
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex justify-end gap-3 pt-5 border-t border-neutral-200/60 mt-8 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsSectionModalOpen(false)}
                  className="px-5 py-2.5 text-xs font-bold text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 rounded-xl transition-all cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleAddSection}
                  disabled={isCreatingSection || !newSectionName.trim()}
                  className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-full shadow-md shadow-indigo-600/10 hover:shadow-indigo-600/20 active:scale-95 transition-all disabled:opacity-40 cursor-pointer"
                >
                  {isCreatingSection ? '추가 중...' : '섹션 추가'}
                </button>
              </div>
            </div>

            {/* Right Column: Visual Simulation & Onboarding Description */}
            <div data-lenis-prevent="true" className="flex-1 bg-neutral-50/20 p-6 flex flex-col justify-between overflow-y-auto">
              <div className="space-y-4">
                {/* Title */}
                <div className="text-left">
                  <h4 className="text-xs font-extrabold text-neutral-800 tracking-wide">포트폴리오 비주얼 시뮬레이션</h4>
                  <p className="text-[9px] text-neutral-400 font-semibold uppercase tracking-wider mt-0.5">선택한 섹션의 실제 동작 모션 미리보기</p>
                </div>

                {/* Animation Simulation Frame */}
                <div className="h-[250px] bg-neutral-50 border border-neutral-200/80 rounded-xl relative overflow-hidden flex items-center justify-center shadow-inner">
                  {/* Image Grid Simulation — 업로드 낙하 후 [SIZE:2x1] 확장 레이아웃으로 전환하는 2페이즈 데모 */}
                  {newSectionType === 'image_grid' && (
                    <div className="w-full h-full flex flex-col justify-center items-center p-4 gap-3 animate-in fade-in duration-300">
                      <div className="relative w-full max-w-[280px] h-[110px]">
                        {/* Phase A: 여러 파일이 그리드 슬롯으로 순차 낙하 (멀티 업로드) */}
                        <div className="absolute inset-0 grid grid-cols-3 gap-2.5">
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm grid-drop-1-anim">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm grid-drop-2-anim">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm grid-drop-3-anim">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm grid-drop-4-anim">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm grid-drop-5-anim">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm grid-drop-6-anim">🖼️</div>
                        </div>
                        {/* Phase B: 제목에 [SIZE:2x1]을 붙이면 카드가 커지고 이웃이 재배치되는 모습 */}
                        <div className="absolute inset-0 grid grid-cols-3 gap-2.5 pointer-events-none opacity-0 grid-phase-b-anim">
                          <div className="relative col-span-2 h-[50px] rounded-lg bg-white border border-blue-400 shadow-[0_0_10px_rgba(59,130,246,0.15)] flex items-center justify-center text-base">
                            🖼️
                            <span className="absolute top-1 right-1 font-mono text-[7px] font-bold text-blue-500 bg-blue-50 border border-blue-200 rounded px-1 grid-size-chip-anim">[SIZE:2x1]</span>
                          </div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm">🖼️</div>
                          <div className="h-[50px] rounded-lg bg-white border border-neutral-200 flex items-center justify-center text-base shadow-sm">🖼️</div>
                        </div>
                      </div>
                      <div className="text-[9px] text-blue-500/80 font-bold uppercase tracking-widest animate-pulse mt-2.5">
                        Multi-Upload → Auto Grid
                      </div>
                    </div>
                  )}

                  {/* Video Slider Simulation — 커서가 트랙을 밀어 스크럽-정지하는 수동 스크롤 데모 */}
                  {newSectionType === 'video_slider' && (
                    <div className="w-full h-full flex flex-col justify-center items-center p-4 overflow-hidden relative animate-in fade-in duration-300">
                      <div className="flex gap-3.5 w-[650px] slider-track-anim">
                        <div className="w-24 h-16 bg-white border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-xs shrink-0 shadow-sm">
                          <span className="text-red-500 font-bold text-base">▶</span>
                          <span className="text-[8px] text-neutral-400 font-bold mt-1">Video 01</span>
                        </div>
                        <div className="w-24 h-16 bg-white border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-xs shrink-0 shadow-sm">
                          <span className="text-red-500 font-bold text-base">▶</span>
                          <span className="text-[8px] text-neutral-400 font-bold mt-1">Video 02</span>
                        </div>
                        <div className="w-24 h-16 bg-white border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-xs shrink-0 shadow-sm">
                          <span className="text-red-500 font-bold text-base">▶</span>
                          <span className="text-[8px] text-neutral-400 font-bold mt-1">Video 03</span>
                        </div>
                        <div className="w-24 h-16 bg-white border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-xs shrink-0 shadow-sm">
                          <span className="text-red-500 font-bold text-base">▶</span>
                          <span className="text-[8px] text-neutral-400 font-bold mt-1">Video 04</span>
                        </div>
                        <div className="w-24 h-16 bg-white border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-xs shrink-0 shadow-sm">
                          <span className="text-red-500 font-bold text-base">▶</span>
                          <span className="text-[8px] text-neutral-400 font-bold mt-1">Video 05</span>
                        </div>
                        <div className="w-24 h-16 bg-white border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-xs shrink-0 shadow-sm">
                          <span className="text-red-500 font-bold text-base">▶</span>
                          <span className="text-[8px] text-neutral-400 font-bold mt-1">Video 06</span>
                        </div>
                      </div>
                      {/* 드래그 커서 글리프 — 트랙과 함께 움직이며 잡기/놓기(scale)로 사용자 조작임을 표현 */}
                      <div className="absolute left-1/2 top-1/2 z-10 pointer-events-none slider-cursor-anim">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="#3b82f6" stroke="white" strokeWidth="1.5" className="drop-shadow-[0_2px_3px_rgba(0,0,0,0.25)]">
                          <path d="M5.5 3.21V20.8c0 .45.54.67.85.35l4.86-4.86a.5.5 0 0 1 .35-.15h6.87a.5.5 0 0 0 .35-.85L6.35 2.85a.5.5 0 0 0-.85.36Z" />
                        </svg>
                      </div>
                      <div className="text-[9px] text-red-500/80 font-bold uppercase tracking-widest animate-pulse mt-4">
                        Horizontal Scroll Carousel
                      </div>
                    </div>
                  )}

                  {/* Text block Simulation — 라인 성장 → 서식 하이라이트 → FAQ 아코디언 → 본문 폭 드래그 예고 */}
                  {newSectionType === 'text' && (
                    <div className="w-full h-full flex flex-col justify-center items-center p-4 gap-3 animate-in fade-in duration-300">
                      <div className="relative w-full max-w-[300px] flex justify-center">
                        <div className="relative bg-white border border-neutral-200 rounded-xl p-4 text-left shadow-sm text-card-width-anim" style={{ width: '78%' }}>
                          {/* 좌우 폭 조절 그립 — 편집 화면의 경계선 드래그 핸들 미러 */}
                          <div className="absolute -left-2.5 top-1/2 -translate-y-1/2 w-1 h-7 rounded-full bg-blue-500 opacity-0 text-grip-anim" />
                          <div className="absolute -right-2.5 top-1/2 -translate-y-1/2 w-1 h-7 rounded-full bg-blue-500 opacity-0 text-grip-anim" />
                          {/* 실시간 px 배지 — 드래그 중 폭 배지 미러 */}
                          <div className="absolute -top-2.5 left-1/2 px-1.5 py-0.5 rounded-full bg-neutral-900 text-white text-[7px] font-bold shadow pointer-events-none opacity-0 text-badge-anim">1600px</div>
                          <div className="flex items-center gap-1.5 mb-3">
                            <span className="w-1.5 h-1.5 rounded-full bg-neutral-200" />
                            <span className="w-1.5 h-1.5 rounded-full bg-neutral-200" />
                            <span className="w-1.5 h-1.5 rounded-full bg-neutral-200" />
                          </div>
                          <div className="relative mb-2">
                            <div className="h-2 bg-neutral-200 rounded-full w-full text-line-1-anim" />
                            {/* 서식(볼드+컬러) 하이라이트 오버레이 */}
                            <div className="absolute inset-y-0 left-0 w-2/5 h-2 bg-purple-400/80 rounded-full opacity-0 text-highlight-anim" />
                          </div>
                          <div className="h-2 bg-neutral-200 rounded-full w-[90%] mb-2 text-line-2-anim" />
                          <div className="h-2 bg-neutral-200 rounded-full w-[65%] text-line-3-anim" />
                          {/* 미니 FAQ 아코디언 — 접혔다 펴지는 위젯 예고 */}
                          <div className="mt-3 border border-neutral-200 rounded-md px-2 py-1.5">
                            <div className="flex items-center justify-between">
                              <span className="h-1.5 w-16 bg-neutral-300 rounded-full" />
                              <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="text-neutral-400 text-acc-chevron-anim">
                                <polyline points="6 9 12 15 18 9" />
                              </svg>
                            </div>
                            <div className="overflow-hidden max-h-0 text-acc-body-anim">
                              <div className="h-1.5 w-full bg-purple-200/80 rounded-full mt-1.5" />
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="text-[9px] text-purple-500/80 font-bold uppercase tracking-widest animate-pulse mt-2.5">
                        Rich Text + Width Control
                      </div>
                    </div>
                  )}

                  {/* WIP Timeline Simulation */}
                  {newSectionType === 'wip_timeline' && (
                    <div className="w-full h-full flex items-center justify-center p-4 relative animate-in fade-in duration-300">
                      <div className="w-full max-w-[280px] flex items-stretch gap-4 relative">
                        {/* Left dotted line */}
                        <div className="w-[1.5px] bg-neutral-200 relative shrink-0">
                          <div className="absolute top-0 bottom-0 left-0 right-0 border-l border-dashed border-neutral-300" />
                          <div className="absolute top-0 bottom-0 left-0 right-0 bg-gradient-to-b from-amber-400/80 to-transparent timeline-track-grow" />
                          <div className="absolute top-2.5 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-amber-400 timeline-node-anim" />
                          <div className="absolute top-12 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-amber-400 timeline-node-anim" />
                        </div>
                        
                        {/* Right timeline cards */}
                        <div className="flex-1 flex flex-col gap-3.5 py-1.5 text-left">
                          <div className="bg-white border border-neutral-200 rounded-lg p-2 shadow-sm timeline-card-1-anim">
                            <span className="text-[6px] text-neutral-400 block font-mono font-bold">2026-05-28</span>
                            <span className="text-[8px] text-neutral-700 font-extrabold leading-none block mt-0.5">3D 렌더링 착수</span>
                          </div>
                          <div className="bg-white border border-neutral-200 rounded-lg p-2 shadow-sm timeline-card-2-anim">
                            <span className="text-[6px] text-neutral-400 block font-mono font-bold">2026-05-29</span>
                            <span className="text-[8px] text-neutral-700 font-extrabold leading-none block mt-0.5">디테일 맵핑 작업 완료</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Guidelines Description Card */}
              <div className="bg-neutral-50 p-4 border border-neutral-200 rounded-xl flex items-start gap-3 text-left">
                <span className="text-base shrink-0 mt-0.5">💡</span>
                <div className="animate-in fade-in duration-200">
                  {newSectionType === 'image_grid' && (
                    <>
                      <h5 className="text-[11px] font-extrabold text-blue-600 uppercase tracking-wider">이미지 그리드 (Image Grid)</h5>
                      <p className="text-[10px] text-neutral-500 mt-1 leading-relaxed font-semibold">
                        여러 이미지 파일을 한 번에 선택·업로드하여 그리드 격자 형태로 정렬 배치하는 작품 갤러리입니다. 대표작 사진, 3D 모델링 스크린샷, 그래픽 디자인 포트폴리오를 보여주기에 가장 완벽한 기본 레이아웃입니다. 게시 후 제목에 [SIZE:2x2]를 붙이면 카드를 크게 키울 수 있습니다.
                      </p>
                    </>
                  )}
                  {newSectionType === 'video_slider' && (
                    <>
                      <h5 className="text-[11px] font-extrabold text-red-600 uppercase tracking-wider">영상 슬라이더 (Video Slider)</h5>
                      <p className="text-[10px] text-neutral-500 mt-1 leading-relaxed font-semibold">
                        유튜브 비디오 링크 주소를 연동하여 옆으로 부드럽게 넘겨볼 수 있는 가로 카드 슬라이더 형태로 노출합니다. 모션 그래픽 릴, 영상 편집 포트폴리오, 3D 카메라 워킹 작업 쇼케이스 등에 탁월한 선택입니다. 모바일에선 스와이프, PC에선 좌우 화살표 버튼으로 넘겨보는 방식입니다.
                      </p>
                    </>
                  )}
                  {newSectionType === 'text' && (
                    <>
                      <h5 className="text-[11px] font-extrabold text-purple-600 uppercase tracking-wider">텍스트 단락 (Text Block Canvas)</h5>
                      <p className="text-[10px] text-neutral-500 mt-1 leading-relaxed font-semibold">
                        고급 리치 텍스트 에디터를 사용하여 자유롭게 서식 있는 설명글을 작성할 수 있습니다. 텍스트 효과, 다단 분할 레이아웃, 아코디언 FAQ 위젯 등을 삽입하여 작품 설명이나 자기소개 페이지를 입체적으로 구성할 수 있습니다. 편집 화면에서 양옆 경계선을 드래그해 본문 폭도 자유롭게 바꿀 수 있습니다.
                      </p>
                    </>
                  )}
                  {newSectionType === 'wip_timeline' && (
                    <>
                      <h5 className="text-[11px] font-extrabold text-amber-600 uppercase tracking-wider">WIP 타임라인 (Work In Progress)</h5>
                      <p className="text-[10px] text-neutral-500 mt-1 leading-relaxed font-semibold">
                        현재 활발히 진행 중인 제작 단계와 진척 과정을 시간 순으로 기록하는 피드 섹션입니다. 작업 과정을 투명하게 기록하여 내 팬들과 구매 고객들에게 높은 신뢰와 생생한 비하인드 스토리를 전달해 보세요. 생성 후 &apos;Add Log&apos; 버튼으로 날짜별 작업 기록을 쌓아가세요.
                      </p>
                    </>
                  )}
                </div>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Video Project Creation Modal */}
      {isVideoModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white dark:bg-neutral-900 dark:border-neutral-800 dark:text-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-neutral-100 dark:border-neutral-800">
              <h2 className="text-xl font-bold text-neutral-800">새 비디오 추가</h2>
              <p className="text-sm text-neutral-500 mt-1">유튜브 링크를 입력하여 슬라이더에 추가하세요.</p>
            </div>

            <div className="p-6 flex flex-col gap-5">
              <div>
                <label className="block text-xs font-bold text-neutral-600 uppercase mb-2">작품 제목</label>
                <input
                  type="text"
                  value={newVideoTitle}
                  onChange={(e) => setNewVideoTitle(e.target.value)}
                  placeholder="예: 3D 모델링 작업물"
                  className="w-full px-4 py-2 border border-neutral-300 rounded focus:outline-none focus:ring-2 focus:ring-red-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-neutral-600 uppercase mb-2">유튜브 URL</label>
                <input
                  type="text"
                  value={newVideoUrl}
                  onChange={(e) => setNewVideoUrl(e.target.value)}
                  placeholder="https://youtube.com/watch?v=..."
                  className="w-full px-4 py-2 border border-neutral-300 rounded focus:outline-none focus:ring-2 focus:ring-red-500 font-medium"
                />
                <p className="text-xs text-neutral-400 mt-2">입력된 유튜브 영상은 자동으로 임베드되어 재생됩니다.</p>
              </div>
            </div>

            <div className="p-4 bg-white border-t border-neutral-100 dark:border-neutral-800 flex justify-end gap-3">
              <button
                onClick={() => setIsVideoModalOpen(false)}
                className="px-5 py-2 text-sm font-bold text-neutral-600 hover:text-neutral-800 transition-colors"
              >
                취소
              </button>
              <button
                onClick={handleAddVideoProject}
                disabled={isCreatingVideo || !newVideoTitle.trim() || !newVideoUrl.trim()}
                className="px-6 py-2 bg-red-600 text-white text-sm font-bold rounded-full shadow hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {isCreatingVideo ? '추가 중...' : '비디오 추가'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Text Section Modal */}
      {isEditTextModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center sm:p-6 backdrop-blur-sm">
          <div className="bg-white dark:bg-neutral-900 dark:border-neutral-800 dark:text-white sm:rounded-2xl shadow-2xl w-full max-w-[2000px] h-full sm:h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            {/* Top Action Bar */}
            <div className="flex items-center justify-between p-4 border-b border-neutral-100 dark:border-neutral-800 shrink-0 bg-white dark:bg-neutral-900 dark:border-neutral-800 dark:text-white z-10">
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setIsEditTextModalOpen(false)}
                  className="p-2 text-neutral-400 hover:text-neutral-800 transition-colors rounded-full hover:bg-neutral-100"
                  title="닫기"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                </button>
                <span className="hidden sm:inline text-sm font-semibold text-neutral-500">본문 편집</span>
              </div>
              <div className="flex items-center gap-1.5 sm:gap-3">
                {/* 본문 폭 조절: 숫자 입력(전 뷰포트·키보드 접근) + 기본값 리셋. 데스크톱은 캔버스 경계선 드래그가 주 조작 */}
                <div className="flex items-center gap-1.5">
                  <span className="hidden md:inline text-[11px] font-semibold text-neutral-400 uppercase tracking-wide">본문 폭</span>
                  <div className="flex items-center gap-1 rounded-full border border-neutral-200 dark:border-neutral-700 pl-2 pr-1.5 py-0.5">
                    <input
                      type="number"
                      value={editTextWidth}
                      min={TEXT_WIDTH_MIN}
                      max={TEXT_WIDTH_MAX}
                      step={10}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10)
                        if (!Number.isNaN(v)) setEditTextWidth(Math.min(TEXT_WIDTH_MAX, v))
                      }}
                      onBlur={() => setEditTextWidth((w) => Math.max(TEXT_WIDTH_MIN, Math.min(TEXT_WIDTH_MAX, w)))}
                      className="w-11 text-xs font-bold text-neutral-700 dark:text-neutral-200 font-mono tabular-nums bg-transparent border-none outline-none text-right [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      aria-label="본문 폭(픽셀)"
                      title="본문 폭(px) — 480~1880"
                    />
                    <span className="text-[10px] text-neutral-400 select-none">px</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditTextWidth(TEXT_WIDTH_DEFAULT)}
                    disabled={editTextWidth === TEXT_WIDTH_DEFAULT}
                    className="text-[11px] font-bold text-neutral-500 hover:text-neutral-900 dark:hover:text-white border border-neutral-200 dark:border-neutral-700 rounded-full px-2.5 py-1 transition-colors disabled:opacity-40 disabled:cursor-default"
                    title="기본 폭(1280px)으로 되돌리기"
                  >
                    기본값
                  </button>
                </div>
                <button
                  onClick={handleEditTextSection}
                  disabled={isEditingText || !editTextContent.trim()}
                  className="px-4 sm:px-6 py-2 bg-black text-white text-sm font-bold rounded-full shadow-md hover:bg-neutral-800 transition-colors disabled:opacity-50 shrink-0"
                >
                  {isEditingText ? '저장 중...' : '완료'}
                </button>
              </div>
            </div>

            {/* Seamless Editor Area (본문 폭 미리보기를 위해 여백은 은은한 레일 배경) */}
            <div className="flex-1 overflow-y-auto w-full custom-scrollbar bg-neutral-100/70 dark:bg-neutral-950 dark:text-white" data-lenis-prevent="true">
              <div className="w-full px-6 sm:px-8 py-10 sm:py-14 flex flex-col min-h-full">

                {/* 드래그 안내(대형 화면에서만) */}
                <div className="hidden lg:flex justify-center mb-6">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-neutral-400 bg-white/70 dark:bg-neutral-900/70 border border-neutral-200/70 dark:border-neutral-800 rounded-full px-3 py-1 select-none">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" transform="translate(-3 0)"/><polyline points="9 6 15 12 9 18" transform="translate(3 0)"/></svg>
                    양옆 경계선을 드래그해 본문 폭을 조절할 수 있어요
                  </span>
                </div>

                {/* 폭 조절 캔버스 — 좌우 핸들 드래그로 폭 실시간 변경 */}
                {/* 입력 중간값(예: '600' 타이핑 중 '6')이 캔버스를 붕괴시키지 않도록 사용 지점에서 최소폭 클램프 */}
                <TextWidthCanvas width={Math.max(TEXT_WIDTH_MIN, Math.min(TEXT_WIDTH_MAX, editTextWidth))} onWidthChange={setEditTextWidth} showIntro={showWidthIntro} onIntroInterrupt={endWidthIntro}>
                  {/* Title Input */}
                  <input
                    type="text"
                    value={editTextTitle}
                    onChange={(e) => setEditTextTitle(e.target.value)}
                    placeholder="섹션 제목을 입력하세요"
                    className="w-full text-4xl sm:text-5xl font-extrabold text-neutral-900 dark:text-white placeholder:text-neutral-300 border-none outline-none bg-transparent mb-8 tracking-tight"
                  />

                  {/* Rich Text Editor */}
                  <div className="flex-1">
                    <RichTextEditor
                      content={editTextContent}
                      onChange={setEditTextContent}
                    />
                  </div>
                </TextWidthCanvas>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Rename Section Modal */}
      {renameModalOpen && sectionToRename && (
        <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white dark:bg-neutral-900 dark:border-neutral-800 dark:text-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-neutral-100 dark:border-neutral-800">
              <h2 className="text-xl font-bold text-neutral-800">섹션 이름 변경</h2>
            </div>

            <div className="p-6">
              <label className="block text-xs font-bold text-neutral-600 uppercase mb-2">새로운 이름</label>
              <input
                type="text"
                value={sectionToRename.name}
                onChange={(e) => setSectionToRename({ ...sectionToRename, name: e.target.value })}
                className="w-full px-4 py-2 border border-neutral-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                autoFocus
              />
            </div>

            <div className="p-4 bg-white border-t border-neutral-100 dark:border-neutral-800 flex justify-end gap-3">
              <button
                onClick={() => setRenameModalOpen(false)}
                className="px-5 py-2 text-sm font-bold text-neutral-600 hover:text-neutral-800 transition-colors"
              >
                취소
              </button>
              <button
                onClick={handleRenameSubmit}
                disabled={isRenaming || !sectionToRename.name.trim()}
                className="px-6 py-2 bg-blue-600 text-white text-sm font-bold rounded-full shadow hover:bg-blue-700 transition-colors disabled:opacity-50"
              >
                {isRenaming ? '저장 중...' : '변경 내용 저장'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Section Modal */}
      {deleteModalOpen && sectionToDelete && (
        <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white dark:bg-neutral-900 dark:border-neutral-800 dark:text-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-neutral-100 dark:border-neutral-800">
              <h2 className="text-xl font-bold text-red-600">섹션 삭제 확인</h2>
            </div>

            <div className="p-6">
              <p className="text-neutral-700 font-medium">정말로 이 섹션을 삭제하시겠습니까?</p>
              <p className="text-sm text-neutral-500 mt-2">이 섹션에 포함된 프로젝트들은 삭제되지 않고 <strong>기본 섹션</strong>으로 이동됩니다.</p>
            </div>

            <div className="p-4 bg-white border-t border-neutral-100 dark:border-neutral-800 flex justify-end gap-3">
              <button
                onClick={() => setDeleteModalOpen(false)}
                className="px-5 py-2 text-sm font-bold text-neutral-600 hover:text-neutral-800 transition-colors"
              >
                취소
              </button>
              <button
                onClick={handleDeleteSubmit}
                disabled={isDeleting}
                className="px-6 py-2 bg-red-600 text-white text-sm font-bold rounded-full shadow hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {isDeleting ? '삭제 중...' : '네, 삭제합니다'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Client-Side Project Modal is now handled by Next.js Parallel Routes (@modal) */}

      {/* 드래그 결과 마이크로 토스트 — 거부/저장을 침묵 대신 말로 알려준다 */}
      {toast && (
        <div
          key={toast.id}
          className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[200] pointer-events-none bg-neutral-900 text-white text-xs font-bold px-4 py-2.5 rounded-full shadow-xl animate-in fade-in slide-in-from-bottom-4 duration-300"
        >
          {toast.msg}
        </div>
      )}

      {/* 세션 만료 안내 — 저장 액션이 SESSION_EXPIRED 를 돌려주면 자동으로 뜬다 */}
      <SessionExpiredDialog />

    </div>
  )
}
