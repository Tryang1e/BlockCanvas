import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

const { selectionRect, rectanglesIntersect, mergeSchematicSelection, isSchematicGroupSelected, isSchematicItemSelected, removeSchematicSelection, toggleSchematicGroup, schematicAncestorFolders, schematicDragKind, schematicRange, schematicFiles, visibleSchematicItems, SCHEMATIC_DRAG_TYPE } = await import('../../src/lib/schematicSelection.ts')
const { normalizeSchematicItems, planSchematicMove } = await import('../../src/lib/schematicMove.ts')

describe('schematic selection', () => {
  const parent = { path: 'Build', isFolder: true }
  const child = { path: 'Build/child.schem', isFolder: false }
  const kept = { path: 'Build/nested/keep.bp', isFolder: false }
  const outside = { path: 'Building/other.schem', isFolder: false }
  const hierarchy = [{ type: 'folder' as const, path: 'Build', children: [{ type: 'file' as const, path: child.path }, { type: 'folder' as const, path: 'Build/nested', children: [{ type: 'file' as const, path: kept.path }] }] }]
  test('whole-folder selection is reflected on all descendant checkboxes', () => {
    assert.equal(isSchematicItemSelected([parent], child), true)
    assert.equal(isSchematicItemSelected([parent], kept), true)
    assert.equal(isSchematicItemSelected([parent], outside), false)
    assert.equal(isSchematicGroupSelected([parent], [child, kept]), true)
  })
  test('deselecting an inherited child excludes it from the actual move/delete payload', () => {
    const selection = removeSchematicSelection([parent, child, outside], [child], hierarchy)
    assert.deepEqual(selection, [kept, outside])
    assert.deepEqual(normalizeSchematicItems(selection), [kept, outside])
    assert.equal(isSchematicItemSelected(selection, child), false)
  })
  test('deselecting every file removes a parent selection instead of retaining a recursive operation', () => {
    assert.deepEqual(toggleSchematicGroup([parent, outside], [child, kept], hierarchy), [outside])
    assert.deepEqual(removeSchematicSelection([parent, outside], [{ path: 'Build/nested', isFolder: true }], hierarchy), [child, outside])
  })
  test('revealing a destination includes every ancestor and handles the root', () => {
    assert.deepEqual(schematicAncestorFolders('A/B/C'), ['A', 'A/B', 'A/B/C'])
    assert.deepEqual(schematicAncestorFolders(''), [])
  })
  test('normalizes a marquee drawn in either direction', () => {
    assert.deepEqual(selectionRect(100, 90, 20, 30), { left: 20, top: 30, width: 80, height: 60 })
    assert.deepEqual(selectionRect(20, 30, 100, 90), selectionRect(100, 90, 20, 30))
  })
  test('selects partially intersecting rows but excludes hidden or adjacent rows', () => {
    const box = { left: 15, top: 20, width: 45, height: 50 }
    assert.equal(rectanglesIntersect(box, { left: 10, top: 55, width: 120, height: 40 }), true)
    assert.equal(rectanglesIntersect(box, { left: 10, top: 70, width: 120, height: 40 }), false)
    assert.equal(rectanglesIntersect(box, { left: 70, top: 25, width: 120, height: 40 }), false)
    assert.equal(rectanglesIntersect(box, { left: 10, top: 55, width: 120, height: 0 }), false)
  })
  test('additive selection retains existing files and folders without duplicate rows', () => {
    const a = { path: 'a.schem', isFolder: false }
    const b = { path: 'folder', isFolder: true }
    assert.deepEqual(mergeSchematicSelection([a], [a, b, b]), [a, b])
    assert.deepEqual(mergeSchematicSelection([], [b]), [b])
    assert.deepEqual(mergeSchematicSelection([], []), [])
  })
  test('folder and search group toggles preserve other selections and remove only their group', () => {
    const a = { path: 'A/a.schem', isFolder: false }
    const b = { path: 'B/b.bp', isFolder: false }
    const c = { path: 'B/nested/c.schem', isFolder: false }
    const folder = { path: 'A', isFolder: true }
    assert.deepEqual(toggleSchematicGroup([folder, a], [b, c]), [folder, a, b, c])
    assert.deepEqual(toggleSchematicGroup([folder, a, b], [b, c]), [folder, a, b, c], 'partial group adds missing files')
    assert.deepEqual(toggleSchematicGroup([folder, a, b, c], [b, c]), [folder, a], 'deselection retains other folders and files')
    assert.equal(isSchematicGroupSelected([folder, a, b, c], [b, c]), true)
    assert.equal(isSchematicGroupSelected([a], []), false)
    assert.deepEqual(toggleSchematicGroup([a], []), [a])
  })
  test('only the private drag type moves internal files; browser file drops upload', () => {
    assert.equal(schematicDragKind([SCHEMATIC_DRAG_TYPE]), 'internal')
    assert.equal(schematicDragKind(['Files']), 'files')
    assert.equal(schematicDragKind(['Files', SCHEMATIC_DRAG_TYPE]), 'files')
    assert.equal(schematicDragKind(['text/plain']), null)
    assert.equal(schematicDragKind(['text/uri-list']), null)
    assert.equal(schematicDragKind([]), null)
  })
  test('range selection follows visible order in either direction', () => {
    const a = { path: 'a.schem', isFolder: false }
    const folder = { path: 'folder', isFolder: true }
    const b = { path: 'folder/b.bp', isFolder: false }
    const c = { path: 'c.schem', isFolder: false }
    assert.deepEqual(schematicRange([a, folder, b, c], a, b), [a, folder, b])
    assert.deepEqual(schematicRange([a, folder, b, c], c, folder), [folder, b, c])
    assert.deepEqual(schematicRange([c, a], c, a), [c, a], 'search ordering is authoritative')
  })
  test('a hidden or missing range anchor falls back to the clicked item', () => {
    const a = { path: 'a.schem', isFolder: false }
    const hidden = { path: 'closed/hidden.bp', isFolder: false }
    assert.deepEqual(schematicRange([a], hidden, a), [a])
    assert.deepEqual(schematicRange([a], null, a), [a])
  })
  test('recursive folder selection contains actual files only, including closed descendants', () => {
    const nodes = [{ type: 'folder' as const, path: 'build', children: [{ type: 'file' as const, path: 'build/a.schem' }, { type: 'folder' as const, path: 'build/nested', children: [{ type: 'file' as const, path: 'build/nested/b.bp' }] }] }]
    assert.deepEqual(schematicFiles(nodes), [{ path: 'build/a.schem', isFolder: false }, { path: 'build/nested/b.bp', isFolder: false }])
    assert.deepEqual(visibleSchematicItems(nodes, new Set()), [{ path: 'build', isFolder: true }])
    assert.deepEqual(visibleSchematicItems(nodes, new Set(['build'])), [{ path: 'build', isFolder: true }, { path: 'build/a.schem', isFolder: false }, { path: 'build/nested', isFolder: true }])
  })
  test('move and delete share ancestor normalization without confusing sibling prefixes', () => {
    const parent = { path: 'Build', isFolder: true }
    const child = { path: 'Build/child.schem', isFolder: false }
    const nested = { path: 'Build/nested', isFolder: true }
    const sibling = { path: 'Building/file.bp', isFolder: false }
    const items = [child, nested, sibling, parent, parent, { path: 'Build/nested/file.bp', isFolder: false }]
    const normalized = [sibling, parent]
    assert.deepEqual(normalizeSchematicItems(items), normalized)
    assert.deepEqual(planSchematicMove(items, 'Target').items, normalized)
    assert.deepEqual(normalizeSchematicItems([child, sibling]), [child, sibling], 'files remain separate when their folder is not selected')
    assert.deepEqual(normalizeSchematicItems([]), [])
  })
})
