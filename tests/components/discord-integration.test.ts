import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import React, { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

// 대시보드 '외부 계정 연동'의 Discord 카드 — 실제 컴포넌트를 실제 React 로 그리고, 상태 조회 액션만 정해 둔 답을 준다.
const require = createRequire(import.meta.url)
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://steve.example.test/dashboard/connections' })
for (const [key, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
// react-dom 은 전역 window 를 만든 뒤에 불러온다(정적 import 는 끌어올려져 window 보다 먼저 실행된다).
const { createRoot } = await import('react-dom/client')

let status: unknown = null
const source = readFileSync(new URL('../../src/components/dashboard/DiscordIntegration.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = { exports: {} as Record<string, unknown> }
new Function('require', 'module', 'exports', code)((id: string) => {
  if (id === '@/app/actions/discord') return {
    getDiscordStatus: async () => status,
    unlinkDiscord: async () => ({ success: false, error: 'unused' }),
  }
  if (id === '@/lib/actionError') return { connectionStatusError: (e?: string) => e || 'error' }
  if (id === 'lucide-react') return new Proxy({}, { get: () => () => null })
  return require(id)
}, loaded, loaded.exports)
const DiscordIntegration = loaded.exports.default as (props: Record<string, unknown>) => ReactNode

// 테스트마다 새 컨테이너, 끝나면 반드시 정리. DOM 요소는 assert 에 바로 넘기지 않는다(실패 메시지가 끝나지 않는다).
async function render(answer: unknown) {
  status = answer
  const host = dom.window.document.createElement('section')
  dom.window.document.body.append(host)
  const root: Root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(DiscordIntegration, {})))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) }) // 첫 상태 조회(setTimeout 0)
    const buttons = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim())
    return { text: host.textContent ?? '', buttons }
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}
const linked = { success: true, linked: true, discordId: '123456789012345678', discordUsername: 'steve' }

test('a Discord-signup account sees no unlink button, and why', async () => {
  const { text, buttons } = await render({ ...linked, canUnlink: false })
  assert.match(text, /연동됨/)
  assert.ok(!buttons.includes('연동 해제'), JSON.stringify(buttons))
  assert.match(text, /해제할 수 없어요/)
})

test('an account with an email login still sees the unlink button', async () => {
  const { buttons } = await render({ ...linked, canUnlink: true })
  assert.ok(buttons.includes('연동 해제'), JSON.stringify(buttons))
})
