import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import React, { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

// 계정 설정의 2단계 인증 카드 — 실제 컴포넌트를 실제 React 로 그리고, 서버 액션만 기록용 가짜로 바꾼다.
const require = createRequire(import.meta.url)
const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'https://steve.example.test' })
for (const [key, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })

// react-dom 은 처음 불러올 때 DOM 유무를 보고 입력 이벤트 방식을 정한다 — 전역 window 를 만든 뒤에 불러와야
// 'input' 이벤트로 onChange 가 돈다(정적 import 는 끌어올려져 window 보다 먼저 실행된다).
const { createRoot } = await import('react-dom/client')

const calls: unknown[][] = []
const source = readFileSync(new URL('../../src/components/creator/TwoFactorAuthSettings.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText
const loaded = { exports: {} as Record<string, unknown> }
new Function('require', 'module', 'exports', code)((id: string) => {
  if (id === '@/app/actions/auth') return {
    disable2faAction: async (...args: unknown[]) => { calls.push(args); return { success: true } },
    generate2faSetupAction: async () => ({ error: 'unused' }),
    enable2faAction: async () => ({ error: 'unused' }),
  }
  if (id === '@/components/dashboard/WorldActionDialog') return { default: ({ children }: { children?: ReactNode }) => React.createElement('div', null, children) }
  if (id === './TwoFactorAuthSettings.module.css') return { default: {} }
  if (id === 'lucide-react') return new Proxy({}, { get: () => () => null })
  return require(id)
}, loaded, loaded.exports)
const TwoFactorAuthSettings = loaded.exports.default as (props: Record<string, unknown>) => ReactNode

// 테스트마다 새 컨테이너 — 앞 테스트가 실패해도 그 화면이 다음 테스트에 섞이지 않게 반드시 정리한다.
// DOM 요소를 assert 에 바로 넘기지 말 것 — 실패 메시지가 JSDOM 객체 전체를 출력하려다 끝나지 않는다.
async function withDisableDialog(props: Record<string, unknown>, body: (host: HTMLElement) => Promise<void>) {
  calls.length = 0
  const host = dom.window.document.createElement('section')
  dom.window.document.body.append(host)
  const root: Root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement(TwoFactorAuthSettings, { creatorName: 'steve', is2faEnabled: true, ...props })))
    const open = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('2FA 보안 해제'))
    assert.ok(open !== undefined, 'disable button shown')
    await act(async () => { open.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
    await body(host)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
}
async function typeInto(input: Element | null, value: string) {
  assert.ok(input !== null, 'input shown')
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  await act(async () => { input.dispatchEvent(new dom.window.Event('input', { bubbles: true })) })
}
const submit = (host: HTMLElement) => act(async () => {
  host.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
})
const otp = (host: HTMLElement) => host.querySelector('input[autocomplete="one-time-code"]')

test('an account without a password turns 2FA off with the authenticator code only', () =>
  withDisableDialog({ hasPassword: false }, async (host) => {
    assert.equal(host.querySelectorAll('input[type="password"]').length, 0)
    assert.ok(!host.textContent?.includes('비밀번호'), host.textContent ?? '')
    await typeInto(otp(host), '123456')
    await submit(host)
    assert.deepEqual(calls.map(([name, password, code]) => [name, password ?? null, code]), [['steve', null, '123456']])
    assert.match(host.textContent ?? '', /해제되었습니다/)
  }))

test('an account with a password still asks for it before turning 2FA off', () =>
  withDisableDialog({ hasPassword: true }, async (host) => {
    const password = host.querySelector('input[type="password"]')
    assert.ok(password !== null, 'password field shown')
    await typeInto(otp(host), '123456')
    await submit(host)
    assert.deepEqual(calls, [], 'no request without the password')
    await typeInto(password, 'Old-password!1')
    await submit(host)
    assert.deepEqual(calls, [['steve', 'Old-password!1', '123456']])
  }))
