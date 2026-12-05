export interface AtlasFeaturedProject {
  id: string
  title: string
  image: string | null
  sectionName: string
  year: string
}

export interface AtlasCollection {
  publishedCount: number
  featured: AtlasFeaturedProject[]
}

type DataRecord = Record<string, unknown>

function isRecord(value: unknown): value is DataRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Only persisted web images and local uploads can become a showcase image. */
function imageSource(value: unknown): string | null {
  const source = text(value)
  if (!source || /[\u0000-\u001f\u007f\\]/.test(source)) return null
  if (source.startsWith('/') && !source.startsWith('//')) return source
  if (!/^https?:\/\//i.test(source)) return null
  try {
    const url = new URL(source)
    return url.hostname && !url.username && !url.password ? source : null
  } catch {
    return null
  }
}

function imageFromNodes(nodes: unknown[]): string | null {
  for (const value of nodes) {
    if (!isRecord(value)) continue
    if (value.type === 'image' || value.widget_type === 'image' || value.type === 'image_grid') {
      // Existing canvas widgets store either content.urls, a URL list, or one URL.
      const content = isRecord(value.content) ? value.content.urls : value.content
      const sources = Array.isArray(content) ? content : [content]
      for (const source of sources) {
        const image = imageSource(source)
        if (image) return image
      }
      // Tiptap image nodes store the source in attrs, including nested documents.
      const image = isRecord(value.attrs) ? imageSource(value.attrs.src) : null
      if (image) return image
    }
    if (Array.isArray(value.content)) {
      const image = imageFromNodes(value.content)
      if (image) return image
    }
  }
  return null
}

function decodeImageAttribute(value: string): string {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, (entity) => {
    const named: Record<string, string> = {
      '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>',
    }
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]
    const isHex = entity[2].toLowerCase() === 'x'
    const code = Number.parseInt(entity.slice(isHex ? 3 : 2, -1), isHex ? 16 : 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })
}

function imageFromContent(value: unknown): string | null {
  if (Array.isArray(value)) return imageFromNodes(value)
  if (isRecord(value)) return imageFromNodes([value])
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed)
      ? imageFromNodes(parsed)
      : isRecord(parsed) ? imageFromNodes([parsed]) : null
  } catch {
    // Older projects contain HTML. Match src itself, never data-src or srcset.
    for (const match of value.matchAll(/<img\b[^>]*>/gi)) {
      const source = match[0].match(/\s+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
      if (!source) continue
      const image = imageSource(decodeImageAttribute(source[1] ?? source[2] ?? source[3]))
      if (image) return image
    }
    return null
  }
}

function projectYear(value: unknown): string {
  if (!(value instanceof Date) && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value))) return '—'
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? String(date.getUTCFullYear()) : '—'
}

function projectOrder(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Curate from the same public, renderable sections used by DraggablePortfolio.
 * The section array is already in display order; never mutate editor data here.
 * Atlas keeps four features by default; Infinity returns every public work for a full story.
 */
export function buildAtlasCollection(
  projects: readonly unknown[] | null | undefined,
  sections: readonly unknown[] | null | undefined,
  maxFeatured: number = 4,
): AtlasCollection {
  const featureLimit = maxFeatured === Infinity
    ? Infinity
    : Number.isFinite(maxFeatured) ? Math.max(0, Math.floor(maxFeatured)) : 4
  const sectionList = (sections ?? []).filter(isRecord)
  // Mirror DraggablePortfolio's orphan-project assignment, including hidden sections.
  const defaultSection = sectionList.find((section) =>
    !section.section_type || section.section_type === 'image_grid' || section.section_type === 'video_slider',
  ) ?? sectionList[0]
  const defaultSectionId = text(defaultSection?.id)
  const publicProjects = (projects ?? []).filter(isRecord).filter((project) =>
    project.is_published !== false && text(project.id),
  )
  const collection: AtlasCollection = { publishedCount: 0, featured: [] }

  for (const section of sectionList) {
    const sectionId = text(section.id)
    const sectionType = section.section_type || 'image_grid'
    if (!sectionId || section.is_visible === false || !['image_grid', 'video_slider'].includes(String(sectionType))) continue
    const sectionProjects = publicProjects
      .filter((project) => (text(project.section_id) || defaultSectionId) === sectionId)
      .sort((a, b) => projectOrder(a.sort_order) - projectOrder(b.sort_order))
    collection.publishedCount += sectionProjects.length
    for (const project of sectionProjects) {
      if (collection.featured.length >= featureLimit) break
      collection.featured.push({
        id: text(project.id),
        // Keep SIZE handling identical to ProjectCard without importing a client component.
        title: text(project.title).replace(/\[\s*SIZE\s*:\s*[1-3]\s*(?:[xX]\s*[1-3])?\s*\]/gi, '').trim() || '제목 없는 프로젝트',
        image: imageSource(project.thumbnail_url) || imageFromContent(project.content),
        sectionName: text(section.name) || '작품',
        year: projectYear(project.created_at),
      })
    }
  }
  return collection
}
