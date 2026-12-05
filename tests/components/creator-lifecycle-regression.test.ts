import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import React, { act, type ComponentType, type ReactNode } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const workspace = fileURLToPath(new URL('../../', import.meta.url))
const visual = ({ children }: { children?: ReactNode }) => React.createElement('div', null, children)

// Run the actual component modules with real React hooks and DOM subscriptions.
// Stub presentation integrations and navigation so no app actions or network calls run.
function load<T>(relative: string, mocks: Record<string, unknown> = {}, expose = ''): T {
  const code = ts.transpileModule(readFileSync(resolve(workspace, relative), 'utf8') + '\n' + expose, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const loaded = { exports: {} }
  const mockedRequire = (id: string): unknown => {
    if (Object.hasOwn(mocks, id)) return mocks[id]
    if (id === 'react') return { ...React, default: React }
    if (id === '@/lib/client-state') return load('src/lib/client-state.ts')
    if (id === '@/lib/utils') return { cn: (...values: unknown[]) => values.filter(Boolean).join(' ') }
    if (id === '@/components/ui/HTMLRenderer') {
      return { default: ({ html }: { html: string }) => React.createElement('div', { 'data-rendered-html': true }, html) }
    }
    if (id.startsWith('@/') || id.startsWith('./')) return { default: visual }
    return require(id)
  }
  new Function('require', 'module', 'exports', code)(mockedRequire, loaded, loaded.exports)
  return loaded.exports as T
}

test('creator lifecycle regressions', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://creator.example.test' })
  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries(globals)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  let root: Root | undefined
  const container = dom.window.document.createElement('main')
  dom.window.document.body.append(container)
  const unmount = async () => {
    if (root) await act(async () => root?.unmount())
    root = undefined
    container.replaceChildren()
  }
  let reducedMotion = true
  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: reducedMotion }),
  })
  try {
    await t.test('moderation status hydrates consistently and expires without a prop update', async subtest => {
      let now = 1_800_000_000_000
      const dateMock = subtest.mock.method(Date, 'now', () => now)
      const { StatusBadge } = load<{ StatusBadge: ComponentType<{ status: string; suspendedUntil: Date }> }>(
        'src/components/admin/ui/Badge.tsx',
      )
      const badge = React.createElement(StatusBadge, { status: 'suspended', suspendedUntil: new Date(now + 50) })
      const recoverableErrors: unknown[] = []
      container.innerHTML = renderToString(badge)
      assert.match(container.textContent ?? '', /상태 확인 중/)
      try {
        await act(async () => {
          root = hydrateRoot(container, badge, { onRecoverableError: error => recoverableErrors.push(error) })
        })
        assert.match(container.textContent ?? '', /이용정지/)
        now += 51
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)) })
        assert.match(container.textContent ?? '', /정상/)
        assert.deepEqual(recoverableErrors, [])
      } finally {
        await unmount()
        dateMock.mock.restore()
      }
    })

    const navigation: string[] = []
    const router = { back: () => navigation.push('router') }
    const lenis = { start() {}, stop() {} }
    const { default: ProjectModal } = load<{ default: ComponentType<{ children?: ReactNode; onClose?: () => void }> }>(
      'src/components/creator/ProjectModal.tsx', {
        'next/navigation': { useRouter: () => router },
        'lenis/react': { useLenis: () => lenis },
      },
    )
    const escape = () => dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }))

    await t.test('Escape uses the latest close callback and detaches after unmount', async () => {
      root = createRoot(container)
      try {
        await act(async () => root?.render(React.createElement(ProjectModal, { onClose: () => navigation.push('old') })))
        await act(async () => root?.render(React.createElement(ProjectModal, { onClose: () => navigation.push('latest') })))
        assert.ok(document.querySelector('[aria-label="Close modal"]'))
        await act(async () => { escape(); escape() })
        assert.deepEqual(navigation, ['latest'])
      } finally {
        await unmount()
      }
      escape()
      assert.deepEqual(navigation, ['latest'])
      assert.equal(document.querySelector('[aria-label="Close modal"]'), null)
    })

    await t.test('unmount cancels a pending animated close instead of navigating another page', async () => {
      reducedMotion = false
      navigation.length = 0
      root = createRoot(container)
      try {
        await act(async () => root?.render(React.createElement(ProjectModal)))
        await act(async () => { escape() })
        assert.deepEqual(navigation, [])
        await unmount()
        await new Promise(resolve => setTimeout(resolve, 250))
        assert.deepEqual(navigation, [])
      } finally {
        await unmount()
      }
    })

    await t.test('switching plain text to structured blocks and back keeps hook order stable', async () => {
      const { ParsedTextContent } = load<{ ParsedTextContent: ComponentType<{ content: string }> }>(
        'src/components/creator/SectionContainer.tsx', {}, 'export { ParsedTextContent };',
      )
      root = createRoot(container)
      try {
        for (const content of ['Plain first', '<div data-type="faq-block">Question</div>',
          '<div data-type="column-block">Columns</div>', 'Plain again']) {
          await act(async () => root?.render(React.createElement(ParsedTextContent, { content })))
          assert.equal(container.textContent, content)
        }
      } finally {
        await unmount()
      }
    })
  } finally {
    await unmount()
    dom.window.close()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
