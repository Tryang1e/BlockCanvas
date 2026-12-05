import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

const { buildAtlasCollection } = await import('../../src/app/sites/[site]/_templates/atlas/atlasData.ts')

const sections = [
  { id: 'first', name: 'First chapter', section_type: 'image_grid' },
  { id: 'second', name: 'Second chapter', section_type: 'video_slider' },
]
const project = (id: string, section_id = 'first', sort_order = 0, extra: Record<string, unknown> = {}) => ({
  id, section_id, sort_order, title: `Work ${id}`, is_published: true,
  thumbnail_url: `/uploads/${id}.webp`, created_at: '2025-04-01T00:00:00Z', ...extra,
})

describe('showcase full public story collection', () => {
  test('returns every public work in stable section and project order when the limit is Infinity', () => {
    const projects = [
      project('last', 'second', 2),
      project('c', 'first', 2),
      project('a', 'first', 0),
      project('b', 'first', 0),
      project('d', 'first', 3),
      project('e', 'first', 4),
      project('f', 'second', -1),
    ]
    const original = structuredClone({ projects, sections })
    const result = buildAtlasCollection(projects, sections, Infinity)

    assert.equal(result.publishedCount, 7)
    assert.deepEqual(result.featured.map(work => work.id), ['a', 'b', 'c', 'd', 'e', 'f', 'last'])
    assert.deepEqual(result.featured.at(-1), {
      id: 'last', title: 'Work last', image: '/uploads/last.webp', sectionName: 'Second chapter', year: '2025',
    })
    assert.deepEqual({ projects, sections }, original)
  })

  test('keeps drafts, hidden sections, orphaned projects and non-project sections out of an unlimited story', () => {
    const result = buildAtlasCollection([
      project('public'),
      project('draft', 'first', 0, { is_published: false }),
      project('hidden', 'hidden'),
      project('text', 'about'),
      project('wip', 'progress'),
      project('orphan', 'missing'),
      project('unassigned', 'first', 0, { section_id: null }),
      project('video', 'second'),
    ], [
      { id: 'hidden', section_type: 'image_grid', is_visible: false },
      { id: 'about', section_type: 'text' },
      ...sections,
      { id: 'progress', section_type: 'wip_timeline' },
    ], Infinity)

    assert.equal(result.publishedCount, 2)
    assert.deepEqual(result.featured.map(work => work.id), ['public', 'video'])
  })

  test('preserves the four-feature Atlas default while still counting all public works', () => {
    const projects = Array.from({ length: 6 }, (_, i) => project(String(i), 'first', i))
    const result = buildAtlasCollection(projects, sections)

    assert.equal(result.publishedCount, 6)
    assert.deepEqual(result.featured.map(work => work.id), ['0', '1', '2', '3'])
    assert.deepEqual(buildAtlasCollection(projects, sections, undefined), result)
  })

  test('allows a shorter feature preview or count-only collection without changing the public count', () => {
    const projects = Array.from({ length: 6 }, (_, i) => project(String(i), 'first', i))
    const preview = buildAtlasCollection(projects, sections, 2)
    assert.equal(preview.publishedCount, 6)
    assert.deepEqual(preview.featured.map(work => work.id), ['0', '1'])
    assert.deepEqual(buildAtlasCollection(projects, sections, 0), { publishedCount: 6, featured: [] })
  })
})
