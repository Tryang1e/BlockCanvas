'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowDown, ArrowUp, Check, Layers3, Plus, Settings2, Trash2, X } from 'lucide-react'
import { createSectionAction, deleteSectionAction, updateSectionNameAction, updateSectionOrderAction, updateSectionTitleVisibilityAction, updateSectionVisibilityAction } from '@/app/actions/section'
import { updateProjectOrderAction } from '@/app/actions/projects'
import { canContainProjects, getUnplacedProjects, projectsRequiringPublicConsent, moveInList, moveProjectsToSection, placementUpdates, reorderProject, type StructureProject, type StructureSection } from '@/lib/portfolioStructure'

type View = 'sections' | 'projects' | 'create'
type Draft = { name: string; show_title: boolean; is_visible: boolean }
const types = [['image_grid', '게시글 그리드'], ['video_slider', '슬라이더'], ['text', '텍스트'], ['wip_timeline', '작업 기록']] as const
const UNPLACED = '__atlas-unplaced__'
const typeLabel = (section: StructureSection) => types.find(([value]) => value === (section.section_type || 'image_grid'))?.[1] || '섹션'
const projectTitle = (project: StructureProject) => project.title.replace(/\[\s*SIZE\s*:\s*[1-3]\s*(?:[xX]\s*[1-3])?\s*\]/gi, '').trim() || '제목 없는 게시글'
const draftOf = (section: StructureSection): Draft => ({ name: section.name, show_title: section.show_title !== false, is_visible: section.is_visible !== false })
const differs = (a: Draft, b: Draft) => a.name.trim() !== b.name || a.show_title !== b.show_title || a.is_visible !== b.is_visible
function requireSuccess(result: { success: boolean; error?: string }) {
  if (!result.success) throw new Error(result.error || '저장하지 못했습니다. 입력 내용을 확인하고 다시 시도해 주세요.')
}

/** Opted into by Atlas only. All writes use the existing owner-authorized actions. */
export default function PortfolioStructureEditor<S extends StructureSection, P extends StructureProject>({
  creatorId, creatorName, sections, projects, onSectionsChange, onProjectsChange, onEditText, request,
  beforeStructureChange, onBusyChange, disabled = false,
}: {
  creatorId: string; creatorName: string; sections: S[]; projects: P[]
  onSectionsChange: (sections: S[]) => void; onProjectsChange: (projects: P[]) => void
  onEditText: (section: S) => void
  request?: { sectionId?: string; view: View; token: number }
  beforeStructureChange?: () => Promise<void>
  onBusyChange?: (busy: boolean) => void
  disabled?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const router = useRouter()
  const lock = useRef(false)
  const changed = useRef(false)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<View>('sections')
  const [sectionId, setSectionId] = useState(sections[0]?.id || '')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [sourceId, setSourceId] = useState(sections.find(canContainProjects)?.id || '')
  const [selected, setSelected] = useState<string[]>([])
  const [destination, setDestination] = useState('new')
  const [allowPublicMove, setAllowPublicMove] = useState(false)
  const [newName, setNewName] = useState('')
  const [newType, setNewType] = useState('image_grid')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [confirmClose, setConfirmClose] = useState(false)
  const [deleteId, setDeleteId] = useState('')
  const section = sections.find(item => item.id === sectionId) || sections[0]
  const draft = section && (drafts[section.id] || draftOf(section))
  const projectSections = sections.filter(canContainProjects)
  const unplaced = getUnplacedProjects(projects, sections)
  const viewingUnplaced = sourceId === UNPLACED || (!projectSections.length && unplaced.length > 0)
  const source = viewingUnplaced ? undefined : projectSections.find(item => item.id === sourceId) || projectSections[0]
  const sourceProjects = viewingUnplaced ? unplaced : projects.filter(project => project.section_id === source?.id)
  const visibleProjects = sourceProjects.filter(project => projectTitle(project).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const selectedIds = selected.filter(id => sourceProjects.some(project => project.id === id))
  const allVisibleSelected = visibleProjects.length > 0 && visibleProjects.every(project => selectedIds.includes(project.id))
  const hasDirtySettings = sections.some(item => drafts[item.id] && differs(drafts[item.id], draftOf(item)))
  const unavailable = busy || disabled
  const destinationIsPublic = destination === 'new' || projectSections.find(item => item.id === destination)?.is_visible !== false
  const needsPublicConsent = projectsRequiringPublicConsent(projects, selectedIds, sections,
    destination === 'new' ? { id: 'new', name: '', sort_order: 0, section_type: 'image_grid' } : projectSections.find(item => item.id === destination))
  const sectionPostCount = section ? projects.filter(project => project.section_id === section.id).length : 0

  function open(nextView: View, id?: string) {
    if (disabled || lock.current) return
    setView(nextView)
    if (id) {
      setSectionId(id)
      if (sections.some(item => item.id === id && canContainProjects(item))) { setSourceId(id); setSelected([]); setQuery(''); setAllowPublicMove(false) }
    }
    setError(''); setStatus(''); setConfirmClose(false); setDeleteId('')
    dialog.current?.showModal()
  }
  // An external section's Settings button opens this same dialog.
  useEffect(() => {
    if (!request) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    open(request.view, request.sectionId)
    // Only a new user request should reopen the dialog, not live data updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  function close(discard = false) {
    if (lock.current || disabled) return
    if (hasDirtySettings && !discard) { setConfirmClose(true); return }
    if (discard) setDrafts({})
    setConfirmClose(false)
    dialog.current?.close()
    if (changed.current) { changed.current = false; router.refresh() }
  }
  async function run(work: () => Promise<void>) {
    if (lock.current || disabled) return
    lock.current = true; onBusyChange?.(true); setBusy(true); setStatus(''); setError(''); setConfirmClose(false)
    try { await work() }
    catch (cause) {
      setError(`${cause instanceof Error ? cause.message : '저장하지 못했습니다.'} 일부 변경이 저장되었을 수 있어 최신 목록을 다시 불러옵니다.`)
      router.refresh()
    }
    finally { lock.current = false; onBusyChange?.(false); setBusy(false) }
  }
  function patchDraft(patch: Partial<Draft>) {
    if (section && draft) setDrafts(current => ({ ...current, [section.id]: { ...draft, ...patch } }))
  }
  async function saveSettings() {
    if (!section || !draft) return
    const name = draft.name.trim()
    if (!name) { setError('섹션 이름을 입력해 주세요.'); return }
    await run(async () => {
      let current = sections
      let savedFields = 0
      const apply = (patch: Partial<S>) => {
        current = current.map(item => item.id === section.id ? { ...item, ...patch } : item)
        onSectionsChange(current); changed.current = true; savedFields++
      }
      try {
        if (name !== section.name) { requireSuccess(await updateSectionNameAction(section.id, name, creatorName)); apply({ name } as Partial<S>) }
        if (draft.show_title !== (section.show_title !== false)) { requireSuccess(await updateSectionTitleVisibilityAction(section.id, draft.show_title, creatorName)); apply({ show_title: draft.show_title } as Partial<S>) }
        if (draft.is_visible !== (section.is_visible !== false)) { requireSuccess(await updateSectionVisibilityAction(section.id, draft.is_visible, creatorName)); apply({ is_visible: draft.is_visible } as Partial<S>) }
      } catch (cause) {
        if (savedFields) setStatus('일부 설정은 저장되었습니다. 남은 변경 사항을 다시 저장해 주세요.')
        throw cause
      }
      setDrafts(current => { const next = { ...current }; delete next[section.id]; return next })
      setStatus('섹션 설정을 저장했습니다.')
    })
  }
  async function reorderSection(id: string, delta: -1 | 1) {
    const reordered = moveInList(sections, id, delta)
    if (reordered === sections) return
    await run(async () => {
      await beforeStructureChange?.()
      requireSuccess(await updateSectionOrderAction(reordered.map(item => item.id), creatorName))
      onSectionsChange(reordered.map((item, index) => ({ ...item, sort_order: index })))
      changed.current = true; setStatus('섹션 순서를 저장했습니다.')
    })
  }
  async function createSection(name: string, type: string) {
    await beforeStructureChange?.()
    const result = await createSectionAction(creatorId, name, type, '', creatorName)
    requireSuccess(result)
    if (!('section' in result) || !result.section) throw new Error('새 섹션을 확인하지 못했습니다. 화면을 새로고침해 주세요.')
    const created = result.section as unknown as S
    onSectionsChange([...sections, created]); changed.current = true
    return created
  }
  async function addSection() {
    if (!newName.trim()) { setError('새 섹션 이름을 입력해 주세요.'); return }
    if (!projectSections.length && canContainProjects({ section_type: newType }) && projects.some(project => !project.section_id)) {
      setSourceId(UNPLACED); setView('projects')
      setError('미배치 게시글이 있습니다. 전체 선택 후 새 섹션으로 이동하면 게시글의 배치와 공개 여부를 확인할 수 있습니다.')
      return
    }
    await run(async () => {
      const created = await createSection(newName.trim(), newType)
      setSectionId(created.id); setView('sections'); setNewName(''); setNewType('image_grid')
      if (canContainProjects(created)) setDestination(created.id)
      setStatus('새 섹션을 추가했습니다. 게시글 배치에서 원하는 게시글을 옮길 수 있습니다.')
    })
  }
  async function moveSelected() {
    if (!selectedIds.length) { setError('이동할 게시글을 선택해 주세요.'); return }
    if (needsPublicConsent && !allowPublicMove) { setError('공개 섹션으로의 이동 여부를 확인해 주세요.'); return }
    if (destination === 'new' && !newName.trim()) { setError('새 섹션 이름을 입력해 주세요.'); return }
    if (destination === 'new' && !projectSections.length && projects.some(project => !project.section_id && !selectedIds.includes(project.id))) {
      setError('첫 게시글 섹션에는 섹션이 없는 게시글이 함께 표시됩니다. 미배치 게시글을 모두 선택한 뒤 이동해 주세요.'); return
    }
    await run(async () => {
      let target = projectSections.find(item => item.id === destination && item.id !== source?.id)
      let created = false
      if (destination === 'new') {
        target = await createSection(newName.trim(), newType === 'video_slider' ? 'video_slider' : 'image_grid')
        // Retain the created destination if the subsequent move fails; retry never duplicates it.
        setDestination(target.id); setNewName(''); created = true
      }
      if (!target) throw new Error('이동할 섹션을 선택해 주세요.')
      try {
        const moved = moveProjectsToSection(projects, selectedIds, target.id, created ? [...sections, target] : sections)
        requireSuccess(await updateProjectOrderAction(placementUpdates(projects, moved), creatorName))
        onProjectsChange(moved); changed.current = true
        setSelected([]); setQuery(''); setSourceId(target.id); setSectionId(target.id); setDestination('new'); setAllowPublicMove(false)
        setStatus(`${selectedIds.length}개 게시글을 ‘${target.name}’ 섹션으로 옮겼습니다.`)
      } catch (cause) {
        if (created) setStatus(`‘${target.name}’ 섹션은 생성되었습니다. 게시글 이동을 다시 시도해 주세요.`)
        throw cause
      }
    })
  }
  async function moveOne(id: string, delta: -1 | 1) {
    if (viewingUnplaced) return
    const reordered = reorderProject(projects, id, delta)
    if (reordered === projects) return
    await run(async () => {
      requireSuccess(await updateProjectOrderAction(placementUpdates(projects, reordered), creatorName))
      onProjectsChange(reordered); changed.current = true; setStatus('게시글 순서를 저장했습니다.')
    })
  }
  async function removeEmptySection() {
    const removing = sections.find(item => item.id === deleteId)
    if (!removing || removing.id !== section?.id) return
    if (sections.length <= 1) { setError('최소 한 개의 섹션을 유지해야 합니다. 새 섹션을 추가한 뒤 삭제해 주세요.'); return }
    if (projects.some(project => project.section_id === removing.id)) { setError('게시글을 다른 섹션으로 옮긴 뒤 삭제해 주세요.'); return }
    await run(async () => {
      await beforeStructureChange?.()
      requireSuccess(await deleteSectionAction(removing.id, creatorName))
      const remaining = sections.filter(item => item.id !== removing.id)
      onSectionsChange(remaining); changed.current = true
      setDrafts(current => { const next = { ...current }; delete next[removing.id]; return next })
      setDeleteId(''); setSectionId(remaining[0]?.id || '')
      setStatus(`‘${removing.name}’ 섹션을 삭제했습니다. 게시글은 삭제하지 않았습니다.`)
    })
  }
  function switchView(next: View) { setView(next); setError(''); setStatus(''); setConfirmClose(false); setDeleteId('') }
  const newSectionFields = (moving: boolean) => <div className="at-manager-new-fields">
    <label>새 섹션 이름<input value={newName} maxLength={120} onChange={event => setNewName(event.target.value)} placeholder="예: 건축 작업, 개인 프로젝트" /></label>
    <label>섹션 형태<select value={moving && !['image_grid', 'video_slider'].includes(newType) ? 'image_grid' : newType} onChange={event => setNewType(event.target.value)}>
      {types.filter(([value]) => !moving || ['image_grid', 'video_slider'].includes(value)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
  </div>

  return <>
    <div className="at-management-toolbar" data-at-edit-action>
      <div><strong>콘텐츠 구성</strong><span>섹션과 게시글을 원하는 순서로</span></div>
      <div className="at-manager-actions">
        <button type="button" disabled={unavailable} onClick={() => open('sections')}><Settings2 size={16} />섹션 관리</button>
        <button type="button" disabled={unavailable} onClick={() => open('projects')}><Layers3 size={16} />게시글 배치</button>
        <button type="button" disabled={unavailable} onClick={() => open('create')}><Plus size={16} />섹션 추가</button>
      </div>
    </div>
    <dialog ref={dialog} className="at-structure-dialog" aria-labelledby="at-manager-title" data-lenis-prevent onCancel={event => { event.preventDefault(); close() }}>
      <header className="at-manager-header"><div><span>ATLAS / EDIT</span><h2 id="at-manager-title">포트폴리오 구성</h2></div><button type="button" aria-label="구성 편집 닫기" disabled={unavailable} onClick={() => close()}><X size={20} /></button></header>
      <nav className="at-manager-tabs" aria-label="편집 항목">
        {([['sections', '섹션 관리'], ['projects', '게시글 배치'], ['create', '섹션 추가']] as const).map(([value, label]) => <button type="button" key={value} disabled={unavailable} aria-pressed={view === value} onClick={() => switchView(value)}>{label}</button>)}
      </nav>
      <div className="at-manager-body" aria-busy={unavailable}><fieldset className="at-manager-fields" disabled={unavailable}>
        {view === 'sections' && <div className="at-manager-columns">
          <div className="at-manager-section-list"><p className="at-manager-hint">화살표로 순서를 바꾸면 바로 저장됩니다.</p>
            {unplaced.length > 0 && <button type="button" onClick={() => { setSourceId(UNPLACED); setSelected([]); setQuery(''); setAllowPublicMove(false); switchView('projects') }}>미배치 게시글 {unplaced.length}개 확인 →</button>}
            {sections.map((item, index) => <div className="at-manager-section-row" key={item.id} data-selected={section?.id === item.id}>
              <button type="button" className="at-manager-section-select" aria-pressed={section?.id === item.id} onClick={() => { setSectionId(item.id); setDeleteId('') }}>
                <span className="at-manager-number">{String(index + 1).padStart(2, '0')}</span><span><strong>{item.name}</strong><small>{typeLabel(item)}{canContainProjects(item) ? ` · ${projects.filter(project => project.section_id === item.id).length}개` : ''}{item.is_visible === false ? ' · 비공개' : ''}{drafts[item.id] && differs(drafts[item.id], draftOf(item)) ? ' · 수정 중' : ''}</small></span>
              </button>
              <div className="at-manager-arrows"><button type="button" disabled={index === 0} aria-label={`${item.name} 섹션 위로`} onClick={() => void reorderSection(item.id, -1)}><ArrowUp size={16} /></button><button type="button" disabled={index === sections.length - 1} aria-label={`${item.name} 섹션 아래로`} onClick={() => void reorderSection(item.id, 1)}><ArrowDown size={16} /></button></div>
            </div>)}
            <button type="button" className="at-manager-add" onClick={() => switchView('create')}><Plus size={16} />새 섹션 추가</button>
          </div>
          {section && draft ? <div className="at-manager-detail">
            <div className="at-manager-detail-title"><span>{typeLabel(section)}</span><h3>{section.name}</h3></div>
            <label>섹션 이름<input value={draft.name} maxLength={120} onChange={event => patchDraft({ name: event.target.value })} /></label>
            <label className="at-manager-check"><input type="checkbox" checked={draft.show_title} onChange={event => patchDraft({ show_title: event.target.checked })} /><span>섹션 제목 표시</span></label>
            <label className="at-manager-check"><input type="checkbox" checked={draft.is_visible} onChange={event => patchDraft({ is_visible: event.target.checked })} /><span>방문자에게 공개</span></label>
            {!draft.is_visible && <p className="at-manager-hint">이 섹션의 콘텐츠는 방문자 화면에서 숨겨집니다.</p>}
            <button className="at-manager-primary" type="button" disabled={!differs(draft, draftOf(section)) || !draft.name.trim()} onClick={() => void saveSettings()}><Check size={16} />설정 저장</button>
            {canContainProjects(section) && <button type="button" onClick={() => { setSourceId(section.id); setSelected([]); setQuery(''); setDestination('new'); setAllowPublicMove(false); switchView('projects') }}>이 섹션의 게시글 배치 →</button>}
            {section.section_type === 'text' && <button type="button" disabled={hasDirtySettings} onClick={() => { dialog.current?.close(); onEditText(section) }}>본문 편집 →</button>}
            {section.section_type === 'text' && hasDirtySettings && <p className="at-manager-hint">변경한 섹션 설정을 저장한 뒤 본문을 편집해 주세요.</p>}
            <div className="at-manager-delete">
              {sections.length <= 1 && <p className="at-manager-hint">최소 한 개의 섹션을 유지합니다. 새 섹션을 추가한 뒤 이 섹션을 삭제할 수 있습니다.</p>}
              {sectionPostCount > 0 ? <><p className="at-manager-hint">이 섹션에 게시글 {sectionPostCount}개가 있습니다. 다른 섹션으로 옮긴 뒤 삭제할 수 있습니다.</p><button type="button" onClick={() => { setSourceId(canContainProjects(section) ? section.id : UNPLACED); setSelected([]); setQuery(''); setAllowPublicMove(false); switchView('projects') }}>게시글 이동하기 →</button></> : deleteId === section.id ? <><p>‘{section.name}’ 섹션을 삭제할까요?{section.section_type === 'text' ? ' 섹션 본문도 삭제됩니다.' : ''}</p><div className="at-manager-actions"><button type="button" onClick={() => setDeleteId('')}>취소</button><button type="button" onClick={() => void removeEmptySection()}><Trash2 size={16} />삭제 확인</button></div></> : <button type="button" disabled={hasDirtySettings} onClick={() => setDeleteId(section.id)}><Trash2 size={16} />섹션 삭제</button>}
            </div>
          </div> : <p className="at-manager-empty">새 섹션을 추가해 포트폴리오를 시작하세요.</p>}
        </div>}
        {view === 'projects' && <div className="at-manager-placement">
          <div className="at-manager-projects">
            <div className="at-manager-filters"><label>현재 섹션<select value={viewingUnplaced ? UNPLACED : source?.id || ''} onChange={event => { setSourceId(event.target.value); setSelected([]); setQuery(''); setDestination('new'); setAllowPublicMove(false); setError(''); setStatus('') }}>
              {!projectSections.length && !unplaced.length && <option value="">게시글 섹션이 없습니다</option>}{unplaced.length > 0 && <option value={UNPLACED}>미배치 게시글 ({unplaced.length})</option>}{projectSections.map(item => <option key={item.id} value={item.id}>{item.name} ({projects.filter(project => project.section_id === item.id).length})</option>)}
            </select></label><label>게시글 검색<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="제목으로 찾기" /></label></div>
            {viewingUnplaced && <p className="at-manager-hint">표시할 섹션을 찾지 못한 게시글입니다. 내용은 보존되어 있으며 도착 섹션을 선택해 다시 배치할 수 있습니다.</p>}
            <div className="at-manager-selection"><label className="at-manager-check"><input type="checkbox" checked={allVisibleSelected} disabled={!visibleProjects.length} onChange={() => setSelected(current => allVisibleSelected ? current.filter(id => !visibleProjects.some(project => project.id === id)) : [...new Set([...current, ...visibleProjects.map(project => project.id)])])} /><span>{query ? '검색 결과 전체 선택' : '전체 선택'}</span></label><span>{selectedIds.length}개 선택</span>{selectedIds.length > 0 && <button type="button" onClick={() => setSelected([])}>선택 해제</button>}</div>
            <div className="at-manager-project-list">
              {visibleProjects.map(project => <div key={project.id} className="at-manager-project-row" data-selected={selectedIds.includes(project.id)}>
                <label><input type="checkbox" checked={selectedIds.includes(project.id)} onChange={event => setSelected(current => event.target.checked ? [...current, project.id] : current.filter(id => id !== project.id))} />
                  {/* Small editor thumbnails do not need an image optimization round trip. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {project.thumbnail_url ? <img src={project.thumbnail_url} alt="" loading="lazy" /> : <span className="at-manager-thumbnail" aria-hidden="true"><Layers3 size={18} /></span>}
                  <span>{projectTitle(project)}</span>
                </label>
                <div className="at-manager-arrows"><button type="button" disabled={viewingUnplaced || !!query.trim() || sourceProjects[0]?.id === project.id} aria-label={`${projectTitle(project)} 게시글 위로`} onClick={() => void moveOne(project.id, -1)}><ArrowUp size={16} /></button><button type="button" disabled={viewingUnplaced || !!query.trim() || sourceProjects.at(-1)?.id === project.id} aria-label={`${projectTitle(project)} 게시글 아래로`} onClick={() => void moveOne(project.id, 1)}><ArrowDown size={16} /></button></div>
              </div>)}
              {!visibleProjects.length && <p className="at-manager-empty">{query ? '검색 결과가 없습니다.' : '이 섹션에는 게시글이 없습니다. 다른 섹션에서 게시글을 선택해 옮겨보세요.'}</p>}
            </div>
            <p className="at-manager-hint">화살표로 게시글 순서를 바꿀 수 있습니다.{query && ' 순서 변경은 검색을 지우면 사용할 수 있습니다.'}</p>
          </div>
          <div className="at-manager-move"><h3>선택한 게시글 이동</h3><p className="at-manager-hint">현재 순서를 유지해 도착 섹션의 맨 뒤에 추가합니다.</p>
            <label>도착 섹션<select value={destination} onChange={event => { setDestination(event.target.value); setAllowPublicMove(false) }}><option value="new">＋ 새 섹션을 만들어 이동</option>{projectSections.filter(item => item.id !== source?.id).map(item => <option key={item.id} value={item.id}>{item.name}{item.is_visible === false ? ' (비공개)' : ''}</option>)}</select></label>
            {destination === 'new' && newSectionFields(true)}
            <p className="at-manager-hint">{destination === 'new' ? '새 섹션은 공개 상태로 생성됩니다.' : destinationIsPublic ? '도착 섹션: 공개' : '도착 섹션: 비공개'}</p>
            {needsPublicConsent && <label className="at-manager-check"><input type="checkbox" checked={allowPublicMove} onChange={event => setAllowPublicMove(event.target.checked)} /><span>숨겨진 게시글을 공개 섹션으로 이동합니다.</span></label>}
            <button type="button" className="at-manager-primary" disabled={!selectedIds.length || (destination === 'new' && !newName.trim()) || (needsPublicConsent && !allowPublicMove)} onClick={() => void moveSelected()}>{selectedIds.length ? `${selectedIds.length}개 게시글 이동` : '게시글을 선택해 주세요'}<ArrowDown size={16} /></button>
          </div>
        </div>}
        {view === 'create' && <div className="at-manager-create"><h3>새로운 섹션</h3><p className="at-manager-hint">작업 주제나 종류별로 섹션을 나눠보세요.</p>{newSectionFields(false)}<button type="button" className="at-manager-primary" disabled={!newName.trim()} onClick={() => void addSection()}><Plus size={16} />섹션 추가</button></div>}
      </fieldset></div>
      <footer className="at-manager-footer">
        <div aria-live="polite">{unavailable ? '저장 중…' : status || (hasDirtySettings ? '저장하지 않은 섹션 설정이 있습니다.' : '저장한 구성은 모든 방문자에게 적용됩니다.')} {error && <p role="alert">{error}</p>}</div>
        {confirmClose ? <div className="at-manager-actions"><button type="button" onClick={() => setConfirmClose(false)}>계속 편집</button><button type="button" onClick={() => close(true)}>설정 변경 버리고 닫기</button></div> : <button type="button" disabled={unavailable} onClick={() => close()}>완료</button>}
      </footer>
    </dialog>
  </>
}
