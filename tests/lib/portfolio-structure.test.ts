import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

const { canContainProjects, getUnplacedProjects, projectsRequiringPublicConsent, moveInList, moveProjectsToSection, reorderProject, placementUpdates } = await import('../../src/lib/portfolioStructure.ts')

const project = (id: string, sectionId: string | null, sortOrder: number) => ({
  id, title: `Project ${id}`, thumbnail_url: `/uploads/${id}.webp`, section_id: sectionId,
  sort_order: sortOrder, is_published: false, extra: { marker: id },
})
const section = (id: string, section_type = 'image_grid', is_visible = true) => ({
  id, name: id, sort_order: 0, section_type, is_visible,
})

describe('Portfolio structure operations', () => {
  test('only project-bearing section types accept projects, including legacy defaults', () => {
    for (const section_type of [undefined, '', 'image_grid', 'video_slider']) assert.equal(canContainProjects({ section_type }), true)
    for (const section_type of ['text', 'wip_timeline', 'unknown']) assert.equal(canContainProjects({ section_type }), false)
  })

  test('unplaced projects include null, missing and non-project destinations without losing metadata or order', () => {
    const sections = [section('grid'), section('private', 'image_grid', false), section('video', 'video_slider'),
      section('legacy', ''), section('text', 'text'), section('wip', 'wip_timeline'), section('unknown', 'future_type')]
    const input = [project('a', null, 9), project('b', 'grid', 0), project('c', 'missing', 2),
      project('d', 'text', 8), project('e', 'private', 3), project('f', 'wip', 4),
      project('g', 'unknown', 5), project('h', 'video', 7), project('i', 'legacy', 6)]
    const original = structuredClone(input)
    const unplaced = getUnplacedProjects(input, sections)
    assert.deepEqual(unplaced.map(item => item.id), ['a', 'c', 'd', 'f', 'g'])
    assert.deepEqual(input, original)
    for (const item of unplaced) assert.equal(item, input.find(before => before.id === item.id))
    assert.deepEqual(getUnplacedProjects(input, []).map(item => item.id), input.map(item => item.id))
    assert.deepEqual(getUnplacedProjects([], sections), [])
  })

  test('public destination consent covers private and unplaced sources even for unpublished posts', () => {
    const sections = [section('public'), section('private', 'image_grid', false), section('text', 'text'),
      section('wip', 'wip_timeline'), section('unknown', 'future_type'), section('legacy', '')]
    const input = [project('public', 'public', 0), project('private', 'private', 0),
      project('null', null, 0), project('missing', 'missing', 0), project('text', 'text', 0),
      project('wip', 'wip', 0), project('unknown', 'unknown', 0), project('legacy', 'legacy', 0)]
    const destination = section('destination')
    for (const id of ['private', 'null', 'missing', 'text', 'wip', 'unknown']) {
      assert.equal(projectsRequiringPublicConsent(input, [id], sections, destination), true, id)
      assert.equal(projectsRequiringPublicConsent(input, [id], sections, section('closed', 'image_grid', false)), false, id)
    }
    assert.equal(projectsRequiringPublicConsent(input, ['public', 'legacy'], sections, destination), false)
    assert.equal(projectsRequiringPublicConsent(input, ['public', 'private', 'private'], sections, destination), true)
    assert.equal(projectsRequiringPublicConsent(input, [], sections, destination), false)
    assert.equal(projectsRequiringPublicConsent(input, ['nonexistent'], sections, destination), false)
    assert.equal(projectsRequiringPublicConsent(input, ['private'], sections, undefined), false)
    const implicitPublic = { id: 'default-public', name: 'Default public', sort_order: 0 }
    assert.equal(projectsRequiringPublicConsent(input, ['private'], sections, implicitPublic), true)
  })

  test('list moves do not mutate input and invalid or boundary moves retain identity', () => {
    const items = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]
    const moved = moveInList(items, 'b', -1)
    assert.deepEqual(moved.map(item => item.id), ['b', 'a', 'c'])
    assert.deepEqual(items.map(item => item.id), ['a', 'b', 'c'])
    assert.equal(moved[0], items[1])
    assert.equal(moveInList(items, 'missing', 1), items)
    assert.equal(moveInList(items, 'a', -1), items)
    assert.equal(moveInList(items, 'c', 1), items)
    assert.deepEqual(moveInList(items, 'b', 1).map(item => item.id), ['a', 'c', 'b'])
  })

  test('selected projects append in displayed relative order and preserve all metadata', () => {
    const input = [project('a', 'source', 7), project('b', 'source', 2), project('c', 'source', 11), project('d', 'target', 9), project('e', 'other', 41)]
    const original = structuredClone(input)
    const result = moveProjectsToSection(input, ['c', 'a', 'a'], 'target')
    assert.deepEqual(result.map(item => [item.id, item.section_id, item.sort_order]), [
      ['b', 'source', 0], ['d', 'target', 0], ['a', 'target', 1], ['c', 'target', 2], ['e', 'other', 41],
    ])
    assert.deepEqual(input, original)
    assert.equal(result[4], input[4])
    for (const item of result) {
      const previous = input.find(value => value.id === item.id)!
      assert.equal(item.title, previous.title)
      assert.equal(item.thumbnail_url, previous.thumbnail_url)
      assert.equal(item.is_published, previous.is_published)
      assert.equal(item.extra, previous.extra)
    }
  })

  test('moves from multiple sources and a null section to an empty destination', () => {
    const input = [project('a', 'source', 0), project('b', 'source', 1), project('c', 'second', 8), project('d', 'second', 9), project('e', null, 6)]
    const result = moveProjectsToSection(input, ['e', 'c', 'a'], 'new')
    assert.deepEqual(result.map(item => [item.id, item.section_id, item.sort_order]), [
      ['b', 'source', 0], ['d', 'second', 0], ['a', 'new', 0], ['c', 'new', 1], ['e', 'new', 2],
    ])
  })

  test('partial recovery preserves unselected invalid, null and non-project assignments without saving them', () => {
    const sections = [section('target'), section('text', 'text'), section('wip', 'wip_timeline')]
    for (const sourceId of ['missing', null, 'text', 'wip']) {
      const input = [project('a', sourceId, 5), project('b', sourceId, 9), project('c', 'target', 8)]
      const original = structuredClone(input)
      const result = moveProjectsToSection(input, ['a'], 'target', sections)
      const remaining = result.find(item => item.id === 'b')!
      assert.equal(remaining, input[1])
      assert.equal(remaining.sort_order, 9)
      assert.equal(remaining.section_id, sourceId)
      assert.deepEqual(placementUpdates(input, result), [
        { id: 'c', section_id: 'target', sort_order: 0 },
        { id: 'a', section_id: 'target', sort_order: 1 },
      ])
      assert.deepEqual(getUnplacedProjects(result, sections), [input[1]])
      assert.deepEqual(input, original)
    }
  })

  test('validated moves accept a newly created destination only when it is included in the current sections', () => {
    const input = [project('a', null, 5), project('b', null, 9)]
    const existing = [section('text', 'text')]
    const target = section('created', 'video_slider')
    assert.throws(() => moveProjectsToSection(input, ['a'], target.id, existing))
    assert.throws(() => moveProjectsToSection(input, ['a'], 'text', existing))
    assert.throws(() => moveProjectsToSection(input, ['a'], target.id, []))
    const result = moveProjectsToSection(input, ['a'], target.id, [...existing, target])
    assert.equal(result.find(item => item.id === 'b'), input[1])
    assert.deepEqual(placementUpdates(input, result), [{ id: 'a', section_id: target.id, sort_order: 0 }])
    assert.equal(result.find(item => item.id === 'a')!.extra, input[0].extra)
    assert.deepEqual(input.map(item => [item.section_id, item.sort_order]), [[null, 5], [null, 9]])
  })

  test('validated moves still renumber valid source sections and support legacy project types', () => {
    const input = [project('a', 'source', 5), project('b', 'source', 9), project('c', 'target', 7)]
    const result = moveProjectsToSection(input, ['a'], 'target', [section('source', ''), section('target')])
    assert.deepEqual(result.map(item => [item.id, item.section_id, item.sort_order]), [
      ['b', 'source', 0], ['c', 'target', 0], ['a', 'target', 1],
    ])
  })

  test('selections already in the destination appear once at its end', () => {
    const input = [project('a', 'target', 0), project('b', 'target', 1), project('c', 'target', 2)]
    const result = moveProjectsToSection(input, ['a', 'a'], 'target')
    assert.deepEqual(result.map(item => [item.id, item.sort_order]), [['b', 0], ['c', 1], ['a', 2]])
    const all = moveProjectsToSection(input, ['c', 'a', 'b'], 'target')
    assert.deepEqual(all, input)
  })

  test('invalid moves fail before mutating any projects', () => {
    const input = [project('a', 'source', 5)]
    const original = structuredClone(input)
    assert.throws(() => moveProjectsToSection(input, [], 'target'))
    assert.throws(() => moveProjectsToSection(input, ['a', 'missing'], 'target'))
    assert.throws(() => moveProjectsToSection(input, ['a'], '   '))
    assert.deepEqual(input, original)
  })

  test('reordering affects only its section, even when the global array is interleaved', () => {
    const input = [project('a', 'source', 10), project('x', 'other', 81), project('b', 'source', 20), project('y', 'other', 82), project('c', 'source', 30)]
    const original = structuredClone(input)
    const result = reorderProject(input, 'b', 1)
    assert.deepEqual(result.map(item => [item.id, item.sort_order]), [['a', 0], ['x', 81], ['c', 1], ['y', 82], ['b', 2]])
    assert.equal(result[1], input[1])
    assert.equal(result[3], input[3])
    assert.equal(result[4].extra, input[2].extra)
    assert.deepEqual(input, original)
    assert.deepEqual(reorderProject(input, 'b', -1).map(item => item.id), ['b', 'x', 'a', 'y', 'c'])
  })

  test('reordering supports null sections and retains identity at section boundaries', () => {
    const input = [project('a', null, 0), project('x', 'other', 2), project('b', null, 1)]
    assert.equal(reorderProject(input, 'a', -1), input)
    assert.equal(reorderProject(input, 'b', 1), input)
    assert.throws(() => reorderProject(input, 'missing', 1))
    assert.deepEqual(reorderProject(input, 'b', -1).map(item => [item.id, item.sort_order]), [['b', 0], ['x', 2], ['a', 1]])
  })

  test('save payload contains only changed placement fields and ignores content changes', () => {
    const before = [project('a', 'source', 0), project('b', 'source', 1), project('c', 'target', 0), project('d', 'other', 8)]
    const after = moveProjectsToSection(before, ['a'], 'target')
    assert.deepEqual(placementUpdates(before, after), [
      { id: 'b', section_id: 'source', sort_order: 0 },
      { id: 'a', section_id: 'target', sort_order: 1 },
    ])
    assert.deepEqual(placementUpdates(before, before.map(item => ({ ...item, title: 'Edited title' }))), [])
    assert.deepEqual(placementUpdates(before, [...before].reverse()), [])
  })

  test('repeated placements and reorders preserve every project and all non-placement metadata', () => {
    const initial = Array.from({ length: 18 }, (_, i) => project(`p${i}`, ['a', 'b', 'c', null][i % 4], i * 3))
    const snapshot = structuredClone(initial)
    let current = initial
    for (let step = 0; step < 60; step++) {
      const selected = [initial[step % initial.length].id, initial[(step * 7 + 3) % initial.length].id]
      const target = ['a', 'b', 'c', 'new'][step % 4]
      const before = current
      current = moveProjectsToSection(current, selected, target)
      current = reorderProject(current, selected[0], step % 2 ? -1 : 1)
      assert.equal(current.length, initial.length)
      assert.deepEqual([...new Set(current.map(item => item.id))].sort(), initial.map(item => item.id).sort())
      for (const item of current) {
        const original = initial.find(value => value.id === item.id)!
        const { section_id: _sectionId, sort_order: _sortOrder, ...metadata } = item
        const { section_id: _originalSectionId, sort_order: _originalSortOrder, ...originalMetadata } = original
        assert.deepEqual(metadata, originalMetadata)
        assert.equal(item.extra, original.extra)
      }
      const replayed = before.map(item => {
        const update = placementUpdates(before, current).find(change => change.id === item.id)
        return update ? { ...item, ...update } : item
      })
      const placement = (items: typeof current) => items.map(({ id, section_id, sort_order }) => ({ id, section_id, sort_order })).sort((a, b) => a.id.localeCompare(b.id))
      assert.deepEqual(placement(replayed), placement(current))
    }
    assert.deepEqual(initial, snapshot)
  })

  test('moving posts out before removing their section leaves all posts placed and preserves empty-section deletion', () => {
    const sections = [section('source', 'image_grid', false), section('destination'), section('empty')]
    const input = [project('a', 'source', 4), project('b', 'source', 9), project('c', 'destination', 2)]
    const selectedIds = input.filter(item => item.section_id === 'source').map(item => item.id)
    assert.equal(projectsRequiringPublicConsent(input, selectedIds, sections, sections[1]), true)
    const moved = moveProjectsToSection(input, selectedIds, 'destination')
    const remainingSections = sections.filter(item => item.id !== 'source' && item.id !== 'empty')
    assert.deepEqual(getUnplacedProjects(moved, remainingSections), [])
    assert.deepEqual(moved.map(item => [item.id, item.section_id, item.sort_order]), [
      ['c', 'destination', 0], ['a', 'destination', 1], ['b', 'destination', 2],
    ])
    assert.deepEqual(getUnplacedProjects(input, sections.filter(item => item.id !== 'empty')), [])
    assert.deepEqual(input.map(item => item.id).sort(), moved.map(item => item.id).sort())
  })

  test('unmoved posts remain recoverable after their last project section disappears or SetNull runs', () => {
    const input = [project('a', 'deleted', 3), project('b', 'deleted', 7)]
    const remainingSections = [section('about', 'text')]
    assert.deepEqual(getUnplacedProjects(input, remainingSections), input)
    const afterSetNull = input.map(item => ({ ...item, section_id: null }))
    assert.deepEqual(getUnplacedProjects(afterSetNull, remainingSections), afterSetNull)
    const target = section('recovery', 'image_grid', false)
    const recovered = moveProjectsToSection(afterSetNull, afterSetNull.map(item => item.id), target.id)
    assert.deepEqual(getUnplacedProjects(recovered, [...remainingSections, target]), [])
    for (const item of recovered) assert.equal(item.extra, input.find(before => before.id === item.id)!.extra)
    assert.deepEqual(recovered.map(item => item.id), input.map(item => item.id))
  })
})
