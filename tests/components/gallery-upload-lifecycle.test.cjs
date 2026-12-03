const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost' });
for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
  navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
  Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
const { createRoot } = require('react-dom/client');
const pendingCloud = [];
const visual = () => React.createElement('span');
const source = fs.readFileSync(path.join(__dirname, '../../src/app/gallery/GalleryUploadModal.tsx'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
} }).outputText;
const moduleUnderTest = { exports: {} };
new Function('require', 'module', 'exports', code)((id) => {
  if (id === 'lucide-react') return new Proxy({}, { get: () => visual });
  if (id === '@/app/actions/gallery') return { listMyCloudBlueprints: () => new Promise(resolve => pendingCloud.push(resolve)) };
  if (id === '@/lib/worldQuota') return { formatBytes: bytes => `${bytes}B` };
  if (id === '@/lib/useFileDrop') return { useFileDrop: () => ({ dropProps: {}, dragging: false }) };
  if (id === '@/lib/blueprintPricing') return { BLUEPRINT_MIN_PAID_PRICE: 100 };
  return require(id);
}, moduleUnderTest, moduleUnderTest.exports);
const GalleryUploadModal = moduleUnderTest.exports.default;
const host = document.getElementById('root');
const button = text => [...host.querySelectorAll('button')].find(node => node.textContent.includes(text));
const click = node => React.act(async () => node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));

test('cloud loading is requested by user interaction and empty results do not trigger a retry loop', async () => {
  const root = createRoot(host);
  await React.act(async () => root.render(React.createElement(GalleryUploadModal, { onClose() {}, onPublished() {} })));
  assert.equal(pendingCloud.length, 0);
  await click(button('내 클라우드에서 선택'));
  assert.equal(pendingCloud.length, 1);
  assert.match(host.textContent, /불러오는 중/);
  await click(button('내 클라우드에서 선택'));
  assert.equal(pendingCloud.length, 1, 'a pending request is reused');
  await React.act(async () => pendingCloud[0]({ success: true, files: [] }));
  assert.match(host.textContent, /클라우드에 .bp \/ .schem 파일이 없습니다/);
  assert.equal(pendingCloud.length, 1, 'an empty result settles without automatic refetch');
  await click(button('내 클라우드에서 선택'));
  assert.equal(pendingCloud.length, 2, 'explicit user retry remains available');
  await React.act(async () => pendingCloud[1]({ success: false, error: 'temporary outage' }));
  assert.match(host.textContent, /temporary outage/);
  await React.act(async () => root.unmount());
});

test('a late blueprint thumbnail cannot overwrite the current file and its URL survives tab switches', async () => {
  const created = [], revoked = [];
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = blob => { created.push(blob); return `blob:preview-${created.length}`; };
  URL.revokeObjectURL = url => revoked.push(url);
  let resolveOld, resolveNew;
  const oldFile = { name: 'old.bp', size: 20, arrayBuffer: () => new Promise(resolve => { resolveOld = resolve; }) };
  const newFile = { name: 'new.bp', size: 20, arrayBuffer: () => new Promise(resolve => { resolveNew = resolve; }) };
  const png = new Uint8Array([137,80,78,71,13,10,26,10,73,69,78,68,0,0,0,0]).buffer;
  const root = createRoot(host);
  try {
    await React.act(async () => root.render(React.createElement(GalleryUploadModal, { onClose() {}, onPublished() {} })));
    const selectFile = async file => {
      const input = host.querySelector('input[accept=".bp,.schem"]');
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await React.act(async () => input.dispatchEvent(new dom.window.Event('change', { bubbles: true })));
    };
    await selectFile(oldFile);
    await selectFile(newFile);
    await React.act(async () => resolveNew(png));
    assert.equal(created.length, 1);
    assert.ok(host.querySelector('img[src="blob:preview-1"]'));
    await React.act(async () => resolveOld(png));
    assert.equal(created.length, 1, 'cancelled file work never allocates a stale thumbnail URL');
    await click(button('내 클라우드에서 선택'));
    await React.act(async () => pendingCloud.at(-1)({ success: true, files: [] }));
    await click(button('파일 업로드'));
    assert.ok(host.querySelector('img[src="blob:preview-1"]'));
    assert.deepEqual(revoked, [], 'switching source tabs does not revoke the selected file preview');
    await React.act(async () => root.unmount());
    assert.deepEqual(revoked, ['blob:preview-1']);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});
