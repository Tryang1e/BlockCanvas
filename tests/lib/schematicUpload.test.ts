import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schematicUploadTargetKey, schematicUploadNameError, schematicVersionName } from '../../src/lib/schematicUpload.ts'

test('upload identity follows basename and folder slash normalization used by the API', () => {
  assert.equal(schematicUploadTargetKey('first/build.schem', 'Build//nested/'), schematicUploadTargetKey('second\\build.schem', 'Build\\nested'))
  assert.equal(schematicUploadTargetKey('build.schem'), schematicUploadTargetKey('path/to/build.schem', ''))
  assert.equal(schematicUploadTargetKey('build.schem'), schematicUploadTargetKey('/path/to/build.schem/', ''))
  assert.notEqual(schematicUploadTargetKey('build.schem', 'A'), schematicUploadTargetKey('build.schem', 'B'))
  assert.notEqual(schematicUploadTargetKey('build.schem'), schematicUploadTargetKey('Build.schem'), 'server-preserved filename case is retained')
})

test('shared uploads are owner-specific and target the root regardless of an unused folder argument', () => {
  assert.equal(schematicUploadTargetKey('build.bp', 'unused', 'owner-a'), schematicUploadTargetKey('build.bp', '', 'owner-a'))
  assert.notEqual(schematicUploadTargetKey('build.bp', '', 'owner-a'), schematicUploadTargetKey('build.bp', '', 'owner-b'))
  assert.notEqual(schematicUploadTargetKey('build.bp', '', 'owner-a'), schematicUploadTargetKey('build.bp'))
})

test('conflict renaming rejects paths and extension changes before upload', () => {
  assert.equal(schematicUploadNameError('build.schem', '건축물 (복사본).schem'), null)
  assert.equal(schematicUploadNameError('build.schem', 'BUILD.SCHEM'), null)
  for (const name of ['', 'folder/new.schem', '..\\new.schem', 'new.bp', 'x'.repeat(101) + '.schem']) assert.ok(schematicUploadNameError('build.schem', name))
})

test('version filenames preserve extension and the 100-character limit with unique suffixes', () => {
  const id = '12345678-abcd-1234-5678-0123456789ab'
  assert.equal(schematicVersionName('건축물.schem', id), '건축물 (v-12345678abcd).schem')
  for (const extension of ['.schem', '.schematic', '.bp', '.SCHEM']) {
    const name = schematicVersionName('가'.repeat(100 - extension.length) + extension, id)
    assert.equal(name.length, 100); assert.ok(name.endsWith(extension)); assert.equal(schematicUploadNameError(`a${extension}`, name), null)
  }
  assert.notEqual(schematicVersionName('build.bp', id), schematicVersionName('build.bp', 'abcdef12-3456-1234-5678-0123456789ab'))
})
