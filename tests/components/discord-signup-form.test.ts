import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import React, { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

// 허브의 Discord 가입 마무리 폼 — 실제 컴포넌트를 실제 React 로 그리고, 서버 액션만 정해 둔 답을 돌려주는 가짜로 바꾼다.
const require = createRequire(import.meta.url)
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://auth.example.test/' })
for (const [key, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
  // 폼이 new FormData(form) 을 쓴다 — Node 의 FormData 는 폼 요소를 못 받는다.
  FormData: dom.window.FormData,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
// react-dom 은 전역 window 를 만든 뒤에 불러온다(정적 import 는 끌어올려져 window 보다 먼저 실행된다).
const { createRoot } = await import('react-dom/client')

let answer: unknown = null
const source = readFileSync(new URL('../../src/components/auth/DiscordSignupForm.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = { exports: {} as Record<string, unknown> }
new Function('require', 'module', 'exports', code)((id: string) => {
  if (id === '@/app/actions/discordSignup') return {
    completeDiscordSignup: async () => answer,
    cancelDiscordSignup: async () => ({ success: true }),
  }
  if (id === '@/components/auth/DiscordIcon') return { default: () => null }
  return require(id)
}, loaded, loaded.exports)
const DiscordSignupForm = loaded.exports.default as (props: Record<string, unknown>) => ReactNode

// 테스트마다 새 컨테이너, 끝나면 반드시 정리. DOM 요소는 assert 에 바로 넘기지 않는다(실패 메시지가 끝나지 않는다).
async function submitWith(result: unknown) {
  answer = result
  const host = dom.window.document.createElement('section')
  dom.window.document.body.append(host)
  const root: Root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(DiscordSignupForm, {
      discordUsername: 'tester', suggestedNickname: '테스터',
      emailLoginHref: 'https://example.test/login?auth=true', privacyHref: 'https://example.test/privacy',
    })))
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const restart = [...host.querySelectorAll('a')]
      .filter((a) => a.getAttribute('href') === '/api/auth/discord/start?return=hub')
      .map((a) => a.textContent)
    return { text: host.textContent ?? '', restart }
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}

test('an expired pending signup shows the reason and a way to start again with Discord', async () => {
  const { text, restart } = await submitWith({ error: '가입 정보가 만료됐어요. Discord로 다시 시작해 주세요.', restart: true })
  assert.match(text, /만료됐어요/)
  assert.deepEqual(restart, ['Discord로 다시 시작'])
})

test('an ordinary form error does not offer a restart', async () => {
  const { text, restart } = await submitWith({ error: '닉네임을 2자 이상 20자 이하로 입력해 주세요.' })
  assert.match(text, /닉네임을 2자 이상/)
  assert.deepEqual(restart, [])
})
