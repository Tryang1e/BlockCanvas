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
 * the same block registry and atlas: merged units come straight from LOD packs once the bake matched
 * the current extraction ("fresh"), so a far view downloads images in proportion to the screen and no
 * tile at all; tile images at TILE_MIN_BAND come from level-0 packs whenever the pack names the tile's
 * current hash. Everything else (no bake, a bake lagging since the page opened, ?lod=0) takes the
 * client's own path above. A bake that lags later on (the world changed and is being baked again) keeps
 * the merged units: they are one bake behind for a few minutes, where starting the far view over on the
 * client's own path and back again when the bake lands would cost every open page two rebuilds.
 *
 * Free camera ("자유 회전", camera.ts): a middle-button or Alt drag, a two-finger twist or the turn keys
 * leave the four baked angles for any yaw and a pitch up to straight down. Baked images hold one angle
 * each, so a free view draws every visible tile's free-camera mesh (world-mesh.ts: every face but the
 * bottoms, neighbouring whole block faces that look the same merged into one, built by the workers from
 * the same bytes) directly each frame, with depth testing and back-face culling. That cost follows the ground on screen, so a free view keeps close enough for
 * about FREE_TILE_LIMIT tiles (freeMinScale): turning from further out zooms in first, and zooming out
 * past it turns back to the nearest standard view, where baking and merging carry on as before. Free
 * meshes are kept within WORLD_BUDGET; back in a standard view they stand in for tiles whose texture
 * for that angle is not baked yet, so returning from a turn shows no gaps.
 *
 * Close up, a standard view draws those meshes too (`direct`, drawDirect): where its tiles' free meshes
 * fit a free view's face budget, blocks show as sharp as in a free view and nothing is baked, so the
 * close-up textures a bake would need (megabytes a tile) never crowd the far view's small ones out of
 * TEXTURE_BUDGET, whose eviction also keeps small textures longest (memory.ts): zooming back out finds
 * the far view still there.
 */
import { CENTRE_SLOT, neighbourSlot, rimsChangeTints, type TileRim } from "./biome-colors";
import { TEXTURE_FADE_FROM, TEXTURE_FADE_TO, type CellMeans } from "./cell-means";
import { EDGE_SIDES, edgeWaterChanges } from "./edge-water";
import { LOD_PACK_UNITS, lodBand } from "./lod";
import {
  BANDS, TILE_BLOCKS, TILE_MIN_BAND, V, bandLevel, chooseBand, rotateTile, rotateTileX, rotateTileZ, tileOrigin,
  tileRangeForScreen, tileScreenBox, unrotateTile, unrotateTileX, unrotateTileZ, type Band, type Rotation,
} from "./projection";
import {
  STANDARD_PITCH, axesOf, clampPitch, freeMinScale, groundUnder, isStandardAngle, nearestRotation, normalizeYaw, screenOf,
  turnBetween, type Axes,
} from "./camera";
import { evictionOrder, type EvictionCandidate } from "./memory";
import { VERTEX_BYTES, type TileImage, type TileMesh } from "./mesher";
import { REGION_TILES, parsePack } from "./pack";
import { fetchWithRetry, retryDelay } from "./retry";
import type { LodWorkerImage, TileWorkerRequest, TileWorkerResponse } from "./tile-worker";
import { LOCAL_BIAS, LOCAL_SCALE, WORLD_VERTEX_BYTES, quadIndices, type WorldBox } from "./world-mesh";

/** `top`: the Y just above the world's highest block (null or absent: not recorded, the whole height counts). */
export type MapWorldInfo = {
  name: string; minY: number; height: number; top?: number | null;
  center: { x: number; y: number; z: number };
  bounds: { minTx: number; maxTx: number; minTz: number; maxTz: number } | null;
};
export type RendererStatus = {
  phase: "loading" | "ready" | "error"; message?: string;
  /** A passing state worth telling (the server asked to wait, the GPU context is being restored); not an error. */
  notice?: string;
  visible: number; baked: number; pendingFetch: number; pendingMesh: number; pendingBake: number;
  band: number; level: number; rotation: Rotation; scale: number; downloadedKiB: number; textureMiB: number; meshMiB: number;
  /**
   * The camera's angles (degrees, camera.ts): a standard view has yaw = rotation * 90 and pitch 30; `free`
   * while it turns freely (then `rotation` is the quarter turn nearest to the yaw, the one a reset returns to).
   */
  yaw: number; pitch: number; free: boolean;
  /** A standard view close enough to draw its blocks directly, as a free view does (sharp at any zoom; nothing baked). */
  direct: boolean;
  bakeMs: number; meshMs: number; frameMs: number; center: { x: number; z: number };
  /** Baked LOD: "on" (fresh), "stale" (only checked level-0 images), "off" (none / ?lod=0 / other assets), "pending" (not asked yet). */
  lod: "pending" | "on" | "stale" | "off"; lodKiB: number;
};
/**
 * The camera as drawn, for overlays on top of the map: device pixel (px, py) of the canvas shows screen
 * unit (sx + (px - floor(width / 2)) / scale, sy + (py - floor(height / 2)) / scale) of the projection
 * with `yaw` and `pitch` (camera.ts; a standard view has yaw = rotation * 90 and pitch 30, which is
 * projection.ts). A standard view's `sx`/`sy` are on whole device pixels, as the frame draws them; `dpr`
 * is the device pixels per CSS pixel the canvas was sized with. `rotation`: the quarter turn nearest to `yaw`.
 */
export type MapView = { sx: number; sy: number; scale: number; rotation: Rotation; yaw: number; pitch: number; width: number; height: number; dpr: number };
type Options = {
  canvas: HTMLCanvasElement; world: MapWorldInfo; apiBase?: string; onStatus?: (status: RendererStatus) => void;
  /** Sent with every request for the world's data: a share link's token (MAP_SHARE_HEADER, src/lib/map-tiles/share.ts). */
  headers?: Record<string, string>;
  /** Called in the frame that first draws a changed view (pan, zoom, rotation, canvas size), after drawing it. */
  onView?: (view: MapView) => void;
};

const BAKE_BUDGET_MS = 4, MIN_BAKES_PER_FRAME = 2, MAX_FETCHES = 6, INDEX_BLOCK = 64;
/** CPU time barely measures a bake (GPU work is asynchronous), so the GPU load per frame is capped by triangle indices too. */
const BAKE_INDEX_BUDGET = 1_500_000;
const TEXTURE_BUDGET = 256 * 1024 * 1024, MESH_BUDGET = 64 * 1024 * 1024, BYTES_BUDGET = 96 * 1024 * 1024;
const MIN_SCALE = BANDS[0], MAX_SCALE = 32, MAX_LEAVES_PER_FRAME = 20_000;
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
/** Tile-index and LOD-index requests in flight at once (each), nearest blocks first; a view needs a handful. */
const MAX_INDEX_FETCHES = 4;
/** Index answers are asked again this long after they came (other changes reach the client this way). */
const INDEX_REFRESH_MS = 120_000;
/** An in-flight region or merged-view LOD download nobody has wanted for this long is cancelled (the view moved on). */
const UNWANTED_ABORT_MS = 2000;
/** A tile that failed to decode this many times is given up (drawn as nothing) instead of downloaded again. */
const MAX_DECODE_FAILURES = 3;
/** A LOD pack that failed (errors, unreadable, changing versions) this many times is given up; tiles take their own path. */
const MAX_LOD_FAILURES = 4;
/**
 * Visible tiles or units are listed by walking the screen's index range; past this many (only giant
 * screens at the far end of a band on giant worlds), the view stays empty rather than stall a frame.
 */
const MAX_VISIBLE_RANGE = 250_000;
/**
 * Faces a free view may draw. Every face is 96 bytes of free mesh and work for every frame while the view
 * turns, and a tile has from 1 (plain ground: its 4096 tops merged, world-mesh.ts) to over 300k (a town of
 * stairs, fences and slabs, which do not merge), so past this a free view keeps closer (freeFloor): about
 * FREE_TILE_LIMIT tiles of plain ground, fewer of a busy town. On a GPU whose moving frames were found too
 * slow (FREE_SLOW_MS) the limit is FREE_FACES_SLOW: the lower resolution there saves pixels, not faces, and a
 * 2009 GeForce 210 spends about 50 ns a face (42 ms for 824k), 15 ms for FREE_FACES_SLOW.
 */
const FREE_FACES = 1_000_000, FREE_FACES_SLOW = 300_000;
/** Faces guessed on top of its column tops for a tile known by nothing better (freeFaces) whose stored size is not known either. */
const FREE_UNKNOWN_FACES = 16_384;
/** However busy the ground, a free view may come out to FREE_COST_MAX times the canvas limit's scale (1/16 of its ground)... */
const FREE_COST_MAX = 4;
/** ...and eases closer (exponentially, FREE_EASE_MS) once its faces call for FREE_EASE_START times its scale. */
const FREE_EASE_START = 1.08, FREE_EASE_MS = 120;
/**
 * A free view is moving while its camera changed in the last FREE_MOVING_MS (and frames follow one another
 * meanwhile). On a GPU too slow for its canvas, moving frames draw at 1/FREE_MOVING_DOWNSCALE of the
 * resolution (each side), scaled up, and the frame after the view stops is sharp. A free frame costs about
 * 30 ns a pixel on a GeForce 210 (its atlas reads): 72 ms at 1920 x 1035, about 35 ms at half. Too slow: the
 * median time between FREE_SLOW_FRAMES moving frames at full resolution is FREE_SLOW_MS or more (under ~28
 * frames a second; frames land on display refreshes, so a 38 ms frame comes 31 or 47 ms after the last). A
 * gap over FREE_PAUSE_MS is no frame's (the page was hidden).
 */
const FREE_MOVING_MS = 150, FREE_MOVING_DOWNSCALE = 2, FREE_SLOW_MS = 36, FREE_PAUSE_MS = 1000, FREE_SLOW_FRAMES = 6;
/**
 * GPU memory for free-camera meshes (world-mesh.ts): a free view's FREE_FACES (92 MiB), the tiles it lists
 * while their real boxes are not known, and the ones just turned away from; the least recently visible go first.
 */
const WORLD_BUDGET = 192 * 1024 * 1024;
/** A direct standard view (see `direct`) stays direct down to this share of the scale it became direct at (its free floor). */
const DIRECT_EXIT = 0.85;
/** Length of an animated turn (keys, buttons, back to a standard view) and of the zoom-in before a turn (ms). */
const TURN_MS = 300;
/** Degrees per CSS pixel of a turning drag: yaw for sideways, pitch for up and down (about Lodeway's). */
const DRAG_YAW = 0.4, DRAG_PITCH = 0.3;
/** A pinch turns the view once its two fingers have twisted this far (degrees); before that it only zooms and pans. */
const TWIST_START = 12;
/** Degrees of one turn / tilt step from a key (Shift+Q/E, W/S) or button. */
const TURN_STEP = 15, TILT_STEP = 10;

/**
 * The neighbour rims a mesh or texture was built with: rim ids by neighbourSlot, 0 = none. `stale` once
 * the rims known now would change its blended tints (checkTile); a stale texture is drawn until redone.
 */
type RimStamp = { rims: Int32Array; stale: boolean };
type GpuMesh = { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; ibo: WebGLBuffer; opaqueCount: number; blendCount: number; bytes: number; rotation: Rotation } & RimStamp;
/** A free-camera mesh on the GPU (world-mesh.ts), drawn with the shared quad index buffer; `box` is tile-local. */
type WorldGpu = { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; opaqueFaces: number; blendFaces: number; bytes: number; box: WorldBox } & RimStamp;
type Bounds = TileMesh["bounds"];
/**
 * Texture placed at (ox, oy) screen units from its tile/unit origin; w x h texels at `band` texels per unit.
 * Textures built here from tiles carry a RimStamp; `lod`: the version of the baked pack it came from instead
 * (drawn with every neighbour's rim, so never stale, and independent of the tiles known here).
 */
type Baked = { tex: WebGLTexture; w: number; h: number; ox: number; oy: number; band: number; bytes: number; lod?: string } & Partial<RimStamp>;
type Tile = {
  /** `serial` tells tile objects apart: a tile replaced by a newer hash at the same place is a new one. */
  key: number; serial: number; tx: number; tz: number; hash: string; region: string;
  /** The Y just above its highest block (from the index or its pack), null when not recorded: how far up it can reach on screen before it is downloaded. */
  top: number | null;
  /**
   * What a free view weighs it by before (re)building its free mesh (freeFaces): `knownFaces`, that mesh's faces
   * when last built (kept after the mesh is dropped); `bakeFaces`, the most faces a bake mesh of it had (one
   * quarter turn's); `stored`, its stored (compressed) size as the index or its pack lists it. 0 = not known.
   */
  knownFaces: number; bakeFaces: number; stored: number;
  bytes: ArrayBuffer | null; encoding: string; bytesSize: number;
  /**
   * `failures`: failed downloads in a row (back-off); `decodeFailures`: bakes or images the worker could not
   * make from the bytes, `worldFailures`: free-camera meshes likewise (each given up at MAX_DECODE_FAILURES).
   */
  fetching: boolean; meshing: boolean; retryAt: number; failures: number; decodeFailures: number; worldFailures: number;
  mesh: GpuMesh | null; bounds: Map<Rotation, Bounds>; emptyRotations: number;
  /** Free-camera mesh (built while a free view wants it, kept within WORLD_BUDGET); `worldEmpty`: it has no face at all. */
  world: WorldGpu | null; worldEmpty: boolean;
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
/** `complete`: last listed by an answer that matched the current extraction, so a tile it lacks is empty in its rotation. */
type LodPack = {
  key: number; rotation: Rotation; level: number; px: number; pz: number; version: string;
  state: "listed" | "fetching" | "decoding" | "done"; retryAt: number; failures: number; wantedAt: number; priority: number;
  held: Map<number, string>; complete: boolean;
};
/**
 * One index block (tile index or LOD index): `ok` once an answer came (kept through failed refreshes),
 * `loadedAt` when (-Infinity: due now); failed requests back off until `retryAt` (`failures` in a row).
 * `reloads`: early reloads in a row because a tile it listed was gone (backs off like failures).
 */
type IndexState = { loading: boolean; loadedAt: number; ok: boolean; failures: number; retryAt: number; reloads: number };
/** `images`: the worker can rasterize far-view tile images itself (rasterizeTile). */
type WorkerSlot = { worker: Worker; busy: boolean; ready: boolean; images: boolean };
/** A download in flight: aborted with the renderer, or once `wanted` (if given) stayed false for UNWANTED_ABORT_MS. */
type Download = { controller: AbortController; wanted?: () => boolean; unwantedSince: number };
type Status = "ready" | "pending" | "empty";
/**
 * An animation of the camera, advanced by frames: a turn (yaw, pitch), a zoom (scale) or both. `kind`:
 * "turn" from keys and buttons, "return" back to a standard view, "zoom" in to where a free turn may begin.
 */
type Tween = {
  kind: "turn" | "return" | "zoom"; start: number; duration: number;
  yaw?: { from: number; turn: number; to: number }; pitch?: { from: number; to: number }; scale?: { from: number; to: number };
  done?: () => void;
};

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
// Textures fade into their cell's average colour (uMean, cell-means.ts) as blocks shrink, by atlas texels
// per pixel (area) plus uLodBias (a free mesh standing in for a bake at a coarser band): far views would
// otherwise repeat each 16px texture block by block like a grid. uCells: cells per atlas UV unit, 0 until
// the averages arrived (no fade). highp: the cell lookup needs the UV to within a texel of the atlas.
const BAKE_FS = `#version 300 es
precision highp float;
uniform sampler2D uAtlas; uniform sampler2D uMean; uniform int uPass; uniform float uCells; uniform float uLodBias;
in vec2 vUV; in vec4 vColor; out vec4 outColor;
void main() {
  vec4 t = texture(uAtlas, vUV);
  vec2 size = vec2(textureSize(uAtlas, 0)), dx = dFdx(vUV) * size, dy = dFdy(vUV) * size;
  float lod = 0.5 * log2(max(abs(dx.x * dy.y - dx.y * dy.x), 1e-8)) + uLodBias;
  float far = uCells > 0.0 ? smoothstep(${TEXTURE_FADE_FROM.toFixed(3)}, ${TEXTURE_FADE_TO.toFixed(3)}, lod) : 0.0;
  vec4 m = texelFetch(uMean, min(ivec2(vUV * uCells), textureSize(uMean, 0) - 1), 0);
  if (uPass == 0) {
    // Cut-outs keep their texels' alpha up close; far away the cell's mean alpha decides for the whole
    // face, like the far-view rasterizer's coverage test, and a hole drawn that way takes the mean colour.
    if (vColor.a < 0.999 && mix(t.a, m.a, far) < 0.5) discard;
    outColor = vec4(mix(t.a < 0.5 ? m.rgb : t.rgb, m.rgb, far) * vColor.rgb, 1.0);
  } else {
    float a = clamp(mix(t.a, m.a, far), 0.35, 0.9);
    outColor = vec4(mix(t.rgb, m.rgb, far) * vColor.rgb * a, a);
  }
}`;
// Free-camera meshes straight onto the canvas (camera.ts projection; WORLD_FS colours them as BAKE_FS does a bake).
// uOffset: the tile's origin minus the whole blocks of the view centre, and -64 in y (the centre's
// height); uFrac: the centre's fraction of a block in x and z. Whole-block offsets keep a corner that two
// tiles share bit-identical in both, so no crack opens between them. uScreen: clip units per screen unit
// (x, y) and the clip position of the centre pixel; uPan: screen units added (a standard view's
// whole-pixel camera); uDepth: the depth range of the drawn tiles. Vertices: world-mesh.ts (aLocal: the
// texture coordinate in 1/LOCAL_SCALE cells, LOCAL_BIAS added; aCell: the atlas cell's column and row, the face's extent in cells).
const WORLD_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aLocal; layout(location=2) in vec4 aColor; layout(location=3) in vec4 aCell;
uniform vec3 uOffset; uniform vec2 uFrac; uniform vec4 uAxes; uniform vec4 uScreen; uniform vec2 uPan; uniform vec2 uDepth;
out vec2 vLocal; out vec4 vCell; out vec4 vColor;
void main() {
  vec3 p = aPos + uOffset;
  p.xz -= uFrac;
  float xr = p.x * uAxes.x - p.z * uAxes.y, zr = p.x * uAxes.y + p.z * uAxes.x;
  float sx = xr - zr + uPan.x, sy = uAxes.z * (xr + zr) - uAxes.w * p.y + uPan.y;
  float d = 0.5 * uAxes.w * (xr + zr) + uAxes.z * p.y;
  gl_Position = vec4(sx * uScreen.x + uScreen.z, uScreen.w - sy * uScreen.y, 1.0 - 2.0 * (d - uDepth.x) / (uDepth.y - uDepth.x), 1.0);
  vLocal = aLocal * ${(1 / LOCAL_SCALE).toFixed(9)} - ${LOCAL_BIAS.toFixed(9)}; vCell = aCell; vColor = aColor;
}`;
// BAKE_FS for free meshes, whose merged faces repeat their cell's texture once per block (world-mesh.ts
// texturePoint: the coordinate wraps every cell, the face's far edge keeping its last texel). Mip level and
// fade come from the unwrapped coordinate, which has no jump where the texture repeats: the level is the one
// texture() picks (the longer step, in texels, of one pixel), given to textureLod; textureGrad with the same
// steps took 40% longer a frame on a GeForce 210. uCellGrid: the atlas's cell stride and cell size
// (texels); uCells only switches the fade on (the averages arrived).
const WORLD_FS = `#version 300 es
precision highp float;
uniform sampler2D uAtlas; uniform sampler2D uMean; uniform int uPass; uniform float uCells; uniform float uLodBias; uniform vec2 uCellGrid;
in vec2 vLocal; in vec4 vCell; in vec4 vColor; out vec4 outColor;
void main() {
  vec2 size = vec2(textureSize(uAtlas, 0)), cell = floor(vCell.xy + 0.5), extent = max(floor(vCell.zw + 0.5), 1.0);
  vec2 c = clamp(vLocal, vec2(0.0), extent);
  vec2 f = c - min(floor(c), extent - 1.0);
  vec2 dx = dFdx(vLocal) * uCellGrid.y, dy = dFdy(vLocal) * uCellGrid.y;
  vec4 t = textureLod(uAtlas, (cell * uCellGrid.x + 1.0 + f * uCellGrid.y) / size, 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-8)));
  float lod = 0.5 * log2(max(abs(dx.x * dy.y - dx.y * dy.x), 1e-8)) + uLodBias;
  float far = uCells > 0.0 ? smoothstep(${TEXTURE_FADE_FROM.toFixed(3)}, ${TEXTURE_FADE_TO.toFixed(3)}, lod) : 0.0;
  vec4 m = texelFetch(uMean, ivec2(cell), 0);
  if (uPass == 0) {
    if (vColor.a < 0.999 && mix(t.a, m.a, far) < 0.5) discard;
    outColor = vec4(mix(t.a < 0.5 ? m.rgb : t.rgb, m.rgb, far) * vColor.rgb, 1.0);
  } else {
    float a = clamp(mix(t.a, m.a, far), 0.35, 0.9);
    outColor = vec4(mix(t.rgb, m.rgb, far) * vColor.rgb * a, a);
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
  /** Sent with every request for this world's data (a share link's token: MAP_SHARE_HEADER). */
  private readonly headers: Record<string, string> | undefined;
  private readonly onStatus?: (status: RendererStatus) => void;
  private readonly onView?: (view: MapView) => void;
  /** The view last given to onView, so an unchanged frame does not call it again. */
  private viewKey = "";
  /** devicePixelRatio the last frame sized the canvas with. */
  private frameDpr = 1;
  private readonly tiles = new Map<number, Tile>();
  private readonly units = new Map<number, Unit>();
  private readonly indexBlocks = new Map<number, IndexState>();
  private readonly regions = new Map<string, Region>();
  /** Wanted tiles still without bytes, per region, as of the last queue sort. */
  private regionWant = new Map<string, number>();
  private readonly workers: WorkerSlot[] = [];
  /** In-flight worker jobs; `rims` are the ids of the neighbour rims sent along, `slot` the worker doing it. */
  private readonly meshRequests = new Map<number, { tile: Tile; rotation: Rotation; image: boolean; world: boolean; rims: Int32Array; slot: WorkerSlot }>();
  private rimSerial = 0;
  private bakeProgram!: WebGLProgram; private quadProgram!: WebGLProgram; private freeProgram!: WebGLProgram;
  /** Set by linkPrograms(); until then nothing may use the programs or their uniforms. */
  private programsLinked = false;
  private parallelCompile: KHR_parallel_shader_compile | null = null;
  private bakeView!: WebGLUniformLocation; private bakeDepth!: WebGLUniformLocation; private bakePass!: WebGLUniformLocation;
  private quadRect!: WebGLUniformLocation;
  private freeOffset!: WebGLUniformLocation; private freeFrac!: WebGLUniformLocation; private freeAxes!: WebGLUniformLocation;
  private freeScreen!: WebGLUniformLocation; private freePan!: WebGLUniformLocation; private freeDepth!: WebGLUniformLocation; private freePass!: WebGLUniformLocation;
  private freeLodBias!: WebGLUniformLocation;
  /** The atlas's cell stride and size (texels), from the first worker ready (WORLD_FS uCellGrid). */
  private cellGrid: { stride: number; size: number } | null = null;
  /** Index buffer shared by every free-camera mesh (world-mesh.ts quadIndices), `quadFaces` quads long. */
  private quadIbo!: WebGLBuffer; private quadFaces = 0;
  /** Whole blocks of the view centre the free-camera meshes are drawn relative to this frame (WORLD_VS uOffset). */
  private worldOrigin: [number, number] = [0, 0];
  private quadVao!: WebGLVertexArrayObject; private quadBuffer!: WebGLBuffer;
  /** The decoded atlas, kept to upload again after a lost WebGL context is restored. */
  private atlasImage: HTMLImageElement | null = null;
  private atlas: WebGLTexture | null = null;
  /** Average colour of every atlas cell (from the first worker that could average the atlas), and its texture. */
  private cellMeans: CellMeans | null = null;
  private means: WebGLTexture | null = null;
  private fbo!: WebGLFramebuffer; private depth!: WebGLRenderbuffer; private depthSize = [0, 0];
  private maxTexture = 4096;
  private cam = { sx: 0, sy: 0, scale: 2 };
  private band: Band = 2;
  /** The standard view: baking, merging and LOD work in its quarter turn. */
  private rotation: Rotation = 0;
  /**
   * Free camera (camera.ts): on while `free`, with `yaw` and `pitch` in degrees; otherwise they are the
   * standard view's (rotation * 90, STANDARD_PITCH). `axes` is the projection the camera and frames use.
   */
  private free = false;
  /**
   * A standard view close enough that its tiles' free-camera meshes fit a free view's face budget
   * (directFits) draws those meshes as a free view does (drawDirect): block textures as sharp as the screen
   * at any zoom, where a bake shows them at its band (up to 2.4x coarser than the screen while chooseBand
   * holds a band, and never finer than band 8), and nothing baked for it — a band-8 texture is ~5.6 MiB a
   * tile, so a look around up close used to push every far texture out of TEXTURE_BUDGET and zooming back
   * out drew the far view again. A quarter turn there needs no bake either (the meshes do not depend on the
   * angle). Decided again (`directAsked`) when the visible set is listed again (its key holds the screen's
   * bounds, so a zoom too), the GPU is found slow (the face budget drops), a free-camera mesh is built (its
   * real face count replaces the guess, which from stored bytes alone can be several times too low) or the
   * meshes reach WORLD_BUDGET, with DIRECT_EXIT of slack on the way out so a view at the line does not flip
   * between the two.
   */
  private direct = false; private directAsked = "";
  private yaw = 0; private pitch = STANDARD_PITCH;
  private axes: Axes = axesOf(0, STANDARD_PITCH);
  private tween: Tween | null = null;
  /** Turns asked for while the camera zooms in to where it may turn freely: applied once it is there. */
  private pendingTurn: { yaw: number; pitch: number } | null = null;
  /**
   * Faces the free view's tiles draw (freeFaces; unbuilt tiles only when their top shows), as its visible set
   * was last listed at scale `freeShownScale`: what freeFloor weighs. `easing` while it eases closer (easedAt: last step).
   */
  private freeShown = 0; private freeShownScale = 1;
  private easing = false; private easedAt = 0;
  /**
   * Free-view motion (FREE_MOVING_MS): the pose last drawn (centre, scale, yaw, pitch), when it changed,
   * whether the view is `moving`, the last moving frame and the times between the latest ones; `slowPixels`:
   * the canvas size (pixels) its moving frames were too slow at (0: not found slow); `lowRes`: the target of
   * the lower resolution (`lowResFailed`: it could not be made).
   */
  private drawnPose = [NaN, NaN, NaN, NaN, NaN]; private movedAt = -Infinity; private moving = false;
  private lastMovingFrame = -Infinity; private movingGaps: number[] = []; private slowPixels = 0;
  private lowRes: { fb: WebGLFramebuffer; color: WebGLRenderbuffer; depth: WebGLRenderbuffer; w: number; h: number } | null = null;
  private lowResFailed = false;
  private frame = 0; private raf = 0; private destroyed = false;
  /** Level 0: tiles to draw/bake. Level >= 1: units to draw, plus leaf tiles they still need. */
  private visibleTiles: Tile[] = [];
  private visibleUnits: Unit[] = [];
  private wantedTiles: Tile[] = [];
  /**
   * Signature of the wanted set (which tile objects are in it); the queues are rebuilt when it changes.
   * Not the view key: the same view can want other tiles once real bounds, index answers or merges arrive.
   */
  private wantedKey = "";
  private tileSerial = 0;
  private fetchQueue: Tile[] = []; private fetchCursor = 0;
  /** Tiles with bytes but no mesh for the current rotation: sorted on refresh, then appended as fetches land. */
  private meshQueue: Tile[] = []; private meshCursor = 0;
  private queueKey = ""; private queueBuiltAt = -Infinity;
  /** Uploaded current-rotation meshes still waiting for their bake (recounted every frame). */
  private unbakedCount = 0;
  private visibleKey = "";
  private worldRange = { tx0: 0, tx1: -1, tz0: 0, tz1: -1 };
  private fetches = 0; private nextMeshId = 1;
  private stats = { downloaded: 0, lodDownloaded: 0, bakeMs: 0, bakes: 0, meshMs: 0, meshes: 0, images: 0, worlds: 0, frameMs: 0, textureBytes: 0, meshBytes: 0, worldBytes: 0, bytes: 0, merges: 0, lodPacks: 0 };
  /**
   * Baked LOD: "unknown" until the first index answer, "on" once one matched our registry and atlas,
   * "off" without a bake (404), with other assets, or with ?lod=0. `lodFresh`: a bake matched the
   * current extraction, so merged units come from it (otherwise only level-0 images, checked per tile);
   * kept when later answers lag (see the module comment).
   */
  private lodMode: "unknown" | "on" | "off" = "unknown";
  /**
   * The world's top (MapWorldInfo.top), raised by index answers and tiles that reach higher (the world grew
   * since the page listed it); null while not recorded (older extractions): then the whole height counts.
   */
  private worldTop: number | null;
  private lodFresh = false;
  private lodAssets = { registryHash: "", atlasHash: "" };
  private readonly lodBlocks = new Map<number, IndexState>();
  private lodLoading = 0;
  /** LOD index requests that failed in a row; while the first answer is out, far views wait for up to 3 tries. */
  private lodFailures = 0;
  private readonly lodPacks = new Map<number, LodPack>();
  /** Packs the merged view wants this frame (nearest first when fetched); level-0 packs are asked for by the fetch queue. */
  private lodWanted: LodPack[] = [];
  /** Downloaded packs waiting for a worker to unpack them, and the packs being unpacked by request id. */
  private lodQueue: { pack: LodPack; buffer: ArrayBuffer }[] = [];
  private readonly lodRequests = new Map<number, { pack: LodPack; slot: WorkerSlot }>();
  /** Rotated tile range of the view, widened to whole units (as the index range is), for LOD index requests. */
  private rotatedRange = { tx0: 0, tx1: -1, tz0: 0, tz1: -1 };
  private statusAt = 0; private error: string | null = null; private loading = true;
  /** Set when the map cannot go on (no assets, lost access, a broken browser feature): all work stops. */
  private halted = false;
  /** The WebGL context is lost: frames and GPU uploads pause until it is restored. */
  private contextLost = false;
  /** No frames while the canvas is hidden (pause/resume). */
  private paused = false;
  /** Aborts the start-up requests with the renderer. */
  private readonly aborter = new AbortController();
  /** Every download in flight (aborted on destroy/halt; some also once unwanted, see cancelUnwanted). */
  private readonly downloads = new Set<Download>();
  private cancelCheckedAt = 0;
  private indexLoading = 0;
  /**
   * The server refused a request (429/503): every request waits until `busyUntil`, growing with
   * `busyStreak` (refusals since the last answer after a pause), so a busy lane is not hammered.
   */
  private busyUntil = 0; private busyStreak = 0;
  /** Back-off deadlines (performance.now() in 100 ms slots) that must wake the loop; see wakeAt. */
  private readonly wakes = new Set<number>();
  private wakeTimer: ReturnType<typeof setTimeout> | null = null; private wakeTime = Infinity;
  private workerRestarts = 0;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  readonly debugInfo = { incomplete: 0, lastStatus: 0 };
  /** Whether a colour-only [0] / colour+depth [1] bake target has passed a completeness check. */
  private readonly targetVerified = [false, false];
  private readonly cleanup: (() => void)[] = [];

  constructor(options: Options) {
    this.canvas = options.canvas; this.world = options.world; this.onStatus = options.onStatus; this.onView = options.onView;
    this.worldTop = typeof options.world.top === "number" && Number.isFinite(options.world.top) ? options.world.top : null;
    this.api = options.apiBase ?? "/api/map-tiles";
    this.headers = options.headers;
    const gl = this.canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, alpha: false });
    if (!gl) throw new Error("WebGL2를 사용할 수 없는 브라우저입니다.");
    this.gl = gl;
    // Bake targets pair a texture with a same-sized depth renderbuffer, so both limits apply.
    this.maxTexture = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
    this.initGl();
    this.placeCamera(options.world.center.x, options.world.center.z, 2 * (window.devicePixelRatio || 1));
    this.band = chooseBand(this.cam.scale);
    this.bindInput();
    // Opt-in diagnostics for development (?debug): exposes texture/tile inspection helpers. ?lod=0 ignores baked LOD.
    const search = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
    if (search?.has("debug")) (globalThis as Record<string, unknown>).__tileMap = this;
    if (search?.get("lod") === "0") this.lodMode = "off";
    // ?view=x,z,scale[,rotation[,yaw,pitch]] opens on that view from the first frame (so measurements load nothing else).
    const view = search?.get("view")?.split(",").map(Number);
    if (view && view.length >= 3 && view.every(Number.isFinite)) {
      this.rotation = ((view[3] ?? 0) & 3) as Rotation;
      this.yaw = this.rotation * 90; this.axes = axesOf(this.yaw, this.pitch);
      this.placeCamera(view[0], view[1], Math.min(MAX_SCALE, Math.max(MIN_SCALE, view[2])));
      this.band = chooseBand(this.cam.scale);
      if (view.length >= 6) this.orbitTo(view[4], view[5], false);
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

  /** Resolves once every program finished linking, polled without blocking where KHR_parallel_shader_compile exists. */
  private async programsCompiled() {
    const gl = this.gl, ext = this.parallelCompile;
    if (!ext) return; // the link check below then waits for the compiler, as before
    const programs = [this.bakeProgram, this.quadProgram, this.freeProgram];
    while (!this.destroyed && !programs.every(program => gl.getProgramParameter(program, ext.COMPLETION_STATUS_KHR))) {
      await new Promise(resolve => setTimeout(resolve, 8));
    }
  }

  /** Checks the link results and looks up uniforms; throws with the compiler logs on failure. */
  private linkPrograms() {
    const gl = this.gl;
    for (const program of [this.bakeProgram, this.quadProgram, this.freeProgram]) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue;
      const shaderLogs = (gl.getAttachedShaders(program) ?? []).map(shader => gl.getShaderInfoLog(shader)).filter(Boolean).join(" ");
      throw new Error(`Program: ${gl.getProgramInfoLog(program)} ${shaderLogs}`.trim());
    }
    this.bakeView = gl.getUniformLocation(this.bakeProgram, "uView")!;
    this.bakeDepth = gl.getUniformLocation(this.bakeProgram, "uDepth")!;
    this.bakePass = gl.getUniformLocation(this.bakeProgram, "uPass")!;
    this.quadRect = gl.getUniformLocation(this.quadProgram, "uRect")!;
    const free = this.freeProgram, at = (name: string) => gl.getUniformLocation(free, name)!;
    this.freeOffset = at("uOffset"); this.freeFrac = at("uFrac"); this.freeAxes = at("uAxes"); this.freeScreen = at("uScreen");
    this.freePan = at("uPan"); this.freeDepth = at("uDepth"); this.freePass = at("uPass"); this.freeLodBias = at("uLodBias");
    for (const program of [this.bakeProgram, free]) {
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, "uAtlas"), 0); gl.uniform1i(gl.getUniformLocation(program, "uMean"), 1);
    }
    gl.useProgram(this.quadProgram); gl.uniform1i(gl.getUniformLocation(this.quadProgram, "uTex"), 0);
    // Linked programs keep working without their shader objects.
    for (const program of [this.bakeProgram, this.quadProgram, this.freeProgram]) {
      for (const shader of gl.getAttachedShaders(program) ?? []) { gl.detachShader(program, shader); gl.deleteShader(shader); }
    }
    this.programsLinked = true;
  }

  private initGl() {
    const gl = this.gl;
    // Enabled before the first compile, as the extension expects; null where unsupported.
    this.parallelCompile = gl.getExtension("KHR_parallel_shader_compile");
    this.bakeProgram = this.startProgram(BAKE_VS, BAKE_FS);
    this.quadProgram = this.startProgram(QUAD_VS, QUAD_FS);
    this.freeProgram = this.startProgram(WORLD_VS, WORLD_FS);
    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    const buffer = this.quadBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.fbo = gl.createFramebuffer()!;
    this.depth = gl.createRenderbuffer()!;
    this.quadIbo = gl.createBuffer()!; this.quadFaces = 0;
  }

  private async start() {
    // Tiles, the block registry and LOD images are decoded with the browser's own codec: without it
    // nothing could ever be drawn (Safari before 16.4, Firefox before 113).
    if (typeof DecompressionStream === "undefined") {
      this.halt("이 브라우저는 지도에 필요한 압축 해제를 지원하지 않습니다. 최신 브라우저로 열어 주세요.");
      return;
    }
    try {
      const response = await fetchWithRetry(`${this.api}/assets/client`, { signal: this.aborter.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const manifest = await response.json() as { registry: string; atlas: string; registryHash?: string; atlasHash?: string };
      // A bake is only used when drawn with these very assets.
      this.lodAssets = { registryHash: manifest.registryHash ?? "", atlasHash: manifest.atlasHash ?? "" };
      if (!this.lodAssets.registryHash || !this.lodAssets.atlasHash) this.lodMode = "off";
      const image = await this.loadAtlas(`${this.api}/assets/${manifest.atlas}`);
      if (this.destroyed || this.halted) return;
      this.atlasImage = image;
      // The shaders compiled in the background meanwhile; bakes, merges and draws start after this.
      await this.finishGl();
      if (this.destroyed || this.halted) return;
      const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
      const registryUrl = new URL(`${this.api}/assets/${manifest.registry}`, location.href).href;
      const atlasUrl = new URL(`${this.api}/assets/${manifest.atlas}`, location.href).href;
      for (let i = 0; i < count; i++) {
        const slot: WorkerSlot = { worker: null!, busy: false, ready: false, images: false };
        this.spawnWorker(slot, registryUrl, atlasUrl);
        this.workers.push(slot);
      }
      this.loading = false;
      this.requestFrame();
    } catch (error) {
      if (this.destroyed) return;
      this.halt(`지도 자원을 불러오지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The atlas image, tried again with back-off when the server refuses it (an <img> load has no status to read). */
  private async loadAtlas(url: string): Promise<HTMLImageElement> {
    for (let attempt = 1; ; attempt++) {
      const image = new Image();
      image.src = url;
      try { await image.decode(); return image; }
      catch (error) {
        if (this.destroyed || this.halted || attempt >= 5) throw error;
        await new Promise(resolve => setTimeout(resolve, retryDelay(attempt)));
      }
    }
  }

  /** Links the programs once compiled and uploads the atlas (at start, and again after a context restore). */
  private async finishGl() {
    await this.programsCompiled();
    if (this.destroyed || this.halted || this.gl.isContextLost()) return;
    this.linkPrograms();
    const gl = this.gl;
    this.atlas = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlasImage!);
    gl.generateMipmap(gl.TEXTURE_2D);
    // Cells are 18 texels apart (1px padding): level 1 keeps them 9 apart, but at level 2 (4.5) one texel
    // on a side of every cell averages two cells, which drew a stripe of the neighbouring texture along
    // block edges. Smaller blocks fade to the cell's average colour instead (BAKE_FS).
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.uploadMeans();
    this.uploadCellGrid();
  }

  /** Tells WORLD_FS where the atlas cells are (once a worker sent the registry's layout). */
  private uploadCellGrid() {
    const gl = this.gl, grid = this.cellGrid;
    if (!grid || !this.programsLinked || gl.isContextLost()) return;
    gl.useProgram(this.freeProgram);
    gl.uniform2f(gl.getUniformLocation(this.freeProgram, "uCellGrid"), grid.stride, grid.size);
  }

  /** Uploads the atlas cells' average colours (once a worker sent them) and enables the shaders' fade. */
  private uploadMeans() {
    const gl = this.gl, means = this.cellMeans;
    if (!means || !this.programsLinked || gl.isContextLost()) return;
    if (this.means) gl.deleteTexture(this.means);
    this.means = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.means);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, means.columns, means.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(means.pixels));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    for (const program of [this.bakeProgram, this.freeProgram]) {
      gl.useProgram(program);
      gl.uniform1f(gl.getUniformLocation(program, "uCells"), means.cellsPerUv);
    }
  }

  /** Binds the atlas (unit 0) and the cell averages (unit 1; the atlas until they arrive, unused then) for BAKE_FS. */
  private bindAtlas() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.means ?? this.atlas);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
  }

  /** Starts (or restarts, in the same slot) a mesh worker. */
  private spawnWorker(slot: WorkerSlot, registryUrl: string, atlasUrl: string) {
    const worker = new Worker(new URL("./tile-worker.ts", import.meta.url), { type: "module", name: "map-tile" });
    slot.worker = worker; slot.busy = false; slot.ready = false; slot.images = false;
    worker.onmessage = (event: MessageEvent<TileWorkerResponse>) => { if (slot.worker === worker) this.onWorker(slot, event.data); };
    // A worker that crashed or could not load (e.g. its script is gone after a redeploy) never answers again.
    worker.onerror = event => { event.preventDefault(); if (slot.worker === worker) this.workerFailed(slot, registryUrl, atlasUrl); };
    worker.onmessageerror = () => { if (slot.worker === worker) this.workerFailed(slot, registryUrl, atlasUrl); };
    worker.postMessage({ type: "init", registryUrl, atlasUrl } satisfies TileWorkerRequest);
  }

  /** Puts a dead worker's jobs back in line and starts a new one in its place (a few times per renderer at most). */
  private workerFailed(slot: WorkerSlot, registryUrl: string, atlasUrl: string) {
    if (this.destroyed || this.halted) return;
    slot.worker.terminate();
    for (const [id, request] of this.meshRequests) if (request.slot === slot) { this.meshRequests.delete(id); request.tile.meshing = false; }
    for (const [id, request] of this.lodRequests) if (request.slot === slot) { this.lodRequests.delete(id); if (request.pack.state === "decoding") request.pack.state = "listed"; }
    if (++this.workerRestarts > 6) { this.halt("지도 작업자가 계속 멈춥니다. 새로고침해 주세요."); return; }
    this.spawnWorker(slot, registryUrl, atlasUrl);
    this.queueBuiltAt = -Infinity;
    this.requestFrame();
  }

  /** Stops the map for good with a message (the last frame stays on screen): no assets, no access, no codec. */
  private halt(message: string) {
    if (this.destroyed) return;
    this.error = message; this.halted = true;
    this.stopWork();
    this.emitStatus(true);
  }

  /** Cancels every request, timer and frame (destroy and halt). */
  private stopWork() {
    this.aborter.abort();
    for (const download of this.downloads) download.controller.abort();
    this.downloads.clear();
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    if (this.wakeTimer) { clearTimeout(this.wakeTimer); this.wakeTimer = null; }
    this.wakes.clear(); this.wakeTime = Infinity;
  }

  // ------------------------------------------------------------------ camera + input
  /** Puts the camera centre on world (x, z) at y = 64 in the current projection; asks for no frame. */
  private placeCamera(x: number, z: number, scale = this.cam.scale) {
    const [sx, sy] = screenOf(x, 64, z, this.axes);
    this.cam = { sx, sy, scale };
  }

  /**
   * Centres the view on world (x, z) (at y = 64, the height the camera centre is kept at), at `scale`
   * device pixels per screen unit (clamped to the zoom range) or the current scale. For a deep link or a
   * selection: called right after construction, the first frame already draws this view.
   */
  centerOn(x: number, z: number, scale?: number) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    let next = scale === undefined || !Number.isFinite(scale) ? this.cam.scale : Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    if (this.free) next = Math.max(next, this.freeMin()); // a free view stays close enough to keep turning
    this.placeCamera(x, z, next);
    this.requestFrame();
  }
  private centerWorld(): [number, number] {
    return groundUnder(this.cam.sx, this.cam.sy, 64, this.axes);
  }

  zoomBy(factor: number) {
    this.finishZoomIn();
    this.cam.scale = this.zoomLimit(this.cam.scale * factor);
    this.requestFrame();
  }

  /**
   * A scale the zoom may go to: within the zoom range, and for a free view no further out than it may draw
   * (freeFloor) — zooming out past that turns it back to its standard view, which may then zoom out further.
   */
  private zoomLimit(scale: number) {
    let next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    if (this.free && next < this.cam.scale) {
      const min = this.freeFloor();
      // Held where it is (never zoomed in by a zoom-out, should the canvas have grown or the view be easing closer).
      if (next < min) { next = Math.max(next, Math.min(min, this.cam.scale)); if (this.tween?.kind !== "return") this.resetOrbit(); }
    }
    return next;
  }

  /** The closest a free view must keep on this canvas (camera.ts freeMinScale). */
  private freeMin(width = this.canvas.width, height = this.canvas.height) { return Math.min(MAX_SCALE, freeMinScale(width, height)); }

  /**
   * The smallest scale a free view may use here: the canvas's (freeMin), and close enough that its tiles draw
   * no more than FREE_FACES (FREE_FACES_SLOW on a GPU found slow) — faces follow the ground on screen, which
   * shrinks with the square of the scale. A free view weighs what it shows (easeToFloor goes on weighing as it
   * comes closer). A standard view, about to turn, weighs the free view at its own angles, the one it would
   * turn into, and weighs again where that takes it: busy builds crowd together, so coming closer drops faces
   * slower than ground.
   */
  private freeFloor(width = this.canvas.width, height = this.canvas.height) {
    const min = this.freeMin(width, height), max = Math.min(MAX_SCALE, min * FREE_COST_MAX);
    const budget = this.slowPixels ? FREE_FACES_SLOW : FREE_FACES;
    const need = (faces: number, at: number) => Math.min(max, at * Math.sqrt(faces / budget));
    if (this.free) return Math.max(min, need(this.freeShown, this.freeShownScale));
    let scale = Math.max(min, this.cam.scale);
    for (let i = 0; i < 4; i++) {
      const next = need(this.scanFree(width, height, scale).faces, scale);
      if (next <= scale * 1.02) break;
      scale = next;
    }
    return scale;
  }

  /**
   * Whether this standard view draws directly (see `direct`): a view of single tiles, no further out than a
   * free view may be (freeMin), whose tiles' free meshes come to no more faces than a free view may draw
   * (FREE_FACES, FREE_FACES_SLOW on a GPU found slow), counted at this very scale. Not freeFloor: that one
   * gives in at FREE_COST_MAX (a free view the user turns must still come out somewhere), so any view that
   * close would pass however busy, and a standard view can always bake instead. Once direct, it stays so
   * until DIRECT_EXIT further out (faces grow with the square of that). Nor while the meshes it shows are
   * over WORLD_BUDGET with visible tiles still waiting for theirs: none would be built (scheduleWorldMeshes).
   * A far view is turned down before anything is weighed.
   */
  private directFits(width: number, height: number) {
    if (this.level !== 0 || !this.programsLinked || !this.atlas) return false;
    const slack = this.direct ? DIRECT_EXIT : 1, scale = this.cam.scale;
    if (scale < this.freeMin(width, height) * slack) return false;
    if (this.stats.worldBytes > WORLD_BUDGET && this.visibleTiles.some(t => this.awaitsWorld(t))) return false;
    const budget = (this.slowPixels ? FREE_FACES_SLOW : FREE_FACES) / (slack * slack);
    return this.scanFree(width, height, scale).faces <= budget;
  }

  /** A tile a direct view still waits for: not empty at this angle, and without its free mesh yet. */
  private awaitsWorld(tile: Tile) {
    return !tile.world && !tile.worldEmpty && !(tile.emptyRotations & (1 << this.rotation));
  }

  /**
   * Faces of a tile's free mesh, or the best guess while it is not built: its count when last built; else
   * from a bake mesh, which has the tops and half the sides (measured 1.1-1.3x the real count); else a top per
   * column and about one more per stored byte (a rough guess: walls of one block compress far better).
   */
  private freeFaces(tile: Tile) {
    if (tile.world) return tile.world.opaqueFaces + tile.world.blendFaces;
    if (tile.worldEmpty) return 0;
    if (tile.knownFaces) return tile.knownFaces;
    const tops = TILE_BLOCKS * TILE_BLOCKS;
    if (tile.bakeFaces) return Math.max(tops, 2 * tile.bakeFaces - tops);
    const stored = tile.stored || tile.bytesSize; // the index's (compressed) size; a single download may be uncompressed
    return tops + (stored > 0 ? stored : FREE_UNKNOWN_FACES);
  }

  /**
   * Brings a free view whose faces call for a closer scale (panned or turned onto busier ground, or its
   * tiles' real meshes came in larger than guessed) there, a step per frame; true while it does. Not while
   * an animation sets the scale or turns back to the standard view.
   */
  private easeToFloor(width: number, height: number, now: number) {
    const last = this.easedAt;
    this.easedAt = now;
    if (!this.free || this.tween?.scale || this.tween?.kind === "return") { this.easing = false; return false; }
    const floor = this.freeFloor(width, height), scale = this.cam.scale;
    if (scale >= floor * 0.995 || (!this.easing && scale >= floor / FREE_EASE_START)) { this.easing = false; return false; }
    const dt = this.easing ? Math.min(50, Math.max(0, now - last)) : 16;
    this.easing = true;
    const next = scale * Math.pow(floor / scale, 1 - Math.exp(-dt / FREE_EASE_MS));
    this.setPose(this.yaw, this.pitch, next >= floor * 0.995 ? floor : next);
    return true;
  }

  /**
   * The camera centre as frames draw it. A standard view's is on a whole device pixel, which keeps texel
   * edges on pixel edges at scale == band (odd canvas sizes put every pixel centre on a texel edge; see
   * QUAD_FS). A free view draws meshes, so its centre is exact (rounding it would wobble a turning view).
   */
  private drawnCamera() {
    if (this.free) return { sx: this.cam.sx, sy: this.cam.sy };
    const scale = this.cam.scale;
    return { sx: Math.round(this.cam.sx * scale) / scale, sy: Math.round(this.cam.sy * scale) / scale };
  }

  /** The quarter turn of a standard view, or the one nearest to a free view's yaw. */
  private get nearRotation(): Rotation { return this.free ? nearestRotation(this.yaw) : this.rotation; }

  /** The view the last frame drew (see MapView). */
  view(): MapView {
    return {
      ...this.drawnCamera(), scale: this.cam.scale, rotation: this.nearRotation, yaw: this.yaw, pitch: this.pitch,
      width: this.canvas.width, height: this.canvas.height, dpr: this.frameDpr,
    };
  }

  /** World (x, z) on the horizontal plane at height `y` under a client (CSS pixel) point of the canvas. */
  worldAt(clientX: number, clientY: number, y: number): [number, number] {
    // Device pixels per CSS pixel as the canvas is sized now, not the live devicePixelRatio: after a move to
    // a screen with another ratio, they differ until the next frame resizes the canvas.
    const rect = this.canvas.getBoundingClientRect(), { sx: camX, sy: camY } = this.drawnCamera();
    const kx = rect.width > 0 ? this.canvas.width / rect.width : this.frameDpr, ky = rect.height > 0 ? this.canvas.height / rect.height : this.frameDpr;
    const sx = camX + ((clientX - rect.left) * kx - Math.floor(this.canvas.width / 2)) / this.cam.scale;
    const sy = camY + ((clientY - rect.top) * ky - Math.floor(this.canvas.height / 2)) / this.cam.scale;
    return groundUnder(sx, sy, y, this.axes);
  }

  private emitView(width: number, height: number, dpr: number) {
    if (!this.onView) return;
    const { sx, sy } = this.drawnCamera();
    const key = `${sx},${sy},${this.cam.scale},${this.yaw},${this.pitch},${width},${height},${dpr}`;
    if (key === this.viewKey) return;
    this.viewKey = key;
    try { this.onView({ sx, sy, scale: this.cam.scale, rotation: this.nearRotation, yaw: this.yaw, pitch: this.pitch, width, height, dpr }); }
    catch (error) { console.error("map overlay failed", error); }
  }

  /**
   * Quarter-turn the view around the current centre. Cached tile bytes are re-meshed, not re-fetched. A free
   * view turns (animated) to the quarter turn `delta` steps on, and is a standard view again there when its
   * pitch is the standard one.
   */
  rotateBy(delta: number) {
    if (!Number.isFinite(delta) || !Math.round(delta)) return;
    this.finishZoomIn();
    if (this.free) {
      const steps = Math.round(delta), base = this.tween?.yaw ? this.tween.yaw.to : this.yaw;
      const next = steps > 0 ? Math.floor(base / 90 + 1e-6) + steps : Math.ceil(base / 90 - 1e-6) + steps;
      this.turnTo(next * 90, this.tween?.pitch ? this.tween.pitch.to : this.pitch);
      return;
    }
    const [x, z] = this.centerWorld();
    this.rotation = (((this.rotation + Math.round(delta)) % 4) + 4) % 4 as Rotation;
    this.yaw = this.rotation * 90; this.axes = axesOf(this.yaw, this.pitch);
    this.placeCamera(x, z);
    this.visibleKey = "";
    this.requestFrame();
  }

  /**
   * Turns the camera at once by `yaw` degrees and tilts it by `pitch` (a drag), leaving the standard view.
   * Further out than a free view may be, it first zooms in there (animated) and then turns by everything
   * asked for meanwhile. A turn of nothing from a standard view stays standard.
   */
  orbitBy(yaw: number, pitch = 0) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || (!yaw && !pitch)) return;
    if (this.pendingTurn) { this.pendingTurn.yaw += yaw; this.pendingTurn.pitch += pitch; return; }
    if (!this.free) {
      if (!yaw && clampPitch(this.pitch + pitch) === this.pitch) return; // tilting a standard view further down
      const min = this.freeFloor();
      if (this.cam.scale < min) {
        this.pendingTurn = { yaw, pitch };
        this.startTween({ kind: "zoom", scale: { from: this.cam.scale, to: min }, done: () => {
          const turn = this.pendingTurn;
          this.pendingTurn = null;
          if (turn) this.orbitNow(turn.yaw, turn.pitch); // not weighed again: easeToFloor brings any rest
        } });
        return;
      }
    }
    this.orbitNow(yaw, pitch);
  }

  /** Turns and tilts at once from where the camera is, entering the free view. */
  private orbitNow(yaw: number, pitch: number) {
    if (!this.free) {
      if (!yaw && clampPitch(this.pitch + pitch) === this.pitch) return;
      this.enterFree();
    }
    if (this.tween) this.tween = null; // the hand takes over a running turn
    this.setPose(this.yaw + yaw, this.pitch + pitch, this.cam.scale);
    this.requestFrame();
  }

  /** Turns and tilts by a step (keys, buttons), animated; steps in a row add up. */
  turnBy(yaw: number, pitch = 0) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    this.finishZoomIn();
    const baseYaw = this.tween?.yaw ? this.tween.yaw.to : this.yaw, basePitch = this.tween?.pitch ? this.tween.pitch.to : this.pitch;
    this.turnTo(baseYaw + yaw, clampPitch(basePitch + pitch));
  }

  /** Turns the camera to `yaw` and `pitch` (degrees): animated by default; at a standard view's angles it is one again. */
  orbitTo(yaw: number, pitch: number, animate = true) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    this.finishZoomIn();
    if (animate) { this.turnTo(yaw, clampPitch(pitch)); return; }
    this.tween = null;
    if (isStandardAngle(yaw, clampPitch(pitch))) {
      if (this.free) { this.setPose(nearestRotation(yaw) * 90, STANDARD_PITCH, this.cam.scale); this.exitFree(); }
      else if (nearestRotation(yaw) !== this.rotation) this.rotateBy(nearestRotation(yaw) - this.rotation);
      return;
    }
    const floor = this.freeFloor(); // weighed before entering: a standard view's own tiles
    if (!this.free) this.enterFree();
    this.setPose(yaw, pitch, Math.max(this.cam.scale, floor));
    this.requestFrame();
  }

  /** Back to the standard view nearest to a free one (animated): the quarter turn nearest to its yaw, at the standard pitch. */
  resetOrbit() {
    this.finishZoomIn();
    if (!this.free) return;
    const base = this.tween?.yaw ? this.tween.yaw.to : this.yaw;
    this.turnTo(nearestRotation(base) * 90, STANDARD_PITCH, "return");
  }

  /**
   * Animates the camera to `yaw` and `pitch`, entering the free view if it must; a standard view's angles end it.
   * `zoomed`: the zoom-in before it is done (not weighed again: easeToFloor brings any rest).
   */
  private turnTo(yaw: number, pitch: number, kind: Tween["kind"] = "turn", zoomed = false) {
    const target = normalizeYaw(yaw), standard = isStandardAngle(target, pitch);
    if (!this.free) {
      if (standard) { if (nearestRotation(target) !== this.rotation) this.rotateBy(nearestRotation(target) - this.rotation); return; }
      const min = zoomed ? 0 : this.freeFloor();
      if (this.cam.scale < min) {
        // Too far out to turn: zoom in first, then turn.
        this.startTween({ kind: "zoom", scale: { from: this.cam.scale, to: min }, done: () => this.turnTo(target, pitch, kind, true) });
        return;
      }
      this.enterFree();
    }
    this.startTween({
      kind: standard ? "return" : kind,
      yaw: { from: this.yaw, turn: turnBetween(this.yaw, target), to: target }, pitch: { from: this.pitch, to: pitch },
      done: standard ? () => this.exitFree() : undefined,
    });
  }

  private startTween(tween: Omit<Tween, "start" | "duration">) {
    this.tween = { ...tween, start: performance.now(), duration: TURN_MS };
    this.requestFrame();
  }

  /** A zoom-in before a turn ends at once (another move came): the turn waiting for it starts now. */
  private finishZoomIn() {
    const tween = this.tween;
    if (tween?.kind !== "zoom") return;
    this.tween = null;
    if (tween.scale) this.setPose(this.yaw, this.pitch, tween.scale.to);
    tween.done?.();
  }

  /** Advances the running animation to `now`; true while one runs. */
  private advanceTween(now: number): boolean {
    const tween = this.tween;
    if (!tween) return false;
    const t = Math.min(1, Math.max(0, (now - tween.start) / tween.duration)), e = t * t * (3 - 2 * t);
    const end = t >= 1;
    const yaw = tween.yaw ? (end ? tween.yaw.to : tween.yaw.from + tween.yaw.turn * e) : this.yaw;
    const pitch = tween.pitch ? (end ? tween.pitch.to : tween.pitch.from + (tween.pitch.to - tween.pitch.from) * e) : this.pitch;
    const scale = tween.scale ? (end ? tween.scale.to : tween.scale.from * Math.pow(tween.scale.to / tween.scale.from, e)) : this.cam.scale;
    this.setPose(yaw, pitch, scale);
    if (end) { this.tween = null; tween.done?.(); }
    return true;
  }

  /** Sets the camera's angles (a free view's only) and scale around the current centre. */
  private setPose(yaw: number, pitch: number, scale: number) {
    const [x, z] = this.centerWorld();
    if (this.free) {
      this.yaw = normalizeYaw(yaw); this.pitch = clampPitch(pitch);
      this.axes = axesOf(this.yaw, this.pitch);
    }
    this.placeCamera(x, z, Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)));
    this.visibleKey = "";
  }

  /** From the standard view to a free one at the same angles (the same projection, so the camera stays). */
  private enterFree() {
    if (this.free) return;
    this.free = true;
    this.yaw = this.rotation * 90; this.pitch = STANDARD_PITCH; this.axes = axesOf(this.yaw, this.pitch);
    this.freeShown = this.scanFree(this.canvas.width, this.canvas.height).faces; this.freeShownScale = this.cam.scale; this.easing = false;
    this.visibleKey = ""; this.queueBuiltAt = -Infinity;
    this.requestFrame();
  }

  /** From a free view back to the standard view nearest to it; its tiles' free meshes show until their textures are baked. */
  private exitFree() {
    if (!this.free) return;
    const [x, z] = this.centerWorld();
    this.free = false;
    this.rotation = nearestRotation(this.yaw);
    this.yaw = this.rotation * 90; this.pitch = STANDARD_PITCH; this.axes = axesOf(this.yaw, this.pitch);
    this.placeCamera(x, z);
    this.visibleKey = ""; this.queueBuiltAt = -Infinity;
    this.requestFrame();
  }

  private bindInput() {
    const canvas = this.canvas, dpr = () => window.devicePixelRatio || 1;
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      canvas.addEventListener(type, handler as EventListener, opts);
      this.cleanup.push(() => canvas.removeEventListener(type, handler as EventListener, opts));
    };
    /** Zooms by `factor` keeping the screen point under (clientX, clientY) where it is. */
    const zoomAt = (clientX: number, clientY: number, factor: number) => {
      this.finishZoomIn();
      const rect = canvas.getBoundingClientRect();
      const px = (clientX - rect.left) * dpr() - canvas.width / 2, py = (clientY - rect.top) * dpr() - canvas.height / 2;
      const ux = this.cam.sx + px / this.cam.scale, uy = this.cam.sy + py / this.cam.scale;
      const scale = this.zoomLimit(this.cam.scale * factor);
      this.cam = { sx: ux - px / scale, sy: uy - py / scale, scale };
    };
    // One pointer drags; two pinch (zoom around their midpoint, and drag with it) and, once twisted past
    // TWIST_START, turn the view with their twist. A middle-button or Alt drag turns and tilts the view.
    const pointers = new Map<number, { x: number; y: number; turn: boolean }>();
    const twist = { total: 0, on: false };
    const pair = () => {
      const [a, b] = [...pointers.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI };
    };
    on("pointerdown", event => {
      if (pointers.size >= 2) return;
      const turn = event.pointerType === "mouse" && (event.button === 1 || (event.button === 0 && event.altKey));
      if (event.button === 1) event.preventDefault(); // no auto-scroll
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, turn });
      twist.total = 0; twist.on = false;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* a pointer already gone (or synthetic): dragging still works inside the canvas */ }
    });
    // Browsers start auto-scrolling on a middle press (a mouse event the pointer one does not always cancel).
    on("mousedown", event => { if (event.button === 1) event.preventDefault(); });
    on("pointermove", event => {
      const point = pointers.get(event.pointerId);
      if (!point) return;
      const before = pointers.size === 2 ? pair() : null;
      const dx = event.clientX - point.x, dy = event.clientY - point.y;
      point.x = event.clientX; point.y = event.clientY;
      if (before) {
        const after = pair();
        this.cam.sx -= (after.x - before.x) * dpr() / this.cam.scale;
        this.cam.sy -= (after.y - before.y) * dpr() / this.cam.scale;
        if (before.d > 0 && after.d > 0) zoomAt(after.x, after.y, after.d / before.d);
        const turned = turnBetween(before.angle, after.angle);
        if (twist.on) this.orbitBy(turned);
        else if (Math.abs(twist.total += turned) > TWIST_START) twist.on = true;
      } else if (point.turn) {
        // Like taking the ground near the bottom of the view in hand: sideways turns it, down tilts it toward straight down.
        this.orbitBy(-dx * DRAG_YAW, dy * DRAG_PITCH);
      } else {
        this.cam.sx -= dx * dpr() / this.cam.scale;
        this.cam.sy -= dy * dpr() / this.cam.scale;
      }
      this.requestFrame();
    });
    const end = (event: PointerEvent) => { pointers.delete(event.pointerId); twist.total = 0; twist.on = false; };
    on("pointerup", end); on("pointercancel", end);
    on("wheel", event => {
      event.preventDefault();
      zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0015));
      this.requestFrame();
    }, { passive: false });
    // Q/E: quarter turns; Shift+Q/E: TURN_STEP; W/S: tilt toward straight down / back; R: back to the standard view.
    on("keydown", event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "q" || key === "e") { const sign = key === "q" ? -1 : 1; if (event.shiftKey) this.turnBy(sign * TURN_STEP); else this.rotateBy(sign); }
      else if (key === "w" || key === "s") this.turnBy(0, key === "w" ? TILT_STEP : -TILT_STEP);
      else if (key === "r") this.resetOrbit();
    });
    const observer = new ResizeObserver(() => this.requestFrame());
    observer.observe(canvas);
    this.cleanup.push(() => observer.disconnect());
    // A move to a screen with another pixel ratio keeps the CSS size (nothing is observed): watch the ratio itself.
    let unwatchRatio = () => {};
    const watchRatio = () => {
      if (typeof window.matchMedia !== "function") return;
      const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const changed = () => { unwatchRatio(); watchRatio(); this.requestFrame(); };
      query.addEventListener("change", changed);
      unwatchRatio = () => query.removeEventListener("change", changed);
    };
    watchRatio();
    this.cleanup.push(() => unwatchRatio());
    // preventDefault() asks the browser to restore the context (phones drop it in the background).
    const lost = (event: Event) => { event.preventDefault(); this.onContextLost(); }, restored = () => this.onContextRestored();
    canvas.addEventListener("webglcontextlost", lost); canvas.addEventListener("webglcontextrestored", restored);
    this.cleanup.push(() => { canvas.removeEventListener("webglcontextlost", lost); canvas.removeEventListener("webglcontextrestored", restored); });
  }

  /** GPU memory is gone (a phone tab in the background, a driver reset): frames and GPU uploads pause until it is restored. */
  private onContextLost() {
    if (this.destroyed || this.contextLost) return;
    this.contextLost = true;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    this.emitStatus(true);
  }

  /**
   * Every GPU object is invalid after a loss: forget them all (downloaded bytes, rims, bounds and empty
   * verdicts stay), set the pipeline up again and let the queues rebuild what the view needs.
   */
  private onContextRestored() {
    if (this.destroyed || this.halted || !this.contextLost) return;
    for (const tile of this.tiles.values()) { tile.textures.clear(); tile.mesh = null; tile.world = null; }
    this.units.clear(); this.visibleUnits = [];
    for (const pack of this.lodPacks.values()) if (pack.state === "done") pack.state = "listed";
    this.stats.textureBytes = 0; this.stats.meshBytes = 0; this.stats.worldBytes = 0; this.unbakedCount = 0;
    this.targetVerified.fill(false); this.depthSize = [0, 0]; this.lowRes = null;
    this.programsLinked = false; this.atlas = null; this.means = null;
    this.initGl();
    void this.finishGl().then(() => {
      if (this.destroyed || this.halted || this.gl.isContextLost()) return;
      this.contextLost = false;
      this.visibleKey = ""; this.queueBuiltAt = -Infinity;
      this.emitStatus(true);
      this.pump(); this.requestFrame();
    }, error => this.halt(`그래픽 장치를 다시 준비하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`));
  }

  // ------------------------------------------------------------------ frame loop
  private requestFrame() {
    if (!this.raf && !this.destroyed && !this.halted && !this.contextLost && !this.paused) this.raf = requestAnimationFrame(() => { this.raf = 0; this.tick(); });
  }

  /**
   * Stops drawing while the canvas is hidden (a dashboard tab switched away): a hidden canvas has no size,
   * and a frame drawn at it would drop what the view had. Downloads already under way finish; resume()
   * draws the view again as it was.
   */
  pause() {
    if (this.paused || this.destroyed) return;
    this.paused = true;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
  }

  resume() {
    if (!this.paused || this.destroyed) return;
    this.paused = false;
    this.visibleKey = ""; this.queueBuiltAt = -Infinity; // the canvas may have another size now
    this.pump(); this.requestFrame();
  }

  private tick() {
    if (this.destroyed || this.halted || this.contextLost) return;
    const started = performance.now();
    this.frame++;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.frameDpr = dpr;
    const animating = this.advanceTween(started);
    // A free view the canvas outgrew (more ground on screen than it may draw) turns back to its standard view.
    if (this.free && this.tween?.kind !== "return" && this.cam.scale < this.freeMin(width, height) * 0.999) this.resetOrbit();
    this.band = chooseBand(this.cam.scale, this.band);
    let pending = false, easing = false;
    if (this.free) {
      // Free view: the visible tiles want their free-camera meshes (fetched and built by the queues); no baking.
      this.updateFreeVisible(width, height);
      // Closer, if these tiles draw too many faces: only ever in, so this frame's visible tiles still cover the view.
      easing = this.easeToFloor(width, height, started);
      this.loadIndexes();
      this.setWanted(this.visibleTiles);
      this.lodWanted = [];
      this.pump();
      this.drawFree(width, height, this.freeDownscale(width, height, started));
    } else {
      this.updateVisible(width, height);
      const asked = `${this.visibleKey}|${this.slowPixels > 0}|${this.stats.worlds}|${this.stats.worldBytes > WORLD_BUDGET}`;
      if (asked !== this.directAsked) {
        this.directAsked = asked;
        const direct = this.directFits(width, height);
        // The queues were sorted for the other kind of frame (bakes, or free-camera meshes) and may hold the
        // same tiles (same wanted key): sort them again, or this one could wait for input with nothing to do.
        if (direct !== this.direct) { this.direct = direct; this.queueBuiltAt = -Infinity; }
      }
      if (this.direct) {
        // Close enough: the visible tiles want their free-camera meshes, as a free view's do; nothing is baked.
        this.loadIndexes();
        this.setWanted(this.visibleTiles);
        this.lodWanted = [];
        this.pump();
        this.drawDirect(width, height, this.freeDownscale(width, height, started));
      } else {
        this.moving = false;
        this.loadLodIndexes();
        // Merged views built from a fresh bake need no tile at all; while the first LOD answer is out, they wait for it.
        if (this.level === 0 || !(this.lodMerged || this.lodDeciding)) this.loadIndexes();
        pending = this.workWithinBudget(started);
        this.pump(); // after the wanted set is fresh for this frame
        this.draw(width, height);
      }
    }
    this.emitView(width, height, dpr);
    this.evict();
    this.stats.frameMs = performance.now() - started;
    this.emitStatus();
    // Keep ticking only while bakes/merges are queued, the camera animates or a free view moves (freeDownscale);
    // fetch/mesh/index completions and back-off wakes (wakeAt) wake the loop.
    if (pending || animating || easing || this.tween || this.moving) this.requestFrame();
  }

  /**
   * Wakes the loop at `at` (performance.now() time) for something that backs off until then: a tile,
   * region, LOD pack or index block, or the whole client after a refusal. Without it, an idle view whose
   * last request was refused would wait for input.
   */
  private wakeAt(at: number) {
    if (this.destroyed || this.halted || !Number.isFinite(at)) return;
    const slot = Math.ceil(at / 100) * 100; // shared slots keep the set small when many back off at once
    this.wakes.add(slot);
    if (slot < this.wakeTime) this.armWake(slot);
  }

  private armWake(at: number) {
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTime = at;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null; this.wakeTime = Infinity;
      const now = performance.now();
      let next = Infinity;
      for (const slot of this.wakes) { if (slot <= now + 5) this.wakes.delete(slot); else next = Math.min(next, slot); }
      if (next !== Infinity) this.armWake(next);
      // What backed off may be due now: sort the queues again and look.
      this.queueBuiltAt = -Infinity; this.visibleKey = "";
      this.pump(); this.requestFrame();
    }, Math.max(20, at - performance.now()));
  }

  /**
   * The server refused a request (429/503): every request waits (busyUntil), longer with each pause in a
   * row. Refusals arriving during a pause were sent before it began (up to MAX_FETCHES at once) and do
   * not lengthen the streak: six refused together once counted six and paused for 30 s instead of 1-2 s.
   */
  private refused(response: Response) {
    const now = performance.now();
    if (now >= this.busyUntil) this.busyStreak++;
    this.busyUntil = Math.max(this.busyUntil, now + retryDelay(this.busyStreak, response.headers.get("retry-after")));
    this.wakeAt(this.busyUntil);
  }

  /** A request was answered: refusals in a row end, unless the answer was sent before the pause began. */
  private answered() { if (!this.busy) this.busyStreak = 0; }
  private get busy() { return performance.now() < this.busyUntil; }

  /** A download tied to the renderer; `wanted` lets cancelUnwanted() drop it once the view moves on. Call `done` when its body was read. */
  private startDownload(wanted?: () => boolean) {
    const download: Download = { controller: new AbortController(), wanted, unwantedSince: 0 };
    this.downloads.add(download);
    return { signal: download.controller.signal, done: () => { this.downloads.delete(download); } };
  }

  /** Cancels region and merged-view downloads nobody has wanted for UNWANTED_ABORT_MS (checked at most every 250 ms). */
  private cancelUnwanted() {
    const now = performance.now();
    if (now - this.cancelCheckedAt < QUEUE_REFRESH_MS) return;
    this.cancelCheckedAt = now;
    for (const download of this.downloads) {
      if (!download.wanted) continue;
      if (download.wanted()) { download.unwantedSince = 0; continue; }
      if (!download.unwantedSince) { download.unwantedSince = now; this.wakeAt(now + UNWANTED_ABORT_MS + 50); }
      else if (now - download.unwantedSince >= UNWANTED_ABORT_MS) download.controller.abort();
    }
  }

  private get level() { return bandLevel(this.band); }
  /** Frames draw free-camera meshes (a free view, or a direct standard view): tiles need those rather than textures. */
  private get meshView() { return this.free || this.direct; }
  /** Band at which leaf tiles are baked: the current band, or the coarsest tile band under merged units. */
  private get tileBand(): number { return Math.max(this.band, TILE_MIN_BAND); }
  /**
   * At TILE_MIN_BAND, workers rasterize tile images (one average atlas colour per face) when they can,
   * and then every texture at that band comes from them: a GPU bake there samples single atlas texels
   * (measured 10% brighter on grass), so mixing the two showed tile-sized brightness patches.
   */
  private get imagePath() { return !this.meshView && this.tileBand === TILE_MIN_BAND && this.workers.some(w => w.images); }
  /** Merged units of this view come from a fresh bake. */
  private get lodMerged() { return this.level > 0 && this.lodMode === "on" && this.lodFresh; }
  /**
   * The first LOD index answer is still out (or backing off after up to two failures): it decides how a
   * far view is built, so far views wait for it rather than start the much heavier tile path.
   */
  private get lodDeciding() { return this.lodMode === "unknown" && (this.lodLoading > 0 || (this.lodFailures > 0 && this.lodFailures < 3)); }

  private updateVisible(width: number, height: number) {
    const halfW = width / 2 / this.cam.scale, halfH = height / 2 / this.cam.scale;
    const sx0 = this.cam.sx - halfW, sx1 = this.cam.sx + halfW, sy0 = this.cam.sy - halfH, sy1 = this.cam.sy + halfH;
    const yLo = this.world.minY, yHi = this.yTop;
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
      if ((range.tx1 - range.tx0 + 1) * (range.tz1 - range.tz0 + 1) <= MAX_VISIBLE_RANGE) {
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
      if ((ux1 - ux0 + 1) * (uz1 - uz0 + 1) <= MAX_VISIBLE_RANGE) {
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

  /**
   * Free view: the tiles whose content can show on screen, back to front. Tiles are looked for in the world
   * box of the ground the screen shows between the world's lowest and highest block, and kept when their
   * own box (free mesh, or column up to its recorded top while unbuilt) projects onto the screen.
   */
  private updateFreeVisible(width: number, height: number) {
    const scale = this.cam.scale, halfW = width / 2 / scale, halfH = height / 2 / scale;
    const sx0 = this.cam.sx - halfW, sx1 = this.cam.sx + halfW, sy0 = this.cam.sy - halfH, sy1 = this.cam.sy + halfH;
    const key = `free,${this.yaw},${this.pitch},${Math.round(sx0 * 4)},${Math.round(sy0 * 4)},${Math.round(sx1 * 4)},${Math.round(sy1 * 4)},${this.tiles.size}`;
    if (key === this.visibleKey) { for (const tile of this.visibleTiles) tile.lastVisible = this.frame; return; }
    this.visibleKey = key;
    const { tiles, faces, range } = this.scanFree(width, height);
    for (const tile of tiles) tile.lastVisible = this.frame;
    this.worldRange = range;
    this.rotatedRange = { tx0: 0, tx1: -1, tz0: 0, tz1: -1 };
    this.visibleTiles = tiles;
    this.visibleUnits = [];
    this.freeShown = faces; this.freeShownScale = scale;
  }

  /**
   * The tiles a free view at the current camera centre and angles and at `scale` shows (a standard view's own
   * angles give the free view it would turn into), back to front, the tile range looked in, and the faces they
   * weigh for freeFloor.
   */
  private scanFree(width: number, height: number, scale = this.cam.scale) {
    const a = this.axes;
    const halfW = width / 2 / scale, halfH = height / 2 / scale;
    const sx0 = this.cam.sx - halfW, sx1 = this.cam.sx + halfW, sy0 = this.cam.sy - halfH, sy1 = this.cam.sy + halfH;
    const yLo = this.world.minY, yHi = this.yTop;
    let wx0 = Infinity, wx1 = -Infinity, wz0 = Infinity, wz1 = -Infinity;
    for (const sx of [sx0, sx1]) for (const sy of [sy0, sy1]) for (const y of [yLo, yHi]) {
      const [x, z] = groundUnder(sx, sy, y, a);
      wx0 = Math.min(wx0, x); wx1 = Math.max(wx1, x); wz0 = Math.min(wz0, z); wz1 = Math.max(wz1, z);
    }
    // Models reach a block past their column: a tile just outside can still show at the edge.
    let tx0 = Math.floor((wx0 - 2) / TILE_BLOCKS), tx1 = Math.floor((wx1 + 2) / TILE_BLOCKS);
    let tz0 = Math.floor((wz0 - 2) / TILE_BLOCKS), tz1 = Math.floor((wz1 + 2) / TILE_BLOCKS);
    const b = this.world.bounds;
    if (b) { tx0 = Math.max(tx0, b.minTx); tx1 = Math.min(tx1, b.maxTx); tz0 = Math.max(tz0, b.minTz); tz1 = Math.min(tz1, b.maxTz); }
    const nothing = tx1 < tx0 || tz1 < tz0 || (tx1 - tx0 + 1) * (tz1 - tz0 + 1) > MAX_VISIBLE_RANGE;
    const found: { tile: Tile; depth: number }[] = [];
    const shows = (box: { sx0: number; sx1: number; sy0: number; sy1: number }) => box.sx1 >= sx0 && box.sx0 <= sx1 && box.sy1 >= sy0 && box.sy0 <= sy1;
    let faces = 0;
    if (!nothing) {
      for (let tz = tz0; tz <= tz1; tz++) for (let tx = tx0; tx <= tx1; tx++) {
        const tile = this.tiles.get(tileKey(tx, tz));
        if (!tile || tile.worldEmpty) continue;
        const box = this.worldBoxOf(tile, yLo, yHi);
        if (!shows(this.screenBox(box))) continue;
        found.push({ tile, depth: tx * (a.c + a.s) + tz * (a.c - a.s) }); // x' + z' of its corner, in tiles
        // Weighed when the box it is best known by shows: its free mesh's, else its bake meshes' heights (the
        // column down to the world's floor takes in rows past the top edge that never show), else that column
        // (a guess too many: a tall tile with its top off screen must count).
        const heights = tile.world ? null : this.bakedHeights(tile);
        if (!heights || shows(this.screenBox({ ...box, y0: heights[0], y1: heights[1] }))) faces += this.freeFaces(tile);
      }
    }
    // Back to front: a smaller x' + z' is farther from the camera (and at straight down, tiles never overlap).
    found.sort((p, q) => p.depth - q.depth);
    const range = nothing ? { tx0: 0, tx1: -1, tz0: 0, tz1: -1 } : { tx0, tx1, tz0, tz1 };
    return { tiles: found.map(entry => entry.tile), faces, range };
  }

  /** World box of what a tile can draw in a free view: its free mesh's, else its column (and a block around) up to its recorded top. */
  private worldBoxOf(tile: Tile, yLo: number, yHi: number): WorldBox {
    const box = tile.world?.box, ox = tile.tx * TILE_BLOCKS, oz = tile.tz * TILE_BLOCKS;
    if (box) return { x0: ox + box.x0, x1: ox + box.x1, y0: box.y0, y1: box.y1, z0: oz + box.z0, z1: oz + box.z1 };
    return { x0: ox - 1, x1: ox + TILE_BLOCKS + 1, y0: yLo, y1: tile.top !== null ? Math.min(yHi, tile.top + 1) : yHi, z0: oz - 1, z1: oz + TILE_BLOCKS + 1 };
  }

  /**
   * Heights the faces of a tile's bake meshes span (any quarter turn's), a block around: a free mesh's are
   * about the same. Null when none was built.
   */
  private bakedHeights(tile: Tile): [number, number] | null {
    let y0 = Infinity, y1 = -Infinity;
    for (const [rotation, b] of tile.bounds) if (!(tile.emptyRotations & (1 << rotation))) { y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1); }
    return y0 <= y1 ? [y0 - 1, y1 + 1] : null;
  }

  /** Screen box (units) of a world box in the current projection; sx and sy are linear in x, y and z. */
  private screenBox(w: WorldBox) {
    const a = this.axes;
    const span = (k: number, lo: number, hi: number): [number, number] => (k >= 0 ? [k * lo, k * hi] : [k * hi, k * lo]);
    const [ax0, ax1] = span(a.c - a.s, w.x0, w.x1), [az0, az1] = span(-a.s - a.c, w.z0, w.z1);
    const [bx0, bx1] = span(a.sp * (a.c + a.s), w.x0, w.x1), [bz0, bz1] = span(a.sp * (a.c - a.s), w.z0, w.z1), [by0, by1] = span(-a.k, w.y0, w.y1);
    return { sx0: ax0 + az0, sx1: ax1 + az1, sy0: bx0 + bz0 + by0, sy1: bx1 + bz1 + by1 };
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
  /**
   * Highest Y a tile can draw at: the world's recorded top (+1 for models reaching above their cell), else
   * its whole height. A guess here hid towers whose base was below the screen while their top was in it.
   */
  private get yTop() {
    const ceiling = this.world.minY + this.world.height;
    return this.worldTop !== null ? Math.min(ceiling, this.worldTop + 1) : ceiling;
  }
  private tileBox(tile: Tile, tx: number, tz: number, yLo: number, yHi: number) {
    const bounds = tile.bounds.get(this.rotation);
    if (!bounds) {
      // A baked image's box (snapped outwards to texels) bounds what the tile draws; not its bounds, which also carry the bake's depth range.
      const lod = tile.textures.get(textureKey(this.rotation, TILE_MIN_BAND));
      // Its free mesh's box (what any angle shows, so this one's too), as a free view lists it: a direct view
      // bakes nothing, and its column down to the world's floor would list tiles whose ground is off screen.
      if (!lod?.lod && tile.world) return this.screenBox(this.worldBoxOf(tile, yLo, yHi));
      // Not drawn yet: up to its own top where the index recorded it.
      if (!lod?.lod) return tileScreenBox(tx, tz, yLo, tile.top !== null ? Math.min(yHi, tile.top + 1) : yHi);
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
  /** Asks for the tile index blocks the view covers that are due, nearest first, at most MAX_INDEX_FETCHES at once. */
  private loadIndexes() {
    const { tx0, tx1, tz0, tz1 } = this.worldRange;
    if (tx1 < tx0 || tz1 < tz0 || this.indexLoading >= MAX_INDEX_FETCHES || this.busy) return;
    const now = performance.now(), [cx, cz] = this.centerWorld(), side = INDEX_BLOCK * TILE_BLOCKS, due: { bx: number; bz: number; d: number }[] = [];
    for (let bz = Math.floor(tz0 / INDEX_BLOCK); bz <= Math.floor(tz1 / INDEX_BLOCK); bz++) {
      for (let bx = Math.floor(tx0 / INDEX_BLOCK); bx <= Math.floor(tx1 / INDEX_BLOCK); bx++) {
        const state = this.indexBlocks.get(tileKey(bx, bz));
        if (state && (state.loading || now < state.retryAt || (state.ok && now - state.loadedAt < INDEX_REFRESH_MS))) continue;
        due.push({ bx, bz, d: Math.hypot((bx + 0.5) * side - cx, (bz + 0.5) * side - cz) });
      }
    }
    due.sort((a, b) => a.d - b.d);
    for (const { bx, bz } of due) {
      if (this.indexLoading >= MAX_INDEX_FETCHES) break;
      this.requestIndexBlock(bx, bz);
    }
  }

  /**
   * One tile index block: lists its tiles (and the packs holding them), and forgets tiles known here that
   * it no longer lists. A 404 means the world itself is gone or no longer readable: the map stops.
   */
  private requestIndexBlock(bx: number, bz: number) {
    const key = tileKey(bx, bz), previous = this.indexBlocks.get(key);
    const state: IndexState = { loading: true, loadedAt: previous?.loadedAt ?? -Infinity, ok: previous?.ok ?? false, failures: previous?.failures ?? 0, retryAt: 0, reloads: previous?.reloads ?? 0 };
    this.indexBlocks.set(key, state);
    this.indexLoading++;
    const x0 = bx * INDEX_BLOCK, z0 = bz * INDEX_BLOCK, download = this.startDownload();
    let failed: Response | null = null;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/tiles?x0=${x0}&z0=${z0}&x1=${x0 + INDEX_BLOCK - 1}&z1=${z0 + INDEX_BLOCK - 1}`, { signal: download.signal, headers: this.headers })
      .then(async response => {
        if (response.status === 404) { this.halt("이 월드를 볼 수 없습니다. 지워졌거나 볼 권한이 없어졌습니다."); return; }
        if (response.status === 429 || response.status === 503) { this.refused(response); state.retryAt = this.busyUntil; return; }
        if (!response.ok) { failed = response; throw new Error(String(response.status)); }
        const body = await response.json() as { top?: number | null; tiles: [number, number, string, number, (number | null)?][]; regions?: [number, number, string, number, number][] };
        if (this.destroyed) return;
        this.answered();
        // The world's top as the server knows it now (null: some region does not record it, the whole height counts).
        if (body.top === null) this.worldTop = null;
        else if (typeof body.top === "number" && Number.isFinite(body.top) && body.top !== this.worldTop) {
          this.worldTop = this.worldTop === null ? body.top : Math.max(this.worldTop, body.top);
          this.visibleKey = "";
        }
        for (const [rx, rz, version, tiles] of body.regions ?? []) this.listRegion(rx, rz, version, tiles);
        const listed = new Set<number>();
        for (const [tx, tz, hash, stored, top] of body.tiles) {
          this.listTile(tx, tz, hash, typeof top === "number" ? top : null, typeof stored === "number" && stored > 0 ? stored : 0);
          listed.add(tileKey(tx, tz));
        }
        // Known here but no longer listed: removed since (a build wiped, a region trimmed), so it goes.
        for (let tz = z0; tz < z0 + INDEX_BLOCK; tz++) for (let tx = x0; tx < x0 + INDEX_BLOCK; tx++) {
          const tile = this.tiles.get(tileKey(tx, tz));
          if (tile && !listed.has(tile.key)) this.forgetTile(tile);
        }
        Object.assign(state, { loadedAt: performance.now(), ok: true, failures: 0, retryAt: 0 });
        this.visibleKey = "";
      })
      .catch(() => {
        if (download.signal.aborted) return;
        state.failures++;
        state.retryAt = performance.now() + retryDelay(state.failures, failed?.headers.get("retry-after"));
        this.wakeAt(state.retryAt);
      })
      .finally(() => {
        download.done();
        state.loading = false;
        this.indexLoading--;
        this.pump(); this.requestFrame();
      });
  }

  /**
   * The index block holding world tile (tx, tz) is out of date (one of its tiles is gone): asked again
   * after about a second (the other tiles gone with it answer meanwhile). Reloads that keep coming (an
   * index listing tiles the store does not serve) back off up to 30 s instead of polling.
   */
  private reloadIndexBlock(tx: number, tz: number) {
    const state = this.indexBlocks.get(tileKey(Math.floor(tx / INDEX_BLOCK), Math.floor(tz / INDEX_BLOCK)));
    if (!state || state.loading || state.loadedAt === -Infinity) return; // asked already, or due anyway
    const now = performance.now();
    state.reloads = now - state.loadedAt < 60_000 ? state.reloads + 1 : 1;
    state.loadedAt = -Infinity;
    state.retryAt = Math.max(state.retryAt, now + retryDelay(state.reloads));
    this.wakeAt(state.retryAt);
  }

  /** True once the index block covering world tile (tx, tz) has answered (tiles outside the world never exist). */
  private indexed(tx: number, tz: number) {
    const b = this.world.bounds;
    if (b && (tx < b.minTx || tx > b.maxTx || tz < b.minTz || tz > b.maxTz)) return true;
    const state = this.indexBlocks.get(tileKey(Math.floor(tx / INDEX_BLOCK), Math.floor(tz / INDEX_BLOCK)));
    return !!state?.ok;
  }

  /** A top seen in an index answer or a tile: the view may reach further down for tall tiles. */
  private raiseTop(top: number) {
    if (this.worldTop === null || top <= this.worldTop) return;
    this.worldTop = top;
    this.visibleKey = "";
  }

  private listTile(tx: number, tz: number, hash: string, top: number | null, stored = 0) {
    const key = tileKey(tx, tz), existing = this.tiles.get(key);
    if (top !== null) this.raiseTop(top);
    if (existing?.hash === hash) {
      if (stored) existing.stored = stored;
      if (top !== null && existing.top !== top) { existing.top = top; this.visibleKey = ""; }
      return;
    }
    if (existing) { this.dropTileData(existing, true); this.invalidateUnitsFor(tx, tz); }
    this.tiles.set(key, {
      key, serial: ++this.tileSerial, tx, tz, hash, top, knownFaces: 0, bakeFaces: 0, stored, region: `${Math.floor(tx / REGION_TILES)},${Math.floor(tz / REGION_TILES)}`,
      bytes: null, encoding: "gzip", bytesSize: 0, fetching: false, meshing: false, retryAt: 0, failures: 0, decodeFailures: 0, worldFailures: 0,
      mesh: null, bounds: new Map(), emptyRotations: 0, world: null, worldEmpty: false, textures: new Map(), lastVisible: existing?.lastVisible ?? 0,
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
    if (this.free) {
      const [sx, sy] = screenOf((tile.tx + 0.5) * TILE_BLOCKS, 64, (tile.tz + 0.5) * TILE_BLOCKS, this.axes);
      return Math.hypot(sx - this.cam.sx, sy - this.cam.sy);
    }
    const [tx, tz] = this.rotatedIndex(tile), [ox, oy] = tileOrigin(tx, tz);
    return Math.hypot(ox - this.cam.sx, oy + TILE_BLOCKS / 2 - this.cam.sy);
  }

  /** Nothing to draw in this view: no face in the standard view's rotation, or none at all for a free view. */
  private isEmpty(tile: Tile) { return this.meshView ? tile.worldEmpty : (tile.emptyRotations & (1 << this.rotation)) !== 0; }
  /**
   * What the current view still needs from a tile: 2 = no usable texture (any band at level > 0),
   * 1 = only a stale one (newer neighbour rims change its tints), 0 = nothing. A free view needs the
   * tile's free-camera mesh instead, in the same terms.
   */
  private textureNeed(tile: Tile): number {
    if (this.meshView) return tile.worldEmpty ? 0 : !tile.world ? 2 : tile.world.stale ? 1 : 0;
    if (this.isEmpty(tile)) return 0;
    const baked = this.level === 0 ? tile.textures.get(textureKey(this.rotation, this.band)) : this.anyTexture(tile);
    return !baked ? 2 : baked.stale ? 1 : 0;
  }
  private needsTexture(tile: Tile) { return this.textureNeed(tile) > 0; }
  /** The tile's mesh can be baked now: the current rotation, and not stale unless there is no texture to show at all. */
  private bakeable(tile: Tile) {
    if (this.meshView) return false;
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
    if (this.destroyed || this.loading || this.halted || this.contextLost) return;
    this.cancelUnwanted();
    this.scheduleLodFetches();
    this.scheduleFetches();
    this.scheduleMeshes();
  }

  /** In the latest wanted set, not replaced by a newer hash, and still without a usable texture. */
  private isWanted(tile: Tile) {
    return tile.wantedAt >= this.frame - 1 && this.tiles.get(tile.key) === tile && this.needsTexture(tile);
  }
  /**
   * Strictly in the last frame's wanted set (every frame sets it): for cancelling downloads. isWanted's
   * one-frame grace kept a view that moved away "wanting" its old tiles, as an emptied view ticks once.
   */
  private wantedNow(tile: Tile) {
    return tile.wantedAt === this.frame && this.tiles.get(tile.key) === tile && this.needsTexture(tile);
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
    const viaLod = !this.meshView && this.lodMode !== "off" && this.tileBand === TILE_MIN_BAND ? new Set(needed.filter(t => this.lodSource(t) !== null)) : null;
    this.fetchQueue = needed.filter(t => !t.bytes || viaLod?.has(t)); this.fetchCursor = 0;
    this.meshQueue = needed.filter(t => t.bytes && !t.meshing && (imagePath || !this.bakeable(t)) && !viaLod?.has(t)); this.meshCursor = 0;
    const want = new Map<string, number>();
    for (const tile of this.fetchQueue) if (!viaLod?.has(tile)) want.set(tile.region, (want.get(tile.region) ?? 0) + 1);
    this.regionWant = want;
  }

  private scheduleFetches() {
    if (this.fetches >= MAX_FETCHES || this.busy) return;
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
    const backOff = (until: number) => { region.retryAt = until; for (const tile of members) tile.retryAt = until; this.wakeAt(until); };
    // A pack is up to a few MiB: cancelled once none of its tiles has been wanted for a while (the view moved on).
    const download = this.startDownload(() => members.some(tile => this.wantedNow(tile)));
    let failed: Response | null = null;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/region/${region.rx}/${region.rz}?v=${region.version}`, { signal: download.signal, headers: this.headers })
      .then(async response => {
        if (response.status === 409) {
          // The pack changed since the index answered: retry with the current version (a few times at most).
          const body = await response.json() as { hash?: unknown };
          this.answered();
          if (typeof body.hash === "string" && /^[0-9a-f]{32}$/.test(body.hash) && ++region.failures < 3) region.version = body.hash;
          else region.disabled = true;
          return;
        }
        if (response.status === 404 || response.status === 413) { this.answered(); region.disabled = true; return; }
        if (response.status === 429 || response.status === 503) { this.refused(response); backOff(this.busyUntil); return; }
        if (!response.ok) { failed = response; throw new Error(String(response.status)); }
        const buffer = await response.arrayBuffer();
        if (this.destroyed) return;
        this.answered();
        const pack = parsePack(buffer, region.rx, region.rz);
        this.stats.downloaded += buffer.byteLength;
        region.failures = 0;
        for (const entry of pack.tiles) {
          // The pack is the current content: an older index hash for a tile is replaced by the pack's.
          let tile = this.tiles.get(tileKey(entry.tx, entry.tz));
          if (!tile || tile.hash !== entry.hash) { this.listTile(entry.tx, entry.tz, entry.hash, entry.top, entry.length); tile = this.tiles.get(tileKey(entry.tx, entry.tz))!; }
          if (tile.bytes) continue;
          tile.bytes = buffer.slice(entry.offset, entry.offset + entry.length);
          tile.bytesSize = entry.length;
          tile.encoding = pack.encoding;
          tile.failures = 0;
          this.stats.bytes += entry.length;
          this.meshQueue.push(tile);
        }
        // Listed by an older index but no longer stored: the pack is authoritative, so the tile is gone
        // (otherwise it would keep asking for this region).
        const present = new Set(pack.tiles.map(entry => tileKey(entry.tx, entry.tz)));
        for (const tile of members) if (!present.has(tile.key) && this.tiles.get(tile.key) === tile) this.forgetTile(tile);
      })
      .catch(() => {
        if (download.signal.aborted) return; // cancelled (unwanted, halted): nothing failed
        if (++region.failures >= 3) region.disabled = true;
        else backOff(performance.now() + retryDelay(region.failures, failed?.headers.get("retry-after")));
      })
      .finally(() => {
        download.done();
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
    const download = this.startDownload();
    let failed: Response | null = null;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/${tile.tx}/${tile.tz}?v=${tile.hash}`, { signal: download.signal, headers: this.headers })
      .then(async response => {
        if (response.status === 409) {
          const body = await response.json() as { hash?: unknown };
          if (typeof body.hash !== "string" || !/^[0-9a-f]{32}$/.test(body.hash)) { failed = response; throw new Error("409"); }
          this.answered();
          if (this.tiles.get(tile.key) === tile) this.listTile(tile.tx, tile.tz, body.hash, null); // its new top is not known yet
          return;
        }
        // Gone since the index listed it (removed, or the whole world): forget it and ask its index block again.
        if (response.status === 404) {
          this.answered();
          if (this.tiles.get(tile.key) === tile) this.forgetTile(tile);
          this.reloadIndexBlock(tile.tx, tile.tz);
          return;
        }
        if (response.status === 429 || response.status === 503) { this.refused(response); tile.retryAt = this.busyUntil; return; }
        if (!response.ok) { failed = response; throw new Error(String(response.status)); }
        const bytes = await response.arrayBuffer();
        this.answered();
        this.stats.downloaded += bytes.byteLength;
        // Replaced by a newer hash meanwhile, or already filled by an overlapping region response.
        if (this.tiles.get(tile.key) !== tile || this.destroyed || tile.bytes) return;
        tile.bytes = bytes;
        tile.bytesSize = tile.bytes.byteLength;
        tile.encoding = response.headers.get("x-tile-encoding") || "identity";
        tile.failures = 0;
        this.stats.bytes += tile.bytesSize;
        this.meshQueue.push(tile);
      })
      .catch(() => {
        if (download.signal.aborted) return;
        tile.failures++;
        tile.retryAt = performance.now() + retryDelay(tile.failures, failed?.headers.get("retry-after"));
        this.wakeAt(tile.retryAt);
      })
      .finally(() => { download.done(); tile.fetching = false; this.fetches--; this.pump(); this.requestFrame(); });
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

  /** One LOD index block: due ones only (not loading, not backing off, not fresh), at most MAX_INDEX_FETCHES at once. */
  private requestLodBlock(rotation: Rotation, level: number, bx: number, bz: number) {
    const key = unitKey(rotation, level, bx, bz), previous = this.lodBlocks.get(key), now = performance.now();
    if (this.lodMode === "off" || this.busy || this.lodLoading >= MAX_INDEX_FETCHES) return;
    if (previous && (previous.loading || now < previous.retryAt || (previous.ok && now - previous.loadedAt < INDEX_REFRESH_MS))) return;
    const state: IndexState = { loading: true, loadedAt: previous?.loadedAt ?? -Infinity, ok: previous?.ok ?? false, failures: previous?.failures ?? 0, retryAt: 0, reloads: 0 };
    this.lodBlocks.set(key, state);
    this.lodLoading++;
    const x0 = bx * LOD_INDEX_BLOCK, z0 = bz * LOD_INDEX_BLOCK, x1 = x0 + LOD_INDEX_BLOCK - 1, z1 = z0 + LOD_INDEX_BLOCK - 1;
    const download = this.startDownload();
    let failed: Response | null = null;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/lod?r=${rotation}&l=${level}&x0=${x0}&z0=${z0}&x1=${x1}&z1=${z1}`, { signal: download.signal, headers: this.headers })
      .then(async response => {
        // No bake for this world (the index only answers 404 then): the client's own path from now on.
        if (response.status === 404) { this.answered(); this.disableLod(); return; }
        if (response.status === 429 || response.status === 503) { this.refused(response); state.retryAt = this.busyUntil; return; }
        if (!response.ok) { failed = response; throw new Error(String(response.status)); }
        const body = await response.json() as { registryHash: string; atlasHash: string; fresh: boolean; packs: [number, number, string, number, number][] };
        if (this.destroyed || this.lodMode === "off") return;
        this.answered();
        this.lodFailures = 0;
        this.acceptLodBlock(rotation, level, bx, bz, body);
        Object.assign(state, { loadedAt: performance.now(), ok: true, failures: 0, retryAt: 0 });
      })
      // Backs off; meanwhile tiles wait for it briefly, then take their own path (lodSource), and merged units show what they have.
      .catch(() => {
        if (download.signal.aborted) return;
        state.failures++; this.lodFailures++;
        state.retryAt = performance.now() + retryDelay(state.failures, failed?.headers.get("retry-after"));
        this.wakeAt(state.retryAt);
      })
      .finally(() => {
        download.done();
        state.loading = false;
        this.lodLoading--;
        this.visibleKey = ""; this.queueBuiltAt = -Infinity;
        this.pump(); this.requestFrame();
      });
  }

  private acceptLodBlock(rotation: Rotation, level: number, bx: number, bz: number, body: { registryHash: string; atlasHash: string; fresh: boolean; packs: [number, number, string, number, number][] }) {
    // Drawn with other block assets than ours: its images would not match what this client draws.
    if (body.registryHash !== this.lodAssets.registryHash || body.atlasHash !== this.lodAssets.atlasHash) { this.disableLod(); return; }
    const fresh = body.fresh === true;
    // From the client's own merges to the bake's: start merged units over. Never back (module comment).
    if (this.lodMode === "on" && fresh && !this.lodFresh) this.resetUnits();
    this.lodMode = "on"; this.lodFresh ||= fresh;
    const listed = new Set<number>();
    for (const [px, pz, version] of body.packs) {
      const key = unitKey(rotation, level, px, pz), existing = this.lodPacks.get(key);
      listed.add(key);
      if (existing?.version === version) { existing.complete = fresh; continue; }
      if (existing) this.forgetLodPack(existing); // a newer bake: what came from the old pack goes
      this.lodPacks.set(key, { key, rotation, level, px, pz, version, state: "listed", retryAt: 0, failures: 0, wantedAt: 0, priority: 0, held: new Map(), complete: fresh });
    }
    for (const pack of [...this.lodPacks.values()]) {
      if (pack.rotation === rotation && pack.level === level && !listed.has(pack.key) &&
        Math.floor(pack.px / LOD_INDEX_BLOCK) === bx && Math.floor(pack.pz / LOD_INDEX_BLOCK) === bz) this.forgetLodPack(pack);
    }
  }

  /**
   * The LOD pack holding unit (ux, uz) of `level` (rotated tiles at level 0): null when there is none,
   * undefined while the index block that would list it has not answered (it is asked for here if needed).
   */
  private lodPackAt(rotation: Rotation, level: number, ux: number, uz: number): LodPack | null | undefined {
    const px = Math.floor(ux / LOD_PACK_UNITS), pz = Math.floor(uz / LOD_PACK_UNITS);
    const bx = Math.floor(px / LOD_INDEX_BLOCK), bz = Math.floor(pz / LOD_INDEX_BLOCK), block = this.lodBlocks.get(unitKey(rotation, level, bx, bz));
    if (!block?.ok) { this.requestLodBlock(rotation, level, bx, bz); return undefined; }
    return this.lodPacks.get(unitKey(rotation, level, px, pz)) ?? null;
  }

  /**
   * Where the tile's image at TILE_MIN_BAND can come from a level-0 pack: the pack (to fetch or wait for),
   * null when it cannot (no bake or pack, the pack backing off, or holding another version of the tile),
   * undefined while the index block is not in yet: unasked, loading or failed at most once (worth a short
   * wait: one pack serves 64 tiles; a block failing again sends its tiles their own way meanwhile).
   */
  private lodSource(tile: Tile): LodPack | null | undefined {
    if (this.meshView || this.lodMode === "off" || this.tileBand !== TILE_MIN_BAND) return null;
    const [x, z] = this.rotatedIndex(tile);
    const pack = this.lodPackAt(this.rotation, 0, x, z);
    if (pack === undefined) {
      const block = this.lodBlocks.get(unitKey(this.rotation, 0, Math.floor(Math.floor(x / LOD_PACK_UNITS) / LOD_INDEX_BLOCK), Math.floor(Math.floor(z / LOD_PACK_UNITS) / LOD_INDEX_BLOCK)));
      return !block || block.loading || block.failures < 2 ? undefined : null;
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
    if (this.fetches >= MAX_FETCHES || !this.lodWanted.length || this.busy) return;
    const now = performance.now();
    this.lodWanted.sort((a, b) => a.priority - b.priority);
    for (const pack of this.lodWanted) {
      if (this.fetches >= MAX_FETCHES) break;
      if (pack.state === "listed" && pack.retryAt <= now && this.lodPacks.get(pack.key) === pack) this.fetchLodPack(pack);
    }
  }

  private fetchLodPack(pack: LodPack) {
    this.fetches++; pack.state = "fetching";
    const backOff = (until: number) => { pack.state = "listed"; pack.retryAt = until; this.wakeAt(until); };
    // Given up (tiles take their own path; merged units show what they have) until a new version is listed.
    const giveUp = () => { pack.state = "listed"; pack.retryAt = Infinity; };
    // A merged view's pack is cancelled once the view moved on; level-0 packs serve tiles, which decide themselves.
    const download = this.startDownload(pack.level > 0 ? () => pack.wantedAt === this.frame && this.lodPacks.get(pack.key) === pack : undefined);
    let failed: Response | null = null;
    void fetch(`${this.api}/${encodeURIComponent(this.world.name)}/lod/${pack.rotation}/${pack.level}/${pack.px}/${pack.pz}?v=${pack.version}`, { signal: download.signal, headers: this.headers })
      .then(async response => {
        if (response.status === 409) {
          // Baked again since the index answered: take the current version (its index entry follows on the next refresh).
          const body = await response.json() as { hash?: unknown };
          this.answered();
          if (typeof body.hash === "string" && /^[0-9a-f]{32}$/.test(body.hash) && ++pack.failures < MAX_LOD_FAILURES) { pack.version = body.hash; pack.state = "listed"; }
          else giveUp();
          return;
        }
        if (response.status === 404) {
          // Gone since the index listed it: its index block is asked again (a newer listing replaces the pack).
          this.answered(); giveUp();
          const block = this.lodBlocks.get(unitKey(pack.rotation, pack.level, Math.floor(pack.px / LOD_INDEX_BLOCK), Math.floor(pack.pz / LOD_INDEX_BLOCK)));
          if (block && !block.loading) { block.loadedAt = -Infinity; this.wakeAt(performance.now() + 1000); }
          return;
        }
        if (response.status === 429 || response.status === 503) { this.refused(response); backOff(this.busyUntil); return; }
        if (!response.ok) { failed = response; throw new Error(String(response.status)); }
        const buffer = await response.arrayBuffer();
        this.answered();
        this.stats.downloaded += buffer.byteLength; this.stats.lodDownloaded += buffer.byteLength;
        if (this.destroyed || this.lodPacks.get(pack.key) !== pack) return;
        pack.state = "decoding";
        this.lodQueue.push({ pack, buffer });
      })
      .catch(() => {
        if (download.signal.aborted) { if (pack.state === "fetching") pack.state = "listed"; return; }
        if (++pack.failures >= MAX_LOD_FAILURES) giveUp();
        else backOff(performance.now() + retryDelay(pack.failures, failed?.headers.get("retry-after")));
      })
      .finally(() => {
        download.done();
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
    // Not so for a pack a lagging answer listed: tiles added since its bake are simply not in it yet.
    if (pack.level === 0 && pack.complete) {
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
      this.lodRequests.set(id, { pack, slot });
      slot.worker.postMessage({ type: "lod", id, bytes: buffer, rotation: pack.rotation, level: pack.level, px: pack.px, pz: pack.pz } satisfies TileWorkerRequest, [buffer]);
    }
    const idle = this.workers.filter(w => w.ready && !w.busy);
    if (!idle.length) return;
    this.refreshQueues();
    if (this.meshView) { this.scheduleWorldMeshes(idle); return; }
    const rot = this.rotation, queue = this.meshQueue, image = this.imagePath;
    // Trimmed here, not only after frames: a frame that found the budget full would otherwise stop the queue for good.
    this.trimMeshes();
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
      this.meshRequests.set(id, { tile, rotation: rot, image, world: false, rims: ids, slot });
      const common = { id, bytes: tile.bytes!, encoding: tile.encoding, rotation: rot, rims, rim: !tile.rim };
      slot.worker.postMessage((image ? { type: "image", ...common, band: TILE_MIN_BAND } : { type: "mesh", ...common }) satisfies TileWorkerRequest);
    }
  }

  /**
   * Free view: hands wanted tiles with bytes to idle workers for their free-camera meshes, nearest first.
   * Building one takes milliseconds and nothing waits on a bake, so only the memory budget holds them back:
   * past it (after dropping meshes off screen) the view keeps what it has.
   */
  private scheduleWorldMeshes(idle: WorkerSlot[]) {
    this.trimWorlds();
    if (this.stats.worldBytes > WORLD_BUDGET) return;
    const queue = this.meshQueue;
    for (const slot of idle) {
      let tile: Tile | null = null;
      while (!tile && this.meshCursor < queue.length) {
        const candidate = queue[this.meshCursor++];
        if (candidate.bytes && !candidate.meshing && this.isWanted(candidate)) tile = candidate;
      }
      if (!tile) break;
      const id = this.nextMeshId++;
      tile.meshing = true; slot.busy = true;
      const { rims, ids } = this.neighbourhood(tile);
      rims[CENTRE_SLOT] = null; ids[CENTRE_SLOT] = 0;
      this.meshRequests.set(id, { tile, rotation: this.rotation, image: false, world: true, rims: ids, slot });
      slot.worker.postMessage({ type: "world", id, bytes: tile.bytes!, encoding: tile.encoding, rims, rim: !tile.rim } satisfies TileWorkerRequest);
    }
  }

  private onWorker(slot: WorkerSlot, message: TileWorkerResponse) {
    if (this.destroyed) return;
    if (message.type === "ready") {
      slot.ready = true; slot.images = message.images;
      if (!this.cellMeans && message.means) { this.cellMeans = message.means; this.uploadMeans(); }
      if (!this.cellGrid) { this.cellGrid = message.cells; this.uploadCellGrid(); }
      this.pump(); this.requestFrame(); return;
    }
    if (message.type === "init-error") { this.halt(`블록 정보를 불러오지 못했습니다: ${message.message}`); return; }
    slot.busy = false;
    const lodRequest = this.lodRequests.get(message.id);
    if (lodRequest) {
      this.lodRequests.delete(message.id);
      const lodPack = lodRequest.pack;
      // Without a context its images cannot become textures: fetched again (an HTTP cache hit) once it is back.
      if (this.contextLost) { if (lodPack.state === "decoding") lodPack.state = "listed"; }
      else if (message.type === "lod") this.applyLodPack(lodPack, message.images);
      else if (this.lodPacks.get(lodPack.key) === lodPack) {
        // Unreadable: the client's own path meanwhile, and given up after MAX_LOD_FAILURES.
        lodPack.state = "listed";
        if (++lodPack.failures >= MAX_LOD_FAILURES) lodPack.retryAt = Infinity;
        else { lodPack.retryAt = performance.now() + 30_000; this.wakeAt(lodPack.retryAt); }
      }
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
      // Unreadable bytes (a damaged transfer, an unknown format): downloaded again a few times, then drawn as nothing.
      // A free-camera mesh given up leaves the free and direct views only (`worldEmpty`, which also stops them
      // wanting it again: they would fetch and fail it forever); bakes of the same bytes may still succeed.
      if (tile.bytes) { this.stats.bytes -= tile.bytesSize; tile.bytes = null; }
      const failures = request.world ? ++tile.worldFailures : ++tile.decodeFailures;
      if (failures < MAX_DECODE_FAILURES) { tile.retryAt = performance.now() + 5000; this.wakeAt(tile.retryAt); }
      else if (request.world) { tile.worldEmpty = true; this.visibleKey = ""; this.queueBuiltAt = -Infinity; }
      else { tile.emptyRotations = 15; this.invalidateUnitsFor(tile.tx, tile.tz, true); this.visibleKey = ""; }
      this.requestFrame(); return;
    }
    // GPU objects cannot be made without a context: the tile is meshed again once it is restored (the bytes stay).
    if (this.contextLost) return;
    if (message.type === "world") this.acceptWorld(tile, rims, message);
    else this.acceptResult(tile, rotation, rims, message);
    // The view may have changed band or rotation while this ran, and the queues skipped the tile then
    // (it was busy): queue it again if it still lacks a usable texture, so it cannot wait for input.
    if (tile.bytes && this.isWanted(tile)) { this.meshQueue.push(tile); this.pump(); }
  }

  /** A worker result's timing, and the tile's own rim if this is the first to bring it. */
  private noteResult(tile: Tile, message: { rim: TileRim | null; decodeMs: number; meshMs: number }) {
    const done = this.stats.meshes + this.stats.images + this.stats.worlds;
    this.stats.meshMs = (this.stats.meshMs * done + message.decodeMs + message.meshMs) / (done + 1);
    if (message.rim && !tile.rim) { tile.rim = message.rim; tile.rimId = ++this.rimSerial; this.rimChanged(tile.tx, tile.tz); }
  }

  /**
   * Uploads a free-camera mesh. Kept whatever the view is now: a free view draws it, and a standard view
   * shows it where the tile's texture for that angle is not baked yet (draw).
   */
  private acceptWorld(tile: Tile, rims: Int32Array, message: Extract<TileWorkerResponse, { type: "world" }>) {
    this.noteResult(tile, message);
    this.stats.worlds++;
    const mesh = message.mesh, faces = mesh.opaqueFaces + mesh.blendFaces;
    this.deleteWorld(tile);
    tile.worldEmpty = faces === 0;
    tile.knownFaces = faces;
    this.visibleKey = ""; // its real box may change visibility
    this.requestFrame();
    if (!faces) return;
    const gl = this.gl;
    gl.bindVertexArray(null); // the shared index buffer may be bound (and grown) only outside every mesh's VAO
    this.reserveQuadIndices(faces);
    const vao = gl.createVertexArray()!, vbo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, WORLD_VERTEX_BYTES, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.UNSIGNED_SHORT, false, WORLD_VERTEX_BYTES, 12);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, false, WORLD_VERTEX_BYTES, 16);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, WORLD_VERTEX_BYTES, 20);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIbo);
    gl.bindVertexArray(null);
    const bytes = mesh.vertices.byteLength;
    tile.world = { vao, vbo, opaqueFaces: mesh.opaqueFaces, blendFaces: mesh.blendFaces, bytes, box: mesh.box, rims, stale: this.isStale(rims, this.neighbourhood(tile)) };
    this.stats.worldBytes += bytes;
  }

  /**
   * Grows the shared quad index buffer to at least `faces` quads. The same buffer object keeps its place in
   * every mesh's VAO; its contents only grow, so draws of smaller meshes read the same indices as before.
   */
  private reserveQuadIndices(faces: number) {
    if (faces <= this.quadFaces) return;
    const gl = this.gl, capacity = Math.max(faces, this.quadFaces * 2, 65_536);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quadIndices(capacity), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    this.quadFaces = capacity;
  }

  private acceptResult(tile: Tile, rotation: Rotation, rims: Int32Array, message: Extract<TileWorkerResponse, { type: "mesh" | "image" }>) {
    this.noteResult(tile, message);
    // Stale on arrival when a neighbour's rim came in while the worker ran.
    const stamp: RimStamp = { rims, stale: this.isStale(rims, this.neighbourhood(tile)) };
    if (message.type === "image") { this.stats.images++; this.storeImage(tile, rotation, message.image, stamp); return; }
    this.stats.meshes++;
    const mesh = message.mesh;
    tile.bounds.set(rotation, mesh.bounds);
    tile.bakeFaces = Math.max(tile.bakeFaces, mesh.faces);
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
    if (tile.world && !tile.world.stale && this.isStale(tile.world.rims, around, memo)) { tile.world.stale = true; changed = true; }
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
    // Order-independent, so a re-sorted but equal set keeps its queues.
    let sum = 0, mix = 0;
    for (const tile of tiles) {
      tile.wantedAt = this.frame;
      const h = Math.imul(tile.serial, 0x9e3779b1);
      sum = (sum + h) | 0; mix ^= h;
    }
    this.wantedKey = `${tiles.length},${sum},${mix}`;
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
    // Children of a visible unit count as seen: eviction must not take them while their parent waits to merge.
    unit.lastVisible = this.frame;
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
    this.bindAtlas();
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
    gl.clearColor(0.078, 0.09, 0.11, 1); gl.clearDepth(1);
    // Tiles of this angle not baked at this band yet that kept a free-camera mesh (back from a free or direct
    // view) show it meanwhile, rather than an older bake magnified (a far view's, say); a direct view still
    // waiting for some meshes (drawDirect) shows every one it has.
    const standIns = this.level === 0 && this.stats.worldBytes > 0 && this.programsLinked && this.atlas
      ? this.visibleTiles.filter(t => t.world && !this.isEmpty(t) && (this.direct || (this.bestTexture(t)?.band ?? 0) < this.tileBand)) : [];
    gl.clear(gl.COLOR_BUFFER_BIT | (standIns.length ? gl.DEPTH_BUFFER_BIT : 0));
    if (!this.programsLinked) return; // using a program before its link finished would block on it
    const scale = this.cam.scale;
    // One affine map for every quad, without per-quad rounding: baked texel grids coincide in screen
    // units, so with nearest sampling adjacent tiles meet exactly (per-tile rounding left dotted seams).
    // Its centre is on a whole device pixel (drawnCamera); overlays get the same map through onView.
    const { sx: camX, sy: camY } = this.drawnCamera();
    const halfW = Math.floor(width / 2), halfH = Math.floor(height / 2);
    const standIn = new Set(standIns);
    // Stand-ins fade their textures as the bake they stand in for will (baked at tileBand, drawn at scale); a
    // direct view's are what it draws, as sharp as the screen.
    if (standIns.length) this.setWorldUniforms(width, height, standIns, this.cam.sx - camX, this.cam.sy - camY, this.direct ? 0 : Math.log2(scale / this.tileBand));
    gl.useProgram(this.quadProgram);
    gl.bindVertexArray(this.quadVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const quad = (originX: number, originY: number, baked: Baked) => {
      const px = (originX + baked.ox - camX) * scale + halfW, py = (originY + baked.oy - camY) * scale + halfH;
      const pw = baked.w / baked.band * scale, ph = baked.h / baked.band * scale;
      gl.bindTexture(gl.TEXTURE_2D, baked.tex);
      gl.uniform4f(this.quadRect, px / width * 2 - 1, 1 - py / height * 2, pw / width * 2, ph / height * 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const drawTile = (tile: Tile) => {
      if (standIn.has(tile)) {
        // In painter's order like the quads; the depth buffer only orders stand-ins among themselves.
        this.drawWorlds([tile]);
        gl.useProgram(this.quadProgram); gl.bindVertexArray(this.quadVao); gl.activeTexture(gl.TEXTURE0);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        return;
      }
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

  /**
   * Free view: every visible tile's free-camera mesh, opaque faces front to back, then blended ones back to
   * front; at 1/`downscale` of the resolution on each side (freeDownscale), drawn into lowRes and scaled up.
   * `panX`/`panY` (screen units) move the picture as stand-ins are moved: onto the camera as drawn (drawDirect).
   */
  private drawFree(width: number, height: number, downscale = 1, panX = 0, panY = 0) {
    const gl = this.gl;
    const tiles = this.programsLinked && this.atlas ? this.visibleTiles.filter(t => t.world) : [];
    const w = Math.ceil(width / downscale), h = Math.ceil(height / downscale);
    const low = downscale > 1 && tiles.length ? this.lowResTarget(w, h) : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, low);
    gl.viewport(0, 0, low ? w : width, low ? h : height);
    gl.clearColor(0.078, 0.09, 0.11, 1); gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!tiles.length) return;
    // The canvas's clip space either way (the lower resolution only samples it more coarsely); the fade as
    // at full resolution, where a pixel spans `downscale` times fewer texels.
    this.setWorldUniforms(width, height, tiles, panX, panY, low ? -Math.log2(downscale) : 0);
    this.drawWorlds(tiles);
    if (!low) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, low); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Direct standard view (see `direct`): the visible tiles' free-camera meshes, on the camera as a standard
   * frame draws it (drawnCamera: on whole device pixels, which overlays and the baked frames before and after
   * share), at 1/`downscale` of the resolution while it moves on a slow GPU (freeDownscale). Until every
   * visible tile's mesh is in, draw() shows those built and the best texture of the others meanwhile.
   */
  private drawDirect(width: number, height: number, downscale: number) {
    if (this.visibleTiles.some(t => this.awaitsWorld(t))) { this.draw(width, height); return; }
    const { sx, sy } = this.drawnCamera();
    this.drawFree(width, height, downscale, this.cam.sx - sx, this.cam.sy - sy);
  }

  /**
   * The resolution divisor of this free frame (FREE_MOVING_MS): FREE_MOVING_DOWNSCALE while the view moves
   * on a GPU found too slow for this canvas size, else 1. The loop keeps ticking while the view moves (tick),
   * so moving frames follow one another as fast as the GPU and the display allow, whatever the input's pace:
   * the time between them at full resolution measures the GPU; the first frame after the view stopped is
   * sharp again.
   */
  private freeDownscale(width: number, height: number, now: number) {
    const pose = this.drawnPose, { sx, sy, scale } = this.cam;
    if (pose[0] !== sx || pose[1] !== sy || pose[2] !== scale || pose[3] !== this.yaw || pose[4] !== this.pitch) {
      pose[0] = sx; pose[1] = sy; pose[2] = scale; pose[3] = this.yaw; pose[4] = this.pitch;
      this.movedAt = now;
    }
    const pixels = width * height, gaps = this.movingGaps;
    if (this.slowPixels && Math.abs(pixels - this.slowPixels) > this.slowPixels * 0.3) { this.slowPixels = 0; gaps.length = 0; } // resized: measure again
    this.moving = now - this.movedAt < FREE_MOVING_MS;
    if (!this.moving) { this.lastMovingFrame = -Infinity; return 1; }
    if (!this.slowPixels) {
      const gap = now - this.lastMovingFrame;
      this.lastMovingFrame = now;
      if (gap <= FREE_PAUSE_MS) gaps.push(gap);
      if (gaps.length >= FREE_SLOW_FRAMES) {
        gaps.sort((a, b) => a - b);
        const middle = gaps.length >> 1;
        if ((gaps[middle - 1] + gaps[middle]) / 2 >= FREE_SLOW_MS) this.slowPixels = pixels;
        gaps.length = 0;
      }
    }
    return this.slowPixels ? FREE_MOVING_DOWNSCALE : 1;
  }

  /** The framebuffer (colour and depth, `w` x `h`) a moving free view draws into at the lower resolution; null if it cannot be made. */
  private lowResTarget(w: number, h: number): WebGLFramebuffer | null {
    const gl = this.gl;
    if (this.lowResFailed) return null;
    if (this.lowRes && (this.lowRes.w !== w || this.lowRes.h !== h)) this.deleteLowRes();
    if (this.lowRes) return this.lowRes.fb;
    const fb = gl.createFramebuffer()!, color = gl.createRenderbuffer()!, depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, color); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    this.lowRes = { fb, color, depth, w, h };
    // A synchronous round trip, once per size.
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (complete) return fb;
    this.deleteLowRes(); this.lowResFailed = true; // full resolution from now on
    return null;
  }

  private deleteLowRes() {
    const gl = this.gl, target = this.lowRes;
    if (!target) return;
    gl.deleteFramebuffer(target.fb); gl.deleteRenderbuffer(target.color); gl.deleteRenderbuffer(target.depth);
    this.lowRes = null;
  }

  /**
   * Sets the free program's view uniforms for this frame: the projection, the centre, `pan` screen units
   * (a standard view's whole-pixel camera), a depth range covering `tiles`' boxes and the texture fade's
   * `lodBias` (log2 of screen pixels per texel of the bake a stand-in replaces; 0 in a free view).
   */
  private setWorldUniforms(width: number, height: number, tiles: Tile[], panX: number, panY: number, lodBias = 0) {
    const gl = this.gl, a = this.axes, scale = this.cam.scale, [cx, cz] = this.centerWorld();
    const ix = Math.floor(cx), iz = Math.floor(cz);
    this.worldOrigin = [ix, iz];
    gl.useProgram(this.freeProgram);
    gl.uniform1f(this.freeLodBias, lodBias);
    gl.uniform2f(this.freeFrac, cx - ix, cz - iz);
    gl.uniform4f(this.freeAxes, a.c, a.s, a.sp, a.k);
    gl.uniform4f(this.freeScreen, 2 * scale / width, 2 * scale / height, 2 * Math.floor(width / 2) / width - 1, 1 - 2 * Math.floor(height / 2) / height);
    gl.uniform2f(this.freePan, panX, panY);
    // depth = (k / 2)(x' + z') + sin(pitch) y, relative to the centre (cx, 64, cz): linear, so a box's range is per axis.
    const dx = (a.k / 2) * (a.c + a.s), dz = (a.k / 2) * (a.c - a.s), dy = a.sp;
    const lo = (k: number, p: number, q: number) => Math.min(k * p, k * q), hi = (k: number, p: number, q: number) => Math.max(k * p, k * q);
    let d0 = Infinity, d1 = -Infinity;
    for (const tile of tiles) {
      const box = tile.world!.box, ox = tile.tx * TILE_BLOCKS - cx, oz = tile.tz * TILE_BLOCKS - cz;
      d0 = Math.min(d0, lo(dx, ox + box.x0, ox + box.x1) + lo(dz, oz + box.z0, oz + box.z1) + lo(dy, box.y0 - 64, box.y1 - 64));
      d1 = Math.max(d1, hi(dx, ox + box.x0, ox + box.x1) + hi(dz, oz + box.z0, oz + box.z1) + hi(dy, box.y0 - 64, box.y1 - 64));
    }
    gl.uniform2f(this.freeDepth, d0 - 1, d1 + 1);
  }

  /**
   * Draws tiles' free-camera meshes with the uniforms setWorldUniforms set: opaque and cut-out faces front
   * to back (hidden ones fail the depth test early), then blended faces back to front without writing
   * depth. Back faces are culled (world-mesh.ts keeps the winding). Leaves the GL state as it found it.
   */
  private drawWorlds(tiles: Tile[]) {
    const gl = this.gl, [ix, iz] = this.worldOrigin;
    gl.useProgram(this.freeProgram);
    this.bindAtlas();
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.disable(gl.BLEND);
    const draw = (tile: Tile, blended: boolean) => {
      const world = tile.world!, faces = blended ? world.blendFaces : world.opaqueFaces;
      if (!faces) return;
      gl.uniform3f(this.freeOffset, tile.tx * TILE_BLOCKS - ix, -64, tile.tz * TILE_BLOCKS - iz);
      gl.bindVertexArray(world.vao);
      gl.drawElements(gl.TRIANGLES, faces * 6, gl.UNSIGNED_INT, blended ? world.opaqueFaces * 24 : 0);
    };
    gl.uniform1i(this.freePass, 0);
    for (let i = tiles.length - 1; i >= 0; i--) draw(tiles[i], false);
    if (tiles.some(tile => tile.world!.blendFaces)) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      gl.uniform1i(this.freePass, 1);
      for (const tile of tiles) draw(tile, true);
      gl.depthMask(true);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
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
  private deleteWorld(tile: Tile) {
    if (!tile.world) return;
    const gl = this.gl;
    gl.deleteVertexArray(tile.world.vao); gl.deleteBuffer(tile.world.vbo);
    this.stats.worldBytes -= tile.world.bytes; tile.world = null;
  }
  private dropTileData(tile: Tile, all: boolean) {
    for (const baked of tile.textures.values()) this.deleteTexture(baked);
    tile.textures.clear();
    this.deleteMesh(tile);
    this.deleteWorld(tile);
    if (all && tile.bytes) { this.stats.bytes -= tile.bytesSize; tile.bytes = null; }
  }

  /**
   * Meshes only (re)bake: over budget, drops every mesh but those about to bake (wanted, current rotation,
   * still without a texture), least recently visible first. Tiles meshed while their bounds were guessed
   * often turn out off screen: their meshes (up to ~12 MiB for a dense tile) must not pin the budget.
   */
  private trimMeshes() {
    if (this.stats.meshBytes <= MESH_BUDGET) return;
    const candidates = [...this.tiles.values()].filter(t => t.mesh && !(this.isWanted(t) && this.bakeable(t))).sort((a, b) => Math.max(a.lastVisible, a.wantedAt) - Math.max(b.lastVisible, b.wantedAt));
    for (const tile of candidates) { if (this.stats.meshBytes <= MESH_BUDGET * 0.8) break; this.deleteMesh(tile); }
  }

  /** Over WORLD_BUDGET, drops free-camera meshes least recently visible first, never one a free view shows now. */
  private trimWorlds() {
    if (this.stats.worldBytes <= WORLD_BUDGET) return;
    const current = this.frame;
    const candidates = [...this.tiles.values()].filter(t => t.world && !(this.meshView && t.lastVisible === current)).sort((a, b) => a.lastVisible - b.lastVisible);
    for (const tile of candidates) { if (this.stats.worldBytes <= WORLD_BUDGET * 0.8) break; this.deleteWorld(tile); }
  }

  private evict() {
    const current = this.frame;
    // Merged views only want their leaf tiles (never "visible"): wanted counts as seen.
    const seen = (tile: Tile) => Math.max(tile.lastVisible, tile.wantedAt);
    this.trimMeshes();
    this.trimWorlds();
    if (this.stats.textureBytes > TEXTURE_BUDGET) {
      // Seen this frame last, then largest age x size first (memory.ts): small far-view textures outlast close-up ones megabytes each.
      const candidates: (EvictionCandidate & { drop: () => void })[] = [];
      const currentKey = textureKey(this.rotation, this.band);
      for (const tile of this.tiles.values()) for (const [key, baked] of tile.textures) {
        if (tile.lastVisible === current && key === currentKey) continue;
        candidates.push({ age: current - seen(tile), bytes: baked.bytes, drop: () => { this.deleteTexture(baked); tile.textures.delete(key); } });
      }
      for (const unit of this.units.values()) {
        if (!unit.tex || unit.lastVisible === current) continue;
        candidates.push({ age: current - unit.lastVisible, bytes: unit.tex.bytes, drop: () => { this.deleteTexture(unit.tex!); unit.tex = null; } });
      }
      candidates.sort(evictionOrder);
      for (const candidate of candidates) { if (this.stats.textureBytes <= TEXTURE_BUDGET * 0.8) break; candidate.drop(); }
    }
    if (this.stats.bytes > BYTES_BUDGET) {
      const candidates = [...this.tiles.values()].filter(t => t.bytes && seen(t) !== current).sort((a, b) => seen(a) - seen(b));
      for (const tile of candidates) { if (this.stats.bytes <= BYTES_BUDGET * 0.8) break; this.stats.bytes -= tile.bytesSize; tile.bytes = null; }
    }
    // Forget unit records that are neither visible nor holding a texture (keeps the map bounded).
    if (this.units.size > 20_000) for (const [key, unit] of this.units) if (!unit.tex && unit.lastVisible < current - 600) this.units.delete(key);
  }

  // ------------------------------------------------------------------ status + diagnostics
  private emitStatus(force = false) {
    if (!this.onStatus || this.destroyed) return;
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
    const free = this.free, meshes = this.meshView;
    const visible = meshes || level === 0 ? this.visibleTiles.filter(t => !this.isEmpty(t)).length : this.visibleUnits.length;
    const baked = meshes ? this.visibleTiles.filter(t => t.world).length
      : level === 0 ? this.visibleTiles.filter(t => !this.isEmpty(t) && t.textures.has(textureKey(this.rotation, this.band))).length : this.visibleUnits.filter(u => u.tex).length;
    this.onStatus({
      phase: this.error ? "error" : this.loading ? "loading" : "ready", message: this.error ?? undefined,
      notice: this.contextLost ? "그래픽 장치를 다시 준비하는 중…" : this.busy ? "요청이 많아 잠시 기다리는 중…" : undefined,
      visible, baked,
      pendingFetch: leaves.filter(t => !t.bytes).length + this.lodWanted.filter(p => p.state !== "done").length,
      pendingMesh: leaves.filter(t => t.bytes && !this.bakeable(t)).length,
      pendingBake: leaves.filter(t => this.bakeable(t)).length,
      band: this.band, level, rotation: this.nearRotation, scale: +this.cam.scale.toFixed(3), downloadedKiB: Math.round(this.stats.downloaded / 1024),
      yaw: +this.yaw.toFixed(1), pitch: +this.pitch.toFixed(1), free, direct: !free && this.direct,
      textureMiB: +(this.stats.textureBytes / 1048576).toFixed(1), meshMiB: +((this.stats.meshBytes + this.stats.worldBytes) / 1048576).toFixed(1),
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
    if (this.free) this.drawFree(width, height); else if (this.direct) this.drawDirect(width, height, 1); else this.draw(width, height);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { w: width, h: height, pixels };
  }

  destroy() {
    this.destroyed = true;
    this.stopWork();
    if (this.statusTimer) clearTimeout(this.statusTimer);
    for (const fn of this.cleanup) fn();
    for (const slot of this.workers) slot.worker.terminate();
    for (const tile of this.tiles.values()) this.dropTileData(tile, true);
    for (const unit of this.units.values()) if (unit.tex) this.deleteTexture(unit.tex);
    const gl = this.gl;
    if (this.atlas) gl.deleteTexture(this.atlas);
    if (this.means) gl.deleteTexture(this.means);
    gl.deleteFramebuffer(this.fbo); gl.deleteRenderbuffer(this.depth); this.deleteLowRes();
    gl.deleteVertexArray(this.quadVao); gl.deleteBuffer(this.quadBuffer); gl.deleteBuffer(this.quadIbo);
    gl.deleteProgram(this.bakeProgram); gl.deleteProgram(this.quadProgram); gl.deleteProgram(this.freeProgram);
  }
}
