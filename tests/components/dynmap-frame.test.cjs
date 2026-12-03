/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS fixture loader executes transpiled components in an isolated browser context. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { createRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');

const project = path.resolve(__dirname, '../..');
function load(relative, replacements = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(path.join(project, relative), 'utf8'), {
    fileName: relative,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, {
    exports,
    require: name => Object.hasOwn(replacements, name) ? replacements[name] : require(name),
    get window() { return globalThis.window; },
    get document() { return globalThis.document; },
    URL, URLSearchParams,
    console,
  }, { filename: relative });
  return exports;
}
const controls = load('src/lib/dynmap-controls.ts');
const dynmap = load('src/lib/dynmap.ts');
const DynmapFrame = load('src/components/DynmapFrame.tsx', { '@/lib/dynmap-controls': controls, '@/lib/dynmap': dynmap }).default;

const state = (overrides = {}) => ({
  __bc: 'dynmap-state', world: 'plotworld', title: '기본 플롯', map: 'flat',
  maps: [{ name: 'flat', title: '평면' }, { name: 'surface', title: '입체' }],
  worlds: [{ name: 'plotworld', title: '기본 플롯' }, { name: 'plot_300', title: '300 플롯' }],
  zoom: 3, minZoom: 0, maxZoom: 7, center: { x: 120, y: 70, z: -80 },
  playersAvailable: true, playersVisible: true, plotsAvailable: true, plotsVisible: false,
  marketCount: 2, lighting: 'server', lightingAvailable: true, ...overrides,
});

async function withBrowser(run) {
  // JSDOM does not fetch subresources here: tests neither contact Dynmap nor open a listener.
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://map.example.invalid/map', pretendToBeVisual: true });
  const saved = new Map();
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const host = dom.window.document.getElementById('root');
  const root = createRoot(host);
  const messages = [];
  let props = { world: 'plotworld', x: 0, y: 64, z: 0, showPlots: true, showWorldSelector: true };
  const frame = () => host.querySelector('iframe');
  const spy = () => { frame().contentWindow.postMessage = (message, origin) => messages.push({ message: JSON.parse(JSON.stringify(message)), origin }); };
  const render = async (next = {}) => { props = { ...props, ...next }; await React.act(() => root.render(React.createElement(DynmapFrame, props))); };
  const receive = async (data = state(), options = {}) => {
    await React.act(() => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data, origin: dom.window.location.origin, source: frame()?.contentWindow, ...options,
    })));
  };
  const button = label => host.querySelector(`button[aria-label="${label}"]`);
  const click = async element => { assert.ok(element); await React.act(() => element.click()); };
  const select = async (label, value) => {
    const element = host.querySelector(`select[aria-label="${label}"]`);
    assert.ok(element); element.value = value;
    await React.act(() => element.dispatchEvent(new dom.window.Event('change', { bubbles: true })));
  };
  try {
    await render(); spy();
    await React.act(() => frame().dispatchEvent(new dom.window.Event('load')));
    messages.length = 0;
    await run({ dom, host, frame, render, receive, messages, button, click, select, spy });
  } finally {
    await React.act(() => root.unmount()); dom.window.close();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
}

test('Dynmap toolbar accepts state only from its own same-origin iframe', async () => {
  await withBrowser(async ({ dom, host, frame, receive, button }) => {
    assert.equal(button('지도 확대').disabled, true);
    await receive(state(), { origin: 'https://attacker.invalid' });
    await receive(state(), { source: dom.window });
    await receive({ ...state(), center: { x: NaN, y: 64, z: 0 } });
    assert.equal(button('지도 확대').disabled, true);
    await receive();
    assert.equal(button('지도 확대').disabled, false);
    assert.match(host.textContent, /X 120 · Z -80/);
    assert.ok(frame());
  });
});

test('Dynmap toolbar sends zoom, layer, lighting and map commands to the iframe', async () => {
  await withBrowser(async ({ dom, host, receive, button, click, select, messages }) => {
    await receive();
    await click(button('지도 축소'));
    await click(button('지도 확대'));
    await click([...host.querySelectorAll('button')].find(element => element.textContent === '플레이어'));
    await click([...host.querySelectorAll('button')].find(element => element.textContent.includes('플롯 꺼짐')));
    await select('지도 시점', 'surface');
    await select('지도 조명', 'night');
    assert.deepEqual(messages.map(entry => entry.message), [
      { __bc: 'dynmap-control', action: 'zoom', delta: -1 },
      { __bc: 'dynmap-control', action: 'zoom', delta: 1 },
      { __bc: 'dynmap-control', action: 'players', visible: false },
      { __bc: 'dynmap-control', action: 'plots', visible: true },
      { __bc: 'dynmap-control', action: 'map', map: 'surface' },
      { __bc: 'dynmap-control', action: 'lighting', mode: 'night' },
    ]);
    assert.ok(messages.every(entry => entry.origin === dom.window.location.origin));
    await receive(state({ zoom: 7, lightingAvailable: false }));
    assert.equal(button('지도 확대').disabled, true);
    assert.equal(host.querySelector('select[aria-label="지도 조명"]').disabled, true);
  });
});

test('changing a selected position pans without replacing or reloading the iframe', async () => {
  await withBrowser(async ({ frame, receive, render, messages }) => {
    await receive();
    const original = frame();
    const src = original.getAttribute('src');
    await render({ world: 'plot_300', x: 430, z: -210, focusKey: 2 });
    assert.equal(frame(), original);
    assert.equal(frame().getAttribute('src'), src);
    assert.deepEqual(messages.at(-1).message, { __bc: 'dynmap-control', action: 'goto', world: 'plot_300', x: 430, y: 64, z: -210 });
  });
});

test('explicit refresh preserves the current view and inactive tabs disable map controls', async () => {
  await withBrowser(async ({ dom, host, frame, receive, render, messages, button, click, spy }) => {
    await receive();
    // A later selection should not remain queued and override the current camera after refresh.
    await render({ x: 430, z: -210, focusKey: 2 });
    await receive(state({ zoom: 5, map: 'surface' }));
    const previous = frame();
    await click(button('지도 새로고침'));
    assert.notEqual(frame(), previous);
    const params = new URL(frame().src).searchParams;
    assert.equal(params.get('worldname'), 'plotworld');
    assert.equal(params.get('x'), '120');
    assert.equal(params.get('y'), '70');
    assert.equal(params.get('z'), '-80');
    assert.equal(params.get('zoom'), '5');
    assert.equal(params.get('mapname'), 'surface');
    assert.equal(button('지도 확대').disabled, true);
    spy(); messages.length = 0;
    await React.act(() => frame().dispatchEvent(new dom.window.Event('load')));
    assert.deepEqual(messages.map(entry => entry.message), [{ __bc: 'dynmap-control', action: 'request-state' }]);
    await receive();
    await render({ active: false });
    assert.equal(frame(), null);
    assert.ok([...host.querySelectorAll('button')].every(element => element.disabled));
    assert.ok([...host.querySelectorAll('select')].every(element => element.disabled));
  });
});
