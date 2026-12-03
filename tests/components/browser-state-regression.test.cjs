const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { createRoot, hydrateRoot } = require('react-dom/client')
const { renderToString } = require('react-dom/server')
const { JSDOM } = require('jsdom')

const project = path.resolve(__dirname, '../..')
function load(relative, replacements = {}) {
  const exports = {}
  const source = ts.transpileModule(fs.readFileSync(path.join(project, relative), 'utf8'), {
    fileName: relative,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  vm.runInNewContext(source, {
    exports,
    require: name => Object.hasOwn(replacements, name) ? replacements[name] : require(name),
    get window() { return globalThis.window },
    get document() { return globalThis.document },
    console,
  }, { filename: relative })
  return exports
}
const hooks = load('src/lib/client-state.ts')

async function withBrowser(run) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.invalid/', pretendToBeVisual: true })
  const saved = new Map()
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  const media = new Map()
  dom.window.matchMedia = query => {
    if (!media.has(query)) {
      const listeners = new Set()
      const entry = {
        matches: false,
        addEventListener: (_event, listener) => listeners.add(listener),
        removeEventListener: (_event, listener) => listeners.delete(listener),
        set(matches) { this.matches = matches; for (const listener of listeners) listener() },
        listeners,
      }
      media.set(query, entry)
    }
    return media.get(query)
  }
  let root
  const container = dom.window.document.getElementById('root')
  try {
    await run({ dom, container, media, create() { root = createRoot(container); return root }, hydrate(element, options) { root = hydrateRoot(container, element, options); return root }, async unmount() { await React.act(() => root.unmount()); root = undefined } })
  } finally {
    if (root) await React.act(() => root.unmount())
    dom.window.close()
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
}

function BrowserState() {
  const hydrated = hooks.useHydrated()
  const reduced = hooks.useMediaQuery('(prefers-reduced-motion: reduce)')
  const visible = hooks.usePageVisible()
  const viewport = hooks.useViewportSize()
  return React.createElement('output', { 'data-hydrated': String(hydrated), 'data-reduced': String(reduced), 'data-visible': String(visible) }, `${viewport.width}:${viewport.height}`)
}

test('browser state hydrates the server snapshot without mismatches, then reads browser values', async () => {
  const markup = renderToString(React.createElement(BrowserState))
  assert.match(markup, /data-hydrated="false"/)
  assert.match(markup, /0:0/)
  await withBrowser(async ({ dom, container, hydrate }) => {
    dom.window.matchMedia('(prefers-reduced-motion: reduce)').matches = true
    container.innerHTML = markup
    const errors = []
    await React.act(() => hydrate(React.createElement(BrowserState), { onRecoverableError: error => errors.push(error) }))
    assert.deepEqual(errors, [])
    assert.equal(container.firstElementChild.dataset.hydrated, 'true')
    assert.equal(container.firstElementChild.dataset.reduced, 'true')
    assert.equal(container.textContent, `${dom.window.innerWidth}:${dom.window.innerHeight}`)
  })
})

test('media, visibility and viewport subscriptions update and release their listeners', async () => {
  await withBrowser(async ({ dom, container, media, create, unmount }) => {
    const root = create()
    await React.act(() => root.render(React.createElement(BrowserState)))
    const query = media.get('(prefers-reduced-motion: reduce)')
    assert.equal(query.listeners.size, 1)
    await React.act(() => query.set(true))
    assert.equal(container.firstElementChild.dataset.reduced, 'true')
    Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: true })
    await React.act(() => dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')))
    assert.equal(container.firstElementChild.dataset.visible, 'false')
    Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 420 })
    await React.act(() => dom.window.dispatchEvent(new dom.window.Event('resize')))
    assert.equal(container.textContent, `420:${dom.window.innerHeight}`)
    await unmount()
    assert.equal(query.listeners.size, 0)
  })
})

test('background previews honor motion/mobile gates and reset when the persisted effect changes', async () => {
  let componentId = 0
  const Background = load('src/components/ui/backgrounds/DynamicBackground.tsx', {
    '@/lib/client-state': hooks,
    'next/dynamic': () => {
      const id = ++componentId
      return function Effect(props) { return React.createElement('div', { 'data-effect': id, 'data-interactive': String(Boolean(props.interactive)) }) }
    },
  }).default
  await withBrowser(async ({ dom, container, create }) => {
    const root = create()
    await React.act(() => root.render(React.createElement(Background, { effect: 'floating_blocks' })))
    const original = container.firstElementChild.dataset.effect
    await React.act(() => dom.window.dispatchEvent(new dom.window.CustomEvent('theme-effect-change', { detail: 'animate_bubble' })))
    assert.equal(container.firstElementChild.dataset.interactive, 'true')
    await React.act(() => dom.window.matchMedia('(max-width: 768px)').set(true))
    assert.equal(container.childElementCount, 0)
    await React.act(() => root.render(React.createElement(Background, { effect: 'css_stars' })))
    assert.equal(container.childElementCount, 1)
    await React.act(() => root.render(React.createElement(Background, { effect: 'floating_blocks' })))
    assert.equal(container.firstElementChild.dataset.effect, original)
    await React.act(() => dom.window.matchMedia('(prefers-reduced-motion: reduce)').set(true))
    assert.equal(container.childElementCount, 0)
  })
})
