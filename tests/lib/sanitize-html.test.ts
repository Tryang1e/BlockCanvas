import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeRichHtml } from '../../src/lib/sanitize-html.ts'

test('rich HTML preserves formatting and approved embeds while stripping executable attributes', () => {
  const html = sanitizeRichHtml('<p data-editor="text" onclick="alert(1)"><strong>Works</strong></p><iframe src="https://www.youtube.com/embed/demo" allowfullscreen></iframe><script>alert(1)</script>', ['data-editor'])
  assert.match(html, /<strong>Works<\/strong>/)
  assert.match(html, /data-editor="text"/)
  assert.match(html, /<iframe[^>]*src="https:\/\/www.youtube.com\/embed\/demo"/)
  assert.doesNotMatch(html, /onclick|<script/)
})

test('iframe host validation removes lookalike, untrusted and executable origins', () => {
  for (const src of ['https://youtube.com.attacker.test/embed/id', 'https://attacker.test', 'javascript:alert(1)', '/local-frame', '']) {
    assert.doesNotMatch(sanitizeRichHtml(`<div>before<iframe src="${src}"></iframe>after</div>`), /<iframe/)
  }
})
