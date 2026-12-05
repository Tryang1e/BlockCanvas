import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

const { buildAtlasCollection } = await import('../../src/app/sites/[site]/_templates/atlas/atlasData.ts')

const gallery = { id: 'gallery', name: 'Built worlds', section_type: 'image_grid' }
const project = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Project ${id}`,
  section_id: 'gallery',
  is_published: true,
  sort_order: 0,
  ...extra,
})

describe('Atlas public project collection', () => {
  test('excludes unpublished, hidden, orphaned and non-project section content even for owner data', () => {
    const collection = buildAtlasCollection([
      project('public'),
      project('draft', { is_published: false }),
      project('hidden', { section_id: 'hidden' }),
      project('text', { section_id: 'about' }),
      project('wip', { section_id: 'wip' }),
      project('unknown', { section_id: 'missing' }),
      project('video', { section_id: 'video' }),
    ], [
      gallery,
      { id: 'hidden', section_type: 'image_grid', is_visible: false },
      { id: 'about', section_type: 'text' },
      { id: 'wip', section_type: 'wip_timeline' },
      { id: 'video', section_type: 'video_slider' },
    ])
    assert.equal(collection.publishedCount, 2)
    assert.deepEqual(collection.featured.map(({ id }) => id), ['public', 'video'])
  })

  test('respects section display order and stable project sort_order, limits the feature to four', () => {
    const projects = [
      project('last', { section_id: 'second', sort_order: -10 }),
      project('c', { sort_order: 2 }),
      project('a', { sort_order: 0 }),
      project('b', { sort_order: 0 }),
      project('d', { sort_order: 3 }),
      project('e', { sort_order: 4 }),
    ]
    const original = structuredClone(projects)
    const collection = buildAtlasCollection(projects, [gallery, { id: 'second' }])
    assert.equal(collection.publishedCount, 6)
    assert.deepEqual(collection.featured.map(({ id }) => id), ['a', 'b', 'c', 'd'])
    assert.deepEqual(projects, original)
  })

  test('assigns null section ids like DraggablePortfolio, to the first project-bearing section', () => {
    const collection = buildAtlasCollection([project('unassigned', { section_id: null })], [
      { id: 'about', section_type: 'text' }, gallery,
    ])
    assert.equal(collection.featured[0]?.sectionName, 'Built worlds')
    assert.equal(collection.publishedCount, 1)
    assert.equal(buildAtlasCollection([project('unassigned', { section_id: null })], [
      { ...gallery, is_visible: false }, { id: 'visible', section_type: 'image_grid' },
    ]).publishedCount, 0)
  })

  test('supports legacy sections with missing type and rejects empty or malformed records', () => {
    assert.deepEqual(buildAtlasCollection(null, undefined), { publishedCount: 0, featured: [] })
    assert.deepEqual(buildAtlasCollection([null, {}, 'invalid', project('a')], []), { publishedCount: 0, featured: [] })
    const collection = buildAtlasCollection([null, {}, project('a', { section_id: null })], [null, { id: 'legacy' }])
    assert.equal(collection.publishedCount, 1)
    assert.equal(collection.featured[0].sectionName, '작품')
  })

  test('legacy project sections keep null-section posts ahead of later explicitly typed sections', () => {
    for (const section_type of [undefined, '', null]) {
      const collection = buildAtlasCollection([project('unassigned', { section_id: null })], [
        { id: 'about', section_type: 'text' },
        { id: 'legacy', name: 'Legacy works', section_type },
        gallery,
      ])
      assert.equal(collection.publishedCount, 1)
      assert.equal(collection.featured[0]?.sectionName, 'Legacy works')
    }
  })

  test('a hidden legacy default cannot leak its unassigned posts into the public showcase', () => {
    const collection = buildAtlasCollection([
      project('unassigned', { section_id: null, thumbnail_url: '/uploads/hidden.webp' }),
      project('public', { thumbnail_url: '/uploads/public.webp' }),
    ], [
      { id: 'hidden-legacy', name: 'Hidden works', is_visible: false },
      gallery,
    ])
    assert.equal(collection.publishedCount, 1)
    assert.deepEqual(collection.featured.map(({ id, image }) => ({ id, image })), [
      { id: 'public', image: '/uploads/public.webp' },
    ])
  })

  test('no project-bearing section means no public collection or inferred showcase image', () => {
    const projects = [project('unassigned', { section_id: null, thumbnail_url: '/uploads/orphan.webp' })]
    const empty = { publishedCount: 0, featured: [] }
    assert.deepEqual(buildAtlasCollection(projects, []), empty)
    assert.deepEqual(buildAtlasCollection(projects, [
      { id: 'about', section_type: 'text' },
      { id: 'progress', section_type: 'wip_timeline' },
    ]), empty)
  })

  test('strips all supported SIZE directives and uses honest empty title/date/image fallbacks', () => {
    const collection = buildAtlasCollection([
      project('named', { title: 'A castle [ size : 2 X 3 ] [SIZE:1]', created_at: new Date('2025-12-31T23:30:00Z') }),
      project('empty', { title: '[SIZE:2x2]', created_at: 'invalid', content: '{broken' }),
      project('null', { title: null, created_at: null }),
    ], [gallery])
    assert.equal(collection.featured[0].title, 'A castle')
    assert.equal(collection.featured[0].year, '2025')
    assert.equal(collection.featured[1].title, '제목 없는 프로젝트')
    assert.equal(collection.featured[1].year, '—')
    assert.equal(collection.featured[1].image, null)
    assert.equal(collection.featured[2].year, '—')
  })

  test('prefers a valid thumbnail and falls back from unsafe thumbnails to canvas widget images', () => {
    const content = JSON.stringify([{ type: 'image_grid', content: { urls: ['/uploads/a.webp', '/uploads/b.webp'] } }])
    const collection = buildAtlasCollection([
      project('thumb', { thumbnail_url: 'https://images.example.com/cover.jpg', content }),
      project('widget', { thumbnail_url: 'javascript:alert(1)', content }),
      project('legacy', { content: JSON.stringify([{ widget_type: 'image', content: '/uploads/legacy.png' }]) }),
      project('array', { content: JSON.stringify([{ type: 'image', content: ['/uploads/array.png'] }]) }),
    ], [gallery])
    assert.deepEqual(collection.featured.map(({ image }) => image), [
      'https://images.example.com/cover.jpg', '/uploads/a.webp', '/uploads/legacy.png', '/uploads/array.png',
    ])
  })

  test('reads Tiptap images in nested nodes and accepts already decoded content', () => {
    const document = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'A project' },
      { type: 'image', attrs: { src: '/uploads/nested.webp' } },
    ] }] }
    const collection = buildAtlasCollection([
      project('json', { content: JSON.stringify(document) }),
      project('object', { content: document }),
    ], [gallery])
    assert.deepEqual(collection.featured.map(({ image }) => image), ['/uploads/nested.webp', '/uploads/nested.webp'])
  })

  test('extracts HTML src, decodes attribute entities, and skips unsafe or unrelated attributes', () => {
    const collection = buildAtlasCollection([
      project('html', { content: '<img data-src="/not-the-image.jpg"><img src="javascript:alert(1)"><img src="https://example.com/image?a=1&amp;b=2">' }),
      project('single', { content: "<img src='/uploads/single.webp'>" }),
      project('unquoted', { content: '<img src=/uploads/unquoted.webp>' }),
      project('unsafe', { thumbnail_url: '//untrusted.example/a.png', content: '<img src="&#106;avascript:alert(1)">' }),
    ], [gallery])
    assert.deepEqual(collection.featured.map(({ image }) => image), [
      'https://example.com/image?a=1&b=2', '/uploads/single.webp', '/uploads/unquoted.webp', null,
    ])
  })
})
