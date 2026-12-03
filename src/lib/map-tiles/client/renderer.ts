/**
 * WebGL2 tile map renderer (prototype). Pipeline per tile: index hash -> fetch (stored gzip bytes) ->
 * worker mesh (per view rotation) -> bake into a texture at the current band -> composite.
 *
 * Zooming out below TILE_MIN_BAND switches to merged units: 2^L x 2^L tiles composited into one
 * texture at half the resolution per level (built bottom-up from whatever child textures exist), so
 * the number of quads drawn stays roughly proportional to screen area at every zoom. Frame cost is
 * "one textured quad per visible tile/unit" plus a bounded amount of baking/merging; an idle map does
 * no work at all. Rotation is in quarter turns; each rotation has its own meshes and textures.
 *
 * Biome tints blend across tile edges (biome-colors.ts): the first worker result of a tile returns its
 * rim (edge-column biomes), later jobs of its neighbours get it along, and meshes/textures built
 * before a neighbour's rim was known turn stale where it changes their tints. The rim also carries the
 * tile's edge water (edge-water.ts), so water faces on tile edges follow the neighbour the same way.
 * Stale textures stay on screen and are redone after every missing one, so loading speed is unchanged.
 *
 * Far views use the server's baked LOD (scripts/map-lod.mjs, lod.ts) when the world has one drawn with
 * the same block registry and atlas: merged units come straight from LOD packs when the bake matches
 * the current extraction ("fresh"), so a far view downloads images in proportion to the screen and no
 * tile at all; tile images at TILE_MIN_BAND come from level-0 packs whenever the pack names the tile's
 * current hash. Everything else (no bake, a lagging bake, ?lod=0) takes the client's own path above.
 */
import { CENTRE_SLOT, neighbourSlot, rimsChangeTints, type TileRim } from "./biome-colors";
import { EDGE_SIDES, edgeWaterChanges } from "./edge-water";
import { LOD_PACK_UNITS, lodBand } from "./lod";
import {
  BANDS, TILE_BLOCKS, TILE_MIN_BAND, V, bandLevel, chooseBand, groundAt, rotateTile, rotateTileX, rotateTileZ, rotateXZ, tileOrigin,
  tileRangeForScreen, tileScreenBox, unrotateTile, unrotateTileX, unrotateTileZ, unrotateXZ, type Band, type Rotation,
} from "./projection";
import { VERTEX_BYTES, type TileImage, type TileMesh } from "./mesher";
import { REGION_TILES, parsePack } from "./pack";
import type { LodWorkerImage, TileWorkerRequest, TileWorkerResponse } from "./tile-worker";

export type MapWorldInfo = {
  name: string; minY: number; height: number;
  center: { x: number; y: number; z: number };
  bounds: { minTx: number; maxTx: number; minTz: number; maxTz: number } | null;
};
export type RendererStatus = {
  phase: "loading" | "ready" | "error"; message?: string;
  visible: number; baked: number; pendingFetch: number; pendingMesh: number; pendingBake: number;
  band: number; level: number; rotation: Rotation; scale: number; downloadedKiB: number; textureMiB: number; meshMiB: number;
  bakeMs: number; meshMs: number; frameMs: number; center: { x: number; z: number };
  /** Baked LOD: "on" (fresh), "stale" (only checked level-0 images), "off" (none / ?lod=0 / other assets), "pending" (not asked yet). */
  lod: "pending" | "on" | "stale" | "off"; lodKiB: number;
};
type Options = { canvas: HTMLCanvasElement; world: MapWorldInfo; apiBase?: string; onStatus?: (status: RendererStatus) => void };

const BAKE_BUDGET_MS = 4, MIN_BAKES_PER_FRAME = 2, MAX_FETCHES = 6, INDEX_BLOCK = 64;
/** CPU time barely measures a bake (GPU work is asynchronous), so the GPU load per frame is capped by triangle indices too. */
const BAKE_INDEX_BUDGET = 1_500_000;
const TEXTURE_BUDGET = 256 * 1024 * 1024, MESH_BUDGET = 64 * 1024 * 1024, BYTES_BUDGET = 96 * 1024 * 1024;
const MIN_SCALE = BANDS[0], MAX_SCALE = 32, Y_GUESS_HIGH = 200, MAX_LEAVES_PER_FRAME = 20_000;
/**
 * Backpressure: workers mesh far faster than frames bake, so cap the GPU meshes waiting for a bake
 * (otherwise a zoomed-out view queues thousands of uploaded meshes — observed 1.7 GiB).
 */
const MAX_UNBAKED_MESHES = 24;
/**
 * Fetch/mesh queues are sorted nearest-first when the wanted set changes (or this often) and consumed
 * by cursors in between: sorting thousands of wanted tiles on every completion saturated the main
 * thread (measured 0.4 ms per completion, ~40% of a zoomed-out load).
 */
const QUEUE_REFRESH_MS = 250;
/**
 * A region (up to 64 tiles, one stored pack) is fetched whole in one request once at least this share
 * of its tiles is wanted and missing; otherwise its tiles are fetched one by one. Far views want whole
 * regions, and one request instead of dozens keeps a first visit clear of per-request costs and limits.
 */
const REGION_WANT_SHARE = 0.5;
/** Added to the queue priority of tiles whose texture is only stale (textureNeed 1): redone after every missing one. */
const STALE_PRIORITY = 1e12;
/**
 * LOD index requests cover LOD_INDEX_BLOCK x LOD_INDEX_BLOCK packs of one rotation and level: at level 0
 * that is 128 x 128 tiles (8,192 blocks), more than a screen at TILE_MIN_BAND, and coarser levels cover
 * twice as much per level, so a view needs one or a few small answers per level.
 */
const LOD_INDEX_BLOCK = 16;

/**
 * The neighbour rims a mesh or texture was built with: rim ids by neighbourSlot, 0 = none. `stale` once
 * the rims known now would change its blended tints (checkTile); a stale texture is drawn until redone.
 */
type RimStamp = { rims: Int32Array; stale: boolean };
type GpuMesh = { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; ibo: WebGLBuffer; opaqueCount: number; blendCount: number; bytes: number; rotation: Rotation } & RimStamp;
type Bounds = TileMesh["bounds"];
/**
 * Texture placed at (ox, oy) screen units from its tile/unit origin; w x h texels at `band` texels per unit.
 * Textures built here from tiles carry a RimStamp; `lod`: the version of the baked pack it came from instead
 * (drawn with every neighbour's rim, so never stale, and independent of the tiles known here).
 */
type Baked = { tex: WebGLTexture; w: number; h: number; ox: number; oy: number; band: number; bytes: number; lod?: string } & Partial<RimStamp>;
type Tile = {
  key: number; tx: number; tz: number; hash: string; region: string;
  bytes: ArrayBuffer | null; encoding: string; bytesSize: number;
  fetching: boolean; meshing: boolean; retryAt: number; failures: number;
  mesh: GpuMesh | null; bounds: Map<Rotation, Bounds>; emptyRotations: number;
  textures: Map<string, Baked>; lastVisible: number;
  /** Frame in which the tile was last in the wanted set; `priority` is its queue order at the last sort. */
  wantedAt: number; priority: number;
  /** Edge-column biomes for the neighbours' blends, from the tile's first worker result; `rimId` is 0 until then. */
  rim: TileRim | null; rimId: number;
};
type Unit = { key: number; level: number; ux: number; uz: number; rotation: Rotation; tex: Baked | null; empty: boolean; lastVisible: number };
/** A stored pack listed by the index (`tiles` it holds); `disabled` sends its tiles back to single requests. */
type Region = { key: string; rx: number; rz: number; version: string; tiles: number; fetching: boolean; retryAt: number; failures: number; disabled: boolean };
/**
 * A baked LOD pack (8x8 units of one rotation and level) listed by the LOD index. `held`, once its
 * images were applied ("done"): local unit index (lz * 8 + lx) -> the tile hash it was drawn from
 * (level 0) or "" — a unit without an entry has nothing to draw. Failures back off with `retryAt`.
 */
type LodPack = {
  key: number; rotation: Rotation; level: number; px: number; pz: number; version: string;
  state: "listed" | "fetching" | "decoding" | "done"; retryAt: number; failures: number; wantedAt: number; priority: number;
  held: Map<number, string>;
};
type LodBlock = { loading: boolean; loadedAt: number; ok: boolean };
/** `images`: the worker can rasterize far-view tile images itself (rasterizeTile). */
type WorkerSlot = { worker: Worker; busy: boolean; ready: boolean; images: boolean };
type Status = "ready" | "pending" | "empty";

const textureKey = (rotation: Rotation, band: number) => `${rotation}:${band}`;
/** textureKey prefixes per rotation (built once: the per-frame tree walks look them up thousands of times). */
const ROTATION_PREFIX = ["0:", "1:", "2:", "3:"] as const;
/** Deepest merge level (units of 2^MAX_LEVEL tiles on a side, at the smallest band). */
const MAX_LEVEL = bandLevel(BANDS[0]);
/**
 * Numeric map keys for tiles, index blocks and units: the per-frame tree walks look up thousands of
 * them, and string keys allocated a string per lookup. Indices stay within ±2^21 (a ±30M-block
 * Minecraft world is ±468,750 tiles), so the largest key is below 2^49.
 */
const KEY_OFFSET = 2 ** 21, KEY_SPAN = 2 ** 22;
const tileKey = (tx: number, tz: number) => (tx + KEY_OFFSET) * KEY_SPAN + tz + KEY_OFFSET;
const unitKey = (rotation: Rotation, level: number, ux: number, uz: number) => ((rotation * 8 + level) * KEY_SPAN + ux + KEY_OFFSET) * KEY_SPAN + uz + KEY_OFFSET;

const BAKE_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aUV; layout(location=2) in vec4 aColor;
uniform vec4 uView; uniform vec2 uDepth;
out vec2 vUV; out vec4 vColor;
const float V = ${V.toFixed(9)}; const float D = ${(Math.cos(Math.PI / 6) / Math.SQRT2).toFixed(9)};
void main() {
  float sx = aPos.x - aPos.z;
  float sy = (aPos.x + aPos.z) * 0.5 - aPos.y * V;
  float d = D * (aPos.x + aPos.z) + aPos.y * 0.5;
  gl_Position = vec4((sx - uView.x) / uView.z * 2.0 - 1.0, 1.0 - (sy - uView.y) / uView.w * 2.0, 1.0 - 2.0 * (d - uDepth.x) / (uDepth.y - uDepth.x), 1.0);
  vUV = aUV; vColor = aColor;
}`;
const BAKE_FS = `#version 300 es
precision mediump float;
uniform sampler2D uAtlas; uniform int uPass;
in vec2 vUV; in vec4 vColor; out vec4 outColor;
void main() {
  vec4 t = texture(uAtlas, vUV);
  if (uPass == 0) {
    if (vColor.a < 0.999 && t.a < 0.5) discard;
    outColor = vec4(t.rgb * vColor.rgb, 1.0);
  } else {
    float a = clamp(t.a, 0.35, 0.9);
    outColor = vec4(t.rgb * vColor.rgb * a, a);
  }
}`;
const QUAD_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
uniform vec4 uRect;
out vec2 vUV;
void main() { gl_Position = vec4(uRect.x + aCorner.x * uRect.z, uRect.y - aCorner.y * uRect.w, 0.0, 1.0); vUV = vec2(aCorner.x, 1.0 - aCorner.y); }`;
// highp: a mediump UV (fp16 on mobile GPUs) is off by a fraction of a texel on large textures.
// The 1/64-texel nudge keeps nearest sampling consistent across tiles: where a pixel centre lands
// exactly on a texel edge (odd canvas sizes, 2:1 merges), each quad's own interpolation error
// could otherwise round to different sides and leave dotted 1-2 px gaps/overlaps along tile edges.
const QUAD_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex; in vec2 vUV; out vec4 outColor;
void main() { outColor = texture(uTex, vUV + 1.0 / (64.0 * vec2(textureSize(uTex, 0)))); }`;

export class TileMapRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly world: MapWorldInfo;
  private readonly api: string;
  private readonly onStatus?: (status: RendererStatus) => void;
  private readonly tiles = new Map<number, Tile>();
  private readonly units = new Map<number, Unit>();
  private readonly indexBlocks = new Map<number, { loading: boolean; loadedAt: number; ok: boolean }>();
  private readonly regions = new Map<string, Region>();
  /** Wanted tiles still without bytes, per region, as of the last queue sort. */
  private regionWant = new Map<string, number>();
  private readonly workers: WorkerSlot[] = [];
  /** In-flight worker jobs; `rims` are the ids of the neighbour rims sent along. */
  private readonly meshRequests = new Map<number, { tile: Tile; rotation: Rotation; image: boolean; rims: Int32Array }>();
  private rimSerial = 0;
  private bakeProgram!: WebGLProgram; private quadProgram!: WebGLProgram;
  /** Set by linkPrograms(); until then nothing may use the programs or their uniforms. */
  private programsLinked = false;
  private parallelCompile: KHR_parallel_shader_compile | null = null;
  private bakeView!: WebGLUniformLocation; private bakeDepth!: WebGLUniformLocation; private bakePass!: WebGLUniformLocation;
  private quadRect!: WebGLUniformLocation;
  private quadVao!: WebGLVertexArrayObject;
  private atlas: WebGLTexture | null = null;
  private fbo!: WebGLFramebuffer; private depth!: WebGLRenderbuffer; private depthSize = [0, 0];
  private maxTexture = 4096;
  private cam = { sx: 0, sy: 0, scale: 2 };
  private band: Band = 2;
  private rotation: Rotation = 0;
  private frame = 0; private raf = 0; private destroyed = false;
  /** Level 0: tiles to draw/bake. Level >= 1: units to draw, plus leaf tiles they still need. */
  private visibleTiles: Tile[] = [];
  private visibleUnits: Unit[] = [];
  private wantedTiles: Tile[] = [];
  /** visibleKey the wanted set was computed for; the queues re-sort when it changes. */
  private wantedKey = "";
  private fetchQueue: Tile[] = []; private fetchCursor = 0;
  /** Tiles with bytes but no mesh for the current rotation: sorted on refresh, then appended as fetches land. */
  private meshQueue: Tile[] = []; private meshCursor = 0;
  private queueKey = ""; private queueBuiltAt = -Infinity;
  /** Uploaded current-rotation meshes still waiting for their bake (recounted every frame). */
  private unbakedCount = 0;
  private visibleKey = "";
  private worldRange = { tx0: 0, tx1: -1, tz0: 0, tz1: -1 };
  private fetches = 0; private nextMeshId = 1;
  private stats = { downloaded: 0, lodDownloaded: 0, bakeMs: 0, bakes: 0, meshMs: 0, meshes: 0, images: 0, frameMs: 0, textureBytes: 0, meshBytes: 0, bytes: 0, merges: 0, lodPacks: 0 };
  /**
   * Baked LOD: "unknown" until the first index answer, "on" once one matched our registry and atlas,
   * "off" without a bake (404), with other assets, or with ?lod=0. `lodFresh`: the bake matches the
   * current extraction, so merged units come from it (otherwise only level-0 images, checked per tile).
   */
  private lodMode: "unknown" | "on" | "off" = "unknown";
  private lodFresh = false;
  private lodAssets = { registryHash: "", atlasHash: "" };
  private readonly lodBlocks = new Map<number, LodBlock>();
  private lodLoading = 0;
  private readonly lodPacks = new Map<number, LodPack>();
  /** Packs the merged view wants this frame (nearest first when fetched); level-0 packs are asked for by the fetch queue. */
  private lodWanted: LodPack[] = [];
  /** Downloaded packs waiting for a worker to unpack them, and the packs being unpacked by request id. */
  private lodQueue: { pack: LodPack; buffer: ArrayBuffer }[] = [];
  private readonly lodRequests = new Map<number, LodPack>();
  /** Rotated tile range of the view, widened to whole units (as the index range is), for LOD index requests. */
  private rotatedRange = { tx0: 0, tx1: -1, tz0: 0, tz1: -1 };
  private statusAt = 0; private error: string | null = null; private loading = true;
  private drag: { id: number; x: number; y: number } | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  readonly debugInfo = { incomplete: 0, lastStatus: 0 };
  /** Whether a colour-only [0] / colour+depth [1] bake target has passed a completeness check. */
  private readonly targetVerified = [false, false];
  private readonly cleanup: (() => void)[] = [];

  constructor(options: Options) {
    this.canvas = options.canvas; this.world = options.world; this.onStatus = options.onStatus;
    this.api = options.apiBase ?? "/api/map-tiles";
    const gl = this.canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, alpha: false });
    if (!gl) throw new Error("WebGL2를 사용할 수 없는 브라우저입니다.");
    this.gl = gl;
    // Bake targets pair a texture with a same-sized depth renderbuffer, so both limits apply.
    this.maxTexture = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
    this.initGl();
    this.centerOn(options.world.center.x, options.world.center.z, 2 * (window.devicePixelRatio || 1));
    this.band = chooseBand(this.cam.scale);
    this.bindInput();
    // Opt-in diagnostics for development (?debug): exposes texture/tile inspection helpers. ?lod=0 ignores baked LOD.
    const search = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
    if (search?.has("debug")) (globalThis as Record<string, unknown>).__tileMap = this;
    if (search?.get("lod") === "0") this.lodMode = "off";
    // ?view=x,z,scale[,rotation] opens on that view from the first frame (so measurements load nothing else).
    const view = search?.get("view")?.split(",").map(Number);
    if (view && view.length >= 3 && view.every(Number.isFinite)) {
      this.rotation = ((view[3] ?? 0) & 3) as Rotation;
      this.centerOn(view[0], view[1], Math.min(MAX_SCALE, Math.max(MIN_SCALE, view[2])));
      this.band = chooseBand(this.cam.scale);
    }
    void this.start();
  }

  // ------------------------------------------------------------------ setup
  /**
   * Starts compiling and linking a program without waiting for it. Status queries, uniform lookups and
   * using the program are synchronous GPU-process round trips that wait for the compiler (measured up
   * to ~140 ms on a cold shader cache), so they wait for linkPrograms(): the compile overlaps the atlas
   * download instead of blocking the main thread.
   */
  private startProgram(vs: string, fs: string) {
    const gl = this.gl, program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    return program;
  }

  /** Resolves once both programs finished linking, polled without blocking where KHR_parallel_shader_compile exists. */
  private async programsCompiled() {
    const gl = this.gl, ext = this.parallelCompile;
    if (!ext) return; // the link check below then waits for the compiler, as before
    const programs = [this.bakeProgram, this.quadProgram];
    while (!this.destroyed && !programs.every(program => gl.getProgramParameter(program, ext.COMPLETION_STATUS_KHR))) {
      await new Promise(resolve => setTimeout(resolve, 8));
    }
  }

  /** Checks the link results and looks up uniforms; throws with the compiler logs on failure. */
  private linkPrograms() {
    const gl = this.gl;
    for (const program of [this.bakeProgram, this.quadProgram]) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue;
      const shaderLogs = (gl.getAttachedShaders(program) ?? []).map(shader => gl.getShaderInfoLog(shader)).filter(Boolean).join(" ");
      throw new Error(`Program: ${gl.getProgramInfoLog(program)} ${shaderLogs}`.trim());
    }
    this.bakeView = gl.getUniformLocation(this.bakeProgram, "uView")!;
    this.bakeDepth = gl.getUniformLocation(this.bakeProgram, "uDepth")!;
    this.bakePass = gl.getUniformLocation(this.bakeProgram, "uPass")!;
    this.quadRect = gl.getUniformLocation(this.quadProgram, "uRect")!;
    gl.useProgram(this.bakeProgram); gl.uniform1i(gl.getUniformLocation(this.bakeProgram, "uAtlas"), 0);
    gl.useProgram(this.quadProgram); gl.uniform1i(gl.getUniformLocation(this.quadProgram, "uTex"), 0);
    this.programsLinked = true;
  }

  private initGl() {
    const gl = this.gl;
    // Enabled before the first compile, as the extension expects; null where unsupported.
    this.parallelCompile = gl.getExtension("KHR_parallel_shader_compile");
    this.bakeProgram = this.startProgram(BAKE_VS, BAKE_FS);
    this.quadProgram = this.startProgram(QUAD_VS, QUAD_FS);
    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.fbo = gl.createFramebuffer()!;
    this.depth = gl.createRenderbuffer()!;
  }

  private async start() {
    try {
      const manifest = await (await fetch(`${this.api}/assets/client`)).json() as { registry: string; atlas: string; registryHash?: string; atlasHash?: string };
      // A bake is only used when drawn with these very assets.
      this.lodAssets = { registryHash: manifest.registryHash ?? "", atlasHash: manifest.atlasHash ?? "" };
      if (!this.lodAssets.registryHash || !this.lodAssets.atlasHash) this.lodMode = "off";
      const image = new Image();
      image.src = `${this.api}/assets/${manifest.atlas}`;
      await image.decode();
      if (this.destroyed) return;
      // The shaders compiled in the background meanwhile; bakes, merges and draws start after this.
      await this.programsCompiled();
      if (this.destroyed) return;
      this.linkPrograms();
      const gl = this.gl;
      this.atlas = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.atlas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      // Cells have 1px padding: deeper mip levels would bleed neighbouring textures.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 2);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
      const registryUrl = new URL(`${this.api}/assets/${manifest.registry}`, location.href).href;
      const atlasUrl = new URL(`${this.api}/assets/${manifest.atlas}`, location.href).href;
      for (let i = 0; i < count; i++) {
        const worker = new Worker(new URL("./tile-worker.ts", import.meta.url), { type: "module", name: "map-tile" });
        const slot: WorkerSlot = { worker, busy: false, ready: false, images: false };
        worker.onmessage = (event: MessageEvent<TileWorkerResponse>) => this.onWorker(slot, event.data);
        worker.postMessage({ type: "init", registryUrl, atlasUrl } satisfies TileWorkerRequest);
        this.workers.push(slot);
      }
      this.loading = false;
      this.requestFrame();
    } catch (error) {
      this.fail(`지도 자원을 불러오지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private fail(message: string) { this.error = message; this.emitStatus(true); }

  // ------------------------------------------------------------------ camera + input
  /** Centres the camera on world (x, z) at y = 64 in the current rotation. */
  private centerOn(x: number, z: number, scale = this.cam.scale) {
    const [rx, rz] = rotateXZ(x, z, this.rotation);
    this.cam = { sx: rx - rz, sy: (rx + rz) / 2 - 64 * V, scale };
  }
  private centerWorld(): [number, number] {
    const [rx, rz] = groundAt(this.cam.sx, this.cam.sy, 64);
    return unrotateXZ(rx, rz, this.rotation);
  }

  zoomBy(factor: number) {
    this.cam.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.cam.scale * factor));
    this.requestFrame();
  }

  /** Quarter-turn the view around the current centre. Cached tile bytes are re-meshed, not re-fetched. */
  rotateBy(delta: number) {
    const [x, z] = this.centerWorld();
    this.rotation = (((this.rotation + delta) % 4) + 4) % 4 as Rotation;
    this.centerOn(x, z);
    this.visibleKey = "";
    this.requestFrame();
  }

  private bindInput() {
    const canvas = this.canvas, dpr = () => window.devicePixelRatio || 1;
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      canvas.addEventListener(type, handler as EventListener, opts);
      this.cleanup.push(() => canvas.removeEventListener(type, handler as EventListener, opts));
    };
    on("pointerdown", event => { this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY }; canvas.setPointerCapture(event.pointerId); });
    on("pointermove", event => {
      if (!this.drag || this.drag.id !== event.pointerId) return;
      this.cam.sx -= (event.clientX - this.drag.x) * dpr() / this.cam.scale;
      this.cam.sy -= (event.clientY - this.drag.y) * dpr() / this.cam.scale;
      this.drag.x = event.clientX; this.drag.y = event.clientY;
      this.requestFrame();
    });
    const end = (event: PointerEvent) => { if (this.drag?.id === event.pointerId) this.drag = null; };
    on("pointerup", end); on("pointercancel", end);
    on("wheel", event => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = (event.clientX - rect.left) * dpr() - canvas.width / 2, py = (event.clientY - rect.top) * dpr() - canvas.height / 2;
      const ux = this.cam.sx + px / this.cam.scale, uy = this.cam.sy + py / this.cam.scale;
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.cam.scale * Math.exp(-event.deltaY * 0.0015)));
      this.cam = { sx: ux - px / scale, sy: uy - py / scale, scale };
      this.requestFrame();
    }, { passive: false });
    on("keydown", event => {
      if (event.key === "q" || event.key === "Q") this.rotateBy(-1);
      else if (event.key === "e" || event.key === "E") this.rotateBy(1);
    });
    const observer = new ResizeObserver(() => this.requestFrame());
    observer.observe(canvas);
    this.cleanup.push(() => observer.disconnect());
    const lost = (event: Event) => { event.preventDefault(); this.fail("그래픽 장치 연결이 끊겼습니다. 새로고침해 주세요."); };
    canvas.addEventListener("webglcontextlost", lost);
    this.cleanup.push(() => canvas.removeEventListener("webglcontextlost", lost));
  }

  // ------------------------------------------------------------------ frame loop
  private requestFrame() {
    if (!this.raf && !this.destroyed) this.raf = requestAnimationFrame(() => { this.raf = 0; this.tick(); });
  }

  private tick() {
    if (this.destroyed) return;
    const started = performance.now();
    this.frame++;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.band = chooseBand(this.cam.scale, this.band);
    this.updateVisible(width, height);
    this.loadLodIndexes();
    // Merged views built from a fresh bake need no tile at all; while the first LOD answer is out, they wait for it.
    if (this.level === 0 || !(this.lodMerged || this.lodDeciding)) this.loadIndexes();
    const pending = this.workWithinBudget(started);
    this.pump(); // after the wanted set is fresh for this frame
    this.draw(width, height);
    this.evict();
    this.stats.frameMs = performance.now() - started;
    this.emitStatus();
    // Keep ticking only while bakes/merges are queued; fetch/mesh/index completions wake the loop.
    if (pending) this.requestFrame();
    else this.scheduleRetryWake();
  }

  /** Tiles backing off after 429/503/errors need a wake-up even when nothing else is happening. */
  private scheduleRetryWake() {
    const now = performance.now();
    let next = Infinity;
    for (const tile of this.wantedTiles) if (!tile.bytes && !tile.fetching && tile.retryAt > now) next = Math.min(next, tile.retryAt);
    if (next === Infinity || this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.requestFrame(); }, Math.max(50, next - now));
  }

  private get level() { return bandLevel(this.band); }
  /** Band at which leaf tiles are baked: the current band, or the coarsest tile band under merged units. */
  private get tileBand(): number { return Math.max(this.band, TILE_MIN_BAND); }
  /**
   * At TILE_MIN_BAND, workers rasterize tile images (one average atlas colour per face) when they can,
   * and then every texture at that band comes from them: a GPU bake there samples single atlas texels
   * (measured 10% brighter on grass), so mixing the two showed tile-sized brightness patches.
   */
  private get imagePath() { return this.tileBand === TILE_MIN_BAND && this.workers.some(w => w.images); }
  /** Merged units of this view come from a fresh bake. */
  private get lodMerged() { return this.level > 0 && this.lodMode === "on" && this.lodFresh; }
  /** The first LOD index answer is still out: it decides how a far view is built. */
  private get lodDeciding() { return this.lodMode === "unknown" && this.lodLoading > 0; }

  private updateVisible(width: number, height: number) {
    const halfW = width / 2 / this.cam.scale, halfH = height / 2 / this.cam.scale;
    const sx0 = this.cam.sx - halfW, sx1 = this.cam.sx + halfW, sy0 = this.cam.sy - halfH, sy1 = this.cam.sy + halfH;
    const yLo = this.world.minY, yHi = Math.min(this.world.minY + this.world.height, Y_GUESS_HIGH);
    const level = this.level, rot = this.rotation;
    const key = `${rot},${level},${this.band},${Math.round(sx0)},${Math.round(sy0)},${Math.round(sx1)},${Math.round(sy1)},${this.tiles.size}`;
    if (key === this.visibleKey) {
      for (const tile of this.visibleTiles) tile.lastVisible = this.frame;
      for (const unit of this.visibleUnits) unit.lastVisible = this.frame;
      return;
    }
    this.visibleKey = key;
    let range = tileRangeForScreen(sx0, sy0, sx1, sy1, yLo, yHi);
    range = this.clampToWorld(range);
    // World tile range (for index loading) from the rotated range's corners. Merged views widen it to
    // whole units: edge units also contain off-screen tiles whose index answer they need to finish.
    const span = 1 << level;
    const fx0 = level ? Math.floor(range.tx0 / span) * span : range.tx0, fx1 = level ? Math.floor(range.tx1 / span) * span + span - 1 : range.tx1;
    const fz0 = level ? Math.floor(range.tz0 / span) * span : range.tz0, fz1 = level ? Math.floor(range.tz1 / span) * span + span - 1 : range.tz1;
    let wx0 = Infinity, wx1 = -Infinity, wz0 = Infinity, wz1 = -Infinity;
    for (const tx of [fx0, fx1]) for (const tz of [fz0, fz1]) {
      const [x, z] = unrotateTile(tx, tz, rot);
      wx0 = Math.min(wx0, x); wx1 = Math.max(wx1, x); wz0 = Math.min(wz0, z); wz1 = Math.max(wz1, z);
    }
    const b = this.world.bounds;
    if (b) { wx0 = Math.max(wx0, b.minTx); wx1 = Math.min(wx1, b.maxTx); wz0 = Math.max(wz0, b.minTz); wz1 = Math.min(wz1, b.maxTz); }
    const nothing = range.tx1 < range.tx0 || range.tz1 < range.tz0;
    this.worldRange = nothing ? { tx0: 0, tx1: -1, tz0: 0, tz1: -1 } : { tx0: wx0, tx1: wx1, tz0: wz0, tz1: wz1 };
    this.rotatedRange = nothing ? { tx0: 0, tx1: -1, tz0: 0, tz1: -1 } : { tx0: fx0, tx1: fx1, tz0: fz0, tz1: fz1 };
    const inScreen = (box: { sx0: number; sx1: number; sy0: number; sy1: number }) => !(box.sx1 < sx0 || box.sx0 > sx1 || box.sy1 < sy0 || box.sy0 > sy1);
    const tiles: Tile[] = [], units: Unit[] = [];
    if (level === 0) {
      if ((range.tx1 - range.tx0 + 1) * (range.tz1 - range.tz0 + 1) <= 40_000) {
        for (let tz = range.tz0; tz <= range.tz1; tz++) for (let tx = range.tx0; tx <= range.tx1; tx++) {
          const tile = this.tileAtRotated(tx, tz);
          if (!tile || !inScreen(this.tileBox(tile, tx, tz, yLo, yHi))) continue;
          tile.lastVisible = this.frame;
          tiles.push(tile);
        }
      }
      // Back to front: smaller x' + z' is farther from the camera.
      tiles.sort((a, b) => this.depthKey(a) - this.depthKey(b));
    } else {
      const ux0 = Math.floor(range.tx0 / span), ux1 = Math.floor(range.tx1 / span), uz0 = Math.floor(range.tz0 / span), uz1 = Math.floor(range.tz1 / span);
      if ((ux1 - ux0 + 1) * (uz1 - uz0 + 1) <= 40_000) {
        for (let uz = uz0; uz <= uz1; uz++) for (let ux = ux0; ux <= ux1; ux++) {
          if (!inScreen(tileScreenBox(ux * span, uz * span, yLo, yHi, span))) continue;
          const unit = this.unit(level, ux, uz);
          if (unit.empty) continue;
          unit.lastVisible = this.frame;
          units.push(unit);
        }
      }
      units.sort((a, b) => (a.ux + a.uz) - (b.ux + b.uz) || a.ux - b.ux);
    }
    this.visibleTiles = tiles;
    this.visibleUnits = units;
  }

  private clampToWorld(range: { tx0: number; tx1: number; tz0: number; tz1: number }) {
    const b = this.world.bounds;
    if (!b) return range;
    let rx0 = Infinity, rx1 = -Infinity, rz0 = Infinity, rz1 = -Infinity;
    for (const tx of [b.minTx, b.maxTx]) for (const tz of [b.minTz, b.maxTz]) {
      const [x, z] = rotateTile(tx, tz, this.rotation);
      rx0 = Math.min(rx0, x); rx1 = Math.max(rx1, x); rz0 = Math.min(rz0, z); rz1 = Math.max(rz1, z);
    }
    return { tx0: Math.max(range.tx0, rx0), tx1: Math.min(range.tx1, rx1), tz0: Math.max(range.tz0, rz0), tz1: Math.min(range.tz1, rz1) };
  }

  private tileAtRotated(tx: number, tz: number, rotation: Rotation = this.rotation) {
    return this.tiles.get(tileKey(unrotateTileX(tx, tz, rotation), unrotateTileZ(tx, tz, rotation)));
  }
  private rotatedIndex(tile: Tile) { return rotateTile(tile.tx, tile.tz, this.rotation); }
  private depthKey(tile: Tile) { const [x, z] = this.rotatedIndex(tile); return (x + z) * 4096 + x; }
  private tileBox(tile: Tile, tx: number, tz: number, yLo: number, yHi: number) {
    const bounds = tile.bounds.get(this.rotation);
    if (!bounds) {
      // A baked image's box (snapped outwards to texels) bounds what the tile draws; not its bounds, which also carry the bake's depth range.
      const lod = tile.textures.get(textureKey(this.rotation, TILE_MIN_BAND));
      if (!lod?.lod) return tileScreenBox(tx, tz, yLo, yHi);
      const [ox, oy] = tileOrigin(tx, tz);
      return { sx0: ox + lod.ox, sx1: ox + lod.ox + lod.w / lod.band, sy0: oy + lod.oy, sy1: oy + lod.oy + lod.h / lod.band };
    }
    const [ox, oy] = tileOrigin(tx, tz);
    return { sx0: ox + bounds.sx0, sx1: ox + bounds.sx1, sy0: oy + bounds.sy0, sy1: oy + bounds.sy1 };
  }
  private unit(level: number, ux: number, uz: number, rotation: Rotation = this.rotation): Unit {
    const key = unitKey(rotation, level, ux, uz);
    let unit = this.units.get(key);
    if (!unit) { unit = { key, level, ux, uz, rotation, tex: null, empty: false, lastVisible: 0 }; this.units.set(key, unit); }
    return unit;
  }

  // ------------------------------------------------------------------ index + fetch
  private loadIndexes() {
    const { tx0, tx1, tz0, tz1 } = this.worldRange;
    if (tx1 < tx0 || tz1 < tz0) return;
    for (let bz = Math.floor(tz0 / INDEX_BLOCK); bz <= Math.floor(tz1 / INDEX_BLOCK); bz++) {
      for (let bx = Math.floor(tx0 / INDEX_BLOCK); bx <= Math.floor(tx1 / INDEX_BLOCK); bx++) {
        const key = tileKey(bx, bz), state = this.indexBlocks.get(key);
        if (state && (state.loading || performance.now() - state.loadedAt < 120_000)) continue;
        this.indexBlocks.set(key, { loading: true, loadedAt: state?.loadedAt ?? 0, ok: state?.ok ?? false });
        const x0 = bx * INDEX_BLOCK, z0 = bz * INDEX_BLOCK;
        void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/tiles?x0=${x0}&z0=${z0}&x1=${x0 + INDEX_BLOCK - 1}&z1=${z0 + INDEX_BLOCK - 1}`)
          .then(async response => {
            if (!response.ok) throw new Error(String(response.status));
            const body = await response.json() as { tiles: [number, number, string, number][]; regions?: [number, number, string, number, number][] };
            for (const [rx, rz, version, tiles] of body.regions ?? []) this.listRegion(rx, rz, version, tiles);
            for (const [tx, tz, hash] of body.tiles) this.listTile(tx, tz, hash);
            this.indexBlocks.set(key, { loading: false, loadedAt: performance.now(), ok: true });
            this.visibleKey = "";
            this.requestFrame();
          })
          .catch(() => { this.indexBlocks.set(key, { loading: false, loadedAt: performance.now() - 110_000, ok: state?.ok ?? false }); });
      }
    }
  }

  /** True once the index block covering world tile (tx, tz) has answered (tiles outside the world never exist). */
  private indexed(tx: number, tz: number) {
    const b = this.world.bounds;
    if (b && (tx < b.minTx || tx > b.maxTx || tz < b.minTz || tz > b.maxTz)) return true;
    const state = this.indexBlocks.get(tileKey(Math.floor(tx / INDEX_BLOCK), Math.floor(tz / INDEX_BLOCK)));
    return !!state?.ok;
  }

  private listTile(tx: number, tz: number, hash: string) {
    const key = tileKey(tx, tz), existing = this.tiles.get(key);
    if (existing?.hash === hash) return;
    if (existing) { this.dropTileData(existing, true); this.invalidateUnitsFor(tx, tz); }
    this.tiles.set(key, {
      key, tx, tz, hash, region: `${Math.floor(tx / REGION_TILES)},${Math.floor(tz / REGION_TILES)}`,
      bytes: null, encoding: "gzip", bytesSize: 0, fetching: false, meshing: false, retryAt: 0, failures: 0,
      mesh: null, bounds: new Map(), emptyRotations: 0, textures: new Map(), lastVisible: existing?.lastVisible ?? 0,
      wantedAt: existing?.wantedAt ?? 0, priority: 0, rim: null, rimId: 0,
    });
    // Units that were judged empty before this tile was known must be re-evaluated.
    this.invalidateUnitsFor(tx, tz, true);
    // A new or replaced tile object must enter the visible/wanted sets (a replacement keeps tiles.size).
    this.visibleKey = "";
    // Neighbours blended with the old content's rim are stale now.
    if (existing?.rim) this.rimChanged(tx, tz);
  }

  /** Records a pack from the index; a known region keeps its object (an in-flight request still refers to it). */
  private listRegion(rx: number, rz: number, version: string, tiles: number) {
    const key = `${rx},${rz}`, existing = this.regions.get(key);
    if (!existing) { this.regions.set(key, { key, rx, rz, version, tiles, fetching: false, retryAt: 0, failures: 0, disabled: false }); return; }
    existing.tiles = tiles;
    if (existing.version !== version) { existing.version = version; existing.failures = 0; existing.disabled = false; existing.retryAt = 0; }
  }

  private forgetTile(tile: Tile) {
    this.dropTileData(tile, true);
    this.tiles.delete(tile.key);
    this.invalidateUnitsFor(tile.tx, tile.tz);
    this.visibleKey = "";
    if (tile.rim) this.rimChanged(tile.tx, tile.tz);
  }

  /**
   * Drops merged units containing world tile (tx, tz) in every rotation (or only cached "empty" verdicts).
   * Looks up the at most 4 x MAX_LEVEL containing units directly: scanning every unit for each listed
   * tile made a whole-world index arrival a ~60 ms task.
   */
  private invalidateUnitsFor(tx: number, tz: number, emptyOnly = false) {
    for (let r = 0; r < 4; r++) {
      const rotation = r as Rotation, rx = rotateTileX(tx, tz, rotation), rz = rotateTileZ(tx, tz, rotation);
      for (let level = 1; level <= MAX_LEVEL; level++) {
        const span = 1 << level, unit = this.units.get(unitKey(rotation, level, Math.floor(rx / span), Math.floor(rz / span)));
        if (!unit || (emptyOnly && !unit.empty)) continue;
        if (unit.tex?.lod) continue; // baked on the server: does not depend on the tiles known here
        if (unit.tex) this.deleteTexture(unit.tex);
        unit.tex = null; unit.empty = false;
      }
    }
  }

  private distance(tile: Tile) {
    const [tx, tz] = this.rotatedIndex(tile), [ox, oy] = tileOrigin(tx, tz);
    return Math.hypot(ox - this.cam.sx, oy + TILE_BLOCKS / 2 - this.cam.sy);
  }

  private isEmpty(tile: Tile) { return (tile.emptyRotations & (1 << this.rotation)) !== 0; }
  /**
   * What the current view still needs from a tile: 2 = no usable texture (any band at level > 0),
   * 1 = only a stale one (newer neighbour rims change its tints), 0 = nothing.
   */
  private textureNeed(tile: Tile): number {
    if (this.isEmpty(tile)) return 0;
    const baked = this.level === 0 ? tile.textures.get(textureKey(this.rotation, this.band)) : this.anyTexture(tile);
    return !baked ? 2 : baked.stale ? 1 : 0;
  }
  private needsTexture(tile: Tile) { return this.textureNeed(tile) > 0; }
  /** The tile's mesh can be baked now: the current rotation, and not stale unless there is no texture to show at all. */
  private bakeable(tile: Tile) {
    const mesh = tile.mesh;
    return !!mesh && mesh.rotation === this.rotation && (!mesh.stale || this.textureNeed(tile) === 2);
  }
  /** Queue order: nearest first, tiles that only need a stale texture redone after all others. */
  private priorityOf(tile: Tile, need = this.textureNeed(tile)) { return this.distance(tile) + (need === 1 ? STALE_PRIORITY : 0); }

  /**
   * Network and worker queues advance from their own completions, independent of animation frames
   * (which browsers throttle in background or occluded pages); frames only bake, merge and draw.
   */
  private pump() {
    if (this.destroyed || this.loading) return;
    this.scheduleLodFetches();
    this.scheduleFetches();
    this.scheduleMeshes();
  }

  /** In the latest wanted set, not replaced by a newer hash, and still without a usable texture. */
  private isWanted(tile: Tile) {
    return tile.wantedAt >= this.frame - 1 && this.tiles.get(tile.key) === tile && this.needsTexture(tile);
  }

  /** Re-sorts the fetch and mesh queues nearest-first when the wanted set changed or the last sort is stale. */
  private refreshQueues() {
    const now = performance.now();
    if (this.queueKey === this.wantedKey && now - this.queueBuiltAt < QUEUE_REFRESH_MS) return;
    this.queueKey = this.wantedKey; this.queueBuiltAt = now;
    const imagePath = this.imagePath, needed: Tile[] = [];
    for (const tile of this.wantedTiles) {
      const need = this.textureNeed(tile);
      if (need) { tile.priority = this.priorityOf(tile, need); needed.push(tile); }
    }
    needed.sort((a, b) => a.priority - b.priority);
    // Tiles whose image a level-0 pack provides (or may: its index is loading) are neither meshed here nor fetched in regions.
    const viaLod = this.lodMode !== "off" && this.tileBand === TILE_MIN_BAND ? new Set(needed.filter(t => this.lodSource(t) !== null)) : null;
    this.fetchQueue = needed.filter(t => !t.bytes || viaLod?.has(t)); this.fetchCursor = 0;
    this.meshQueue = needed.filter(t => t.bytes && !t.meshing && (imagePath || !this.bakeable(t)) && !viaLod?.has(t)); this.meshCursor = 0;
    const want = new Map<string, number>();
    for (const tile of this.fetchQueue) if (!viaLod?.has(tile)) want.set(tile.region, (want.get(tile.region) ?? 0) + 1);
    this.regionWant = want;
  }

  private scheduleFetches() {
    if (this.fetches >= MAX_FETCHES) return;
    this.refreshQueues();
    const now = performance.now(), queue = this.fetchQueue;
    // Skipped tiles (fetched, in flight, backing off, no longer wanted) leave the queue; the next refresh re-adds any still needed.
    while (this.fetches < MAX_FETCHES && this.fetchCursor < queue.length) {
      const tile = queue[this.fetchCursor++];
      if (tile.fetching || tile.retryAt > now || !this.isWanted(tile)) continue;
      // A level-0 pack draws 64 tiles in one request (even tiles whose bytes are here: unpacking beats
      // rasterizing): fetch it (once; "done" here means the texture went since), or wait for its index.
      const lod = this.lodSource(tile);
      if (lod === undefined) continue;
      if (lod) {
        if (lod.state === "done") lod.state = "listed";
        if (lod.state === "listed") this.fetchLodPack(lod);
        continue;
      }
      if (tile.bytes) continue;
      // Nearest-first still holds: a region is requested when its nearest wanted tile comes up.
      const region = this.regions.get(tile.region);
      if (region && !region.disabled && !region.fetching && region.retryAt <= now && region.tiles > 0 &&
        (this.regionWant.get(region.key) ?? 0) >= region.tiles * REGION_WANT_SHARE) this.fetchRegion(region);
      else this.fetchTile(tile);
    }
  }

  /**
   * One request for a region's whole pack (see REGION_WANT_SHARE). Its listed tiles count as fetching
   * meanwhile. Stale, missing or oversized packs send the tiles back to single requests; tiles the
   * request did not fill are queued again so they never wait for input.
   */
  private fetchRegion(region: Region) {
    this.fetches++; region.fetching = true;
    const members: Tile[] = [];
    for (let lz = 0; lz < REGION_TILES; lz++) for (let lx = 0; lx < REGION_TILES; lx++) {
      const tile = this.tiles.get(tileKey(region.rx * REGION_TILES + lx, region.rz * REGION_TILES + lz));
      if (tile && !tile.bytes && !tile.fetching) { tile.fetching = true; members.push(tile); }
    }
    const backOff = (ms: number) => { region.retryAt = performance.now() + ms; for (const tile of members) tile.retryAt = region.retryAt; };
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/region/${region.rx}/${region.rz}?v=${region.version}`)
      .then(async response => {
        if (response.status === 409) {
          // The pack changed since the index answered: retry with the current version (a few times at most).
          const body = await response.json() as { hash?: unknown };
          if (typeof body.hash === "string" && /^[0-9a-f]{32}$/.test(body.hash) && ++region.failures < 3) region.version = body.hash;
          else region.disabled = true;
          return;
        }
        if (response.status === 404 || response.status === 413) { region.disabled = true; return; }
        if (response.status === 429 || response.status === 503) { backOff(1000); return; }
        if (!response.ok) throw new Error(String(response.status));
        const buffer = await response.arrayBuffer();
        if (this.destroyed) return;
        const pack = parsePack(buffer, region.rx, region.rz);
        this.stats.downloaded += buffer.byteLength;
        region.failures = 0;
        for (const entry of pack.tiles) {
          // The pack is the current content: an older index hash for a tile is replaced by the pack's.
          let tile = this.tiles.get(tileKey(entry.tx, entry.tz));
          if (!tile || tile.hash !== entry.hash) { this.listTile(entry.tx, entry.tz, entry.hash); tile = this.tiles.get(tileKey(entry.tx, entry.tz))!; }
          if (tile.bytes) continue;
          tile.bytes = buffer.slice(entry.offset, entry.offset + entry.length);
          tile.bytesSize = entry.length;
          tile.encoding = pack.encoding;
          this.stats.bytes += entry.length;
          this.meshQueue.push(tile);
        }
        // Listed by an older index but no longer stored: the pack is authoritative, so the tile is gone
        // (otherwise it would keep asking for this region).
        const present = new Set(pack.tiles.map(entry => tileKey(entry.tx, entry.tz)));
        for (const tile of members) if (!present.has(tile.key) && this.tiles.get(tile.key) === tile) this.forgetTile(tile);
      })
      .catch(() => {
        if (++region.failures >= 3) region.disabled = true;
        else backOff(Math.min(30_000, 1000 * 2 ** region.failures));
      })
      .finally(() => {
        region.fetching = false;
        for (const tile of members) tile.fetching = false;
        this.fetches--;
        // The cursor has passed these tiles; queue the ones still missing so a retry or fallback follows.
        for (const tile of members) if (!tile.bytes && this.isWanted(tile)) this.fetchQueue.push(tile);
        this.pump(); this.requestFrame();
      });
  }

  private fetchTile(tile: Tile) {
    this.fetches++; tile.fetching = true;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/${tile.tx}/${tile.tz}?v=${tile.hash}`)
      .then(async response => {
        if (response.status === 409) { const body = await response.json() as { hash: string }; this.listTile(tile.tx, tile.tz, body.hash); return; }
        if (response.status === 429 || response.status === 503) { tile.retryAt = performance.now() + 1000; return; }
        if (!response.ok) throw new Error(String(response.status));
        const bytes = await response.arrayBuffer();
        this.stats.downloaded += bytes.byteLength;
        // Replaced by a newer hash meanwhile, or already filled by an overlapping region response.
        if (this.tiles.get(tile.key) !== tile || this.destroyed || tile.bytes) return;
        tile.bytes = bytes;
        tile.bytesSize = tile.bytes.byteLength;
        tile.encoding = response.headers.get("x-tile-encoding") || "identity";
        this.stats.bytes += tile.bytesSize;
        this.meshQueue.push(tile);
      })
      .catch(() => { tile.failures++; tile.retryAt = performance.now() + Math.min(30_000, 1000 * 2 ** tile.failures); })
      .finally(() => { tile.fetching = false; this.fetches--; this.pump(); this.requestFrame(); });
  }

  // ------------------------------------------------------------------ baked LOD (scripts/map-lod.mjs)
  /** Asks for the LOD index blocks the view can use: its merge level, and level 0 for tile images unless merged units come baked. */
  private loadLodIndexes() {
    if (this.lodMode === "off" || this.loading || this.tileBand !== TILE_MIN_BAND) return;
    const { tx0, tx1, tz0, tz1 } = this.rotatedRange;
    if (tx1 < tx0 || tz1 < tz0) return;
    const levels = this.level > 0 && this.lodFresh ? [this.level] : this.level > 0 ? [this.level, 0] : [0];
    for (const level of levels) {
      const span = LOD_PACK_UNITS << level, block = LOD_INDEX_BLOCK; // rotated tiles per pack side
      for (let bz = Math.floor(Math.floor(tz0 / span) / block); bz <= Math.floor(Math.floor(tz1 / span) / block); bz++) {
        for (let bx = Math.floor(Math.floor(tx0 / span) / block); bx <= Math.floor(Math.floor(tx1 / span) / block); bx++) this.requestLodBlock(this.rotation, level, bx, bz);
      }
    }
  }

  private requestLodBlock(rotation: Rotation, level: number, bx: number, bz: number) {
    const key = unitKey(rotation, level, bx, bz), state = this.lodBlocks.get(key);
    if (this.lodMode === "off" || (state && (state.loading || performance.now() - state.loadedAt < 120_000))) return;
    this.lodBlocks.set(key, { loading: true, loadedAt: state?.loadedAt ?? 0, ok: state?.ok ?? false });
    this.lodLoading++;
    const x0 = bx * LOD_INDEX_BLOCK, z0 = bz * LOD_INDEX_BLOCK, x1 = x0 + LOD_INDEX_BLOCK - 1, z1 = z0 + LOD_INDEX_BLOCK - 1;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/lod?r=${rotation}&l=${level}&x0=${x0}&z0=${z0}&x1=${x1}&z1=${z1}`)
      .then(async response => {
        // No bake for this world (the index only answers 404 then): the client's own path from now on.
        if (response.status === 404) { this.disableLod(); return; }
        if (!response.ok) throw new Error(String(response.status));
        const body = await response.json() as { registryHash: string; atlasHash: string; fresh: boolean; packs: [number, number, string, number, number][] };
        if (this.destroyed || this.lodMode === "off") return;
        this.acceptLodBlock(rotation, level, bx, bz, body);
      })
      // Retried after 10 s; meanwhile tiles take their own path (merged units wait, showing what they have).
      .catch(() => { this.lodBlocks.set(key, { loading: false, loadedAt: performance.now() - 110_000, ok: state?.ok ?? false }); })
      .finally(() => {
        this.lodLoading--;
        this.visibleKey = ""; this.queueBuiltAt = -Infinity;
        this.pump(); this.requestFrame();
      });
  }

  private acceptLodBlock(rotation: Rotation, level: number, bx: number, bz: number, body: { registryHash: string; atlasHash: string; fresh: boolean; packs: [number, number, string, number, number][] }) {
    // Drawn with other block assets than ours: its images would not match what this client draws.
    if (body.registryHash !== this.lodAssets.registryHash || body.atlasHash !== this.lodAssets.atlasHash) { this.disableLod(); return; }
    const fresh = body.fresh === true;
    // Merged units switch between the bake and the client's own merges: start them over.
    if (this.lodMode === "on" && fresh !== this.lodFresh) this.resetUnits();
    this.lodMode = "on"; this.lodFresh = fresh;
    const listed = new Set<number>();
    for (const [px, pz, version] of body.packs) {
      const key = unitKey(rotation, level, px, pz), existing = this.lodPacks.get(key);
      listed.add(key);
      if (existing?.version === version) continue;
      if (existing) this.forgetLodPack(existing); // a newer bake: what came from the old pack goes
      this.lodPacks.set(key, { key, rotation, level, px, pz, version, state: "listed", retryAt: 0, failures: 0, wantedAt: 0, priority: 0, held: new Map() });
    }
    for (const pack of [...this.lodPacks.values()]) {
      if (pack.rotation === rotation && pack.level === level && !listed.has(pack.key) &&
        Math.floor(pack.px / LOD_INDEX_BLOCK) === bx && Math.floor(pack.pz / LOD_INDEX_BLOCK) === bz) this.forgetLodPack(pack);
    }
    this.lodBlocks.set(unitKey(rotation, level, bx, bz), { loading: false, loadedAt: performance.now(), ok: true });
  }

  /**
   * The LOD pack holding unit (ux, uz) of `level` (rotated tiles at level 0): null when there is none,
   * undefined while the index block that would list it has not answered (it is asked for here if needed).
   */
  private lodPackAt(rotation: Rotation, level: number, ux: number, uz: number): LodPack | null | undefined {
    const px = Math.floor(ux / LOD_PACK_UNITS), pz = Math.floor(uz / LOD_PACK_UNITS);
    const bx = Math.floor(px / LOD_INDEX_BLOCK), bz = Math.floor(pz / LOD_INDEX_BLOCK), block = this.lodBlocks.get(unitKey(rotation, level, bx, bz));
    if (!block) this.requestLodBlock(rotation, level, bx, bz);
    if (!block?.ok) return undefined;
    return this.lodPacks.get(unitKey(rotation, level, px, pz)) ?? null;
  }

  /**
   * Where the tile's image at TILE_MIN_BAND can come from a level-0 pack: the pack (to fetch or wait for),
   * null when it cannot (no bake or pack, the pack backing off, or holding another version of the tile),
   * undefined while the index block is still loading (worth a short wait: one pack serves 64 tiles).
   */
  private lodSource(tile: Tile): LodPack | null | undefined {
    if (this.lodMode === "off" || this.tileBand !== TILE_MIN_BAND) return null;
    const [x, z] = this.rotatedIndex(tile);
    const pack = this.lodPackAt(this.rotation, 0, x, z);
    if (pack === undefined) {
      const block = this.lodBlocks.get(unitKey(this.rotation, 0, Math.floor(Math.floor(x / LOD_PACK_UNITS) / LOD_INDEX_BLOCK), Math.floor(Math.floor(z / LOD_PACK_UNITS) / LOD_INDEX_BLOCK)));
      return block?.loading ? undefined : null;
    }
    if (!pack || (pack.state === "listed" && pack.retryAt > performance.now())) return null;
    if (pack.state === "done" && pack.held.get((z - pack.pz * LOD_PACK_UNITS) * LOD_PACK_UNITS + x - pack.px * LOD_PACK_UNITS) !== tile.hash) return null;
    return pack;
  }

  /** Distance of a pack's centre from the view centre (screen units), for nearest-first fetching. */
  private lodDistance(pack: LodPack) {
    const tiles = LOD_PACK_UNITS << pack.level, [ox, oy] = tileOrigin((pack.px + 0.5) * tiles, (pack.pz + 0.5) * tiles);
    return Math.hypot(ox - this.cam.sx, oy - this.cam.sy);
  }

  /** Fetches the packs a merged view wants, nearest first, within the shared fetch limit. */
  private scheduleLodFetches() {
    if (this.fetches >= MAX_FETCHES || !this.lodWanted.length) return;
    const now = performance.now();
    this.lodWanted.sort((a, b) => a.priority - b.priority);
    for (const pack of this.lodWanted) {
      if (this.fetches >= MAX_FETCHES) break;
      if (pack.state === "listed" && pack.retryAt <= now && this.lodPacks.get(pack.key) === pack) this.fetchLodPack(pack);
    }
  }

  private fetchLodPack(pack: LodPack) {
    this.fetches++; pack.state = "fetching";
    const backOff = (ms: number) => { pack.state = "listed"; pack.failures++; pack.retryAt = performance.now() + ms; };
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/lod/${pack.rotation}/${pack.level}/${pack.px}/${pack.pz}?v=${pack.version}`)
      .then(async response => {
        if (response.status === 409) {
          // Baked again since the index answered: take the current version (its index entry follows on the next refresh).
          const body = await response.json() as { hash?: unknown };
          if (typeof body.hash === "string" && /^[0-9a-f]{32}$/.test(body.hash) && pack.failures < 3) { pack.version = body.hash; pack.failures++; pack.state = "listed"; }
          else backOff(30_000);
          return;
        }
        if (response.status === 429 || response.status === 503) { pack.state = "listed"; pack.retryAt = performance.now() + 1000; return; }
        if (!response.ok) throw new Error(String(response.status));
        const buffer = await response.arrayBuffer();
        this.stats.downloaded += buffer.byteLength; this.stats.lodDownloaded += buffer.byteLength;
        if (this.destroyed || this.lodPacks.get(pack.key) !== pack) return;
        pack.state = "decoding";
        this.lodQueue.push({ pack, buffer });
      })
      .catch(() => backOff(Math.min(30_000, 1000 * 2 ** (pack.failures + 1))))
      .finally(() => {
        this.fetches--;
        // Tiles skipped while the pack was in flight go back in line (they take it or their own path now).
        this.queueBuiltAt = -Infinity;
        this.pump(); this.requestFrame();
      });
  }

  /** A pack's unpacked images become textures: merged units at their level, tile images where the pack names the tile's current hash. */
  private applyLodPack(pack: LodPack, images: LodWorkerImage[]) {
    if (this.lodPacks.get(pack.key) !== pack) return; // forgotten or replaced meanwhile
    pack.state = "done"; pack.held = new Map(); this.stats.lodPacks++;
    const band = lodBand(pack.level), bit = 1 << pack.rotation, key = textureKey(pack.rotation, TILE_MIN_BAND);
    for (const image of images) {
      const ux = pack.px * LOD_PACK_UNITS + image.lx, uz = pack.pz * LOD_PACK_UNITS + image.lz;
      pack.held.set(image.lz * LOD_PACK_UNITS + image.lx, image.sourceHash);
      if (pack.level === 0) {
        const tile = this.tiles.get(tileKey(unrotateTileX(ux, uz, pack.rotation), unrotateTileZ(ux, uz, pack.rotation)));
        if (!tile || tile.hash !== image.sourceHash) continue; // another version: the tile takes its own path
        const previous = tile.textures.get(key);
        if (previous?.lod === pack.version || (previous && !previous.lod && !previous.stale)) continue;
        if (previous) this.deleteTexture(previous);
        tile.textures.set(key, this.lodTexture(image, band, pack.version));
        tile.emptyRotations &= ~bit;
      } else {
        const unit = this.unit(pack.level, ux, uz, pack.rotation);
        if (unit.tex?.lod === pack.version) continue;
        if (unit.tex) this.deleteTexture(unit.tex);
        unit.tex = this.lodTexture(image, band, pack.version); unit.empty = false;
      }
    }
    // A fresh bake lists every tile with something to draw in this rotation: the rest are empty here.
    if (pack.level === 0 && this.lodFresh) {
      for (let lz = 0; lz < LOD_PACK_UNITS; lz++) for (let lx = 0; lx < LOD_PACK_UNITS; lx++) {
        if (pack.held.has(lz * LOD_PACK_UNITS + lx)) continue;
        const ux = pack.px * LOD_PACK_UNITS + lx, uz = pack.pz * LOD_PACK_UNITS + lz;
        const tile = this.tiles.get(tileKey(unrotateTileX(ux, uz, pack.rotation), unrotateTileZ(ux, uz, pack.rotation)));
        if (tile) tile.emptyRotations |= bit;
      }
    }
    this.visibleKey = "";
  }

  private lodTexture(image: LodWorkerImage, band: number, version: string): Baked {
    const gl = this.gl, tex = this.newTexture(image.w, image.h);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, image.w, image.h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(image.pixels));
    const bytes = image.w * image.h * 4;
    this.stats.textureBytes += bytes;
    return { tex, w: image.w, h: image.h, ox: image.ox / band, oy: image.oy / band, band, bytes, lod: version };
  }

  /** Drops a pack and what came from it (textures, empty verdicts); in-flight work for it is dropped on arrival. */
  private forgetLodPack(pack: LodPack) {
    if (this.lodPacks.get(pack.key) === pack) this.lodPacks.delete(pack.key);
    const key = textureKey(pack.rotation, TILE_MIN_BAND);
    for (let lz = 0; lz < LOD_PACK_UNITS; lz++) for (let lx = 0; lx < LOD_PACK_UNITS; lx++) {
      const ux = pack.px * LOD_PACK_UNITS + lx, uz = pack.pz * LOD_PACK_UNITS + lz;
      if (pack.level === 0) {
        const tile = this.tiles.get(tileKey(unrotateTileX(ux, uz, pack.rotation), unrotateTileZ(ux, uz, pack.rotation)));
        const baked = tile?.textures.get(key);
        if (tile && baked?.lod === pack.version) { this.deleteTexture(baked); tile.textures.delete(key); }
        if (tile) tile.emptyRotations &= ~(1 << pack.rotation);
      } else {
        const unit = this.units.get(unitKey(pack.rotation, pack.level, ux, uz));
        if (!unit) continue;
        if (unit.tex?.lod === pack.version) { this.deleteTexture(unit.tex); unit.tex = null; }
        unit.empty = false;
      }
    }
    this.visibleKey = "";
  }

  /** No usable bake: everything from it goes and the client's own path takes over. */
  private disableLod() {
    if (this.lodMode === "off") return;
    const wasMerged = this.lodMode === "on" && this.lodFresh;
    this.lodMode = "off"; this.lodFresh = false;
    for (const pack of [...this.lodPacks.values()]) this.forgetLodPack(pack);
    this.lodQueue = []; this.lodWanted = [];
    if (wasMerged) this.resetUnits();
    this.queueBuiltAt = -Infinity; this.visibleKey = "";
  }

  /** Forgets every merged unit (textures and empty verdicts); they are built again as the view needs them. */
  private resetUnits() {
    for (const unit of this.units.values()) if (unit.tex) this.deleteTexture(unit.tex);
    this.units.clear();
    this.visibleUnits = [];
    this.visibleKey = "";
  }

  // ------------------------------------------------------------------ meshing (workers)
  /**
   * Hands tiles with bytes to idle workers. Where the tile band is TILE_MIN_BAND (a block face is about
   * a texel), workers rasterize the tile image directly; otherwise they build a mesh for a GPU bake,
   * throttled by how many uploaded meshes still wait for one.
   */
  private scheduleMeshes() {
    // Downloaded LOD packs first: unpacking one takes a few milliseconds and brings up to 64 images.
    for (const slot of this.workers) {
      if (!this.lodQueue.length) break;
      if (!slot.ready || slot.busy) continue;
      const { pack, buffer } = this.lodQueue.shift()!;
      if (this.lodPacks.get(pack.key) !== pack) continue; // forgotten meanwhile
      const id = this.nextMeshId++;
      slot.busy = true;
      this.lodRequests.set(id, pack);
      slot.worker.postMessage({ type: "lod", id, bytes: buffer, rotation: pack.rotation, level: pack.level, px: pack.px, pz: pack.pz } satisfies TileWorkerRequest, [buffer]);
    }
    const idle = this.workers.filter(w => w.ready && !w.busy);
    if (!idle.length) return;
    this.refreshQueues();
    const rot = this.rotation, queue = this.meshQueue, image = this.imagePath;
    let meshSlots = this.stats.meshBytes > MESH_BUDGET ? 0 : MAX_UNBAKED_MESHES - this.meshRequests.size - this.unbakedCount;
    for (const slot of idle) {
      if (image ? !slot.images : meshSlots <= 0) continue;
      let tile: Tile | null = null;
      while (!tile && this.meshCursor < queue.length) {
        const candidate = queue[this.meshCursor++];
        if (candidate.bytes && !candidate.meshing && (image || !this.bakeable(candidate)) && this.isWanted(candidate)) tile = candidate;
      }
      if (!tile) break;
      if (!image) meshSlots--;
      const id = this.nextMeshId++;
      tile.meshing = true; slot.busy = true;
      // Every neighbour rim known now goes along; the tile's own rim is asked for until it is known.
      const { rims, ids } = this.neighbourhood(tile);
      rims[CENTRE_SLOT] = null; ids[CENTRE_SLOT] = 0;
      this.meshRequests.set(id, { tile, rotation: rot, image, rims: ids });
      const common = { id, bytes: tile.bytes!, encoding: tile.encoding, rotation: rot, rims, rim: !tile.rim };
      slot.worker.postMessage((image ? { type: "image", ...common, band: TILE_MIN_BAND } : { type: "mesh", ...common }) satisfies TileWorkerRequest);
    }
  }

  private onWorker(slot: WorkerSlot, message: TileWorkerResponse) {
    if (this.destroyed) return;
    if (message.type === "ready") { slot.ready = true; slot.images = message.images; this.pump(); this.requestFrame(); return; }
    if (message.type === "init-error") { this.fail(`블록 정보를 불러오지 못했습니다: ${message.message}`); return; }
    slot.busy = false;
    const lodPack = this.lodRequests.get(message.id);
    if (lodPack) {
      this.lodRequests.delete(message.id);
      if (message.type === "lod") this.applyLodPack(lodPack, message.images);
      else if (this.lodPacks.get(lodPack.key) === lodPack) { lodPack.state = "listed"; lodPack.failures++; lodPack.retryAt = performance.now() + 30_000; } // unreadable: the client's own path meanwhile
      this.queueBuiltAt = -Infinity;
      this.pump(); this.requestFrame();
      return;
    }
    const request = this.meshRequests.get(message.id);
    this.meshRequests.delete(message.id);
    this.pump(); // keep the worker fed without waiting for the next animation frame
    if (!request) { this.requestFrame(); return; }
    const { tile, rotation, rims } = request;
    tile.meshing = false;
    // A newer hash may have replaced this tile while it was meshing; never upload stale geometry.
    if (this.tiles.get(tile.key) !== tile) { this.requestFrame(); return; }
    if (message.type === "mesh-error" || message.type === "lod") { // "lod" answers only LOD requests: a mismatch is a failure
      tile.failures++; tile.retryAt = performance.now() + 5000;
      if (tile.bytes) { this.stats.bytes -= tile.bytesSize; tile.bytes = null; }
      this.requestFrame(); return;
    }
    this.acceptResult(tile, rotation, rims, message);
    // The view may have changed band or rotation while this ran, and the queues skipped the tile then
    // (it was busy): queue it again if it still lacks a usable texture, so it cannot wait for input.
    if (tile.bytes && this.isWanted(tile)) { this.meshQueue.push(tile); this.pump(); }
  }

  private acceptResult(tile: Tile, rotation: Rotation, rims: Int32Array, message: Extract<TileWorkerResponse, { type: "mesh" | "image" }>) {
    const done = this.stats.meshes + this.stats.images;
    this.stats.meshMs = (this.stats.meshMs * done + message.decodeMs + message.meshMs) / (done + 1);
    if (message.rim && !tile.rim) { tile.rim = message.rim; tile.rimId = ++this.rimSerial; this.rimChanged(tile.tx, tile.tz); }
    // Stale on arrival when a neighbour's rim came in while the worker ran.
    const stamp: RimStamp = { rims, stale: this.isStale(rims, this.neighbourhood(tile)) };
    if (message.type === "image") { this.stats.images++; this.storeImage(tile, rotation, message.image, stamp); return; }
    this.stats.meshes++;
    const mesh = message.mesh;
    tile.bounds.set(rotation, mesh.bounds);
    this.deleteMesh(tile);
    if (!mesh.faces) { tile.emptyRotations |= 1 << rotation; this.visibleKey = ""; this.requestFrame(); return; }
    if (rotation !== this.rotation) { this.requestFrame(); return; } // the view rotated meanwhile
    // A stale texture already shows, so baking a stale mesh changes nothing: onWorker queues the tile again.
    if (stamp.stale && this.textureNeed(tile) === 1) { this.requestFrame(); return; }
    const gl = this.gl;
    const vao = gl.createVertexArray()!, vbo = gl.createBuffer()!, ibo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_BYTES, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.UNSIGNED_SHORT, true, VERTEX_BYTES, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, VERTEX_BYTES, 16);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    const bytes = mesh.vertices.byteLength + mesh.indices.byteLength;
    tile.mesh = { vao, vbo, ibo, opaqueCount: mesh.opaqueCount, blendCount: mesh.blendCount, bytes, rotation, ...stamp };
    this.stats.meshBytes += bytes;
    if (this.needsTexture(tile) && this.bakeable(tile)) this.unbakedCount++;
    this.visibleKey = ""; // real bounds may change visibility
    this.requestFrame();
  }

  // ------------------------------------------------------------------ neighbour rims (biome blend)
  /** The 3x3 rims around a tile by neighbourSlot (the centre is its own) and their ids, null / 0 where unknown. */
  private neighbourhood(tile: Tile) {
    const rims: (TileRim | null)[] = new Array(9).fill(null), ids = new Int32Array(9);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const other = dx || dz ? this.tiles.get(tileKey(tile.tx + dx, tile.tz + dz)) : tile;
      if (!other?.rim) continue;
      const slot = neighbourSlot(dx, dz);
      rims[slot] = other.rim; ids[slot] = other.rimId;
    }
    return { rims, ids };
  }

  /** Whether something built with the neighbour rims `built` (ids) has other tints or edge water faces than the rims `around` the tile give now. */
  private isStale(built: Int32Array, around: { rims: (TileRim | null)[]; ids: Int32Array }, memo?: { tints: Int8Array; water: Int8Array }) {
    return !!around.rims[CENTRE_SLOT]
      && (rimsChangeTints(built, around.ids, around.rims, memo?.tints) || edgeWaterChanges(built, around.ids, around.rims, memo?.water));
  }

  /**
   * Marks the tile's mesh and textures stale where the rims known now change their tints. Merged units
   * that used a texture turning stale are dropped: they merge again once it is redone, and meanwhile
   * draw their children. True when anything turned stale.
   */
  private checkTile(tile: Tile) {
    if (!tile.rim) return false;
    const around = this.neighbourhood(tile), memo = { tints: new Int8Array(9).fill(-1), water: new Int8Array(EDGE_SIDES).fill(-1) };
    let changed = false, textures = false;
    if (tile.mesh && !tile.mesh.stale && this.isStale(tile.mesh.rims, around, memo)) { tile.mesh.stale = true; changed = true; }
    for (const baked of tile.textures.values()) {
      if (baked.rims && !baked.stale && this.isStale(baked.rims, around, memo)) { baked.stale = true; changed = textures = true; }
    }
    if (textures) this.invalidateUnitsFor(tile.tx, tile.tz);
    return changed;
  }

  /** The rim of world tile (tx, tz) appeared, changed or went away: re-check its neighbours' meshes and textures. */
  private rimChanged(tx: number, tz: number) {
    let changed = false;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const tile = dx || dz ? this.tiles.get(tileKey(tx + dx, tz + dz)) : undefined;
      if (tile && this.checkTile(tile)) changed = true;
    }
    // Re-sort the queues soon so stale tiles get in line (behind everything missing).
    if (changed) { this.queueBuiltAt = -Infinity; this.requestFrame(); }
  }

  // ------------------------------------------------------------------ baking + merging
  /**
   * Level 0: bake visible tiles at the current band. Level >= 1: walk visible units, merge those whose
   * children are ready, and collect leaf tiles that still need any texture (baked at TILE_MIN_BAND).
   * Returns true when work remains for later frames.
   */
  private workWithinBudget(frameStart: number): boolean {
    const budget = { baked: 0, indices: 0, leaves: 0 };
    const open = () => budget.baked < MIN_BAKES_PER_FRAME || (performance.now() - frameStart <= BAKE_BUDGET_MS && budget.indices <= BAKE_INDEX_BUDGET);
    if (this.level === 0) {
      this.setWanted(this.visibleTiles);
      // On the image path textures come from the workers; meshes left from finer bands are not baked.
      const ready = this.imagePath ? [] : this.nearestFirst(this.visibleTiles.filter(t => this.needsTexture(t) && this.bakeable(t)));
      const baked = this.bakeTiles(ready, this.band, budget, open);
      this.lodWanted = [];
      return baked < ready.length;
    }
    // Pack arrivals wake the loop; units found empty need one more frame to leave the visible list.
    if (this.lodMerged) return this.wantLodUnits();
    this.lodWanted = [];
    // The first LOD answer decides between baked units and merging from tiles; it comes quickly.
    if (this.lodDeciding) { this.setWanted([]); return false; }
    const wanted = new Set<Tile>();
    let pending = false;
    for (const unit of this.visibleUnits) {
      if (unit.tex || unit.empty) continue;
      const state = this.ensureUnit(unit, wanted, budget, open);
      if (state === "pending") pending = true;
    }
    this.setWanted([...wanted]);
    // Leaf bakes for merged views happen at the coarsest tile band.
    const leaves = this.imagePath ? [] : this.nearestFirst(this.wantedTiles.filter(t => this.bakeable(t)));
    const baked = this.bakeTiles(leaves, TILE_MIN_BAND, budget, open);
    if (baked < leaves.length) return true;
    return (pending || baked > 0) && (leaves.length > 0 || this.visibleUnits.some(u => !u.tex && !u.empty));
  }

  /**
   * Merged view from a fresh bake: every visible unit without a texture wants its pack (nearest first);
   * a unit the bake has nothing for is empty. No tile is involved.
   */
  /** Wants the packs of visible units without a texture; returns whether some unit turned out empty. */
  private wantLodUnits() {
    this.setWanted([]);
    const wanted: LodPack[] = [];
    let emptied = false;
    for (const unit of this.visibleUnits) {
      if (unit.tex || unit.empty) continue;
      const pack = this.lodPackAt(unit.rotation, unit.level, unit.ux, unit.uz);
      if (pack === undefined) continue; // its index block has not answered yet
      if (!pack || (pack.state === "done" && !pack.held.has((unit.uz - pack.pz * LOD_PACK_UNITS) * LOD_PACK_UNITS + unit.ux - pack.px * LOD_PACK_UNITS))) {
        unit.empty = true; this.visibleKey = ""; emptied = true;
        continue;
      }
      if (pack.state === "done") pack.state = "listed"; // its texture was evicted: fetch it again (an HTTP cache hit)
      if (pack.wantedAt !== this.frame) { pack.wantedAt = this.frame; pack.priority = this.lodDistance(pack); wanted.push(pack); }
    }
    this.lodWanted = wanted;
    return emptied;
  }

  private setWanted(tiles: Tile[]) {
    this.wantedTiles = tiles;
    for (const tile of tiles) tile.wantedAt = this.frame;
    this.wantedKey = this.visibleKey;
  }

  private nearestFirst(tiles: Tile[]) {
    for (const tile of tiles) tile.priority = this.priorityOf(tile);
    return tiles.sort((a, b) => a.priority - b.priority);
  }

  /** Bakes tiles in order while the frame budget lasts; returns how many were attempted. */
  private bakeTiles(tiles: Tile[], band: number, budget: { baked: number; indices: number }, open: () => boolean) {
    let attempted = 0;
    for (const tile of tiles) {
      if (!open()) break;
      budget.indices += tile.mesh!.opaqueCount + tile.mesh!.blendCount;
      this.bake(tile, band); budget.baked++; attempted++;
    }
    // Meshes still waiting for a bake drive the worker backpressure (uploads add to it between frames).
    this.unbakedCount = tiles.length - attempted;
    return attempted;
  }

  /**
   * Readiness of a unit; merges it when all children are ready (within budget). It is walked every
   * frame through every visible unit still without a texture (a whole-world load starts at ~8,500
   * calls per frame), so it allocates nothing; merge() gathers the children itself.
   * Pending if any child is pending, else ready if any child is ready, else empty.
   */
  private ensureUnit(unit: Unit, wanted: Set<Tile>, budget: { baked: number; leaves: number }, open: () => boolean): Status {
    if (unit.tex) return "ready";
    if (unit.empty) return "empty";
    let pending = false, ready = false;
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
      if (unit.level === 1) {
        const tx = unit.ux * 2 + dx, tz = unit.uz * 2 + dz, wx = unrotateTileX(tx, tz, unit.rotation), wz = unrotateTileZ(tx, tz, unit.rotation);
        const tile = this.tiles.get(tileKey(wx, wz));
        if (!tile) { if (!this.indexed(wx, wz)) pending = true; continue; }
        if (this.isEmpty(tile)) continue;
        // A stale texture holds the merge back until it is redone (checkTile dropped the units merged from it).
        const baked = this.anyTexture(tile);
        if (baked && !baked.stale) { ready = true; continue; }
        if (budget.leaves++ < MAX_LEAVES_PER_FRAME) wanted.add(tile);
        pending = true;
      } else {
        const state = this.ensureUnit(this.unit(unit.level - 1, unit.ux * 2 + dx, unit.uz * 2 + dz), wanted, budget, open);
        if (state === "pending") pending = true;
        else if (state === "ready") ready = true;
      }
    }
    if (pending) return "pending";
    if (!ready) { unit.empty = true; return "empty"; }
    if (!open()) return "pending";
    this.merge(unit); budget.baked++;
    return "ready";
  }

  private anyTexture(tile: Tile): Baked | null {
    if (!tile.textures.size) return null;
    let best: Baked | null = null;
    const prefix = ROTATION_PREFIX[this.rotation];
    for (const [key, baked] of tile.textures) if (key.startsWith(prefix) && (!best || Math.abs(Math.log2(baked.band / TILE_MIN_BAND)) < Math.abs(Math.log2(best.band / TILE_MIN_BAND)))) best = baked;
    return best;
  }

  private bake(tile: Tile, band: number) {
    const gl = this.gl, mesh = tile.mesh!, bounds = tile.bounds.get(mesh.rotation)!;
    const started = performance.now();
    let b = band;
    let x0 = Math.floor(bounds.sx0 * b), x1 = Math.ceil(bounds.sx1 * b), y0 = Math.floor(bounds.sy0 * b), y1 = Math.ceil(bounds.sy1 * b);
    while ((x1 - x0 > this.maxTexture || y1 - y0 > this.maxTexture) && b > TILE_MIN_BAND) {
      b /= 2; x0 = Math.floor(bounds.sx0 * b); x1 = Math.ceil(bounds.sx1 * b); y0 = Math.floor(bounds.sy0 * b); y1 = Math.ceil(bounds.sy1 * b);
    }
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    const tex = this.createTarget(w, h, true);
    if (!tex) return;
    gl.useProgram(this.bakeProgram);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    // Texel (0,0) is the screen-space top-left (x0/b, y0/b); rows are written bottom-up (sampled flipped).
    gl.uniform4f(this.bakeView, x0 / b, y0 / b, w / b, h / b);
    gl.uniform2f(this.bakeDepth, bounds.d0 - 1, bounds.d1 + 1);
    gl.bindVertexArray(mesh.vao);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.uniform1i(this.bakePass, 0);
    if (mesh.opaqueCount) gl.drawElements(gl.TRIANGLES, mesh.opaqueCount, gl.UNSIGNED_INT, 0);
    if (mesh.blendCount) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.uniform1i(this.bakePass, 1);
      gl.drawElements(gl.TRIANGLES, mesh.blendCount, gl.UNSIGNED_INT, mesh.opaqueCount * 4);
      gl.depthMask(true);
    }
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    const key = textureKey(mesh.rotation, band), previous = tile.textures.get(key);
    if (previous) this.deleteTexture(previous);
    const bytes = w * h * 4;
    tile.textures.set(key, { tex, w, h, ox: x0 / b, oy: y0 / b, band: b, bytes, rims: mesh.rims, stale: mesh.stale });
    this.stats.textureBytes += bytes;
    this.stats.bakeMs = (this.stats.bakeMs * this.stats.bakes + performance.now() - started) / (this.stats.bakes + 1);
    this.stats.bakes++;
  }

  /** An immutable RGBA8 texture, left bound to TEXTURE_2D. */
  private newTexture(w: number, h: number) {
    const gl = this.gl, tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    // Nearest both ways: linear sampling would blend tile edges with transparent texels (visible seams).
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Stores a worker-rasterized tile image (same texel grid and layout as a baked texture). */
  private storeImage(tile: Tile, rotation: Rotation, image: TileImage, stamp: RimStamp) {
    tile.bounds.set(rotation, image.bounds);
    if (!image.faces) { tile.emptyRotations |= 1 << rotation; this.visibleKey = ""; this.requestFrame(); return; }
    const gl = this.gl, tex = this.newTexture(image.w, image.h);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, image.w, image.h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(image.pixels));
    const key = textureKey(rotation, image.band), previous = tile.textures.get(key);
    if (previous) this.deleteTexture(previous);
    const bytes = image.w * image.h * 4;
    tile.textures.set(key, { tex, w: image.w, h: image.h, ox: image.ox, oy: image.oy, band: image.band, bytes, ...stamp });
    this.stats.textureBytes += bytes;
    this.visibleKey = ""; // real bounds may change visibility
    this.requestFrame();
  }

  /** Allocates a texture and binds it (with an exactly sized depth buffer when needed) as the target. */
  private createTarget(w: number, h: number, depth: boolean): WebGLTexture | null {
    const gl = this.gl;
    // WebGL2 requires every framebuffer attachment to have identical dimensions
    // (otherwise FRAMEBUFFER_INCOMPLETE_DIMENSIONS and every draw is silently dropped).
    if (depth && (this.depthSize[0] !== w || this.depthSize[1] !== h)) {
      this.depthSize = [w, h];
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    }
    const tex = this.newTexture(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth ? this.depth : null);
    // Completeness depends only on the attachment formats and on all attachments having one size,
    // which holds by construction. checkFramebufferStatus is a synchronous GPU-process round trip
    // (measured ~1.3 ms, most of a bake's cost), so each kind of target is verified once.
    const kind = depth ? 1 : 0;
    if (!this.targetVerified[kind]) {
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        // Never keep a silently empty texture: report and retry later.
        this.debugInfo.incomplete++; this.debugInfo.lastStatus = status;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteTexture(tex);
        return null;
      }
      this.targetVerified[kind] = true;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | (depth ? gl.DEPTH_BUFFER_BIT : 0));
    return tex;
  }

  /**
   * Composites a unit's children (back to front) into one texture at the unit's band (0.5 / 2^level).
   * Unit origins sit on whole texels at their band, so every level keeps one shared texel grid.
   */
  private merge(unit: Unit) {
    const gl = this.gl, span = 1 << unit.level, band = TILE_MIN_BAND / span;
    const [uox, uoy] = tileOrigin(unit.ux * span, unit.uz * span);
    const placed: { baked: Baked; x: number; y: number; order: number }[] = [];
    // Children in the same order as ensureUnit visits them (the sort below is stable).
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
      if (unit.level === 1) {
        const tx = unit.ux * 2 + dx, tz = unit.uz * 2 + dz, tile = this.tileAtRotated(tx, tz, unit.rotation);
        const baked = tile && !this.isEmpty(tile) ? this.anyTexture(tile) : null;
        if (!baked) continue;
        const [ox, oy] = tileOrigin(tx, tz);
        placed.push({ baked, x: ox - uox + baked.ox, y: oy - uoy + baked.oy, order: tx + tz });
      } else {
        const child = this.units.get(unitKey(unit.rotation, unit.level - 1, unit.ux * 2 + dx, unit.uz * 2 + dz));
        if (!child?.tex) continue;
        const cs = 1 << child.level, [ox, oy] = tileOrigin(child.ux * cs, child.uz * cs);
        placed.push({ baked: child.tex, x: ox - uox + child.tex.ox, y: oy - uoy + child.tex.oy, order: child.ux + child.uz });
      }
    }
    if (!placed.length) { unit.empty = true; return; }
    let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
    for (const p of placed) {
      sx0 = Math.min(sx0, p.x); sy0 = Math.min(sy0, p.y);
      sx1 = Math.max(sx1, p.x + p.baked.w / p.baked.band); sy1 = Math.max(sy1, p.y + p.baked.h / p.baked.band);
    }
    const x0 = Math.floor(sx0 * band), y0 = Math.floor(sy0 * band);
    const w = Math.max(1, Math.min(this.maxTexture, Math.ceil(sx1 * band) - x0)), h = Math.max(1, Math.min(this.maxTexture, Math.ceil(sy1 * band) - y0));
    const tex = this.createTarget(w, h, false);
    if (!tex) return;
    gl.useProgram(this.quadProgram);
    gl.bindVertexArray(this.quadVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    placed.sort((a, b) => a.order - b.order);
    for (const p of placed) {
      // Same rect convention as the screen: clip y +1 is the top of the unit's screen region.
      const left = p.x * band - x0, top = p.y * band - y0;
      const pw = p.baked.w / p.baked.band * band, ph = p.baked.h / p.baked.band * band;
      gl.bindTexture(gl.TEXTURE_2D, p.baked.tex);
      gl.uniform4f(this.quadRect, left / w * 2 - 1, 1 - top / h * 2, pw / w * 2, ph / h * 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const bytes = w * h * 4;
    unit.tex = { tex, w, h, ox: x0 / band, oy: y0 / band, band, bytes };
    this.stats.textureBytes += bytes;
    this.stats.merges++;
  }

  // ------------------------------------------------------------------ compositing
  private draw(width: number, height: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0.078, 0.09, 0.11, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.programsLinked) return; // using a program before its link finished would block on it
    gl.useProgram(this.quadProgram);
    gl.bindVertexArray(this.quadVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const scale = this.cam.scale;
    // One affine map for every quad, without per-quad rounding: baked texel grids coincide in screen
    // units, so with nearest sampling adjacent tiles meet exactly (per-tile rounding left dotted seams).
    // A whole-pixel centre keeps texel edges on pixel edges at scale == band (odd canvas sizes put
    // every pixel centre on a texel edge; see QUAD_FS).
    const camX = Math.round(this.cam.sx * scale) / scale, camY = Math.round(this.cam.sy * scale) / scale;
    const halfW = Math.floor(width / 2), halfH = Math.floor(height / 2);
    const quad = (originX: number, originY: number, baked: Baked) => {
      const px = (originX + baked.ox - camX) * scale + halfW, py = (originY + baked.oy - camY) * scale + halfH;
      const pw = baked.w / baked.band * scale, ph = baked.h / baked.band * scale;
      gl.bindTexture(gl.TEXTURE_2D, baked.tex);
      gl.uniform4f(this.quadRect, px / width * 2 - 1, 1 - py / height * 2, pw / width * 2, ph / height * 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const drawTile = (tile: Tile) => {
      const baked = this.bestTexture(tile);
      if (!baked) return;
      const [tx, tz] = this.rotatedIndex(tile), [ox, oy] = tileOrigin(tx, tz);
      quad(ox, oy, baked);
    };
    // Units without a texture yet fall back to their children (down to tiles) so progress stays visible.
    // Walked every frame while a merged view loads, so lookups use numeric keys and allocate nothing.
    const drawUnit = (unit: Unit) => {
      const span = 1 << unit.level;
      if (unit.tex) { quad(TILE_BLOCKS * (unit.ux - unit.uz) * span, (TILE_BLOCKS / 2) * (unit.ux + unit.uz) * span, unit.tex); return; }
      if (unit.empty) return;
      for (let s = 0; s <= 2; s++) for (let dx = 0; dx < 2; dx++) {
        const dz = s - dx;
        if (dz < 0 || dz > 1) continue;
        if (unit.level === 1) {
          // (tx, tz) is the rotated tile index, whose origin is tileOrigin(tx, tz).
          const tx = unit.ux * 2 + dx, tz = unit.uz * 2 + dz, tile = this.tileAtRotated(tx, tz, unit.rotation);
          const baked = tile ? this.anyTexture(tile) : null;
          if (baked) quad(TILE_BLOCKS * (tx - tz), (TILE_BLOCKS / 2) * (tx + tz), baked);
        } else {
          const child = this.units.get(unitKey(unit.rotation, unit.level - 1, unit.ux * 2 + dx, unit.uz * 2 + dz));
          if (child) drawUnit(child);
        }
      }
    };
    if (this.level === 0) for (const tile of this.visibleTiles) drawTile(tile);
    else for (const unit of this.visibleUnits) drawUnit(unit);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  private bestTexture(tile: Tile): Baked | null {
    const exact = tile.textures.get(textureKey(this.rotation, this.band));
    if (exact) return exact;
    let best: Baked | null = null;
    const prefix = ROTATION_PREFIX[this.rotation];
    for (const [key, baked] of tile.textures) if (key.startsWith(prefix) && (!best || Math.abs(Math.log2(baked.band / this.band)) < Math.abs(Math.log2(best.band / this.band)))) best = baked;
    return best;
  }

  // ------------------------------------------------------------------ memory
  private deleteTexture(baked: Baked) { this.gl.deleteTexture(baked.tex); this.stats.textureBytes -= baked.bytes; }
  private deleteMesh(tile: Tile) {
    if (!tile.mesh) return;
    const gl = this.gl;
    gl.deleteVertexArray(tile.mesh.vao); gl.deleteBuffer(tile.mesh.vbo); gl.deleteBuffer(tile.mesh.ibo);
    this.stats.meshBytes -= tile.mesh.bytes; tile.mesh = null;
  }
  private dropTileData(tile: Tile, all: boolean) {
    for (const baked of tile.textures.values()) this.deleteTexture(baked);
    tile.textures.clear();
    this.deleteMesh(tile);
    if (all && tile.bytes) { this.stats.bytes -= tile.bytesSize; tile.bytes = null; }
  }

  private evict() {
    const current = this.frame;
    // Meshes only (re)bake: over budget, drop meshes that cannot bake now (other rotation, stale) or whose texture exists.
    if (this.stats.meshBytes > MESH_BUDGET) {
      const candidates = [...this.tiles.values()].filter(t => t.mesh && (!this.bakeable(t) || !this.needsTexture(t))).sort((a, b) => a.lastVisible - b.lastVisible);
      for (const tile of candidates) { if (this.stats.meshBytes <= MESH_BUDGET * 0.8) break; this.deleteMesh(tile); }
    }
    if (this.stats.textureBytes > TEXTURE_BUDGET) {
      const candidates: { lastVisible: number; drop: () => void }[] = [];
      const currentKey = textureKey(this.rotation, this.band);
      for (const tile of this.tiles.values()) for (const [key, baked] of tile.textures) {
        if (tile.lastVisible === current && key === currentKey) continue;
        candidates.push({ lastVisible: tile.lastVisible, drop: () => { this.deleteTexture(baked); tile.textures.delete(key); } });
      }
      for (const unit of this.units.values()) {
        if (!unit.tex || unit.lastVisible === current) continue;
        candidates.push({ lastVisible: unit.lastVisible, drop: () => { this.deleteTexture(unit.tex!); unit.tex = null; } });
      }
      candidates.sort((a, b) => a.lastVisible - b.lastVisible);
      for (const candidate of candidates) { if (this.stats.textureBytes <= TEXTURE_BUDGET * 0.8) break; candidate.drop(); }
    }
    if (this.stats.bytes > BYTES_BUDGET) {
      const candidates = [...this.tiles.values()].filter(t => t.bytes && t.lastVisible !== current).sort((a, b) => a.lastVisible - b.lastVisible);
      for (const tile of candidates) { if (this.stats.bytes <= BYTES_BUDGET * 0.8) break; this.stats.bytes -= tile.bytesSize; tile.bytes = null; }
    }
    // Forget unit records that are neither visible nor holding a texture (keeps the map bounded).
    if (this.units.size > 20_000) for (const [key, unit] of this.units) if (!unit.tex && unit.lastVisible < current - 600) this.units.delete(key);
  }

  // ------------------------------------------------------------------ status + diagnostics
  private emitStatus(force = false) {
    if (!this.onStatus) return;
    const now = performance.now();
    // Throttled, with a trailing update: the frame that finishes loading is often inside the window, and the loop then stops.
    if (!force && now - this.statusAt < 250) {
      this.statusTimer ??= setTimeout(() => { this.statusTimer = null; if (!this.destroyed) this.emitStatus(true); }, 250 - (now - this.statusAt));
      return;
    }
    if (this.statusTimer) { clearTimeout(this.statusTimer); this.statusTimer = null; }
    this.statusAt = now;
    const [x, z] = this.centerWorld();
    const level = this.level;
    const leaves = this.wantedTiles.filter(t => this.needsTexture(t));
    const visible = level === 0 ? this.visibleTiles.filter(t => !this.isEmpty(t)).length : this.visibleUnits.length;
    const baked = level === 0 ? this.visibleTiles.filter(t => !this.isEmpty(t) && t.textures.has(textureKey(this.rotation, this.band))).length : this.visibleUnits.filter(u => u.tex).length;
    this.onStatus({
      phase: this.error ? "error" : this.loading ? "loading" : "ready", message: this.error ?? undefined,
      visible, baked,
      pendingFetch: leaves.filter(t => !t.bytes).length + this.lodWanted.filter(p => p.state !== "done").length,
      pendingMesh: leaves.filter(t => t.bytes && !this.bakeable(t)).length,
      pendingBake: leaves.filter(t => this.bakeable(t)).length,
      band: this.band, level, rotation: this.rotation, scale: +this.cam.scale.toFixed(3), downloadedKiB: Math.round(this.stats.downloaded / 1024),
      textureMiB: +(this.stats.textureBytes / 1048576).toFixed(1), meshMiB: +(this.stats.meshBytes / 1048576).toFixed(1),
      bakeMs: +this.stats.bakeMs.toFixed(2), meshMs: +this.stats.meshMs.toFixed(1), frameMs: +this.stats.frameMs.toFixed(2),
      center: { x: Math.round(x), z: Math.round(z) },
      lod: this.lodMode === "unknown" ? "pending" : this.lodMode === "off" ? "off" : this.lodFresh ? "on" : "stale",
      lodKiB: Math.round(this.stats.lodDownloaded / 1024),
    });
  }

  /** Diagnostics: RGBA pixel statistics of one baked tile texture (debug pages only). */
  debugTexture(tx: number, tz: number) {
    const tile = this.tiles.get(tileKey(tx, tz)), baked = tile ? this.bestTexture(tile) : null;
    if (!tile || !baked) return { tile: !!tile, baked: false, hasMesh: !!tile?.mesh };
    return this.readTexture(baked);
  }
  private readTexture(baked: Baked) {
    const gl = this.gl, readFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, readFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, baked.tex, 0);
    const pixels = new Uint8Array(baked.w * baked.h * 4);
    gl.readPixels(0, 0, baked.w, baked.h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(readFbo);
    let covered = 0; const sum = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 0) { covered++; sum[0] += pixels[i]; sum[1] += pixels[i + 1]; sum[2] += pixels[i + 2]; }
    return { w: baked.w, h: baked.h, band: baked.band, covered, avg: sum.map(v => Math.round(v / Math.max(1, covered))), ...this.debugInfo };
  }
  /** Diagnostics: rims known (with biome mixes / edge water), and stale textures (all / visible in the current view). */
  debugRims() {
    let rims = 0, mixedRims = 0, waterRims = 0, waterEntries = 0, staleTextures = 0;
    for (const tile of this.tiles.values()) {
      if (tile.rim) {
        rims++;
        if (tile.rim.cells || tile.rim.names.length > 1) mixedRims++;
        if (tile.rim.water) { waterRims++; waterEntries += tile.rim.water.y.length; }
      }
      for (const baked of tile.textures.values()) if (baked.stale) staleTextures++;
    }
    const staleVisible = this.visibleTiles.filter(t => this.textureNeed(t) === 1).length;
    return { rims, mixedRims, waterRims, waterEntries, staleTextures, staleVisible, serial: this.rimSerial };
  }

  /** Diagnostics: baked LOD state, packs by level and state, and what came from them. */
  debugLod() {
    const packs: Record<string, number> = {};
    for (const pack of this.lodPacks.values()) packs[`L${pack.level}:${pack.state}`] = (packs[`L${pack.level}:${pack.state}`] ?? 0) + 1;
    let unitTextures = 0, tileTextures = 0;
    for (const unit of this.units.values()) if (unit.tex?.lod) unitTextures++;
    for (const tile of this.tiles.values()) for (const baked of tile.textures.values()) if (baked.lod) tileTextures++;
    return {
      mode: this.lodMode, fresh: this.lodFresh, blocks: this.lodBlocks.size, loading: this.lodLoading, packs, applied: this.stats.lodPacks,
      lodKiB: Math.round(this.stats.lodDownloaded / 1024), downloadedKiB: Math.round(this.stats.downloaded / 1024), unitTextures, tileTextures,
      tiles: this.tiles.size, images: this.stats.images, meshes: this.stats.meshes, merges: this.stats.merges,
    };
  }

  /** Diagnostics: unit texture stats for the current rotation. */
  debugUnits() {
    const out: { level: number; ux: number; uz: number; empty: boolean; covered?: number; w?: number; h?: number }[] = [];
    for (const unit of this.visibleUnits.slice(0, 12)) out.push({ level: unit.level, ux: unit.ux, uz: unit.uz, empty: unit.empty, ...(unit.tex ? this.readTexture(unit.tex) : {}) });
    return { merges: this.stats.merges, units: this.units.size, visible: this.visibleUnits.length, sample: out };
  }

  /** Diagnostics: draws the current view now and reads it back (the drawing buffer is not kept between tasks). */
  debugFrame() {
    const gl = this.gl, width = this.canvas.width, height = this.canvas.height;
    this.draw(width, height);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { w: width, h: height, pixels };
  }

  destroy() {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.statusTimer) clearTimeout(this.statusTimer);
    for (const fn of this.cleanup) fn();
    for (const slot of this.workers) slot.worker.terminate();
    for (const tile of this.tiles.values()) this.dropTileData(tile, true);
    for (const unit of this.units.values()) if (unit.tex) this.deleteTexture(unit.tex);
    const gl = this.gl;
    if (this.atlas) gl.deleteTexture(this.atlas);
    gl.deleteFramebuffer(this.fbo); gl.deleteRenderbuffer(this.depth);
    gl.deleteProgram(this.bakeProgram); gl.deleteProgram(this.quadProgram);
  }
}
