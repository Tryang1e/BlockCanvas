import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as camera from "../../src/lib/native-map/client-3d.ts";
import * as quadInstances from "../../src/lib/native-map/quad-instances.ts";
import * as viewTiles from "../../src/lib/native-map/view-tile-cache.ts";
import { MapClientRequestQueue } from "../../src/lib/native-map/client-request-queue.ts";
import type { MapDrawChunk, MapDrawPack, MapGraphics } from "../../src/lib/native-map/map-graphics.ts";

const code = ts.transpileModule(readFileSync(new URL("../../src/lib/native-map/map-graphics.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const view: camera.View3D = { x: 0, y: 64, z: 0, zoom: 1, yaw: 45, pitch: 55, map: "isometric" };

function harness() {
  let framebuffer: unknown = null, vao: unknown = null, contextLost = false, uniformLookups = 0;
  let pass = 0, packed = 0, offsets: number[] = [];
  const instanceStarts = new Map<unknown, number>();
  const instanced: { shadow: boolean; count: number; first: number; pass: number }[] = [];
  const draws: { shadow: boolean; count: number; vao: unknown; offset: number; pass: number; packed: number; offsets: number[] }[] = [], clears: boolean[] = [];
  const constants = ["VERTEX_SHADER", "FRAGMENT_SHADER", "COMPILE_STATUS", "LINK_STATUS", "TEXTURE_2D", "RGBA", "UNSIGNED_BYTE", "TEXTURE_MIN_FILTER", "TEXTURE_MAG_FILTER", "NEAREST", "DEPTH_COMPONENT24", "DEPTH_COMPONENT", "UNSIGNED_INT", "TEXTURE_WRAP_S", "TEXTURE_WRAP_T", "CLAMP_TO_EDGE", "FRAMEBUFFER", "DEPTH_ATTACHMENT", "NONE", "FRAMEBUFFER_COMPLETE", "MAX_TEXTURE_SIZE", "TEXTURE0", "TEXTURE1", "UNPACK_FLIP_Y_WEBGL", "LINEAR_MIPMAP_LINEAR", "TEXTURE_MAX_LEVEL", "OUT_OF_MEMORY", "DEPTH_TEST", "LEQUAL", "CULL_FACE", "BLEND", "TRIANGLES", "DEPTH_BUFFER_BIT", "COLOR_BUFFER_BIT", "POLYGON_OFFSET_FILL", "SRC_ALPHA", "ONE_MINUS_SRC_ALPHA"];
  const gl: Record<string, unknown> = Object.fromEntries(constants.map((name, index) => [name, index + 1]));
  for (const name of ["createProgram", "createShader", "createTexture", "createFramebuffer"]) gl[name] = () => ({});
  gl.getShaderParameter = gl.getProgramParameter = () => true;
  gl.getUniformLocation = (shader: unknown, name: string) => { uniformLookups++; return { shader, name }; };
  gl.getError = () => 0;
  gl.getParameter = () => 8192;
  gl.getExtension = () => null;
  gl.isContextLost = () => contextLost;
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer = (_target: unknown, target: unknown) => { framebuffer = target; };
  gl.bindVertexArray = (target: unknown) => { vao = target; };
  gl.uniform1f = (location: { name: string }, value: number) => { if (location.name === "uPass") pass = value; };
  gl.uniform1i = (location: { name: string }, value: number) => { if (location.name === "uPacked") packed = value; };
  gl.uniform3fv = (location: { name: string }, value: Float32Array) => { if (location.name === "uChunkOffsets[0]") offsets = [...value]; };
  gl.drawElements = (_mode: unknown, count: number, _type: unknown, offset: number) => { draws.push({ shadow: framebuffer !== null, count, vao, offset, pass, packed, offsets: [...offsets] }); };
  gl.vertexAttribPointer = (attribute: number, _size: number, _type: number, _normalized: boolean, _stride: number, offset: number) => {
    if (attribute === 0) instanceStarts.set(vao, offset / 128);
  };
  gl.drawElementsInstanced = (_mode: unknown, count: number, _type: unknown, offset: number, instances: number) => {
    assert.equal(count, 6); assert.equal(offset, 0);
    instanced.push({ shadow: framebuffer !== null, count: instances, first: instanceStarts.get(vao) || 0, pass });
  };
  gl.clear = () => { clears.push(framebuffer !== null); };
  const context = new Proxy(gl, { get: (target, name: string) => target[name] ?? (() => {}) });
  const exports: Record<string, unknown> = {};
  const png = new Uint8Array(33);
  png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  new DataView(png.buffer).setUint32(16, 16); new DataView(png.buffer).setUint32(20, 16);
  runInNewContext(code, {
    exports, Float32Array, Uint8Array, AbortController, AbortSignal, Date, Blob,
    require: (name: string) => { if (name === "./client-request-queue") return { clientMapRequests: new MapClientRequestQueue() }; if (name === "./view-tile-cache") return viewTiles; if (name === "./quad-instances") return quadInstances; assert.equal(name, "./client-3d"); return camera; },
    fetch: async (url: string) => url.includes("file=manifest")
      ? Response.json({ revision: "unchanged-atlas", width: 16, height: 16 }) : new Response(png),
    createImageBitmap: async (_blob: Blob, options: ImageBitmapOptions) => {
      assert.equal(options.resizeWidth, 4); assert.equal(options.resizeHeight, 4); assert.equal(options.resizeQuality, "pixelated");
      return { width: 4, height: 4, close() {} };
    },
  });
  const Graphics = exports.MapGraphics as typeof MapGraphics;
  const graphics = new Graphics(context as unknown as WebGL2RenderingContext, () => {});
  const chunks: MapDrawChunk[] = [{ vao: {}, count: 6, x: 0, z: 0, minY: 64, maxY: 80 }];
  function draw(input: Partial<{ view: camera.View3D; width: number; height: number; pixelWidth: number; pixelHeight: number; light: ReturnType<typeof camera.lightingFor>; chunks: MapDrawChunk[] }> = {}) {
    graphics.draw(input.view ?? view, input.width ?? 1280, input.height ?? 720, input.pixelWidth ?? 1280, input.pixelHeight ?? 720, input.light ?? camera.lightingFor("day"), input.chunks ?? chunks);
  }
  return { graphics, chunks, draw, draws, instanced, clears, lookups: () => uniformLookups, loseContext: (lost: boolean) => { contextLost = lost; } };
}

test("identical terrain inputs skip GPU passes across fresh wrapper objects and polls", () => {
  const h = harness();
  try {
    h.draw();
    const calls = h.draws.length, clears = h.clears.length;
    h.draw({ view: { ...view }, chunks: h.chunks.map(chunk => ({ ...chunk })), light: camera.lightingFor("day") });
    h.draw();
    assert.equal(h.draws.length, calls);
    assert.equal(h.clears.length, clears);
  } finally { h.graphics.dispose(); }
});

function packedChunks(x = 0, z = 0): MapDrawChunk[] {
  const vao = {}, pack: MapDrawPack = { offsets: [{ x, z }, { x: x + 1, z }, { x, z: z + 1 }, { x: x + 1, z: z + 1 }] };
  return pack.offsets.map((coordinate, slot) => ({ ...coordinate, vao, pack, firstIndex: slot * 6, count: 6, minY: 64, maxY: 80 }));
}

test("rotation and relighting reuse validated packed draw plans without dropping any block ranges", () => {
  const h = harness(), chunks = packedChunks();
  try {
    h.draw({ chunks });
    for (let frame = 0; frame < 20; frame++) {
      const before = h.draws.length;
      h.draw({ chunks: chunks.map(chunk => ({ ...chunk })), view: { ...view, yaw: 30 + frame * 3 },
        light: { ...camera.lightingFor("day"), direction: [.2 + frame * .001, .8, .3] } });
      const draws = h.draws.slice(before);
      assert.deepEqual(draws.filter(draw => draw.shadow).map(draw => [draw.offset, draw.count]), [[0, 24]]);
      assert.deepEqual(draws.filter(draw => !draw.shadow && draw.pass === 0).map(draw => [draw.offset, draw.count]), [[0, 24]]);
      assert.equal(draws.filter(draw => !draw.shadow && draw.pass === 1).reduce((sum, draw) => sum + draw.count, 0), 24);
    }
    assert.equal(h.graphics.drawPlanStats.fullBuilds, 1);
    assert.equal(h.graphics.drawPlanStats.visibleBuilds, 1);
  } finally { h.graphics.dispose(); }
});

test("cached packed plans invalidate on removed slots and in-place range replacement", () => {
  const h = harness(), chunks = packedChunks();
  try {
    h.draw({ chunks });
    const selected = [chunks[0], chunks[2], chunks[3]], before = h.draws.length;
    h.draw({ chunks: selected });
    assert.deepEqual(h.draws.slice(before).filter(draw => !draw.shadow && draw.pass === 0).map(draw => [draw.offset, draw.count]), [[0, 6], [48, 12]]);
    assert.equal(h.graphics.drawPlanStats.visibleBuilds, 2);
    selected[0].count = 3;
    const replaced = h.draws.length;
    h.draw({ chunks: selected });
    assert.deepEqual(h.draws.slice(replaced).filter(draw => !draw.shadow && draw.pass === 0).map(draw => [draw.offset, draw.count]), [[0, 3], [48, 12]]);
    assert.equal(h.graphics.drawPlanStats.visibleBuilds, 3);
    h.graphics.invalidateDrawingBuffer();
    h.draw({ chunks: selected });
    assert.equal(h.graphics.drawPlanStats.visibleBuilds, 4);
  } finally { h.graphics.dispose(); }
});

test("precomputed alpha sort keys retain original water order and equal-depth tie order", () => {
  const h = harness(), chunks = packedChunks();
  try {
    const input = [chunks[3], chunks[0], chunks[2], chunks[1]];
    for (const yaw of [0, 45, 90, 180, 225, 359]) {
      const current = { ...view, yaw, x: .333, z: -1.25 }, back = camera.cameraBasis(current).back;
      const depth = (chunk: MapDrawChunk) => (chunk.x * 16 + 8 - current.x) * back[0] +
        ((chunk.minY + chunk.maxY) / 2 - current.y) * back[1] + (chunk.z * 16 + 8 - current.z) * back[2];
      const expected = input.slice().sort((a, b) => depth(a) - depth(b)).map(chunk => chunk.firstIndex! * 4);
      const before = h.draws.length;
      h.draw({ chunks: input, view: current });
      assert.deepEqual(h.draws.slice(before).filter(draw => !draw.shadow && draw.pass === 1).map(draw => draw.offset), expected);
    }
  } finally { h.graphics.dispose(); }
});

test("instanced pages retain exact selected member ranges, winding order and transparent chunk ordering", () => {
  const h = harness(), instances = { buffer: {}, count: 4 }, chunks = packedChunks().map(chunk => ({ ...chunk, instances }));
  try {
    h.draw({ view: { ...view, yaw: 0 }, chunks: [chunks[3], chunks[0], chunks[2]] });
    assert.equal(h.draws.length, 0, "Instanced geometry must not fall through to expanded drawElements");
    for (const ranges of [h.instanced.filter(draw => draw.shadow), h.instanced.filter(draw => !draw.shadow && draw.pass === 0)]) {
      assert.deepEqual(ranges.map(draw => [draw.first, draw.count]), [[0, 1], [2, 2]], "Excluded slot 1 is never submitted");
    }
    assert.deepEqual(h.instanced.filter(draw => !draw.shadow && draw.pass === 1).map(draw => [draw.first, draw.count]), [[0, 1], [3, 1], [2, 1]], "Equal-depth alpha chunks keep their original stable ordering");
    const calls = h.instanced.length;
    h.draw({ view: { ...view, yaw: 0 }, chunks: [chunks[3], chunks[0], chunks[2]] });
    assert.equal(h.instanced.length, calls, "Unchanged packed terrain still skips all GPU passes");
    assert.throws(() => h.draw({ chunks: [{ ...chunks[0], firstIndex: 3 }] }), /Invalid quad instance draw range/);
  } finally { h.graphics.dispose(); }
});

test("one merged page uses one opaque and shadow range while preserving globally sorted chunk transparency", () => {
  const h = harness(), chunks = packedChunks(), cameraView = { ...view, yaw: 0 };
  try {
    h.draw({ view: cameraView, chunks: [chunks[2], chunks[0], chunks[3], chunks[1]] });
    assert.deepEqual(h.draws.filter(draw => draw.shadow).map(draw => [draw.offset, draw.count]), [[0, 24]]);
    assert.deepEqual(h.draws.filter(draw => !draw.shadow && draw.pass === 0).map(draw => [draw.offset, draw.count]), [[0, 24]]);
    assert.deepEqual(h.draws.filter(draw => !draw.shadow && draw.pass === 1).map(draw => [draw.offset, draw.count]), [[0, 6], [24, 6], [48, 6], [72, 6]]);
    assert.equal(h.draws.length, 6, "Four chunks require six submissions instead of twelve");
    h.draws.length = 0;
    const foreign = { vao: {}, count: 3, x: 0, z: 0.5, minY: 64, maxY: 80 };
    h.draw({ view: cameraView, chunks: [...chunks, foreign] });
    const blended = h.draws.filter(draw => !draw.shadow && draw.pass === 1);
    assert.deepEqual(blended.map(draw => draw.vao === foreign.vao ? "foreign" : draw.offset), [0, 24, "foreign", 48, 72], "Transparent chunks from separate resources still interleave by depth");
  } finally { h.graphics.dispose(); }
});

test("opaque and shadow merging never spans an excluded page member, including after removal", () => {
  const h = harness(), chunks = packedChunks();
  try {
    h.draw({ chunks });
    h.draws.length = 0;
    h.draw({ chunks: [chunks[3], chunks[0], chunks[2]] });
    for (const ranges of [h.draws.filter(draw => draw.shadow), h.draws.filter(draw => !draw.shadow && draw.pass === 0)]) {
      assert.deepEqual(ranges.map(draw => [draw.offset, draw.count]), [[0, 6], [48, 12]]);
      assert.equal(ranges.reduce((total, draw) => total + draw.count, 0), 18);
    }
    assert.equal(h.clears.filter(Boolean).length, 2, "Removed geometry requires fresh shadow depth");
    h.draws.length = 0;
    h.draw({ view: { ...view, map: "surface", x: 0, z: 0, zoom: 4 }, width: 100, height: 100, chunks });
    assert.deepEqual(h.draws.filter(draw => !draw.shadow && draw.pass === 0).map(draw => [draw.offset, draw.count]), [[0, 6]], "Per-chunk culling happens before page range merging");
  } finally { h.graphics.dispose(); }
});

test("incremental shadows distinguish shared-VAO chunk ranges and reset for changed ranges or pack descriptors", () => {
  const h = harness(), chunks = packedChunks();
  try {
    h.draw({ chunks: [chunks[0]] });
    h.draw({ chunks: [chunks[0], chunks[2]] });
    h.draw({ chunks: [chunks[0], chunks[1], chunks[2]] });
    assert.deepEqual(h.draws.filter(draw => draw.shadow).map(draw => [draw.offset, draw.count]), [[0, 6], [48, 6], [24, 6]]);
    assert.equal(h.clears.filter(Boolean).length, 1);
    h.draw({ chunks: [chunks[2], chunks[1], chunks[0]] });
    assert.equal(h.draws.filter(draw => draw.shadow).length, 3, "Reordering retained ranges cannot force a shadow redraw");
    h.draw({ chunks: [{ ...chunks[0], firstIndex: 3 }, chunks[1], chunks[2]] });
    assert.equal(h.clears.filter(Boolean).length, 2);
    const pack = { offsets: chunks[0].pack!.offsets };
    h.draw({ chunks: chunks.map(chunk => ({ ...chunk, pack })) });
    assert.equal(h.clears.filter(Boolean).length, 3, "A new immutable offset descriptor invalidates the old projection input");
  } finally { h.graphics.dispose(); }
});

test("packed offsets remain camera-relative at both world borders and legacy draws switch back to uOffset", () => {
  for (const border of [-1_874_998, 1_874_998]) {
    const h = harness(), chunks = packedChunks(border, -border), cameraView = { ...view, x: border * 16 + .125, z: -border * 16 + .25 };
    try {
      h.draw({ view: cameraView, chunks });
      const expected = [-.125, -64, -.25, 15.875, -64, -.25, -.125, -64, 15.75, 15.875, -64, 15.75];
      assert.ok(h.draws.every(draw => draw.packed === 1));
      assert.deepEqual(h.draws[0].offsets, expected, "Chunk-local vertices need no Float32 rebasing");
      h.draws.length = 0;
      h.draw({ view: cameraView, chunks: [{ ...chunks[0], vao: {}, pack: undefined }] });
      assert.ok(h.draws.every(draw => draw.packed === 0));
    } finally { h.graphics.dispose(); }
  }
});

test("orbit and pixel-density changes retain exact shadows while refreshing both color passes", () => {
  const h = harness();
  try {
    h.draw();
    const lookups = h.lookups();
    const movingView = { ...view, yaw: 90 };
    h.draw({ view: movingView });
    movingView.pitch = 70;
    h.draw({ view: movingView });
    h.draw({ view: movingView, pixelWidth: 2560, pixelHeight: 1440 });
    assert.equal(h.draws.filter(draw => draw.shadow).length, 1);
    assert.equal(h.draws.filter(draw => !draw.shadow).length, 8);
    assert.equal(h.lookups(), lookups, "Already linked programs must reuse their uniform locations");
  } finally { h.graphics.dispose(); }
});

test("camera translation, zoom, viewport and sunlight changes invalidate their shadow projection", () => {
  for (const input of [
    { view: { ...view, x: 1 } }, { view: { ...view, y: 65 } }, { view: { ...view, z: 1 } },
    { view: { ...view, zoom: 2 } }, { width: 1300 }, { height: 740 },
    { light: camera.lightingFor("night") },
  ]) {
    const h = harness();
    try {
      h.draw(); h.draw(input);
      assert.equal(h.draws.filter(draw => draw.shadow).length, 2);
      assert.equal(h.draws.filter(draw => !draw.shadow).length, 4);
    } finally { h.graphics.dispose(); }
  }
});

test("brightness changes only invalidate color when the light direction is unchanged", () => {
  const h = harness();
  try {
    h.draw();
    h.draw({ light: { ...camera.lightingFor("day"), daylight: .5 } });
    assert.equal(h.draws.filter(draw => draw.shadow).length, 1);
    assert.equal(h.draws.filter(draw => !draw.shadow).length, 4);
  } finally { h.graphics.dispose(); }
});

test("incremental chunk arrivals submit each shadow caster once without repeatedly clearing established depth", () => {
  const h = harness();
  const count = 100, chunks: MapDrawChunk[] = [];
  try {
    for (let index = 0; index < count; index++) {
      chunks.push({ vao: {}, count: 6000, x: index % 10, z: Math.floor(index / 10), minY: 64, maxY: 80 });
      h.draw({ chunks: chunks.map(chunk => ({ ...chunk })) });
    }
    const shadows = h.draws.filter(draw => draw.shadow);
    assert.equal(shadows.length, count, "100 arrivals must submit 100 casters, not the previous 5050 full-pass submissions");
    assert.equal(shadows.reduce((sum, draw) => sum + draw.count, 0), 600_000);
    assert.equal(new Set(shadows.map(draw => draw.vao)).size, count);
    assert.equal(h.clears.filter(Boolean).length, 1, "Established shadow depth remains valid while unchanged-projection casters are only added");
  } finally { h.graphics.dispose(); }
});

test("reordering retained casters does not clear shadows, but removing or replacing one does", () => {
  const h = harness();
  const a = h.chunks[0], b = { ...a, vao: {}, x: 1 };
  try {
    h.draw({ chunks: [a, b] });
    h.draw({ view: { ...view, yaw: 90 }, chunks: [{ ...b }, { ...a }] });
    assert.equal(h.draws.filter(draw => draw.shadow).length, 2);
    assert.equal(h.clears.filter(Boolean).length, 1);
    h.draw({ chunks: [a] });
    assert.equal(h.draws.filter(draw => draw.shadow).length, 3);
    assert.equal(h.clears.filter(Boolean).length, 2, "Removed caster depth cannot remain as a phantom shadow");
    h.draw({ chunks: [{ ...a, vao: {} }] });
    assert.equal(h.draws.filter(draw => draw.shadow).length, 4);
    assert.equal(h.clears.filter(Boolean).length, 3);
  } finally { h.graphics.dispose(); }
});

test("new tall geometry, changed offsets, and duplicate VAOs rebuild shadow depth conservatively", () => {
  for (const update of [
    (a: MapDrawChunk) => [a, { ...a, vao: {}, x: 1, maxY: 300 }],
    (a: MapDrawChunk) => [{ ...a, x: 2 }, { ...a, vao: {}, x: 1 }],
    (a: MapDrawChunk) => [a, { ...a, x: 1 }],
  ]) {
    const h = harness();
    try {
      h.draw(); h.draw({ chunks: update(h.chunks[0]) });
      assert.equal(h.clears.filter(Boolean).length, 2);
      assert.equal(h.draws.filter(draw => draw.shadow).length, 3);
    } finally { h.graphics.dispose(); }
  }
});

test("replacement buffers, mutated geometry bounds and removal cannot reuse stale terrain or shadows", () => {
  const h = harness();
  try {
    h.draw();
    h.chunks[0].vao = {};
    h.draw();
    h.chunks[0].maxY = 200;
    h.draw();
    h.chunks[0].count = 12;
    h.draw();
    assert.equal(h.draws.filter(draw => draw.shadow).length, 4);
    assert.equal(h.draws.filter(draw => !draw.shadow).length, 8);
    const previousClears = h.clears.length;
    h.draw({ chunks: [] });
    assert.equal(h.clears.length, previousClears + 2, "Removed terrain must clear both render targets");
    assert.equal(h.draws.length, 12);
    h.draw({ chunks: [] });
    assert.equal(h.clears.length, previousClears + 2);
  } finally { h.graphics.dispose(); }
});

test("canvas reset, asset invalidation and same-revision atlas uploads force a fresh render", async () => {
  const h = harness();
  try {
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.graphics.state, "ready");
    h.draw();
    h.graphics.invalidateFrame(); h.draw();
    h.graphics.invalidateAssets(); h.draw();
    h.graphics.ensureAssets(); await new Promise(resolve => setImmediate(resolve));
    h.draw();
    assert.equal(h.draws.filter(draw => draw.shadow).length, 4);
    assert.equal(h.draws.filter(draw => !draw.shadow).length, 8);
  } finally { h.graphics.dispose(); }
});

test("lost contexts discard frame stamps and disposed renderers never issue GPU work", () => {
  const h = harness();
  try {
    h.draw();
    h.loseContext(true); h.draw();
    assert.equal(h.draws.length, 3);
    h.loseContext(false); h.draw();
    assert.equal(h.draws.length, 6);
    h.graphics.dispose(); h.draw();
    assert.equal(h.draws.length, 6);
    const restored = harness();
    try { restored.draw(); assert.equal(restored.draws.length, 3, "A replacement renderer starts with no cached passes"); }
    finally { restored.graphics.dispose(); }
  } finally { h.graphics.dispose(); }
});
