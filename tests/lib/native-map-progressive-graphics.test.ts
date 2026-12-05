import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as camera from "../../src/lib/native-map/client-3d.ts";
import * as instances from "../../src/lib/native-map/quad-instances.ts";
import * as viewTiles from "../../src/lib/native-map/view-tile-cache.ts";
import { MapClientRequestQueue } from "../../src/lib/native-map/client-request-queue.ts";

const code = ts.transpileModule(readFileSync(new URL("../../src/lib/native-map/map-graphics.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const view: camera.View3D = { x: 0, y: 64, z: 0, zoom: -5, yaw: 45, pitch: 55, map: "isometric" };
const options = { key: "authorized-world:assets:source:1", view, width: 320, height: 200, pixelWidth: 640, pixelHeight: 400, light: camera.lightingFor("day") };
const cachedFrame = (update: Partial<viewTiles.CachedViewFrame> = {}): viewTiles.CachedViewFrame => ({ view, width: 1024, height: 768, pixelWidth: 1024, pixelHeight: 768, binding: "viewer:world:assets:source:day", ...update });
type Resource = { id: number; kind: string };

function harness(fault: { noFloat?: boolean; failFramebuffer?: number; memoryError?: boolean; cacheProgramError?: boolean } = {}) {
  let next = 1, bound: Resource | null = null, shader: Resource | null = null, active = 0, frames = 0;
  const deleted = new Set<Resource>(), attachments = new Map<Resource, Map<number, Resource | null>>(), textures = new Map<number, Resource | null>(), framebufferNumbers = new Map<Resource, number>();
  const shaders = new Map<Resource, string>(), programs = new Map<Resource, Resource[]>(), samplers = new Map<Resource, Map<string, number>>();
  const calls: { name: string; args: unknown[]; framebuffer: Resource | null }[] = [];
  const constants = ["VERTEX_SHADER", "FRAGMENT_SHADER", "COMPILE_STATUS", "LINK_STATUS", "TEXTURE_2D", "RGBA", "RGBA8", "RGBA16F", "HALF_FLOAT", "UNSIGNED_BYTE", "TEXTURE_MIN_FILTER", "TEXTURE_MAG_FILTER", "NEAREST", "DEPTH_COMPONENT24", "DEPTH_COMPONENT", "UNSIGNED_INT", "TEXTURE_WRAP_S", "TEXTURE_WRAP_T", "CLAMP_TO_EDGE", "FRAMEBUFFER", "DEPTH_ATTACHMENT", "COLOR_ATTACHMENT0", "COLOR_ATTACHMENT1", "NONE", "FRAMEBUFFER_COMPLETE", "MAX_TEXTURE_SIZE", "MAX_DRAW_BUFFERS", "MAX_COLOR_ATTACHMENTS", "MAX_VERTEX_ATTRIBS", "DEPTH_TEST", "LEQUAL", "CULL_FACE", "BLEND", "TRIANGLES", "POLYGON_OFFSET_FILL", "SCISSOR_TEST", "SRC_ALPHA", "ONE_MINUS_SRC_ALPHA"];
  const gl: Record<string, unknown> = Object.fromEntries(constants.map((name, i) => [name, i + 100]));
  Object.assign(gl, { NO_ERROR: 0, COLOR_BUFFER_BIT: 1, DEPTH_BUFFER_BIT: 2, TEXTURE0: 1000, TEXTURE1: 1001 });
  for (const name of ["createProgram", "createShader", "createTexture", "createFramebuffer"]) gl[name] = () => {
    const resource = { id: next++, kind: name }; if (name === "createFramebuffer") framebufferNumbers.set(resource, ++frames);
    calls.push({ name, args: [resource], framebuffer: bound }); return resource;
  };
  for (const name of ["deleteProgram", "deleteShader", "deleteTexture", "deleteFramebuffer"]) gl[name] = (value: Resource) => {
    assert.ok(!deleted.has(value), "A GPU handle is disposed exactly once"); deleted.add(value); calls.push({ name, args: [value], framebuffer: bound });
  };
  gl.getShaderParameter = (shader: Resource) => !(fault.cacheProgramError && shaders.get(shader)?.includes("vTileUV"));
  gl.getProgramParameter = () => true;
  gl.shaderSource = (value: Resource, source: string) => shaders.set(value, source);
  gl.attachShader = (value: Resource, child: Resource) => programs.set(value, [...programs.get(value) || [], child]);
  gl.getUniformLocation = (value: Resource, name: string) => ({ program: value, name });
  gl.uniform1i = (location: { program: Resource; name: string }, value: number) => {
    let values = samplers.get(location.program); if (!values) { values = new Map(); samplers.set(location.program, values); } values.set(location.name, value);
    calls.push({ name: "uniform1i", args: [location.name, value], framebuffer: bound });
  };
  gl.getError = () => fault.memoryError ? 1285 : 0;
  gl.getParameter = (value: number) => value === gl.MAX_TEXTURE_SIZE ? 8192 : 16;
  gl.getExtension = (name: string) => name === "EXT_color_buffer_float" && fault.noFloat ? null : {};
  gl.checkFramebufferStatus = () => bound && framebufferNumbers.get(bound) === fault.failFramebuffer ? -1 : gl.FRAMEBUFFER_COMPLETE;
  gl.isContextLost = () => false;
  gl.bindFramebuffer = (_target: number, value: Resource | null) => { bound = value; calls.push({ name: "bindFramebuffer", args: [value], framebuffer: bound }); };
  gl.framebufferTexture2D = (_target: number, attachment: number, _texture: number, value: Resource | null) => {
    assert.ok(bound); let values = attachments.get(bound); if (!values) { values = new Map(); attachments.set(bound, values); } values.set(attachment, value);
    calls.push({ name: "framebufferTexture2D", args: [attachment, value], framebuffer: bound });
  };
  gl.activeTexture = (unit: number) => { active = unit - Number(gl.TEXTURE0); };
  gl.bindTexture = (_target: number, value: Resource | null) => { textures.set(active, value); };
  gl.useProgram = (value: Resource) => { shader = value; };
  const draw = (name: string) => (...args: unknown[]) => {
    assert.ok(shader);
    const source = (programs.get(shader) || []).map(value => shaders.get(value)).join("\n");
    for (const match of source.matchAll(/uniform (?:highp )?sampler2D (\w+)/g)) {
      const unit = samplers.get(shader)?.get(match[1]) ?? 0, texture = textures.get(unit);
      if (texture && bound) assert.ok(![...attachments.get(bound)?.values() || []].includes(texture), `Texture feedback for ${match[1]}`);
    }
    calls.push({ name, args, framebuffer: bound });
  };
  gl.drawArrays = draw("drawArrays"); gl.drawElements = draw("drawElements"); gl.drawElementsInstanced = draw("drawElementsInstanced");
  const proxy = new Proxy(gl, { get(target, name: string) { return target[name] ?? ((...args: unknown[]) => calls.push({ name, args, framebuffer: bound })); } });
  // Runtime exports are compiled specifically for this instrumented GL context.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exports: Record<string, any> = {};
  runInNewContext(code, { exports, Float32Array, Uint8Array, AbortController, AbortSignal, Date, Blob,
    require: (name: string) => name === "./client-request-queue" ? { clientMapRequests: new MapClientRequestQueue() } : name === "./view-tile-cache" ? viewTiles : name === "./client-3d" ? camera : instances });
  const graphics = new exports.MapGraphics(proxy, () => {}); graphics.state = "ready"; graphics.revision = "asset-revision";
  const chunk = (x = 0, z = 0) => ({ vao: { id: next++, kind: "vao" }, x, z, minY: 64, maxY: 80, count: 6 });
  return { graphics, gl, calls, deleted, chunk, exports };
}

test("completed 512px tiles reuse adjacent zoom levels but reject rotated or unauthorized views", () => {
  const h = harness();
  try {
    const base = h.graphics.bytes, source = cachedFrame();
    assert.equal(h.graphics.cacheCompletedView(source, 64 * 1024 * 1024, 10), true);
    assert.equal(h.graphics.viewCacheBytes, 1024 * 768 * 4);
    assert.equal(h.graphics.bytes, base + h.graphics.viewCacheBytes);
    const copies = () => h.calls.filter(call => call.name === "copyTexSubImage2D").length;
    assert.equal(copies(), 4);
    assert.equal(h.graphics.cacheCompletedView(source, 64 * 1024 * 1024, 11), true); assert.equal(copies(), 4);
    assert.equal(h.graphics.drawCachedView(cachedFrame({ view: { ...view, zoom: view.zoom + .5 } }), 12), true);
    assert.equal(h.graphics.viewCacheStats.hits, 1);
    assert.equal(h.graphics.drawCachedView(cachedFrame({ view: { ...view, yaw: view.yaw + 1 } }), 13), false);
    assert.equal(h.graphics.drawCachedView(cachedFrame({ binding: "another-viewer" }), 14), false);
    assert.equal(h.graphics.drawCachedView(cachedFrame({ binding: "new-source-revision" }), 15), false);
    h.graphics.invalidateFrame(); assert.equal(h.graphics.viewCacheBytes, 0); assert.equal(h.graphics.bytes, base);
  } finally { h.graphics.dispose(); }
});

function previewFrame(update: Partial<viewTiles.CachedViewFrame> = {}): viewTiles.CachedViewFrame {
  return cachedFrame({ view: options.view, width: options.width, height: options.height,
    pixelWidth: options.pixelWidth, pixelHeight: options.pixelHeight, ...update });
}

test("incomplete progressive pixels survive residency reset but never claim complete terrain coverage", () => {
  const h = harness(), source = previewFrame();
  try {
    h.graphics.beginProgressive(options);
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 1), false, "Unresolved pixels are not a preview");
    h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    const before = h.graphics.bytes;
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 2), true);
    assert.equal(h.graphics.bytes, before + 640 * 400 * 4);
    assert.equal(h.graphics.viewCacheStats.frames, 0); assert.equal(h.graphics.viewCacheStats.tiles, 0);
    assert.equal(h.graphics.viewCacheStats.previewBytes, 640 * 400 * 4);
    assert.equal(h.graphics.viewCachePending, false);
    assert.equal(h.graphics.drawCachedView(source, 3), false);
    assert.equal(h.graphics.drawCachedView(source, 3, false), false, "Even partial complete-view reuse excludes unresolved sky");
    h.graphics.resetProgressive();
    assert.equal(h.graphics.viewCacheBytes, 640 * 400 * 4);
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 4), false, "Resident output must never recapture its own underlay");
  } finally { h.graphics.dispose(); }
});

test("pan preview is drawn after clear and before fresh opaque geometry and transparent water", () => {
  const h = harness(), source = previewFrame();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 1), true);
    const target = { ...source, view: { ...source.view, x: source.view.x + 12, zoom: source.view.zoom + .25 } };
    const start = h.calls.length;
    h.graphics.draw(target.view, target.width, target.height, target.pixelWidth, target.pixelHeight, options.light, [h.chunk()], { frame: target, now: 2 });
    const calls = h.calls.slice(start).filter(call => call.framebuffer === null);
    const clear = calls.findIndex(call => call.name === "clear"), preview = calls.findIndex(call => call.name === "drawArrays");
    const geometry = calls.map((call, index) => call.name === "drawElements" ? index : -1).filter(index => index >= 0);
    assert.ok(clear >= 0 && clear < preview && preview < geometry[0] && geometry[0] < geometry[1]);
    assert.ok(calls.slice(preview + 1, geometry[0]).some(call => call.name === "enable" && call.args[0] === h.gl.DEPTH_TEST));
    assert.ok(calls.slice(geometry[0] + 1, geometry[1]).some(call => call.name === "enable" && call.args[0] === h.gl.BLEND));
    assert.equal(h.graphics.viewCacheStats.previewHits, 1); assert.equal(h.graphics.viewCacheStats.hits, 0);
    const after = h.calls.length;
    h.graphics.draw(target.view, target.width, target.height, target.pixelWidth, target.pixelHeight, options.light, [h.chunk()], undefined);
    assert.equal(h.calls.slice(after).filter(call => call.name === "drawArrays").length, 0, "An exact redraw does not retain an implicit underlay");
  } finally { h.graphics.dispose(); }
});

test("partial preview rejects rotation, altered source binding and mismatched render parameters", () => {
  const h = harness(), source = previewFrame();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 1), true);
    for (const target of [
      { ...source, view: { ...source.view, yaw: source.view.yaw + .001 } },
      { ...source, view: { ...source.view, pitch: source.view.pitch + .001 } },
      { ...source, binding: "new-authority-or-world-or-source-or-light" },
    ]) {
      const start = h.calls.length;
      h.graphics.draw(target.view, target.width, target.height, target.pixelWidth, target.pixelHeight, options.light, [h.chunk()], { frame: target, now: 2 });
      assert.equal(h.calls.slice(start).filter(call => call.name === "drawArrays").length, 0);
    }
    const start = h.calls.length;
    h.graphics.draw({ ...source.view, x: source.view.x + 1 }, source.width, source.height, source.pixelWidth, source.pixelHeight, options.light, [h.chunk()], { frame: source, now: 3 });
    assert.equal(h.calls.slice(start).filter(call => call.name === "drawArrays").length, 0);
    assert.equal(h.graphics.viewCacheStats.previewHits, 0);
  } finally { h.graphics.dispose(); }
});

test("progress preview uses GPU copies capped at 4MiB and reuses bounded texture allocations", () => {
  const h = harness(), source = previewFrame({ width: 4096, height: 2048, pixelWidth: 4096, pixelHeight: 2048 });
  try {
    h.graphics.beginProgressive({ ...options, ...source }); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    const start = h.calls.length;
    assert.equal(h.graphics.cacheProgressView(source, 8 * 1024 * 1024, 1), true);
    const copies = h.calls.slice(start).filter(call => call.name === "copyTexSubImage2D");
    assert.ok(copies.every(call => call.framebuffer !== null), "Owned output avoids drawing-buffer discard");
    assert.ok(copies.reduce((bytes, call) => bytes + Number(call.args[6]) * Number(call.args[7]) * 4, 0) <= 4 * 1024 * 1024);
    assert.equal(h.graphics.viewCacheBytes, 4 * 1024 * 1024);
    const beforeRefresh = h.calls.length;
    assert.equal(h.graphics.cacheProgressView(source, 8 * 1024 * 1024, 501), true);
    assert.equal(h.calls.slice(beforeRefresh).filter(call => call.name === "createTexture").length, 0);
    assert.ok(!h.calls.some(call => call.name === "readPixels"), "No CPU framebuffer readback");
    h.graphics.trimViewCache(3 * 1024 * 1024); assert.equal(h.graphics.viewCacheBytes, 0);
  } finally { h.graphics.dispose(); }
});

test("preview never captures composited water and remains separate from completed frame transitions", () => {
  const h = harness(), source = previewFrame();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 1), true);
    const before = h.calls.length;
    h.graphics.appendProgressiveTransparent([h.chunk()]); h.graphics.presentProgressive();
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 2), false);
    assert.equal(h.calls.slice(before).filter(call => call.name === "copyTexSubImage2D").length, 0);
    assert.equal(h.graphics.cacheCompletedView(source, 4 * 1024 * 1024, 3), true);
    assert.equal(h.graphics.viewCacheStats.previewBytes, 0); assert.equal(h.graphics.viewCacheStats.frames, 1);
    assert.equal(h.graphics.drawCachedView(source, 4), true);
  } finally { h.graphics.dispose(); }
});

test("failed optional preview allocation and recopy release all textures and leave progressive rendering usable", () => {
  for (const existing of [false, true]) {
    const fault = { memoryError: false }, h = harness(fault), source = previewFrame();
    try {
      h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
      const base = h.graphics.bytes;
      if (existing) assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 1), true);
      fault.memoryError = true;
      assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 2), false);
      assert.equal(h.graphics.viewCacheBytes, 0); assert.equal(h.graphics.bytes, base);
      fault.memoryError = false; h.graphics.presentProgressive();
      assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 3), true);
      h.graphics.invalidateFrame(); assert.equal(h.graphics.viewCacheBytes, 0);
      const deleted = h.deleted.size; h.graphics.clearViewCache(); assert.equal(h.deleted.size, deleted);
    } finally { h.graphics.dispose(); }
  }
});

test("unsupported preview shaders fall back to fresh geometry without masking the actual map", () => {
  const h = harness({ cacheProgramError: true }), source = previewFrame();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    assert.equal(h.graphics.cacheProgressView(source, 4 * 1024 * 1024, 1), true);
    const start = h.calls.length;
    h.graphics.draw(source.view, source.width, source.height, source.pixelWidth, source.pixelHeight, options.light, [h.chunk()], { frame: source, now: 2 });
    assert.equal(h.graphics.viewCacheBytes, 0); assert.equal(h.graphics.state, "ready");
    assert.equal(h.calls.slice(start).filter(call => call.name === "drawElements" && call.framebuffer === null).length, 2);
  } finally { h.graphics.dispose(); }
});

test("cache capture copies at most 4MiB per frame and resumes without duplicating textures", () => {
  const h = harness();
  try {
    const frame = cachedFrame({ width: 2048, height: 1024, pixelWidth: 2048, pixelHeight: 1024 });
    assert.equal(h.graphics.cacheCompletedView(frame, 64 * 1024 * 1024, 10), false);
    assert.equal(h.graphics.viewCachePending, true); assert.equal(h.graphics.viewCacheBytes, 4 * 1024 * 1024);
    assert.equal(h.graphics.drawCachedView(frame, 11), false, "Incomplete tile coverage cannot replace the actual renderer");
    assert.equal(h.graphics.cacheCompletedView(frame, 64 * 1024 * 1024, 12), true);
    assert.equal(h.graphics.viewCachePending, false); assert.equal(h.graphics.viewCacheBytes, 8 * 1024 * 1024);
    assert.equal(h.calls.filter(call => call.name === "copyTexSubImage2D").length, 8);
    assert.equal(h.graphics.drawCachedView(frame, 13), true);
    h.graphics.trimViewCache(0); assert.equal(h.graphics.viewCacheBytes, 0);
  } finally { h.graphics.dispose(); }
});

test("raster resize preserves low-resolution tiles and magnified reuse never enables smoothing", () => {
  const h = harness();
  try {
    const source = cachedFrame({ view: { ...view, zoom: 3 }, width: 800, height: 600, pixelWidth: 800, pixelHeight: 600 });
    assert.equal(h.graphics.cacheCompletedView(source, 64 * 1024 * 1024, 1), true);
    const bytes = h.graphics.viewCacheBytes, copies = h.calls.filter(call => call.name === "copyTexSubImage2D").length;
    h.graphics.invalidateDrawingBuffer();
    assert.equal(h.graphics.viewCacheBytes, bytes, "Resizing output must not evict compatible terrain tiles");
    const target = { ...source, view: { ...source.view, zoom: 8 }, pixelWidth: 25, pixelHeight: 18 };
    const before = h.calls.length;
    assert.equal(h.graphics.drawCachedView(target, 2), true);
    assert.equal(h.calls.filter(call => call.name === "copyTexSubImage2D").length, copies, "A zoomed cache hit requires no recapture");
    const filters = h.calls.slice(before).filter(call => call.name === "texParameteri" && call.args[1] === h.gl.TEXTURE_MIN_FILTER);
    assert.ok(filters.length > 0); assert.ok(filters.every(call => call.args[2] === h.gl.NEAREST));
    assert.ok(h.calls.some(call => call.name === "texParameteri" && call.args[1] === h.gl.TEXTURE_MAG_FILTER && call.args[2] === h.gl.NEAREST));
    h.graphics.invalidateAssets();
    assert.equal(h.graphics.viewCacheBytes, 0, "Changed assets still invalidate every cached pixel");
  } finally { h.graphics.dispose(); }
});

test("pan histories jointly cover a viewport and optional caches obey an absolute shared allowance", () => {
  const h = harness();
  try {
    const base = cachedFrame({ view: { ...view, map: "surface", yaw: 0, pitch: 90, zoom: 0 }, width: 512, height: 512, pixelWidth: 512, pixelHeight: 512 });
    const left = { ...base, view: { ...base.view, x: -64 } }, right = { ...base, view: { ...base.view, x: 64 } };
    assert.equal(h.graphics.cacheCompletedView(left, 2 * 1024 * 1024, 1), true);
    assert.equal(h.graphics.cacheCompletedView(right, 2 * 1024 * 1024, 2), true);
    assert.equal(h.graphics.drawCachedView(base, 3), true, "Two overlapping complete captures jointly cover the pan target");
    h.graphics.cacheCompletedView({ ...base, view: { ...base.view, x: 128 } }, 2 * 1024 * 1024, 4);
    assert.equal(h.graphics.viewCacheStats.frames, 2); assert.equal(h.graphics.viewCacheBytes, 2 * 1024 * 1024);
    h.graphics.trimViewCache(1024 * 1024); assert.equal(h.graphics.viewCacheStats.frames, 1);
  } finally { h.graphics.dispose(); }
});

test("native-detail replacement fades from the preview for 160ms and respects reduced motion", () => {
  const h = harness();
  try {
    const old = cachedFrame(), target = cachedFrame({ view: { ...view, zoom: view.zoom + .5 } });
    h.graphics.cacheCompletedView(old, 64 * 1024 * 1024, 1);
    assert.equal(h.graphics.drawCachedView(target, 10), true);
    h.graphics.cacheCompletedView(target, 64 * 1024 * 1024, 20);
    assert.equal(h.graphics.blendCachedView(target, 20), true);
    assert.equal(h.graphics.blendCachedView(target, 100), true);
    assert.ok(h.calls.some(call => call.name === "uniform1f" && call.args[1] === .5));
    assert.equal(h.graphics.blendCachedView(target, 180), false);
    h.graphics.drawCachedView(old, 200);
    const target2 = cachedFrame({ view: { ...view, zoom: view.zoom + .75 } });
    h.graphics.drawCachedView(target2, 201); h.graphics.cacheCompletedView(target2, 64 * 1024 * 1024, 202);
    assert.equal(h.graphics.blendCachedView(target2, 203, true), false);
  } finally { h.graphics.dispose(); }
});

test("failed optional cache allocation disposes new tiles without consuming the terrain budget", () => {
  const h = harness({ memoryError: true });
  try {
    const before = h.graphics.bytes;
    assert.equal(h.graphics.cacheCompletedView(cachedFrame(), 64 * 1024 * 1024, 1), false);
    assert.equal(h.graphics.viewCacheBytes, 0); assert.equal(h.graphics.bytes, before); assert.equal(h.graphics.viewCachePending, false);
    h.graphics.clearViewCache(); assert.equal(h.graphics.viewCacheStats.frames, 0, "Empty failed captures must be removed when authority is revoked");
  } finally { h.graphics.dispose(); }
});

test("an unsupported cache shader falls back to terrain rendering without interrupting the frame", () => {
  const h = harness({ cacheProgramError: true });
  try {
    h.graphics.cacheCompletedView(cachedFrame(), 64 * 1024 * 1024, 1);
    assert.equal(h.graphics.drawCachedView(cachedFrame(), 2), false);
    assert.equal(h.graphics.viewCacheBytes, 0); assert.equal(h.graphics.state, "ready");
    h.graphics.draw(view, 1024, 768, 1024, 768, camera.lightingFor("day"), [h.chunk()]);
    assert.ok(h.calls.some(call => call.name === "drawElements"));
    assert.equal(h.graphics.cacheCompletedView(cachedFrame(), 64 * 1024 * 1024, 3), false);
  } finally { h.graphics.dispose(); }
});

test("tiny captures stay bounded by eight frames and 256 tiles, not bytes alone", () => {
  const h = harness();
  try {
    for (let frame = 0; frame < 12; frame++) {
      const input = cachedFrame({ width: 1, height: 32768, pixelWidth: 1, pixelHeight: 32768, view: { ...view, x: frame } });
      for (let step = 0; step < 16; step++) h.graphics.cacheCompletedView(input, 64 * 1024 * 1024, frame * 100 + step);
      assert.ok(h.graphics.viewCacheStats.frames <= 8); assert.ok(h.graphics.viewCacheStats.tiles <= 256);
    }
  } finally { h.graphics.dispose(); }
});

test("full resolution materials and shadow accumulate without replay or feedback; every resolve relights retained pixels", () => {
  const h = harness();
  try {
    const base = h.graphics.bytes;
    assert.equal(h.graphics.beginProgressive(options), true);
    assert.equal(h.graphics.bytes, base + 640 * 400 * 24);
    assert.equal(h.graphics.beginProgressive(options), false);
    const clears = h.calls.filter(call => call.name === "clear").length;
    h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    h.graphics.appendProgressiveOpaque([h.chunk(1, 0)]); h.graphics.resolveProgressive(); h.graphics.presentProgressive();
    assert.equal(h.calls.filter(call => call.name === "clear").length, clears, "Old depth/material survives additions");
    assert.equal(h.calls.filter(call => call.name === "drawElements").length, 4, "Only two new chunks enter shadow and material, with no old replay");
    assert.equal(h.calls.filter(call => call.name === "drawArrays" && call.framebuffer).length, 2, "Each new caster relights every old opaque pixel");
    assert.equal(h.calls.filter(call => call.name === "drawArrays" && !call.framebuffer).length, 2);
    assert.ok(!h.calls.some(call => call.name === "blitFramebuffer"), "AA default framebuffer uses a pixel-exact texture present");
    assert.ok(h.calls.some(call => call.name === "texImage2D" && call.args[2] === h.gl.RGBA16F && call.args[3] === 640 && call.args[4] === 400));
  } finally { h.graphics.dispose(); }
});

test("opaque depth is preserved through globally ordered alpha batches and cannot be overwritten by later resolve", () => {
  const h = harness();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive();
    h.graphics.appendProgressiveTransparent([h.chunk(-2, -2)]);
    h.graphics.appendProgressiveTransparent([h.chunk(0, 0)]); h.graphics.presentProgressive();
    const draws = h.calls.filter(call => call.name === "drawElements").length;
    assert.throws(() => h.graphics.appendProgressiveTransparent([h.chunk(-1, -1)]), /order/);
    assert.throws(() => h.graphics.appendProgressiveOpaque([h.chunk()]), /cannot follow/);
    assert.throws(() => h.graphics.resolveProgressive(), /erase/);
    assert.equal(h.calls.filter(call => call.name === "drawElements").length, draws);
    assert.ok(h.calls.some(call => call.name === "depthMask" && call.args[0] === false && call.framebuffer));
  } finally { h.graphics.dispose(); }
});

test("same-epoch authorization waiting hides only the default buffer and resume retains GPU targets", () => {
  const h = harness();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive();
    const bytes = h.graphics.bytes, disposed = h.deleted.size, before = h.calls.length;
    h.graphics.hideProgressive();
    assert.equal(h.graphics.bytes, bytes); assert.equal(h.deleted.size, disposed);
    assert.ok(h.calls.slice(before).filter(call => call.name === "clear").every(call => call.framebuffer === null));
    assert.equal(h.graphics.beginProgressive(options), false); h.graphics.presentProgressive();
    assert.equal(h.deleted.size, disposed);
    h.graphics.resetProgressive(); assert.equal(h.graphics.progressiveKey, null);
    assert.throws(() => h.graphics.presentProgressive(), /epoch/);
  } finally { h.graphics.dispose(); }
});

test("late discovery restarts alpha composition while preserving every previously captured opaque pixel", () => {
  const h = harness();
  try {
    h.graphics.beginProgressive(options); h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive();
    h.graphics.appendProgressiveTransparent([h.chunk(2, 2)]);
    const clears = h.calls.filter(call => call.name === "clear").length, deleted = h.deleted.size, bytes = h.graphics.bytes;
    h.graphics.reopenProgressiveOpaque();
    assert.throws(() => h.graphics.presentProgressive(), /resolved/);
    h.graphics.appendProgressiveOpaque([h.chunk(-1, -1)]); h.graphics.resolveProgressive();
    h.graphics.appendProgressiveTransparent([h.chunk(-2, -2)]); h.graphics.appendProgressiveTransparent([h.chunk(2, 2)]); h.graphics.presentProgressive();
    assert.equal(h.deleted.size, deleted); assert.equal(h.graphics.bytes, bytes);
    assert.equal(h.calls.filter(call => call.name === "clear").length, clears, "Only the lighting resolve replaces the old alpha output");
  } finally { h.graphics.dispose(); }
});

test("camera, size, light, asset and caller authorization generations invalidate all progressive pixels", () => {
  const h = harness();
  try {
    h.graphics.beginProgressive(options);
    for (const changed of [{ ...options, view: { ...view, yaw: 90 } }, { ...options, pixelWidth: 800 },
      { ...options, light: camera.lightingFor("night") }, { ...options, key: "new-auth-and-revision" }]) {
      const old = h.deleted.size; assert.equal(h.graphics.beginProgressive(changed), true); assert.equal(h.deleted.size - old, 6);
    }
    h.graphics.revision = "new-atlas"; assert.throws(() => h.graphics.presentProgressive(), /epoch/);
    assert.equal(h.graphics.beginProgressive(options), true);
    h.graphics.invalidateFrame(); assert.equal(h.graphics.progressiveKey, null);
  } finally { h.graphics.dispose(); }
});

test("float framebuffer or allocation failures are explicit and release all partial allocations", () => {
  for (const fault of [{ noFloat: true }, { failFramebuffer: 2 }, { failFramebuffer: 3 }, { memoryError: true }]) {
    const h = harness(fault);
    try {
      const base = h.graphics.bytes;
      assert.throws(() => h.graphics.beginProgressive(options));
      assert.equal(h.graphics.bytes, base); assert.equal(h.graphics.progressiveKey, null);
      const textures = h.calls.filter(call => call.name === "createTexture").map(call => call.args[0] as Resource);
      assert.ok(textures.slice(2).every(value => h.deleted.has(value)));
      h.graphics.draw(view, 320, 200, 640, 400, options.light, [h.chunk()]);
      assert.ok(h.calls.some(call => call.name === "drawElements" && call.framebuffer === null), "Existing close renderer remains available");
    } finally { h.graphics.dispose(); }
  }
});

test("frame and allocation bounds reject work before a draw or oversized GPU allocation", () => {
  const h = harness();
  try {
    const before = h.calls.filter(call => call.name === "createTexture").length;
    assert.throws(() => h.graphics.beginProgressive({ ...options, pixelWidth: 16384, pixelHeight: 16384 }), /budget/);
    assert.equal(h.calls.filter(call => call.name === "createTexture").length, before);
    h.graphics.beginProgressive(options);
    const draws = h.calls.filter(call => call.name.startsWith("drawElements")).length;
    assert.throws(() => h.graphics.appendProgressiveOpaque([{ ...h.chunk(), count: 6_000_003 }]), /budget/);
    assert.equal(h.calls.filter(call => call.name.startsWith("drawElements")).length, draws);
    assert.throws(() => h.graphics.appendProgressiveTransparent([h.chunk()]), /resolved/);
    h.graphics.resolveProgressive();
    assert.throws(() => h.graphics.appendProgressiveTransparent([{ ...h.chunk(), count: 12_000_003 }]), /budget/);
  } finally { h.graphics.dispose(); }
});

test("actual uploaded orthographic matrix reconstructs camera-relative coordinates near world borders", () => {
  const h = harness();
  try {
    for (const map of ["surface", "isometric"] as const) for (const zoom of [-6, 2, 8]) for (const yaw of [0, 45, 179]) {
      const matrix = camera.cameraMatrix({ ...view, map, zoom, yaw, x: 29999980, z: -29999980 }, 1280, 720);
      const inverse = h.exports.inverseMapCamera(matrix) as Float32Array;
      for (const point of [[0, 0, 0], [30, 42, -100], [-9000, -2050, 8000]]) {
        const multiply = (m: Float32Array, p: number[]) => [0, 1, 2].map(row => m[row] * p[0] + m[4 + row] * p[1] + m[8 + row] * p[2]);
        const restored = multiply(inverse, multiply(matrix, point));
        restored.forEach((value, axis) => assert.ok(Math.abs(value - point[axis]) < .002));
      }
    }
  } finally { h.graphics.dispose(); }
});

test("large frames retain one-pass rendering when the reserved graphics allowance can contain them", () => {
  const h = harness();
  try {
    const base = h.graphics.bytes;
    h.graphics.beginProgressive({ ...options, pixelWidth: 3840, pixelHeight: 2160 });
    assert.equal(h.graphics.progressiveTileCount, 1);
    assert.equal(h.graphics.bytes - base, 3840 * 2160 * 24);
    h.graphics.resolveProgressive();
    assert.equal(h.graphics.advanceProgressiveTile(), false);
    assert.equal(h.calls.filter(call => call.name === "copyTexSubImage2D").length, 0);
  } finally { h.graphics.dispose(); }
});

test("large progressive frames reuse bounded tiles under memory pressure and preserve exact edge pixels in the completed canvas", () => {
  const h = harness(), frame = { ...options, pixelWidth: 2050, pixelHeight: 1030 };
  try {
    const base = h.graphics.bytes;
    h.graphics.beginProgressive({ ...frame, maxBytes: base + 2050 * 1030 * 4 + 1024 * 1024 * 24 });
    assert.equal(h.graphics.progressiveTileCount, 6);
    assert.equal(h.graphics.bytes - base, 2050 * 1030 * 4 + 1024 * 1024 * 24);
    const allocations = h.calls.filter(call => call.name === "texImage2D").length;
    for (let tile = 0; tile < 6; tile++) {
      assert.equal(h.graphics.progressiveTileIndex, tile);
      h.graphics.appendProgressiveOpaque([h.chunk()]); h.graphics.resolveProgressive();
      h.graphics.appendProgressiveTransparent([h.chunk()]); h.graphics.presentProgressive();
      assert.equal(h.graphics.advanceProgressiveTile(), tile < 5);
    }
    assert.equal(h.calls.filter(call => call.name === "texImage2D").length, allocations, "Tile advancement must reuse every GPU allocation");
    const copies = h.calls.filter(call => call.name === "copyTexSubImage2D");
    assert.deepEqual(copies.at(-1)?.args.slice(2), [2048, 1024, 0, 0, 2, 6]);
    const unique = new Map(copies.map(call => [String(call.args.slice(2, 4)), call.args]));
    assert.equal(unique.size, 6);
    assert.equal([...unique.values()].reduce((pixels, args) => pixels + Number(args[6]) * Number(args[7]), 0), 2050 * 1030);
    h.graphics.resetProgressive(); assert.equal(h.graphics.bytes, base);
  } finally { h.graphics.dispose(); }
});

test("tight graphics allowances shrink work tiles without reducing output resolution or block detail", () => {
  const h = harness();
  try {
    const base = h.graphics.bytes, allowance = 4 * 1024 * 1024;
    h.graphics.beginProgressive({ ...options, maxBytes: base + allowance });
    assert.ok(h.graphics.progressiveTileCount > 1);
    assert.ok(h.graphics.bytes <= base + allowance);
    assert.equal(h.graphics.bytes - base, h.exports.progressiveAllocationBytes(640, 400, allowance));
    assert.ok(h.calls.some(call => call.name === "texImage2D" && call.args[2] === h.gl.RGBA8 && call.args[3] === 640 && call.args[4] === 400));
    h.graphics.resolveProgressive(); h.graphics.presentProgressive();
  } finally { h.graphics.dispose(); }
});

test("evicting optional view-cache textures cannot enlarge a previously reserved framebuffer plan", () => {
  const h = harness();
  try {
    const capture = cachedFrame({ width: 2560, height: 2048, pixelWidth: 2560, pixelHeight: 2048 });
    for (let frame = 0; frame < 5; frame++) h.graphics.cacheCompletedView(capture, 64 * 1024 * 1024, frame);
    assert.equal(h.graphics.viewCacheBytes, 20 * 1024 * 1024);
    const oldBase = h.graphics.bytes, width = 2048, height = 1024;
    const allocation = h.exports.progressiveAllocationBytes(width, height, 40 * 1024 * 1024);
    assert.equal(allocation, 32 * 1024 * 1024);
    h.graphics.trimViewCache(0);
    const newBase = h.graphics.bytes, otherResidentBytes = camera.MESH_CACHE_BYTES - newBase - allocation;
    // Simulate the caller's pre-eviction overall allowance. Without the fixed
    // allocation cap the newly freed 20MiB makes a 48MiB full framebuffer fit,
    // even though only 32MiB was reserved alongside resident original geometry.
    h.graphics.beginProgressive({ ...options, pixelWidth: width, pixelHeight: height,
      maxBytes: oldBase + allocation, maxAllocationBytes: allocation });
    assert.ok(h.graphics.progressiveTileCount > 1);
    assert.equal(h.graphics.bytes - newBase, allocation);
    assert.ok(h.graphics.bytes + otherResidentBytes <= camera.MESH_CACHE_BYTES);
    h.graphics.resolveProgressive(); h.graphics.presentProgressive();
  } finally { h.graphics.dispose(); }
});

test("invalid fixed framebuffer allowances reject allocation before GPU resources are created", () => {
  const h = harness();
  try {
    const before = h.calls.filter(call => call.name === "createTexture").length;
    for (const maxAllocationBytes of [0, -1, NaN, Infinity])
      assert.throws(() => h.graphics.beginProgressive({ ...options, maxAllocationBytes }), /allocation budget/);
    assert.equal(h.calls.filter(call => call.name === "createTexture").length, before);
  } finally { h.graphics.dispose(); }
});

test("tile camera crops and inverse reconstruction match full-frame pixel centers without seams", () => {
  const h = harness(), width = 2050, height = 1030;
  try {
    const matrix = camera.cameraMatrix(view, options.width, options.height);
    const multiply = (m: Float32Array, p: number[]) => [0, 1, 2].map(row => m[row] * p[0] + m[4 + row] * p[1] + m[8 + row] * p[2] + m[12 + row]);
    const fullInverse = h.exports.inverseMapCamera(matrix);
    for (const tile of h.exports.progressiveTilePlan(width, height, width * height * 4 + 1024 * 1024 * 24).tiles) {
      const crop = h.exports.progressiveTileMatrix(matrix, width, height, tile), inverse = h.exports.inverseMapCamera(crop);
      for (const [x, y] of [[.5, .5], [tile.width - .5, tile.height - .5]]) {
        const localNdc = [x / tile.width * 2 - 1, y / tile.height * 2 - 1, .25];
        const fullNdc = [(x + tile.x) / width * 2 - 1, (y + tile.y) / height * 2 - 1, .25];
        const point = multiply(inverse, localNdc), expected = multiply(fullInverse, fullNdc);
        point.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < .005, "Identical physical pixel must reconstruct identical world coordinates"));
        multiply(crop, expected).forEach((value, axis) => assert.ok(Math.abs(value - localNdc[axis]) < .001));
      }
    }
  } finally { h.graphics.dispose(); }
});

test("every tile uses the same world shadow projection while only the material camera is cropped", () => {
  const h = harness();
  try {
    h.graphics.beginProgressive({ ...options, pixelWidth: 2048, pixelHeight: 1024, maxBytes: h.graphics.bytes + 2048 * 1024 * 4 + 1024 * 1024 * 24 });
    const matrices: Float32Array[][] = [];
    for (let tile = 0; tile < 2; tile++) {
      const before = h.calls.length;
      h.graphics.appendProgressiveOpaque([h.chunk()]);
      const calls = h.calls.slice(before).filter(call => call.name === "uniformMatrix4fv");
      const cameraMatrices = calls.filter(call => (call.args[0] as { name: string }).name === "uMatrix").map(call => call.args[2] as Float32Array);
      const shadowMatrices = calls.filter(call => (call.args[0] as { name: string }).name === "uShadowMatrix").map(call => call.args[2] as Float32Array);
      assert.deepEqual(cameraMatrices[0], shadowMatrices[0], "Depth rasterization and sampled shadow coordinates must use the same projection");
      matrices.push(cameraMatrices);
      h.graphics.resolveProgressive(); h.graphics.presentProgressive();
      assert.equal(h.graphics.advanceProgressiveTile(), tile === 0);
    }
    assert.deepEqual(matrices[0][0], matrices[1][0], "Global shadow projection remains fixed across tiles");
    assert.notDeepEqual(matrices[0][1], matrices[1][1], "Material camera selects the next screen tile");
  } finally { h.graphics.dispose(); }
});
