const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const React = require('react');
const { act } = React;
const { JSDOM } = require('jsdom');
const workspace = path.resolve(__dirname, '../..');
const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost' });
for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  MutationObserver: dom.window.MutationObserver, DOMParser: dom.window.DOMParser, localStorage: dom.window.localStorage,
  getComputedStyle: dom.window.getComputedStyle, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { createRoot } = require('react-dom/client');
const { Editor } = require('@tiptap/core');
const StarterKit = require('@tiptap/starter-kit').default;
let runSubtest;
const component = tag => ({ children, ...props }) => React.createElement(tag, props, children);
const visual = ({ children }) => React.createElement('span', null, children);
// Transpile the actual TSX under test. Presentation-only integrations are stubbed;
// React hooks, Tiptap document commands, dnd-kit and browser storage are real.
function load(relative, expose = '') {
  const filename = path.join(workspace, relative);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8') + '\n' + expose, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const mockedRequire = id => {
    if (id === '@tiptap/react') return { ...require(id), NodeViewWrapper: component('div'), ReactNodeViewRenderer: () => () => ({ dom: document.createElement('div') }) };
    if (id === 'next/image') return { default: ({ unoptimized, ...props }) => React.createElement('img', props) };
    if (id === 'next/link') return { default: component('a') };
    if (id === 'react-player') return { default: props => React.createElement('video', { 'data-player': true, src: props.src }) };
    if (id === 'react-tweet') return { Tweet: visual };
    if (id === '@/lib/client-state') return load('src/lib/client-state.ts');
    if (id === '@/lib/storage') return { safeStorage: { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) } };
    if (id === '@/lib/upload-tracker') return { trackSessionUpload() {}, getSessionUploads: () => [], clearSessionUploads() {} };
    if (id === '@/lib/logger') return { logger: { debug() {} } };
    if (id === '@/lib/sanitize-html') return { sanitizeRichHtml: input => input };
    if (id === '@/lib/color-convert') return { hexToHsb: () => ({ h: 0, s: 0, b: 0 }), hsbToHex: () => '#000000', normalizeToHex: value => value };
    if (id === '@/app/actions/profile') return { getProfileForPreviewAction: async () => null };
    if (id === '@/app/actions/publish') return { publishProjectAction() { throw new Error('Publishing is outside this test'); } };
    if (id === '@/components/ui/ImageSliderView') return { default: visual, SLIDE_VARIANTS: {}, SLIDE_TRANSITION: {} };
    if (id === '@/components/ui/animate-ui') return new Proxy({}, { get: () => visual });
    if (id.startsWith('@/components/') || id === './RichTextEditor') return { default: visual };
    return require(id);
  };
  new Function('require', 'module', 'exports', code)(mockedRequire, mod, mod.exports);
  return mod.exports;
}
async function check(name, callback) {
  await runSubtest(name, callback);
}
const rich = load('src/components/editor/RichTextEditor.tsx',
  'export { FaqBlockNodeView, MarqueeNodeView, ImageLinkInput, ToolbarButton };');
function editorFor(module) {
  return new Editor({ extensions: [StarterKit, module.CustomImage, module.ImageSlider, module.ColumnBlock, module.Column,
    module.ButtonLink, module.AnimatedTextGroup, module.FaqBlock, module.Marquee], content: '<p>본문</p>' });
}
const container = document.getElementById('root');
let root;
async function render(Component, props) {
  root ||= createRoot(container);
  await act(async () => root.render(React.createElement(Component, props)));
}
async function reset() {
  if (root) await act(async () => root.unmount());
  root = undefined;
}
async function click(el) { assert.ok(el); await act(async () => el.click()); }
async function change(el, value) {
  assert.ok(el);
  const prototype = el.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, value);
  await act(async () => el.dispatchEvent(new dom.window.Event('change', { bubbles: true })));
}
async function main() {
  await check('Toolbar component identity preserves its DOM on parent update', async () => {
    const props = { onClick() {}, title: '굵게', children: 'B' };
    await render(rich.ToolbarButton, props);
    const button = container.querySelector('button');
    await render(rich.ToolbarButton, { ...props, isActive: true });
    assert.equal(container.querySelector('button'), button);
    await reset();
  });
  await check('FAQ external attribute update refreshes open form and node selection uses getPos', async () => {
    const editor = editorFor(rich);
    editor.commands.insertFaqBlock({ question: '첫 질문', answer: '첫 답변' });
    let node = editor.state.doc.child(0);
    const selected = [];
    const props = { editor: { commands: { setNodeSelection: pos => selected.push(pos) } }, getPos: () => 4,
      node, selected: false, updateAttributes() {}, deleteNode() {} };
    await render(rich.FaqBlockNodeView, props);
    await click(container.firstElementChild);
    assert.deepEqual(selected, [4]);
    const edit = [...container.querySelectorAll('button')].find(button => button.textContent.includes('수정'));
    await click(edit);
    node = node.type.create({ ...node.attrs, question: '바뀐 질문', answer: '바뀐 답변' });
    await render(rich.FaqBlockNodeView, { ...props, node });
    assert.ok([...document.querySelectorAll('input')].some(input => input.value === '바뀐 질문'));
    assert.ok([...document.querySelectorAll('textarea')].some(input => input.value === '바뀐 답변'));
    await reset(); editor.destroy();
  });
  const canvas = load('src/components/editor/EditorCanvas.tsx', 'export { ImageGridWidget, MediaWidget, EmbedWidget };');
  await check('Image grid retains local empty slots on echo and replaces them for an external draft', async () => {
    const props = { widgetId: 'image-1', urls: ['/a.jpg'], onChange() {}, onDisplayChange() {}, onTakeImageFrom() {}, onSelectBlock() {}, onSplitImages() {} };
    await render(canvas.ImageGridWidget, props);
    await click(container.querySelector('[title="이 사진 뒤에 빈 칸 만들기"]'));
    assert.equal(container.querySelectorAll('[title="빈 칸 없애기"]').length, 1);
    await render(canvas.ImageGridWidget, { ...props, urls: ['/a.jpg'] });
    assert.equal(container.querySelectorAll('[title="빈 칸 없애기"]').length, 1);
    await render(canvas.ImageGridWidget, { ...props, urls: ['/b.jpg'] });
    assert.equal(container.querySelectorAll('[title="빈 칸 없애기"]').length, 0);
    assert.equal(container.querySelector('img').getAttribute('src'), '/b.jpg');
    await reset();
  });
  await check('Media external URL replacement resets an open edit form to the new preview', async () => {
    await render(canvas.MediaWidget, { url: '/first.mp4', onChange() {} });
    await click([...container.querySelectorAll('button')].find(button => button.textContent.includes('미디어 교체')));
    assert.equal(container.querySelector('input[type="text"]').value, '/first.mp4');
    await render(canvas.MediaWidget, { url: '/second.mp4', onChange() {} });
    assert.equal(container.querySelector('input[type="text"]'), null);
    assert.equal(container.querySelector('video').getAttribute('src'), '/second.mp4');
    await reset();
  });
  await check('Embed uses ReactPlayer v3 src for a YouTube URL', async () => {
    await render(canvas.EmbedWidget, { code: 'https://www.youtube.com/watch?v=example', onChange() {} });
    assert.equal(container.querySelector('[data-player]').getAttribute('src'), 'https://www.youtube.com/watch?v=example');
    await reset();
  });
  await check('Switching project and creator resets the draft session without overwriting prior drafts', async () => {
    const widget = content => [{ id: 'text', type: 'text', content }];
    const first = { creatorName: 'draft-tester', initialProject: { id: 'project-a', title: 'A' }, initialWidgets: widget('<p>첫 프로젝트</p>') };
    const save = () => click([...container.querySelectorAll('button')].find(button => button.textContent === '초안으로 저장'));
    await render(canvas.default, first);
    await save();
    const firstDrafts = JSON.parse(localStorage.getItem('blockcanvas_drafts_v2_draft-tester'));
    assert.equal(firstDrafts.length, 1);
    assert.equal(firstDrafts[0].projectId, 'project-a');
    await render(canvas.default, { ...first, initialProject: { id: 'project-b', title: 'B' }, initialWidgets: widget('<p>둘째 프로젝트</p>') });
    await save();
    const both = JSON.parse(localStorage.getItem('blockcanvas_drafts_v2_draft-tester'));
    assert.equal(both.length, 2);
    assert.equal(new Set(both.map(item => item.sessionId)).size, 2);
    assert.equal(both.find(item => item.projectId === 'project-a').widgets[0].content, '<p>첫 프로젝트</p>');
    assert.equal(both.find(item => item.projectId === 'project-b').widgets[0].content, '<p>둘째 프로젝트</p>');
    await render(canvas.default, { ...first, creatorName: 'second-creator' });
    await save();
    assert.equal(JSON.parse(localStorage.getItem('blockcanvas_drafts_v2_second-creator')).length, 1);
    assert.deepEqual(JSON.parse(localStorage.getItem('blockcanvas_drafts_v2_draft-tester')), both);
    await reset();
  });
  const Publish = load('src/components/editor/PublishSettingsModal.tsx').default;
  await check('Publish dates clamp leap days on month/year events and retain the clamped day', async () => {
    await render(Publish, { creatorName: 'tester', widgets: [], isOpen: true, initialProject: { id: 'project-1', title: '예시', created_at: new Date('2024-01-31T00:00:00Z') } });
    const selects = [...container.querySelectorAll('select')];
    const year = selects.find(el => el.options[0].textContent.endsWith('년'));
    const month = selects.find(el => el.options[0].textContent.endsWith('월'));
    const day = selects.find(el => el.options[0].textContent.endsWith('일'));
    await change(month, '2'); assert.equal(day.value, '29');
    await change(year, '2025'); assert.equal(day.value, '28');
    await change(month, '3'); assert.equal(day.value, '28');
    assert.equal(container.querySelector('input[name="created_at"]').value, '2025-03-28T00:00:00.000Z');
    await reset();
  });
}

test('editor lifecycle preserves drafts, forms and editor controls', async t => {
  runSubtest = t.test.bind(t);
  try { await main(); } finally { await reset(); dom.window.close(); }
});
