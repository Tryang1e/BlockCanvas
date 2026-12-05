import assert from 'node:assert/strict'
import test from 'node:test'
import { parseEditorWidget, parseSnsSettings } from '../../src/types/portfolio.ts'

test('public SNS settings retain extensions and validate values used by the UI', () => {
  const parsed = parseSnsSettings(JSON.stringify({
    discord: false, custom_cursor: 'false', recommended_creators: ['alice', null, 12, 'bob'],
    peers_badge_x: 42, peers_badge_y: '12', customExtension: { color: 'blue' },
  }), { youtube: true })
  assert.equal(parsed.discord, false)
  assert.equal(parsed.youtube, true)
  assert.equal(parsed.custom_cursor, undefined)
  assert.deepEqual(parsed.recommended_creators, ['alice', 'bob'])
  assert.equal(parsed.peers_badge_x, 42)
  assert.equal(parsed.peers_badge_y, undefined)
  assert.deepEqual(parsed.customExtension, { color: 'blue' })
})

test('malformed, array, and scalar settings preserve safe defaults without mutating them', () => {
  const defaults = { discord: true }
  for (const input of ['{broken', '[]', 'true', null, []]) {
    const parsed = parseSnsSettings(input, defaults)
    assert.deepEqual(parsed, defaults)
    assert.notEqual(parsed, defaults)
  }
  assert.equal(parseSnsSettings({ peers_badge_x: Infinity }).peers_badge_x, undefined)
})

test('editor restores legacy images and current grid/slider documents', () => {
  assert.deepEqual(parseEditorWidget({ id: 'legacy', type: 'image', content: '/photo.png' }), {
    id: 'legacy', type: 'image_grid', content: ['/photo.png'], display: undefined,
  })
  assert.deepEqual(parseEditorWidget({ id: 'slider', type: 'image_grid', content: '{"urls":["/a.png",null,"/b.png"],"display":"slider"}' }), {
    id: 'slider', type: 'image_grid', content: ['/a.png', '/b.png'], display: 'slider',
  })
  assert.deepEqual(parseEditorWidget({ id: 'array', type: 'image_grid', content: '["/a.png"]' })?.content, ['/a.png'])
})

test('editor restores rich text, embeds, videos, and malformed legacy text', () => {
  for (const type of ['text', 'embed']) {
    assert.equal(parseEditorWidget({ id: type, type, content: '{"html":"<p>Hello</p>"}' })?.content, '<p>Hello</p>')
    assert.equal(parseEditorWidget({ id: type, type, content: '{not-json' })?.content, '{not-json')
  }
  assert.equal(parseEditorWidget({ id: 'video', type: 'video', content: '{"url":"https://example.com/video"}' })?.content, 'https://example.com/video')
  assert.equal(parseEditorWidget({ id: 'unsupported', type: 'unknown', content: 'anything' }), null)
})
