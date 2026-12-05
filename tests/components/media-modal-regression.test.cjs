const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { act } = React;
const { JSDOM } = require('jsdom');
const workspace = path.resolve(__dirname, '../..');

function load(relative, overrides) {
  const code = ts.transpileModule(fs.readFileSync(path.join(workspace, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  function localRequire(id) {
    if (id in overrides) return overrides[id];
    if (id === '@/lib/client-state') return load('src/lib/client-state.ts', overrides);
    return require(id);
  }
  new Function('require', 'module', 'exports', code)(localRequire, mod, mod.exports);
  return mod.exports;
}

test('media modal state and crop geometry remain correct', async t => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost' });
  const descriptors = new Map();
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  const readers = [], decoders = [];
  class Reader {
    static LOADING = 1;
    readyState = 0;
    readAsDataURL(file) { this.file = file; this.readyState = 1; readers.push(this); }
    abort() { this.aborted = true; this.readyState = 2; }
    finish(value) { this.result = value; this.readyState = 2; this.onload?.(); }
    fail() { this.readyState = 2; this.onerror?.(); }
  }
  class Decoder {
    naturalWidth = 1600;
    naturalHeight = 800;
    constructor() { decoders.push(this); }
    finish() { this.onload?.(); }
    fail() { this.onerror?.(); }
  }
  descriptors.set('FileReader', Object.getOwnPropertyDescriptor(globalThis, 'FileReader'));
  Object.defineProperty(globalThis, 'FileReader', { value: Reader, configurable: true, writable: true });
  dom.window.Image = Decoder;
  const image = React.forwardRef(({ unoptimized, ...props }, ref) => React.createElement('img', { ...props, ref }));
  const motionComponent = tag => React.forwardRef(({ initial, animate, exit, transition, ...props }, ref) => React.createElement(tag, { ...props, ref }));
  const motion = { div: motionComponent('div'), img: motionComponent('img') };
  const lenis = { stop() {}, start() {} };
  const overrides = { 'next/image': { default: image }, 'lenis/react': { useLenis: () => lenis },
    'framer-motion': { motion, AnimatePresence: ({ children }) => React.createElement(React.Fragment, null, children) } };
  const Lightbox = load('src/components/ui/Lightbox.tsx', overrides).default;
  const Cropper = load('src/components/ui/ImageCropperModal.tsx', overrides).default;
  const { createRoot } = require('react-dom/client');
  let root;
  const render = async (Component, props) => {
    root ||= createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(Component, props)));
  };
  const reset = async () => { if (root) await act(async () => root.unmount()); root = undefined; };
  const click = async el => { assert.ok(el); await act(async () => el.click()); };
  try {
    await t.test('lightbox resets zoom when the parent changes the selected image', async () => {
      const props = { open: true, images: ['/a.jpg', '/b.jpg'], index: 0, onClose() {}, onIndexChange() {} };
      await render(Lightbox, props);
      await click(document.querySelector('img'));
      assert.match(document.querySelector('img').className, /cursor-zoom-out/);
      await render(Lightbox, { ...props, index: 1 });
      assert.match(document.querySelector('img').className, /cursor-zoom-in/);
      await click(document.querySelector('img'));
      await render(Lightbox, { ...props, images: ['/a.jpg', '/replacement.jpg'], index: 1 });
      assert.match(document.querySelector('img').className, /cursor-zoom-in/);
      await reset();
    });
    await t.test('cropper ignores stale decode and exports the visible crop at four times resolution', async () => {
      const first = new File(['first'], 'first.png', { type: 'image/png' });
      const second = new File(['second'], 'second.png', { type: 'image/png' });
      const cropped = [];
      const props = { isOpen: true, file: first, cropType: 'rect', onClose() {}, onCrop: file => cropped.push(file) };
      await render(Cropper, props);
      const firstReader = readers.at(-1), firstDecoder = decoders.at(-1);
      await act(async () => firstReader.finish('data:image/png;base64,Zmlyc3Q='));
      const staleCompletion = firstDecoder.onload;
      await render(Cropper, { ...props, file: second });
      await act(async () => staleCompletion());
      assert.equal(document.querySelector('img'), null);
      await act(async () => { readers.at(-1).finish('data:image/png;base64,c2Vjb25k'); decoders.at(-1).finish(); });
      const img = document.querySelector('img');
      assert.ok(img);
      assert.equal(img.getAttribute('width'), '1600');
      assert.equal(img.getAttribute('height'), '800');
      for (const [key, value] of Object.entries({ naturalWidth: 1600, naturalHeight: 800, clientWidth: 500, clientHeight: 250 })) Object.defineProperty(img, key, { value });
      const draws = [], outputSizes = [];
      const oldContext = dom.window.HTMLCanvasElement.prototype.getContext;
      const oldBlob = dom.window.HTMLCanvasElement.prototype.toBlob;
      dom.window.HTMLCanvasElement.prototype.getContext = function () {
        outputSizes.push([this.width, this.height]);
        return { clearRect() {}, drawImage: (...args) => draws.push(args) };
      };
      dom.window.HTMLCanvasElement.prototype.toBlob = callback => callback(new Blob(['cropped'], { type: 'image/png' }));
      try {
        await click([...document.querySelectorAll('button')].find(button => /적용/.test(button.textContent)));
        assert.deepEqual(outputSizes, [[1800, 600]]);
        assert.deepEqual(draws[0].slice(1), [0, 0, 1600, 800, -100, -200, 2000, 1000]);
        assert.equal(cropped.length, 1);
        assert.equal(cropped[0].name, 'second.png');
        assert.equal(cropped[0].type, 'image/png');
      } finally {
        dom.window.HTMLCanvasElement.prototype.getContext = oldContext;
        dom.window.HTMLCanvasElement.prototype.toBlob = oldBlob;
        await reset();
      }
    });
    for (const failure of ['reader', 'decoder']) await t.test(`cropper ${failure} failure does not trap the user behind a hidden modal`, async () => {
      let closes = 0;
      const props = { isOpen: true, file: new File(['bad image'], 'bad.png', { type: 'image/png' }), cropType: 'circle', onCrop() {}, onClose: () => closes++ };
      await render(Cropper, props);
      await act(async () => {
        if (failure === 'reader') readers.at(-1).fail();
        else { readers.at(-1).finish('data:image/png;base64,YmFk'); decoders.at(-1).fail(); }
      });
      const cancel = [...document.querySelectorAll('button')].find(button => /취소|닫기/.test(button.textContent));
      assert.ok(closes > 0 || cancel, 'Failed image must offer cancellation or request close');
      if (cancel) await click(cancel);
      assert.ok(closes > 0);
      await render(Cropper, { ...props, isOpen: false });
      assert.notEqual(document.body.style.overflow, 'hidden');
      await reset();
    });
  } finally {
    await reset();
    dom.window.close();
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
