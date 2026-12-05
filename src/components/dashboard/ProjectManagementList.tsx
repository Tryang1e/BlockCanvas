'use client'

import React, { useState, useEffect, useMemo } from 'react'
import { useHydrated } from '@/lib/client-state'
import type { PortfolioProject, PublicPortfolioSection } from '@/types/portfolio'
import CreatorSiteLink from './CreatorSiteLink'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  DragStartEvent,
  DragOverEvent,
  DragEndEvent,
  defaultDropAnimationSideEffects,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ExternalLink, Trash2, GripVertical, CheckSquare, Square, Settings2, Eye, EyeOff, Globe, Lock, Sparkles, Type } from 'lucide-react'
import { updateProjectOrderAction, toggleProjectPublishAction } from '@/app/actions/projects'
import { 
  updateSectionOrderAction, 
  updateSectionVisibilityAction, 
  updateSectionTitleVisibilityAction, 
  updateSectionAnimationAction, 
  updateSectionNameAction, 
  deleteSectionAction 
} from '@/app/actions/section'
import { assertActionOk, isHandledActionError, SessionExpiredDialog } from '@/components/ui/session-expired'
import SectionReorderModal from '@/components/creator/SectionReorderModal'

const cleanProjectTitle = (title: string) => {
  if (!title) return ''
  return title.replace(/\[\s*SIZE\s*:\s*[1-3]\s*(?:[xX]\s*[1-3])?\s*\]/gi, '').trim()
}

interface ProjectManagementListProps {
  initialProjects: PortfolioProject[]
  sections: ManagementSection[]
  creatorName: string
}

type ManagementSection = Pick<PublicPortfolioSection, 'id' | 'name' | 'sort_order'> & Partial<PublicPortfolioSection>

function SortableProjectRow({ 
  project, 
  creatorName, 
  isSelected,
  onToggleSelect,
  isOverlay = false,
}: { 
  project: PortfolioProject,
  creatorName: string, 
  isSelected: boolean,
  onToggleSelect?: (id: string) => void,
  isOverlay?: boolean,
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: project.id,
    data: {
      type: 'Project',
      project,
    },
  })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isOverlay ? 999 : isDragging ? 0 : 1,
    opacity: isDragging && !isOverlay ? 0 : 1,
  }

  let parsedContent: Record<string, unknown> = {}
  try {
    const value: unknown = project.content ? JSON.parse(project.content) : {}
    if (value && typeof value === 'object' && !Array.isArray(value)) parsedContent = value as Record<string, unknown>
  } catch {}
  
  const isSimpleVideo = parsedContent.url && !parsedContent.html
  const typeLabel = isSimpleVideo ? '비디오' : '커스텀 캔버스'

  // 게시물 공개/비공개 토글(낙관적 업데이트)
  const [published, setPublished] = useState(project.is_published !== false)
  const [toggling, setToggling] = useState(false)
  const handleTogglePublish = async () => {
    if (toggling) return
    const next = !published
    setPublished(next)
    setToggling(true)
    try {
      await toggleProjectPublishAction(project.id, creatorName, next)
    } catch {
      setPublished(!next)
      alert('공개 상태 변경에 실패했습니다.')
    } finally {
      setToggling(false)
    }
  }

  return (
    <div 
      ref={isOverlay ? undefined : setNodeRef} 
      style={style} 
      className={`flex items-center justify-between p-4 bg-white border-b border-neutral-100 transition-colors ${isOverlay ? 'shadow-2xl rounded-lg border-2 border-blue-500 bg-blue-50/50 scale-105' : 'hover:bg-neutral-50/80'} ${isSelected && !isOverlay ? 'bg-blue-50/30' : ''}`}
    >
      <div className="flex items-center gap-4 flex-1">
        {/* Checkbox */}
        {!isOverlay && (
          <button 
            onClick={() => onToggleSelect?.(project.id)}
            className="p-1 text-neutral-400 hover:text-blue-500 transition-colors"
          >
            {isSelected ? <CheckSquare size={18} className="text-blue-500" /> : <Square size={18} />}
          </button>
        )}

        {/* Drag Handle */}
        <div 
          {...(!isOverlay ? attributes : {})} 
          {...(!isOverlay ? listeners : {})}
          className="cursor-grab active:cursor-grabbing text-neutral-300 hover:text-neutral-600 p-2 -ml-2 rounded touch-none select-none relative"
        >
          <GripVertical size={18} />
        </div>

        {/* Thumbnail & Title */}
        <div className="flex items-center gap-3 w-1/3 min-w-[200px]">
          {project.thumbnail_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img 
              src={project.thumbnail_url} 
              alt={cleanProjectTitle(project.title)} 
              className="w-12 h-8 rounded object-cover shadow-sm border border-neutral-200 shrink-0 pointer-events-none" 
              draggable={false}
            />
          ) : (
            <div className="w-12 h-8 rounded bg-neutral-100 border border-neutral-200 flex items-center justify-center shrink-0 pointer-events-none">
              <span className="text-[8px] text-neutral-400 font-bold uppercase">No Img</span>
            </div>
          )}
          <div className="font-bold text-neutral-900 truncate pr-4 flex items-center gap-2 min-w-0">
            <span className="truncate">{cleanProjectTitle(project.title)}</span>
            {!published && (
              <span className="shrink-0 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-full">비공개</span>
            )}
          </div>
        </div>

        {/* Type */}
        <div className="w-1/6 hidden sm:block">
          <span className={`text-xs font-bold ${isSimpleVideo ? 'text-red-500' : 'text-blue-500'}`}>
            {typeLabel}
          </span>
        </div>

        {/* Date */}
        <div className="w-1/6 hidden md:block tabular-nums text-xs text-neutral-500 font-medium">
          {new Date(project.created_at).toLocaleDateString('ko-KR')}
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 shrink-0">
        {!isOverlay && (
          <button
            onClick={handleTogglePublish}
            disabled={toggling}
            className={`p-2 rounded-md shadow-sm border transition-colors disabled:opacity-50 ${published ? 'text-neutral-400 hover:text-neutral-800 bg-white hover:bg-neutral-50 border-neutral-100' : 'text-amber-700 bg-amber-50 hover:bg-amber-100 border-amber-200'}`}
            title={published ? '공개됨 — 클릭하면 비공개로 전환' : '비공개 — 클릭하면 공개로 전환'}
          >
            {published ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
        )}
        <CreatorSiteLink
          href={`/project/${project.id}`}
          prefetch={false}
          className="p-2 text-neutral-400 hover:text-blue-600 transition-colors bg-white hover:bg-blue-50 rounded-md shadow-sm border border-neutral-100"
          title="게시글 사이트 보러 가기"
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={16} />
        </CreatorSiteLink>
      </div>
    </div>
  )
}

export default function ProjectManagementList({ initialProjects, sections: initialSections, creatorName }: ProjectManagementListProps) {
  const [projects, setProjects] = useState<PortfolioProject[]>(initialProjects)
  const [sections, setSections] = useState<ManagementSection[]>(initialSections)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  
  // Section Reorder Modal State
  const [isSectionModalOpen, setIsSectionModalOpen] = useState(false)
  
  // Bulk Move Dropdown State
  const [targetSectionId, setTargetSectionId] = useState<string>('')
  
  // Section Animation Dropdown State
  const [openAnimSectionId, setOpenAnimSectionId] = useState<string | null>(null)

  // To prevent Next.js hydration mismatch if dnd-kit renders early
  const isMounted = useHydrated()

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  // Globally disable text selection while dragging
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

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string)
  }

  const moveItemAcrossSections = (items: PortfolioProject[], activeId: string, overId: string | null, targetSectionId: string) => {
    const activeItem = items.find(p => p.id === activeId)
    if (!activeItem) return items
    
    const updatedActive = { ...activeItem, section_id: targetSectionId }
    const filteredItems = items.filter(p => p.id !== activeId)
    
    const allSectionIds = Array.from(new Set(items.map(p => p.section_id || 'unassigned')))
    if (!allSectionIds.includes(targetSectionId)) allSectionIds.push(targetSectionId)

    const newProjects: PortfolioProject[] = []
    
    for (const sId of allSectionIds) {
      const sectionProjects = filteredItems.filter(p => (p.section_id || 'unassigned') === sId)
      
      if (sId === targetSectionId) {
        if (overId) {
          const overLocalIndex = sectionProjects.findIndex(p => p.id === overId)
          if (overLocalIndex !== -1) {
            sectionProjects.splice(overLocalIndex, 0, updatedActive)
          } else {
            sectionProjects.push(updatedActive)
          }
        } else {
          sectionProjects.push(updatedActive)
        }
      }
      newProjects.push(...sectionProjects)
    }
    return newProjects
  }

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event
    if (!over) return

    const activeId = active.id as string
    const overId = over.id as string

    if (activeId === overId) return

    setProjects((items) => {
      const activeItem = items.find((t) => t.id === activeId)
      // Since sections are no longer sortable items, overItem is always a project
      const overItem = items.find((t) => t.id === overId)
      
      if (activeItem && overItem && (activeItem.section_id || 'unassigned') !== (overItem.section_id || 'unassigned')) {
        return moveItemAcrossSections(items, activeId, overId, overItem.section_id || 'unassigned')
      }
      return items
    })
  }

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveId(null)
    const { active, over } = event
    if (!over) return

    const activeId = active.id as string
    const overId = over.id as string

    let newProjects = [...projects]
    const activeItem = projects.find(p => p.id === activeId)
    if (!activeItem) return

    const targetSectionId = projects.find(p => p.id === overId)?.section_id || 'unassigned'

    // Standard Single Drag Logic
    const sectionProjects = newProjects.filter(p => (p.section_id || 'unassigned') === targetSectionId)
    const activeSectionIndex = sectionProjects.findIndex(p => p.id === activeId)
    const overSectionIndex = sectionProjects.findIndex(p => p.id === overId)

    if (activeSectionIndex !== -1 && overSectionIndex !== -1 && activeSectionIndex !== overSectionIndex) {
      const reorderedSectionProjects = arrayMove(sectionProjects, activeSectionIndex, overSectionIndex)
      
      let replaceIdx = 0
      newProjects = newProjects.map(p => {
        if ((p.section_id || 'unassigned') === targetSectionId) {
          return reorderedSectionProjects[replaceIdx++]
        }
        return p
      })
      setProjects(newProjects)
    } else {
      setProjects(newProjects)
    }

    // Update backend
    const finalSectionProjects = newProjects.filter(p => (p.section_id || 'unassigned') === targetSectionId)
    const updates = finalSectionProjects.map((p, index) => ({
      id: p.id,
      sort_order: index,
      section_id: p.section_id
    }))
    updateProjectOrderAction(updates, creatorName).catch(console.error)
  }

  // --- Bulk Move Logic ---
  const handleBulkMove = async () => {
    if (!targetSectionId || selectedIds.length === 0) return
    
    // Update local state
    let newProjects = [...projects]
    
    // Find moving items and update their section_id
    const movingItems = newProjects.filter(p => selectedIds.includes(p.id))
      .map(p => ({ ...p, section_id: targetSectionId }))
      
    // Remove them from old locations
    newProjects = newProjects.filter(p => !selectedIds.includes(p.id))
    
    // Append them to the target section
    const targetSectionItems = newProjects.filter(p => (p.section_id || 'unassigned') === targetSectionId)
    targetSectionItems.push(...movingItems)
    
    // Rebuild full array
    const allSectionIds = Array.from(new Set([...sections.map(s => s.id), 'unassigned']))
    const finalProjects: PortfolioProject[] = []
    for (const sId of allSectionIds) {
      if (sId === targetSectionId) {
        finalProjects.push(...targetSectionItems)
      } else {
        finalProjects.push(...newProjects.filter(p => (p.section_id || 'unassigned') === sId))
      }
    }
    
    setProjects(finalProjects)
    setSelectedIds([])
    setTargetSectionId('')
    
    // Update backend for target section (they are appended at the end)
    const updates = targetSectionItems.map((p, index) => ({
      id: p.id,
      sort_order: index,
      section_id: targetSectionId === 'unassigned' ? null : targetSectionId
    }))
    
    try {
      await updateProjectOrderAction(updates, creatorName)
    } catch (e) {
      console.error(e)
      alert('게시물 이동에 실패했습니다.')
    }
  }

  // --- Section Reorder Logic ---
  const handleSectionReorderSave = async (newSections: ManagementSection[]) => {
    setSections(newSections)
    setIsSectionModalOpen(false)
    try {
      assertActionOk(await updateSectionOrderAction(newSections.map(s => s.id), creatorName))
    } catch (error) {
      console.error(error)
      if (!isHandledActionError(error)) alert('섹션 순서 저장에 실패했습니다.')
    }
  }

  // --- Section Management Handlers ---
  const handleToggleSectionVisibility = async (sectionId: string, currentVisibility: boolean) => {
    const newVisibility = !currentVisibility
    setSections(prev => prev.map(s => s.id === sectionId ? { ...s, is_visible: newVisibility } : s))
    try {
      assertActionOk(await updateSectionVisibilityAction(sectionId, newVisibility, creatorName))
    } catch (e) {
      console.error(e)
      if (!isHandledActionError(e)) alert('섹션 공개 상태 변경에 실패했습니다.')
      setSections(prev => prev.map(s => s.id === sectionId ? { ...s, is_visible: currentVisibility } : s))
    }
  }

  const handleToggleSectionTitleVisibility = async (sectionId: string, currentShowTitle: boolean) => {
    const newShowTitle = !currentShowTitle
    setSections(prev => prev.map(s => s.id === sectionId ? { ...s, show_title: newShowTitle } : s))
    try {
      assertActionOk(await updateSectionTitleVisibilityAction(sectionId, newShowTitle, creatorName))
    } catch (e) {
      console.error(e)
      if (!isHandledActionError(e)) alert('섹션 제목 표시 상태 변경에 실패했습니다.')
      setSections(prev => prev.map(s => s.id === sectionId ? { ...s, show_title: currentShowTitle } : s))
    }
  }

  const handleSectionAnimationChange = async (sectionId: string, animType: string) => {
    setSections(prev => prev.map(s => s.id === sectionId ? { ...s, animation_type: animType } : s))
    setOpenAnimSectionId(null)
    try {
      assertActionOk(await updateSectionAnimationAction(sectionId, animType, creatorName))
    } catch (e) {
      console.error(e)
      if (!isHandledActionError(e)) alert('애니메이션 변경에 실패했습니다.')
    }
  }

  const handleRenameSection = async (sectionId: string, currentName: string) => {
    const newName = prompt('섹션의 새로운 이름을 입력하세요:', currentName)
    if (!newName || newName.trim() === '' || newName === currentName) return
    
    setSections(prev => prev.map(s => s.id === sectionId ? { ...s, name: newName } : s))
    try {
      assertActionOk(await updateSectionNameAction(sectionId, newName, creatorName))
    } catch (e) {
      console.error(e)
      if (!isHandledActionError(e)) alert('섹션 이름 변경에 실패했습니다.')
      setSections(prev => prev.map(s => s.id === sectionId ? { ...s, name: currentName } : s))
    }
  }

  const handleDeleteSection = async (sectionId: string, name: string) => {
    if (!confirm(`정말 "${name}" 섹션을 삭제하시겠습니까?\n섹션 내의 게시물들은 '미배정 (Unassigned)' 섹션으로 이동합니다.`)) return
    
    const prevSections = sections
    const prevProjects = projects
    setSections(prev => prev.filter(s => s.id !== sectionId))
    setProjects(prev => prev.map(p => p.section_id === sectionId ? { ...p, section_id: null } : p))
    try {
      assertActionOk(await deleteSectionAction(sectionId, creatorName))
    } catch (e) {
      console.error(e)
      if (isHandledActionError(e)) {
        // 세션 만료 다이얼로그가 떠 있다 — 새로고침하면 안내째로 사라진다 → 낙관적 변경만 되돌린다.
        setSections(prevSections)
        setProjects(prevProjects)
        return
      }
      alert('섹션 삭제에 실패했습니다.')
      window.location.reload()
    }
  }

  const getAnimLabel = (type: string) => {
    switch(type) {
      case 'fade-up': return '위로 등장'
      case 'fade-in': return '제자리 등장'
      case 'zoom-in': return '팝업 확대'
      case 'slide-right': return '왼쪽에서 밀기'
      case 'slide-left': return '오른쪽에서 밀기'
      case 'slide-up': return '아래에서 밀기'
      default: return '위로 등장'
    }
  }

  const projectsBySection = useMemo(() => {
    const grouped = sections.map(section => ({
      section,
      projects: projects.filter(p => p.section_id === section.id)
    }))

    const unassignedProjects = projects.filter(p => !p.section_id || !sections.find(s => s.id === p.section_id))
    if (unassignedProjects.length > 0) {
      grouped.push({
        section: { id: 'unassigned', name: '미배정 (Unassigned)', sort_order: sections.length },
        projects: unassignedProjects
      })
    }
    return grouped
  }, [sections, projects])

  if (!isMounted) return null

  return (
    <div className="space-y-6">
      
      {/* Header Area */}
      <div className="flex justify-end">
        <button
          onClick={() => setIsSectionModalOpen(true)}
          className="flex items-center gap-2 px-4 py-2 bg-neutral-900 text-white rounded-lg text-sm font-bold shadow hover:bg-neutral-800 transition-colors"
        >
          <Settings2 size={16} />
          섹션 순서 관리
        </button>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex flex-wrap items-center justify-between sticky top-4 z-50 shadow-lg">
          <div className="flex items-center gap-3 mb-2 sm:mb-0">
            <CheckSquare size={20} className="text-blue-500" />
            <span className="font-bold text-blue-800">{selectedIds.length}개의 게시물이 선택되었습니다.</span>
          </div>
          
          <div className="flex items-center gap-3 w-full sm:w-auto">
            <select
              value={targetSectionId}
              onChange={(e) => setTargetSectionId(e.target.value)}
              className="px-3 py-2 bg-white border border-blue-200 rounded-lg text-sm font-medium text-neutral-700 outline-none focus:ring-2 focus:ring-blue-500 min-w-[180px] flex-1 sm:flex-none"
            >
              <option value="" disabled>이동할 섹션 선택...</option>
              {sections.map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
              <option value="unassigned">미배정 (Unassigned)</option>
            </select>
            
            <button 
              onClick={handleBulkMove}
              disabled={!targetSectionId}
              className="px-4 py-2 bg-blue-600 text-white text-sm font-bold rounded-lg shadow hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
            >
              여기로 이동
            </button>
            
            <button 
              onClick={() => {
                setSelectedIds([])
                setTargetSectionId('')
              }}
              className="text-sm font-bold text-blue-600 hover:text-blue-800 shrink-0 ml-2"
            >
              취소
            </button>
          </div>
        </div>
      )}

      {/* Main List */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
      >
        <div className="space-y-8">
          {projectsBySection.map(({ section, projects: sectionProjects }) => (
            <div key={section.id} className="bg-white rounded-2xl border border-neutral-200 shadow-[0_2px_10px_rgba(0,0,0,0.02)] overflow-hidden">
              <div className="p-5 border-b border-neutral-100 flex justify-between items-center bg-neutral-50/50">
                <div className="flex items-center gap-3 flex-1">
                  <h3 className="font-bold text-neutral-800 text-lg flex items-center gap-2">
                    {/* 섹션 도트 — 하우스 시그니처 레드 액센트 */}
                    <span className="w-2 h-2 rounded-full bg-[#FF424D]"></span>
                    {section.name} 
                    {section.id !== 'unassigned' && (
                      <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                        section.section_type === 'image_grid' ? 'bg-blue-100 text-blue-700' :
                        section.section_type === 'video_slider' ? 'bg-red-100 text-red-700' :
                        section.section_type === 'text' ? 'bg-purple-100 text-purple-700' :
                        'bg-neutral-100 text-neutral-700'
                      }`}>
                        {section.section_type === 'image_grid' ? '🖼️ 이미지 그리드' :
                         section.section_type === 'video_slider' ? '▶️ 영상 슬라이더' :
                         section.section_type === 'text' ? '📝 텍스트 단락' : '미분류'}
                      </span>
                    )}
                    <span className="text-neutral-400 font-normal text-sm ml-2">({sectionProjects.length}개)</span>
                  </h3>
                </div>

                {section.id !== 'unassigned' && (
                  <div className="flex gap-1.5 bg-white border border-neutral-200/80 shadow-sm rounded-full p-1.5 items-center z-20 relative animate-in fade-in duration-300">
                    <button
                      onClick={() => handleToggleSectionVisibility(section.id, section.is_visible !== false)}
                      className={`p-2 rounded-full transition-all flex items-center justify-center ${
                        section.is_visible !== false 
                          ? 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900' 
                          : 'bg-amber-100 text-amber-700 shadow-sm'
                      }`}
                      title="섹션 공개/비공개 토글"
                    >
                      {section.is_visible !== false ? <Eye size={16} /> : <EyeOff size={16} />}
                    </button>

                    <button
                      onClick={() => handleToggleSectionTitleVisibility(section.id, section.show_title !== false)}
                      className={`p-2 rounded-full transition-all flex items-center justify-center ${
                        section.show_title !== false 
                          ? 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900' 
                          : 'bg-neutral-800 text-white shadow-md'
                      }`}
                      title="제목 표시 여부 토글"
                    >
                      {section.show_title !== false ? <Globe size={16} /> : <Lock size={16} />}
                    </button>

                    <div className="w-px h-4 bg-neutral-200 mx-1" />

                    <div className="relative" onMouseLeave={() => setOpenAnimSectionId(null)}>
                      <button
                        onClick={() => setOpenAnimSectionId(openAnimSectionId === section.id ? null : section.id)}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-full transition-all hover:bg-neutral-100 text-neutral-600 hover:text-neutral-900"
                      >
                        <Sparkles size={14} className="text-blue-500 animate-pulse" />
                        <span>{getAnimLabel(section.animation_type || 'fade-up')}</span>
                      </button>

                      {openAnimSectionId === section.id && (
                        <div className="absolute top-full left-1/2 -translate-x-1/2 pt-2 z-50">
                          <div className="w-44 bg-white/95 backdrop-blur-xl border border-neutral-200/60 shadow-[0_8px_30px_rgb(0,0,0,0.08)] rounded-xl p-1.5 flex flex-col gap-0.5 animate-in fade-in zoom-in-95 duration-200">
                            {[
                              { value: 'fade-up', label: '🚀 위로 등장' },
                              { value: 'fade-in', label: '💨 제자리 등장' },
                              { value: 'zoom-in', label: '🔍 팝업 확대' },
                              { value: 'slide-right', label: '➡️ 왼쪽에서 밀기' },
                              { value: 'slide-left', label: '⬅️ 오른쪽에서 밀기' },
                              { value: 'slide-up', label: '⬆️ 아래에서 밀기' }
                            ].map((option) => (
                              <button
                                key={option.value}
                                onClick={() => handleSectionAnimationChange(section.id, option.value)}
                                className={`px-3 py-2 text-xs font-medium text-left rounded-lg transition-all flex items-center justify-between ${
                                  (section.animation_type || 'fade-up') === option.value 
                                    ? 'bg-blue-50 text-blue-600 font-bold' 
                                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                                }`}
                              >
                                {option.label}
                                {(section.animation_type || 'fade-up') === option.value && <div className="w-1.5 h-1.5 rounded-full bg-blue-500" />}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="w-px h-4 bg-neutral-200 mx-1" />

                    <button
                      onClick={() => handleRenameSection(section.id, section.name)}
                      className="p-2 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 rounded-full transition-all"
                      title="이름 변경"
                    >
                      <Type size={16} />
                    </button>

                    <button
                      onClick={() => handleDeleteSection(section.id, section.name)}
                      className="p-2 text-neutral-500 hover:bg-red-50 hover:text-red-500 rounded-full transition-all"
                      title="섹션 삭제"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                )}
              </div>
              
              <div className="flex flex-col w-full">
                {/* Header Row */}
                <div className="flex items-center px-4 py-3 bg-neutral-50/80 text-neutral-500 border-b border-neutral-200 text-xs tracking-wider uppercase font-bold">
                  <div className="w-[30px] ml-[10px]"></div> {/* Checkbox placeholder */}
                  <div className="flex-1 ml-[40px]">작품 제목</div>
                  <div className="w-1/6 hidden sm:block">유형</div>
                  <div className="w-1/6 hidden md:block">생성일</div>
                  <div className="w-12 text-right">관리</div>
                </div>

                {/* Items */}
                <div className="flex flex-col min-h-[50px]">
                  {sectionProjects.length === 0 ? (
                    <div className="p-8 text-center text-neutral-400 font-medium bg-white">
                      이 섹션에는 등록된 게시물이 없습니다.
                    </div>
                  ) : (
                    <SortableContext items={sectionProjects.map(p => p.id)} strategy={verticalListSortingStrategy}>
                      {sectionProjects.map((project) => (
                        <SortableProjectRow 
                          key={project.id} 
                          project={project} 
                          creatorName={creatorName} 
                          isSelected={selectedIds.includes(project.id)}
                          onToggleSelect={toggleSelect}
                        />
                      ))}
                    </SortableContext>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        <DragOverlay dropAnimation={{ sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0.4' } } }) }}>
          {activeId && (
            <SortableProjectRow 
              project={projects.find(p => p.id === activeId)!} 
              creatorName={creatorName} 
              isSelected={selectedIds.includes(activeId)}
              isOverlay 
            />
          )}
        </DragOverlay>
      </DndContext>

      {projectsBySection.length === 0 && (
        <div className="bg-white rounded-2xl border border-neutral-200 p-12 text-center shadow-[0_2px_10px_rgba(0,0,0,0.02)]">
          <p className="text-neutral-500 font-medium mb-4">아직 생성된 섹션이나 게시물이 없습니다.</p>
          <CreatorSiteLink
            href={`/`}
            portfolioRoot
            prefetch={false}
            className="inline-block bg-black text-white px-6 py-2.5 rounded-lg text-sm font-bold shadow hover:bg-neutral-800 transition-colors"
          >
            포트폴리오 화면으로 이동
          </CreatorSiteLink>
        </div>
      )}

      {/* Section Reorder Modal */}
      {isSectionModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm">
          <SectionReorderModal
            sections={sections}
            onClose={() => setIsSectionModalOpen(false)}
            onSave={handleSectionReorderSave}
          />
        </div>
      )}

      {/* 세션 만료 안내 — 섹션 액션이 SESSION_EXPIRED 를 돌려주면 자동으로 뜬다 */}
      <SessionExpiredDialog />
    </div>
  )
}
