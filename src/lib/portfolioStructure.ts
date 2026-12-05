export interface StructureSection {
  id: string
  name: string
  sort_order: number
  section_type?: string
  content?: string | null
  is_visible?: boolean
  show_title?: boolean
  content_width?: number | null
}

export interface StructureProject {
  id: string
  title: string
  thumbnail_url: string | null
  section_id: string | null
  sort_order: number
  is_published?: boolean
}

export function canContainProjects(section: Pick<StructureSection, 'section_type'>): boolean {
  return !section.section_type || ['image_grid', 'video_slider'].includes(section.section_type)
}

/** Unplaced posts remain available to the owner without guessing a public destination. */
export function getUnplacedProjects<T extends StructureProject>(
  projects: readonly T[], sections: readonly StructureSection[],
): T[] {
  const projectSectionIds = new Set(sections.filter(canContainProjects).map(section => section.id))
  return projects.filter(project => !project.section_id || !projectSectionIds.has(project.section_id))
}

/** Moving from an unknown or non-renderable source requires the same consent as a private section. */
export function projectsRequiringPublicConsent(
  projects: readonly StructureProject[], selectedIds: readonly string[],
  sections: readonly StructureSection[], target: StructureSection | undefined,
): boolean {
  if (!target || target.is_visible === false) return false
  const selected = new Set(selectedIds)
  const sources = new Map(sections.map(section => [section.id, section]))
  return projects.some(project => {
    if (!selected.has(project.id)) return false
    const source = project.section_id ? sources.get(project.section_id) : undefined
    return !source || !canContainProjects(source) || source.is_visible === false
  })
}

export function moveInList<T extends { id: string }>(items: T[], id: string, delta: -1 | 1): T[] {
  const index = items.findIndex(item => item.id === id)
  const next = index + delta
  if (index < 0 || next < 0 || next >= items.length) return items
  const result = [...items]
  ;[result[index], result[next]] = [result[next], result[index]]
  return result
}

function renumberSections<T extends StructureProject>(projects: T[], sectionIds: Set<string | null>): T[] {
  const positions = new Map<string | null, number>()
  return projects.map(project => {
    if (!sectionIds.has(project.section_id)) return project
    const sortOrder = positions.get(project.section_id) ?? 0
    positions.set(project.section_id, sortOrder + 1)
    return project.sort_order === sortOrder ? project : { ...project, sort_order: sortOrder }
  })
}

/** Array order is the current displayed order; legacy drag updates can leave sort_order stale. */
export function moveProjectsToSection<T extends StructureProject>(
  projects: T[], selectedIds: string[], targetSectionId: string, sections?: readonly StructureSection[],
): T[] {
  const selected = new Set(selectedIds)
  if (!selected.size) throw new Error('이동할 게시글을 선택해주세요.')
  if (!targetSectionId.trim()) throw new Error('이동할 섹션을 선택해주세요.')
  const projectSectionIds = sections && new Set(sections.filter(canContainProjects).map(section => section.id))
  if (projectSectionIds && !projectSectionIds.has(targetSectionId)) throw new Error('게시글을 표시할 수 있는 도착 섹션을 선택해주세요.')
  const existingIds = new Set(projects.map(project => project.id))
  if ([...selected].some(id => !existingIds.has(id))) throw new Error('선택한 게시글을 찾을 수 없습니다. 목록을 새로고침해주세요.')

  const moving = projects.filter(project => selected.has(project.id))
  const affectedSections = new Set<string | null>([targetSectionId, ...moving.map(project => project.section_id)])
  // Recovery should not rewrite the invalid destination of unselected posts.
  if (projectSectionIds) {
    for (const sectionId of affectedSections) {
      if (!sectionId || !projectSectionIds.has(sectionId)) affectedSections.delete(sectionId)
    }
  }
  const remaining = projects.filter(project => !selected.has(project.id))
  const moved = moving.map(project => project.section_id === targetSectionId ? project : { ...project, section_id: targetSectionId })
  let destinationEnd = -1
  remaining.forEach((project, index) => {
    if (project.section_id === targetSectionId) destinationEnd = index
  })
  const insertionIndex = destinationEnd < 0 ? remaining.length : destinationEnd + 1
  const result = [...remaining.slice(0, insertionIndex), ...moved, ...remaining.slice(insertionIndex)]
  return renumberSections(result, affectedSections)
}

export function reorderProject<T extends StructureProject>(projects: T[], projectId: string, delta: -1 | 1): T[] {
  const project = projects.find(item => item.id === projectId)
  if (!project) throw new Error('게시글을 찾을 수 없습니다. 목록을 새로고침해주세요.')
  const sectionProjects = projects.filter(item => item.section_id === project.section_id)
  const reordered = moveInList(sectionProjects, projectId, delta)
  if (reordered === sectionProjects) return projects
  let index = 0
  const result = projects.map(item => item.section_id === project.section_id ? reordered[index++] : item)
  return renumberSections(result, new Set([project.section_id]))
}

export function placementUpdates(before: StructureProject[], after: StructureProject[]): Pick<StructureProject, 'id' | 'section_id' | 'sort_order'>[] {
  const previous = new Map(before.map(project => [project.id, project]))
  return after.filter(project => {
    const original = previous.get(project.id)
    return !original || original.section_id !== project.section_id || original.sort_order !== project.sort_order
  }).map(({ id, section_id, sort_order }) => ({ id, section_id, sort_order }))
}
