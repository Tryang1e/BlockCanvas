import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as camera from "../../src/lib/native-map/client-3d.ts";
import * as quadInstances from "../../src/lib/native-map/quad-instances.ts";
import * as viewTiles from "../../src/lib/native-map/view-tile-cache.ts";
import { MapClientRequestQueue } from "../../src/lib/native-map/client-request-queue.ts";

const code = ts.transpileModule(readFileSync(new URL("../../src/lib/native-map/map-graphics.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const view: camera.View3D = { x: 29999980, y: 65, z: -29999980, zoom: 2, yaw: 45, pitch: 55, map: "isometric" };

function harness(options: { missingFramebuffer?: boolean; bitmapWidth?: number; sourceWidth?: number; resizeIgnored?: boolean; resizeRejected?: boolean; canvasFallback?: boolean; atlasError?: boolean;
  response?: (url: string, signal: AbortSignal, fallback: Response) => Promise<Response>; decodeDelay?: Promise<void> } = {}) {
  let id = 1, framebuffer: unknown = null, bitmapClosed = 0, redraws = 0;
  const bitmapOptions: unknown[] = [], resizeDraws: unknown[] = [];
  const calls: { name: string; args: unknown[] }[] = [], draws: unknown[] = [], deleted = new Set<unknown>();
  const constants = ["VERTEX_SHADER", "FRAGMENT_SHADER", "COMPILE_STATUS", "LINK_STATUS", "TEXTURE_2D", "RGBA", "UNSIGNED_BYTE", "TEXTURE_MIN_FILTER", "TEXTURE_MAG_FILTER", "NEAREST", "DEPTH_COMPONENT24", "DEPTH_COMPONENT", "UNSIGNED_INT", "TEXTURE_WRAP_S", "TEXTURE_WRAP_T", "CLAMP_TO_EDGE", "FRAMEBUFFER", "DEPTH_ATTACHMENT", "NONE", "FRAMEBUFFER_COMPLETE", "MAX_TEXTURE_SIZE", "TEXTURE0", "TEXTURE1", "UNPACK_FLIP_Y_WEBGL", "LINEAR_MIPMAP_LINEAR", "TEXTURE_MAX_LEVEL", "OUT_OF_MEMORY", "DEPTH_TEST", "LEQUAL", "CULL_FACE", "BLEND", "TRIANGLES", "DEPTH_BUFFER_BIT", "COLOR_BUFFER_BIT", "POLYGON_OFFSET_FILL"];
  const gl: Record<string, unknown> = Object.fromEntries(constants.map((constant, index) => [constant, index + 1]));
  for (const name of ["createProgram", "createShader", "createTexture", "createFramebuffer"]) gl[name] = () => ({ id: id++, kind: name });
  for (const name of ["deleteProgram", "deleteShader", "deleteTexture", "deleteFramebuffer"]) gl[name] = (value: unknown) => { assert.equal(deleted.has(value), false); deleted.add(value); calls.push({ name, args: [value] }); };
  gl.getShaderParameter = gl.getProgramParameter = () => true;
  gl.getUniformLocation = (_shader: unknown, name: string) => name;
  gl.getError = () => options.atlasError ? gl.OUT_OF_MEMORY : 0;
  gl.getParameter = (parameter: unknown) => parameter === gl.MAX_TEXTURE_SIZE ? 8192 : 16;
  gl.getExtension = () => ({ TEXTURE_MAX_ANISOTROPY_EXT: 400, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 401 });
  gl.bindFramebuffer = (_target: unknown, value: unknown) => { framebuffer = value; };
  gl.checkFramebufferStatus = () => options.missingFramebuffer ? -1 : gl.FRAMEBUFFER_COMPLETE;
  gl.drawElements = () => { draws.push(framebuffer); };
  const proxy = new Proxy(gl, { get(target, name: string) { return target[name] ?? ((...args: unknown[]) => calls.push({ name, args })); } });
  // The VM supplies dynamically transpiled constructor/function exports for this GL harness.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exports: Record<string, any> = {};
  const requests: { url: string; signal: AbortSignal }[] = [];
  const queue = new MapClientRequestQueue({ random: () => 0 });
  const png = new Uint8Array(33); png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
  new DataView(png.buffer).setUint32(16, options.sourceWidth ?? 4096); new DataView(png.buffer).setUint32(20, 4096);
  runInNewContext(code, {
    exports, Float32Array, Uint8Array, AbortController, AbortSignal, Date, Blob,
    require: (name: string) => { if (name === "./client-request-queue") return { clientMapRequests: queue }; if (name === "./view-tile-cache") return viewTiles; if (name === "./quad-instances") return quadInstances; assert.equal(name, "./client-3d"); return camera; },
    fetch: async (url: string, input: { signal: AbortSignal }) => {
      requests.push({ url, signal: input.signal });
      const fallback = url.includes("file=manifest") ? Response.json({ revision: "atlas123", width: 4096, height: 4096, missingTextures: [] }) : new Response(png);
      return options.response ? options.response(url, input.signal, fallback) : fallback;
    },
    createImageBitmap: async (_blob: Blob, resize: ImageBitmapOptions) => {
      bitmapOptions.push(resize);
      if (options.decodeDelay) await options.decodeDelay;
      if (options.resizeRejected && resize.resizeWidth) throw new Error("Resize options unsupported");
      const original = options.resizeIgnored || options.resizeRejected;
      return { width: options.bitmapWidth ?? (original ? 4096 : 1024), height: original ? 4096 : 1024, close: () => { bitmapClosed++; } };
    },
    ...(options.canvasFallback ? { OffscreenCanvas: class {
      constructor(public width: number, public height: number) {}
      getContext() { const context = { imageSmoothingEnabled: true, drawImage: (...args: unknown[]) => { resizeDraws.push({ smooth: context.imageSmoothingEnabled, args }); } }; return context; }
      transferToImageBitmap() { return { width: this.width, height: this.height, close: () => { bitmapClosed++; } }; }
    } } : {}),
  });
  const graphics = new exports.MapGraphics(proxy, () => { redraws++; });
  return { graphics, calls, draws, deleted, requests, bitmapOptions, resizeDraws, gl, queue, matrix: exports.directionalShadowMatrix, visible: exports.visibleDrawChunks,
    stats: () => ({ bitmapClosed, redraws }) };
}

test("both orthographic views draw alpha-tested shadow geometry before their textured main pass", () => {
  const h = harness();
  try {
    const chunks = [{ vao: {}, count: 6, x: 1874999, z: -1874999, minY: 64, maxY: 120 }];
    for (const map of ["surface", "isometric"] as const) {
      h.draws.length = 0;
      h.graphics.draw({ ...view, map }, 1280, 720, 2560, 1440, camera.lightingFor("day"), chunks);
      assert.equal(h.draws.length, 3); assert.ok(h.draws[0]); assert.equal(h.draws[1], null); assert.equal(h.draws[2], null);
    }
    const fragments = h.calls.filter(call => call.name === "shaderSource").map(call => String(call.args[1])).filter(source => source.includes("void main") && source.includes("discard"));
    assert.equal(fragments.length, 2, "Cutout textures must clip both the visible surface and its cast shadow");
    assert.ok(h.calls.some(call => call.name === "uniform1f" && call.args[0] === "uShadowReady" && call.args[1] === 1));
  } finally { h.graphics.dispose(); }
  assert.equal(h.calls.filter(call => call.name === "deleteProgram").length,2);
  assert.equal(h.calls.filter(call => call.name === "deleteTexture").length,2);
  assert.equal(h.calls.filter(call => call.name === "deleteFramebuffer").length,1);
});

test("texture upload quarters the source atlas to 16-pixel block textures with nearest resizing, one isolated mip and bounded anisotropy", async () => {
  const h = harness();
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "ready"); assert.equal(h.graphics.revision, "atlas123");
    assert.equal(h.stats().bitmapClosed,1); assert.equal(h.requests.length,2);
    assert.ok(h.requests[1].url.includes("revision=atlas123"));
    assert.ok(h.calls.some(call => call.name === "texParameteri" && call.args[1] === h.gl.TEXTURE_MIN_FILTER && call.args[2] === h.gl.LINEAR_MIPMAP_LINEAR));
    assert.equal(JSON.stringify(h.bitmapOptions), JSON.stringify([{ premultiplyAlpha: "none", colorSpaceConversion: "none", resizeWidth: 1024, resizeHeight: 1024, resizeQuality: "pixelated" }]));
    assert.ok(h.calls.some(call => call.name === "texParameteri" && call.args[1] === h.gl.TEXTURE_MAX_LEVEL && call.args[2] === 1));
    assert.ok(h.calls.some(call => call.name === "texParameterf" && call.args[2] === 4));
    const upload = h.calls.find(call => call.name === "texImage2D" && call.args.length === 6)!;
    assert.equal((upload.args[5] as ImageBitmap).width, 1024); assert.equal((upload.args[5] as ImageBitmap).height, 1024);
    assert.equal(h.graphics.bytes,1024*1024*4*1.25+2048*2048*4);
  } finally { h.graphics.dispose(); }
  assert.ok(h.requests.every(request => request.signal.aborted));
});

test("asset requests hold shared control/data slots through body consumption and release before image decoding", async () => {
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  let finishDecode!: () => void;
  const decodeDelay = new Promise<void>(resolve => { finishDecode = resolve; });
  const h = harness({ decodeDelay, response: async (url, _signal, fallback) => {
    const payload = new Uint8Array(await fallback.arrayBuffer());
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.set(url, controller); controller.enqueue(payload); } }));
  } });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.requests.length, 1); assert.equal(h.queue.stats().active, 1); assert.equal(h.queue.stats().control, 1);
    streams.get(h.requests[0].url)!.close(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.requests.length, 2); assert.equal(h.queue.stats().active, 1); assert.equal(h.queue.stats().control, 0);
    streams.get(h.requests[1].url)!.close(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.bitmapOptions.length, 1); assert.equal(h.queue.stats().active, 0, "Slow image decode must not occupy the map transfer budget");
    finishDecode(); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.graphics.state, "ready");
  } finally { finishDecode(); h.graphics.dispose(); }
});

test("an asset 429 informs the shared queue and cancels its unused response before releasing the slot", async () => {
  let cancelled = 0;
  const h = harness({ response: async () => new Response(new ReadableStream({ cancel() { cancelled++; } }), { status: 429, headers: { "Retry-After": "3" } }) });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "error"); assert.equal(cancelled, 1);
    assert.equal(h.queue.stats().active, 0); assert.equal(h.queue.stats().limitedResponses, 1);
    assert.ok(h.queue.stats().cooldownMs > 2000); assert.equal(h.requests.length, 1);
  } finally { h.graphics.dispose(); }
});

test("chunked asset manifests enforce a measured limit without relying on Content-Length", async () => {
  let cancelled = 0;
  const h = harness({ response: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); }, cancel() { cancelled++; },
  })) });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "error"); assert.equal(cancelled, 1); assert.equal(h.queue.stats().active, 0);
    assert.equal(h.requests.length, 1); assert.equal(h.bitmapOptions.length, 0);
  } finally { h.graphics.dispose(); }
});

test("oversized atlas headers are rejected before reading or decoding their body", async () => {
  let cancelled = 0;
  const h = harness({ response: async (url, _signal, fallback) => url.includes("file=manifest") ? fallback :
    new Response(new ReadableStream({ cancel() { cancelled++; } }), { headers: { "Content-Length": String(32 * 1024 * 1024 + 1) } }) });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "error"); assert.equal(cancelled, 1); assert.equal(h.queue.stats().active, 0);
    assert.equal(h.requests.length, 2); assert.equal(h.bitmapOptions.length, 0);
  } finally { h.graphics.dispose(); }
});

test("renderer disposal cancels both queued asset work and an active unread body", async () => {
  for (const queued of [true, false]) {
    let cancelled = 0;
    const h = harness({ response: async () => new Response(new ReadableStream({ cancel() { cancelled++; } })) });
    const controller = new AbortController();
    const leases = queued ? [await h.queue.acquire("control", controller.signal), await h.queue.acquire("data", controller.signal)] : [];
    try {
      h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.requests.length, queued ? 0 : 1);
      h.graphics.dispose(); await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.queue.stats().pending, 0); assert.equal(h.queue.stats().active, queued ? 2 : 0);
      assert.equal(cancelled, queued ? 0 : 1);
    } finally { for (const lease of leases) lease.release(); h.graphics.dispose(); }
  }
});

test("ignored or rejected bitmap resize options use a bounded nearest canvas fallback", async () => {
  for (const option of [{ resizeIgnored: true }, { resizeRejected: true }]) {
    const h = harness({ ...option, canvasFallback: true });
    try {
      h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.graphics.state, "ready"); assert.equal(h.stats().bitmapClosed, 2);
      assert.equal(h.resizeDraws.length, 1);
      const draw = h.resizeDraws[0] as { smooth: boolean; args: unknown[] };
      assert.equal(draw.smooth, false); assert.deepEqual(draw.args.slice(1), [0, 0, 1024, 1024]);
      assert.equal(h.graphics.bytes, 21 * 1024 * 1024);
    } finally { h.graphics.dispose(); }
  }
});

test("a decoder ignoring resize without a canvas fails instead of charging a smaller GPU atlas", async () => {
  const h = harness({ resizeIgnored: true });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "error"); assert.equal(h.stats().bitmapClosed, 1);
    assert.equal(h.calls.filter(call => call.name === "texImage2D" && call.args.length === 6).length, 0);
    assert.equal(h.graphics.bytes, 4 + 16 * 1024 * 1024);
  } finally { h.graphics.dispose(); }
});

test("original PNG dimensions must match the manifest before a resizing decoder can conceal a mismatch", async () => {
  const h = harness({ sourceWidth: 512 });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "error"); assert.equal(h.bitmapOptions.length, 0);
  } finally { h.graphics.dispose(); }
});

test("a failed texture finalization keeps its attempted allocation in the graphics budget", async () => {
  const h = harness({ atlasError: true });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "error"); assert.equal(h.stats().bitmapClosed, 1);
    assert.equal(h.graphics.bytes, 21 * 1024 * 1024);
  } finally { h.graphics.dispose(); }
});

test("invalid atlas dimensions release decoded pixels and fail closed without marking textures ready", async () => {
  const h = harness({ bitmapWidth: 512 });
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state,"error"); assert.equal(h.stats().bitmapClosed,1); assert.equal(h.graphics.revision,"");
  } finally { h.graphics.dispose(); }
});

test("shadow projections remain orthogonal and finite with vertical sunlight and world-border coordinates", () => {
  const h = harness({ missingFramebuffer: true });
  try {
    for (const light of [[0,1,0],camera.lightingFor("day").direction,camera.lightingFor("night").direction]) {
      const matrix = h.matrix(view,1280,720,light,-64,320) as Float32Array;
      assert.ok([...matrix].every(Number.isFinite));
      const right = [matrix[0],matrix[4],matrix[8]], up = [matrix[1],matrix[5],matrix[9]], depth = [matrix[2],matrix[6],matrix[10]];
      assert.ok(Math.hypot(...right)>0 && Math.hypot(...up)>0);
      assert.ok(Math.abs(right.reduce((sum,v,i)=>sum+v*up[i],0))<1e-10);
      assert.ok(Math.abs(depth.reduce((sum,v,i)=>sum+v*up[i],0))<1e-10);
      assert.deepEqual(matrix,h.matrix({...view,x:0,z:0},1280,720,light,-64,320));
    }
    h.graphics.draw(view,1280,720,1280,720,camera.lightingFor("day"),[{vao:{},count:6,x:1874999,z:-1874999,minY:64,maxY:100}]);
    assert.deepEqual(h.draws,[null,null],"Framebuffer failure must leave opaque and translucent main rendering available");
  } finally { h.graphics.dispose(); }
});

test("main passes skip offscreen low terrain while tall visible structures and offscreen shadow casters remain", () => {
  const h = harness();
  try {
    const cameraView = { ...view, x:0, y:64, z:0, yaw:0, pitch:45, zoom:0 };
    const nearby = { vao:{}, count:6, x:0, z:0, minY:64, maxY:65 };
    const low = { vao:{}, count:6, x:0, z:10, minY:64, maxY:65 };
    const tall = { ...low, vao:{}, maxY:300 };
    assert.deepEqual(Array.from(h.visible(cameraView,128,128,[nearby,low,tall])), [nearby,tall]);
    h.graphics.draw(cameraView,128,128,128,128,camera.lightingFor("day"),[nearby,low,tall]);
    assert.equal(h.draws.filter(Boolean).length,3,"The offscreen caster must still participate in the shadow pass");
    assert.equal(h.draws.filter(value=>value===null).length,4,"Only two visible chunks enter each main pass");
    assert.deepEqual(Array.from(h.visible({...cameraView,map:"surface"},128,128,[nearby,low,tall])),[nearby],"Top-down visibility must ignore structure altitude");
  } finally { h.graphics.dispose(); }
});

test("main-pass culling retains protruding models at viewport edges and stays precise at world borders", () => {
  const h = harness();
  try {
    const cameraView = { ...view, x:-1, y:64, z:0, map:"surface", zoom:0 };
    const edge = { vao:{}, count:6, x:2, z:0, minY:64, maxY:65 };
    assert.equal(h.visible(cameraView,128,128,[edge]).length,1,"A model extending two blocks beyond its chunk intersects the screen");
    assert.equal(h.visible({...cameraView,x:-3},128,128,[edge]).length,0);
    for (const shift of [-29_999_984,29_999_984]) {
      assert.equal(h.visible({...cameraView,x:cameraView.x+shift,z:shift},128,128,[{...edge,x:edge.x+shift/16,z:shift/16}]).length,1);
    }
  } finally { h.graphics.dispose(); }
});
