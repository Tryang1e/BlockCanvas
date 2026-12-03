import { cameraBasis, cameraMatrix, pixelsPerBlock, MESH_CACHE_BYTES, type Vec3, type View3D } from "./client-3d";
import { bindQuadInstanceAttributes, supportsQuadInstances, type QuadGPUInstances } from "./quad-instances";
import { cachedViewKey, planViewTiles, transformedViewTile, viewTileTransform, viewTileUnionCoverage, type CachedViewFrame, type ViewTileRect } from "./view-tile-cache";
import { clientMapRequests, type MapRequestKind } from "./client-request-queue";
export type MapCachedView = CachedViewFrame;

const vertexSource = (instanced: boolean) => `#version 300 es
precision highp float;
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in vec2 aUV;
layout(location=4) in vec4 aAtlas;
layout(location=5) in float aEmission;
layout(location=6) in uint aChunkSlot;
${instanced ? `layout(location=7) in vec3 aPosition1;
layout(location=8) in vec3 aPosition2;
layout(location=9) in vec3 aPosition3;
layout(location=10) in vec2 aUV1;
layout(location=11) in vec2 aUV2;
layout(location=12) in vec2 aUV3;
layout(location=13) in uint aCorner;
uniform bool uInstanced;` : ""}
uniform mat4 uMatrix;
uniform mat4 uShadowMatrix;
uniform vec3 uOffset;
uniform vec3 uChunkOffsets[4];
uniform bool uPacked;
out vec3 vNormal;
out vec3 vColor;
out vec2 vUV;
flat out vec4 vAtlas;
out float vEmission;
out vec4 vShadow;
void main(){
  vec3 offset=uPacked?uChunkOffsets[int(aChunkSlot)]:uOffset;
  vec3 localPosition=aPosition;
  vec2 uv=aUV;
  ${instanced ? `if(uInstanced){
    localPosition=aCorner==0u?aPosition:aCorner==1u?aPosition1:aCorner==2u?aPosition2:aPosition3;
    uv=aCorner==0u?aUV:aCorner==1u?aUV1:aCorner==2u?aUV2:aUV3;
  }` : ""}
  vec4 position=vec4(localPosition+offset,1.0);
  gl_Position=uMatrix*position;
  vShadow=uShadowMatrix*position;
  vNormal=aNormal; vColor=aColor; vUV=uv; vAtlas=aAtlas; vEmission=aEmission;
}`;

const textureSource = `
in vec2 vUV;
flat in vec4 vAtlas;
uniform sampler2D uAtlas;
vec4 blockTexture(){
  // Derivatives must be taken before fract(), keeping repeated block faces sharp without seam spikes.
  vec2 uv=vAtlas.xy+fract(vUV)*vAtlas.zw;
  return textureGrad(uAtlas,uv,dFdx(vUV)*vAtlas.zw*.8,dFdy(vUV)*vAtlas.zw*.8);
}`;

const fragmentSource = `#version 300 es
precision highp float;
${textureSource}
in vec3 vNormal;
in vec3 vColor;
in float vEmission;
in vec4 vShadow;
uniform sampler2D uShadow;
uniform vec3 uLight;
uniform float uDaylight;
uniform float uShadowReady;
uniform float uShadowTexel;
uniform float uPass;
out vec4 outColor;
float visibility(vec3 normal){
  vec3 p=vShadow.xyz/vShadow.w*.5+.5;
  if(uShadowReady<.5||any(lessThan(p,vec3(0.0)))||any(greaterThan(p,vec3(1.0)))) return 1.0;
  float bias=max(.00012,.0006*(1.0-max(dot(normal,uLight),0.0)));
  float visible=0.0;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
    float depth=texture(uShadow,p.xy+vec2(float(x),float(y))*uShadowTexel).r;
    visible+=p.z-bias<=depth?1.0:0.0;
  }
  return visible/9.0;
}
void main(){
  vec4 texel=blockTexture();
  if(texel.a<.05||(uPass<.5&&texel.a<.98)||(uPass>.5&&texel.a>=.98)) discard;
  vec3 normal=normalize(vNormal)*(gl_FrontFacing?1.0:-1.0);
  float directional=max(dot(normal,uLight),0.0);
  float sky=max(normal.y,0.0);
  vec3 ambient=mix(vec3(.13,.18,.28),vec3(.50,.55,.61),uDaylight);
  vec3 sun=mix(vec3(.16,.21,.32),vec3(.92,.83,.66),uDaylight);
  vec3 albedo=pow(max(texel.rgb*vColor,vec3(0.0)),vec3(2.2));
  vec3 light=ambient+sun*directional*visibility(normal)+sky*.10;
  light=mix(light,vec3(1.35),clamp(vEmission,0.0,1.0));
  vec3 color=albedo*light;
  // A gentle shoulder keeps white blocks and bright emissive textures from clipping.
  color=color/(vec3(1.0)+color)*1.4;
  outColor=vec4(pow(clamp(color,0.0,1.0),vec3(1.0/2.2)),uPass>.5?texel.a:1.0);
}`;

const shadowFragment = `#version 300 es
precision highp float;
${textureSource}
void main(){ if(blockTexture().a<.98) discard; }`;

const materialFragment = `#version 300 es
precision highp float;
${textureSource}
in vec3 vNormal;
in vec3 vColor;
in float vEmission;
layout(location=0) out vec4 materialColor;
layout(location=1) out vec4 materialNormal;
void main(){
  vec4 texel=blockTexture();
  if(texel.a<.98) discard;
  materialColor=vec4(pow(max(texel.rgb*vColor,vec3(0.0)),vec3(2.2)),1.0);
  materialNormal=vec4(normalize(vNormal)*(gl_FrontFacing?1.0:-1.0),clamp(vEmission,0.0,1.0));
}`;

const screenVertex = `#version 300 es
precision highp float;
void main(){
  vec2 point=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  gl_Position=vec4(point*2.0-1.0,0.0,1.0);
}`;

const presentFragment = `#version 300 es
precision highp float;
uniform sampler2D uResult;
out vec4 outColor;
void main(){ outColor=texelFetch(uResult,ivec2(gl_FragCoord.xy),0); }`;

const cachedTileVertex = `#version 300 es
uniform vec4 uRect;
uniform vec2 uScreen;
out vec2 vTileUV;
void main(){
  vec2 corner=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  vTileUV=corner;
  vec2 pixel=uRect.xy+corner*uRect.zw;
  gl_Position=vec4(pixel/uScreen*2.0-1.0,0.0,1.0);
}`;
const cachedTileFragment = `#version 300 es
precision highp float;
uniform sampler2D uTile;
uniform float uOpacity;
in vec2 vTileUV;
out vec4 outColor;
void main(){
  if(any(lessThan(vTileUV,vec2(0.0)))||any(greaterThan(vTileUV,vec2(1.0)))) discard;
  outColor=vec4(texture(uTile,vTileUV).rgb,uOpacity);
}`;

type CachedGraphicsTile = ViewTileRect & { texture: WebGLTexture };
type CachedGraphicsView = { key: string; frame: CachedViewFrame; tiles: CachedGraphicsTile[]; plan: ViewTileRect[]; bytes: number; used: number };
const VIEW_CACHE_BYTES = 64 * 1024 * 1024;
const VIEW_COPY_BYTES_PER_FRAME = 4 * 1024 * 1024;
const VIEW_FADE_MS = 160;

async function mapAsset(url: string, kind: MapRequestKind, maximum: number, signal: AbortSignal, cache: RequestCache): Promise<Blob> {
  return clientMapRequests.run(kind, signal, async lease => {
    const response = await fetch(url, { signal, cache }); lease.observe(response);
    if (!response.ok || Number(response.headers.get("Content-Length")) > maximum || !response.body) {
      await response.body?.cancel().catch(() => {}); throw new Error("Block asset unavailable or oversized");
    }
    const reader = response.body.getReader(), chunks: BlobPart[] = []; let bytes = 0;
    const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      while (true) {
        signal.throwIfAborted(); const { done, value } = await reader.read(); signal.throwIfAborted();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maximum) throw new Error("Block asset exceeds its transfer bound");
        chunks.push(new Uint8Array(value));
      }
      return new Blob(chunks);
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
  });
}

// The original material/lighting formula, resolved after every opaque batch.
// Updating global shadow depth therefore also relights pixels whose meshes were evicted.
const resolveFragment = `#version 300 es
precision highp float;
uniform sampler2D uMaterialColor;
uniform sampler2D uMaterialNormal;
uniform highp sampler2D uMaterialDepth;
uniform highp sampler2D uShadow;
uniform mat4 uInverseCamera;
uniform mat4 uShadowMatrix;
uniform vec2 uPixelSize;
uniform vec3 uLight;
uniform float uDaylight;
uniform float uShadowTexel;
out vec4 outColor;
float visibility(vec3 normal,vec4 shadow){
  vec3 p=shadow.xyz/shadow.w*.5+.5;
  if(any(lessThan(p,vec3(0.0)))||any(greaterThan(p,vec3(1.0)))) return 1.0;
  float bias=max(.00012,.0006*(1.0-max(dot(normal,uLight),0.0)));
  float visible=0.0;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
    float depth=texture(uShadow,p.xy+vec2(float(x),float(y))*uShadowTexel).r;
    visible+=p.z-bias<=depth?1.0:0.0;
  }
  return visible/9.0;
}
void main(){
  ivec2 pixel=ivec2(gl_FragCoord.xy);
  vec4 material=texelFetch(uMaterialColor,pixel,0);
  if(material.a<.5){
    outColor=vec4(.07+.73*uDaylight,.10+.76*uDaylight,.16+.70*uDaylight,1.0); return;
  }
  vec4 storedNormal=texelFetch(uMaterialNormal,pixel,0);
  vec3 normal=normalize(storedNormal.xyz);
  float depth=texelFetch(uMaterialDepth,pixel,0).r;
  vec4 position=uInverseCamera*vec4(gl_FragCoord.xy/uPixelSize*2.0-1.0,depth*2.0-1.0,1.0);
  vec4 shadow=uShadowMatrix*position;
  float directional=max(dot(normal,uLight),0.0);
  float sky=max(normal.y,0.0);
  vec3 ambient=mix(vec3(.13,.18,.28),vec3(.50,.55,.61),uDaylight);
  vec3 sun=mix(vec3(.16,.21,.32),vec3(.92,.83,.66),uDaylight);
  vec3 light=ambient+sun*directional*visibility(normal,shadow)+sky*.10;
  light=mix(light,vec3(1.35),storedNormal.w);
  vec3 color=material.rgb*light;
  color=color/(vec3(1.0)+color)*1.4;
  outColor=vec4(pow(clamp(color,0.0,1.0),vec3(1.0/2.2)),1.0);
}`;

function program(gl: WebGL2RenderingContext, fragment: string, vertex = vertexSource(supportsQuadInstances(gl))) {
  const result = gl.createProgram();
  if (!result) throw new Error("Map shader allocation failed");
  const shaders: WebGLShader[] = [];
  try {
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind); if (!shader) throw new Error("Map shader allocation failed");
      shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error("Map shader compilation failed");
      gl.attachShader(result, shader);
    }
    gl.linkProgram(result);
    if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error("Map shader linking failed");
    return result;
  } catch (error) { gl.deleteProgram(result); throw error; }
  finally { for (const shader of shaders) gl.deleteShader(shader); }
}

/** Camera-relative light projection, so shadow precision does not degrade at the world border. */
export function directionalShadowMatrix(view: View3D, width: number, height: number, light: Vec3, minY: number, maxY: number) {
  const length = Math.hypot(light[0], light[2]);
  const right: Vec3 = length > 1e-8 ? [light[2] / length, 0, -light[0] / length] : [1, 0, 0];
  const up: Vec3 = [light[1] * right[2], light[2] * right[0] - light[0] * right[2], -light[1] * right[0]];
  const radius = Math.max(24, Math.hypot(width, height) / pixelsPerBlock(view.zoom) + Math.max(Math.abs(minY - view.y), Math.abs(maxY - view.y)));
  const matrix = new Float32Array(16);
  for (let axis = 0; axis < 3; axis++) {
    matrix[axis * 4] = right[axis] / radius;
    matrix[axis * 4 + 1] = up[axis] / radius;
    matrix[axis * 4 + 2] = -light[axis] / (radius * 2);
  }
  matrix[15] = 1;
  return matrix;
}

/** Immutable descriptor shared by every chunk view of one uploaded page; coordinates are chunk units. */
export type MapDrawPack = { readonly offsets: readonly { readonly x: number; readonly z: number }[] };
export type MapDrawChunk = { vao: WebGLVertexArrayObject; count: number; x: number; z: number; minY: number; maxY: number; firstIndex?: number; pack?: MapDrawPack; instances?: QuadGPUInstances };

export type ProgressiveFrame = {
  /** Includes the caller's world, viewer, asset, membership and revision generation. */
  key: string; view: View3D; width: number; height: number; pixelWidth: number; pixelHeight: number;
  light: { daylight: number; direction: Vec3 };
  /** Total graphics allocation allowance, after reserving the scene's geometry work set. */
  maxBytes?: number;
  /** Maximum size of this framebuffer plan; cache eviction must not enlarge it. */
  maxAllocationBytes?: number;
};
type ProgressiveState = {
  options: ProgressiveFrame; signature: (number | string)[]; bytes: number;
  material: WebGLFramebuffer; output: WebGLFramebuffer;
  color: WebGLTexture; normal: WebGLTexture; depth: WebGLTexture; result: WebGLTexture;
  matrix: Float32Array; inverse: Float32Array; shadowMatrix: Float32Array;
  dirty: boolean; resolved: boolean; transparent: boolean; lastDepth: number;
  tile: number; tiles: ProgressiveTile[]; tileWidth: number; tileHeight: number;
  canvasResult: WebGLTexture | null; canvasOutput: WebGLFramebuffer | null;
};
export const PROGRESSIVE_MAX_DRAW_INDICES = 12_000_000;

type ProgressiveTile = { x: number; y: number; width: number; height: number };
export function progressiveTilePlan(width: number, height: number, maxBytes = Infinity) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
    !Number.isSafeInteger(width * height * 24) || Number.isNaN(maxBytes) || maxBytes <= 0) throw new Error("Invalid progressive framebuffer size");
  // Keep one-pass rendering whenever it fits after reserving geometry. Only
  // memory pressure trades extra geometry replay for reusable material/depth tiles.
  if (width * height * 24 <= maxBytes)
    return { bytes: width * height * 24, tileWidth: width, tileHeight: height, tiles: [{ x: 0, y: 0, width, height }] };
  const side = Math.min(1024, Math.floor(Math.sqrt((maxBytes - width * height * 4) / 24)));
  if (!(side >= 1)) throw new Error("Progressive result exceeds the graphics budget");
  const tileWidth = Math.min(width, side), tileHeight = Math.min(height, side), tiles: ProgressiveTile[] = [];
  // Bound the number of replay passes as well as allocation. A subpixel work
  // buffer is not a useful fallback for an exhausted multi-viewer budget.
  if (Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight) > 4096) throw new Error("Progressive tile work exceeds its bounded plan");
  for (let y = 0; y < height; y += tileHeight) for (let x = 0; x < width; x += tileWidth)
    tiles.push({ x, y, width: Math.min(tileWidth, width - x), height: Math.min(tileHeight, height - y) });
  return { bytes: width * height * 4 + tileWidth * tileHeight * 24, tileWidth, tileHeight, tiles };
}

/** Original block geometry and physical pixel density are preserved in every tile. */
export function progressiveAllocationBytes(width: number, height: number, maxBytes = Infinity) {
  return progressiveTilePlan(width, height, maxBytes).bytes;
}

export function progressiveTileMatrix(matrix: Float32Array, width: number, height: number, tile: ProgressiveTile) {
  const result = new Float32Array(matrix), sx = width / tile.width, sy = height / tile.height;
  const ox = (width - 2 * tile.x - tile.width) / tile.width, oy = (height - 2 * tile.y - tile.height) / tile.height;
  for (let column = 0; column < 4; column++) {
    result[column * 4] = matrix[column * 4] * sx + matrix[column * 4 + 3] * ox;
    result[column * 4 + 1] = matrix[column * 4 + 1] * sy + matrix[column * 4 + 3] * oy;
  }
  return result;
}

/** Invert the actual uploaded f32 orthographic coefficients, not a second trigonometric calculation. */
export function inverseMapCamera(matrix: Float32Array) {
  const [a, d, g] = matrix, b = matrix[4], e = matrix[5], h = matrix[6], c = matrix[8], f = matrix[9], i = matrix[10];
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(determinant) || determinant === 0) throw new Error("Invalid progressive camera");
  const inverse = new Float32Array([(e * i - f * h) / determinant, (f * g - d * i) / determinant, (d * h - e * g) / determinant, 0,
    (c * h - b * i) / determinant, (a * i - c * g) / determinant, (b * g - a * h) / determinant, 0,
    (b * f - c * e) / determinant, (c * d - a * f) / determinant, (a * e - b * d) / determinant, 0, 0, 0, 0, 1]);
  for (let row = 0; row < 3; row++) inverse[12 + row] = -(inverse[row] * matrix[12] + inverse[4 + row] * matrix[13] + inverse[8 + row] * matrix[14]);
  return inverse;
}

/** Merge only consecutive selected ranges. A missing/deleted slot must never be drawn through a gap. */
function mergedDrawRanges(entries: readonly MapDrawChunk[]): MapDrawChunk[] {
  const result: MapDrawChunk[] = [];
  const packs = new Map<MapDrawPack, Map<WebGLVertexArrayObject, MapDrawChunk[]>>();
  for (const chunk of entries) {
    if (!chunk.pack) { result.push(chunk); continue; }
    let buffers = packs.get(chunk.pack);
    if (!buffers) { buffers = new Map(); packs.set(chunk.pack, buffers); }
    let ranges = buffers.get(chunk.vao);
    if (!ranges) { ranges = []; buffers.set(chunk.vao, ranges); }
    ranges.push(chunk);
  }
  for (const buffers of packs.values()) for (const chunks of buffers.values()) {
    const ordered = chunks.slice().sort((a, b) => (a.firstIndex || 0) - (b.firstIndex || 0));
    let range: MapDrawChunk | null = null;
    for (const chunk of ordered) {
      if (range && range.instances === chunk.instances && (range.firstIndex || 0) + range.count === (chunk.firstIndex || 0)) range.count += chunk.count;
      else { range = { ...chunk }; result.push(range); }
    }
  }
  return result;
}

function sameValues(previous: readonly (number | string)[] | null, current: readonly (number | string)[]) {
  return previous !== null && previous.length === current.length && current.every((value, index) => value === previous[index]);
}

function sameChunkGeometry(previous: MapDrawChunk, current: MapDrawChunk) {
  // Chunk buffers are immutable after upload; replacements receive a new VAO.
  return previous.vao === current.vao && previous.count === current.count && previous.x === current.x && previous.z === current.z &&
    previous.minY === current.minY && previous.maxY === current.maxY && (previous.firstIndex || 0) === (current.firstIndex || 0) && previous.pack === current.pack && previous.instances === current.instances;
}

function sameGeometry(previous: readonly MapDrawChunk[] | null, current: readonly MapDrawChunk[]) {
  return previous !== null && previous.length === current.length && current.every((chunk, index) => {
    return sameChunkGeometry(previous[index], chunk);
  });
}

/** A depth map can accumulate new casters exactly; changed or removed casters require a clear. */
function addedGeometry(previous: readonly MapDrawChunk[] | null, current: readonly MapDrawChunk[]): MapDrawChunk[] | null {
  if (!previous || current.length < previous.length) return null;
  const key = (chunk: MapDrawChunk) => chunk.pack ? [chunk.x, chunk.z, chunk.firstIndex || 0].join(":") : "legacy";
  const remaining = new Map<WebGLVertexArrayObject, Map<string, MapDrawChunk>>();
  for (const chunk of previous) {
    let ranges = remaining.get(chunk.vao);
    if (!ranges) { ranges = new Map(); remaining.set(chunk.vao, ranges); }
    if (ranges.has(key(chunk))) return null;
    ranges.set(key(chunk), chunk);
  }
  const additions: MapDrawChunk[] = [], seen = new Map<WebGLVertexArrayObject, Set<string>>();
  for (const chunk of current) {
    let rangesSeen = seen.get(chunk.vao);
    if (!rangesSeen) { rangesSeen = new Set(); seen.set(chunk.vao, rangesSeen); }
    const identity = key(chunk);
    if (rangesSeen.has(identity)) return null;
    rangesSeen.add(identity);
    const ranges = remaining.get(chunk.vao), old = ranges?.get(identity);
    if (old) {
      if (!sameChunkGeometry(old, chunk)) return null;
      ranges!.delete(identity);
      if (!ranges!.size) remaining.delete(chunk.vao);
    } else additions.push(chunk);
  }
  return remaining.size ? null : additions;
}

/** Cull with actual mesh heights, retaining the decoder's two-block model overhang and edge pixels. */
export function visibleDrawChunks(view: View3D, width: number, height: number, chunks: readonly MapDrawChunk[]): MapDrawChunk[] {
  const { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
  const halfWidth = Math.max(1, width) / (2 * scale) + 1 / scale;
  const halfHeight = Math.max(1, height) / (2 * scale) + 1 / scale;
  return chunks.filter(chunk => {
    const dx = chunk.x * 16 + 8 - view.x, dz = chunk.z * 16 + 8 - view.z;
    const dy = (chunk.minY + chunk.maxY) / 2 - view.y, halfY = (chunk.maxY - chunk.minY) / 2;
    const screenX = right[0] * dx + right[1] * dy + right[2] * dz;
    const screenY = up[0] * dx + up[1] * dy + up[2] * dz;
    const extentX = 10 * (Math.abs(right[0]) + Math.abs(right[2])) + halfY * Math.abs(right[1]);
    const extentY = 10 * (Math.abs(up[0]) + Math.abs(up[2])) + halfY * Math.abs(up[1]);
    return screenX + extentX >= -halfWidth && screenX - extentX <= halfWidth &&
      screenY + extentY >= -halfHeight && screenY - extentY <= halfHeight;
  });
}

async function browserAtlas(blob: Blob, sourceWidth: number, sourceHeight: number): Promise<ImageBitmap> {
  if (blob.size > 32 * 1024 * 1024 || sourceWidth % 4 || sourceHeight % 4) throw new Error("Invalid block atlas dimensions");
  // Resizing can conceal an incorrectly sized source. Validate the PNG's original
  // IHDR before asking the decoder for smaller pixels; normalized mesh UVs stay unchanged.
  const header = new Uint8Array(await blob.slice(0, 33).arrayBuffer());
  if (header.length !== 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => header[index] === value) ||
    new DataView(header.buffer).getUint32(8) !== 13 || header[12] !== 73 || header[13] !== 72 || header[14] !== 68 || header[15] !== 82 ||
    new DataView(header.buffer).getUint32(16) !== sourceWidth || new DataView(header.buffer).getUint32(20) !== sourceHeight) throw new Error("Block atlas source dimensions differ");
  // Existing 64px block textures become 16px, with one-pixel gutters on each
  // side, without changing mesh UVs or invalidating cached geometry.
  const width = sourceWidth / 4, height = sourceHeight / 4;
  const options = { premultiplyAlpha: "none", colorSpaceConversion: "none" } as const;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(blob, { ...options, resizeWidth: width, resizeHeight: height, resizeQuality: "pixelated" }); }
  catch { bitmap = await createImageBitmap(blob, options); }
  try {
    if (bitmap.width === width && bitmap.height === height) return bitmap;
    if (bitmap.width !== sourceWidth || bitmap.height !== sourceHeight || typeof OffscreenCanvas === "undefined") throw new Error("Block atlas resizing is unavailable");
    // Some decoders ignore resize options. Keep the fallback explicitly bounded,
    // with nearest-neighbour sampling rather than uploading the original by accident.
    const canvas = new OffscreenCanvas(width, height);
    try {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Block atlas resize context is unavailable");
      context.imageSmoothingEnabled = false; context.drawImage(bitmap, 0, 0, width, height);
      const resized = canvas.transferToImageBitmap();
      if (resized.width !== width || resized.height !== height) { resized.close(); throw new Error("Block atlas resize failed"); }
      bitmap.close(); return resized;
    } finally { canvas.width = canvas.height = 1; }
  } catch (error) { bitmap.close(); throw error; }
}

/** Textured WebGL2 material and alpha-tested directional shadow pass shared by 2D and 3D. */
export class MapGraphics {
  private instanceStarts = new WeakMap<WebGLVertexArrayObject, number>();
  private main: WebGLProgram;
  private depth: WebGLProgram;
  private atlas: WebGLTexture;
  private shadow: WebGLTexture | null = null;
  private framebuffer: WebGLFramebuffer | null = null;
  private shadowSize = 2048;
  private atlasBytes = 4;
  private disposed = false;
  private controller = new AbortController();
  private loading: Promise<void> | null = null;
  private retryAt = 0;
  private lastFrame: (number | string)[] | null = null;
  private lastShadow: (number | string)[] | null = null;
  private lastGeometry: MapDrawChunk[] | null = null;
  private fullDrawRanges: MapDrawChunk[] | null = null;
  private visibleGeometry: MapDrawChunk[] | null = null;
  private visibleDrawRanges: MapDrawChunk[] = [];
  private fullRangeBuilds = 0;
  private visibleRangeBuilds = 0;
  private uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private progressive: ProgressiveState | null = null;
  private materialProgram: WebGLProgram | null = null;
  private resolveProgram: WebGLProgram | null = null;
  private presentProgram: WebGLProgram | null = null;
  private cachedTileProgram: WebGLProgram | null = null;
  private viewCache = new Map<string, CachedGraphicsView>();
  // Incomplete terrain pixels are an underlay only; they never prove coverage.
  private progressPreview: CachedGraphicsView | null = null;
  private progressPreviewGeneration = 0;
  private progressPreviewHits = 0;
  private cachedBytes = 0;
  private cachedHits = 0;
  private lastCapture = "";
  private lastPreview: string[] = [];
  private viewFade: { keys: string[]; target: string; started: number } | null = null;
  private viewCacheUnavailable = false;
  revision = "";
  state: "pending" | "ready" | "error" = "pending";
  missingTextures = 0;

  constructor(private gl: WebGL2RenderingContext, private redraw: () => void) {
    this.main = program(gl, fragmentSource);
    try {
      this.depth = program(gl, shadowFragment);
      const atlas = gl.createTexture(); if (!atlas) throw new Error("Map texture allocation failed"); this.atlas = atlas;
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.createShadow();
    } catch (error) { gl.deleteProgram(this.main); throw error; }
  }

  get bytes() { return this.atlasBytes + (this.shadow ? this.shadowSize * this.shadowSize * 4 : 0) + (this.progressive?.bytes || 0) + this.cachedBytes; }
  get viewCacheBytes() { return this.cachedBytes; }
  get viewCachePending() { const entry = this.viewCache.get(this.lastCapture); return !!entry && entry.tiles.length < entry.plan.length; }
  get viewCacheStats() { return { bytes: this.cachedBytes, frames: this.viewCache.size, tiles: [...this.viewCache.values()].reduce((count, entry) => count + entry.tiles.length, 0), hits: this.cachedHits,
    previewBytes: this.progressPreview?.bytes || 0, previewTiles: this.progressPreview?.tiles.length || 0, previewHits: this.progressPreviewHits }; }

  private clearProgressPreview() {
    if (!this.progressPreview) return;
    for (const tile of this.progressPreview.tiles) this.gl.deleteTexture(tile.texture);
    this.cachedBytes -= this.progressPreview.bytes; this.progressPreview = null; this.lastFrame = null;
  }

  /** Optional rendered pixels are always evicted before original block geometry. */
  trimViewCache(maxBytes: number) {
    const allowed = Math.max(0, Math.min(VIEW_CACHE_BYTES, Number.isFinite(maxBytes) ? maxBytes : 0));
    let tileCount = [...this.viewCache.values()].reduce((total, entry) => total + entry.tiles.length, 0);
    for (const entry of [...this.viewCache.values()].sort((a, b) => a.used - b.used)) {
      if (this.cachedBytes <= allowed && this.viewCache.size <= 8 && tileCount <= 256) break;
      for (const tile of entry.tiles) this.gl.deleteTexture(tile.texture);
      this.viewCache.delete(entry.key); this.cachedBytes -= entry.bytes; tileCount -= entry.tiles.length;
    }
    if (this.cachedBytes > allowed) this.clearProgressPreview();
    if (this.viewFade?.keys.some(key => !this.viewCache.has(key))) this.viewFade = null;
    this.lastPreview = this.lastPreview.filter(key => this.viewCache.has(key));
  }

  clearViewCache() {
    this.trimViewCache(0); this.clearProgressPreview(); this.viewCache.clear(); this.cachedBytes = 0;
    this.lastPreview = []; this.viewFade = null; this.lastCapture = "";
  }

  /** Capture only a complete, freshly rendered default framebuffer, before a fade overlay. */
  cacheCompletedView(input: CachedViewFrame, maxCacheBytes: number, now: number): boolean {
    if (this.disposed || this.viewCacheUnavailable || this.gl.isContextLost() === true || this.state !== "ready" || !this.revision ||
      !Number.isFinite(now) || !viewTileTransform(input, input)) return false;
    const allowance = Math.max(0, Math.min(VIEW_CACHE_BYTES, maxCacheBytes));
    if (!Number.isFinite(allowance)) return false;
    this.clearProgressPreview();
    // Stale authority/source/light pixels cannot survive into a new binding.
    for (const [key, entry] of this.viewCache) if (entry.frame.binding !== input.binding) {
      for (const tile of entry.tiles) this.gl.deleteTexture(tile.texture);
      this.viewCache.delete(key); this.cachedBytes -= entry.bytes;
    }
    const key = cachedViewKey(input); this.lastCapture = key;
    let entry = this.viewCache.get(key);
    if (entry) entry.used = now;
    this.trimViewCache(allowance);
    entry = this.viewCache.get(key);
    if (entry && entry.tiles.length === entry.plan.length) return true;
    if (!entry) {
      const plan = planViewTiles(input.pixelWidth, input.pixelHeight, allowance);
      if (!plan.length) return false;
      entry = { key, frame: { ...input, view: { ...input.view } }, tiles: [], plan, bytes: 0, used: now };
      // One source frame avoids multiplying alpha on overlapping zoom-level caches.
      const keys = this.lastPreview.filter(old => old !== key && this.viewCache.has(old) && !!viewTileTransform(this.viewCache.get(old)!.frame, input)).slice(-1);
      this.viewFade = keys.length ? { keys, target: key, started: now } : null;
      this.lastPreview = [];
      this.viewCache.set(key, entry);
    }
    const rects: ViewTileRect[] = []; let bytes = 0;
    for (const tile of entry.plan.slice(entry.tiles.length)) {
      const size = tile.width * tile.height * 4;
      if (bytes + size > VIEW_COPY_BYTES_PER_FRAME || rects.length >= 4) break;
      rects.push(tile); bytes += size;
    }
    this.trimViewCache(allowance - bytes);
    if (!this.viewCache.has(key)) { this.lastCapture = ""; return false; }
    const gl = this.gl, tiles: CachedGraphicsTile[] = [];
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.activeTexture(gl.TEXTURE0);
      for (const rect of rects) {
        const texture = gl.createTexture(); if (!texture) throw new Error("Cached map tile allocation failed");
        tiles.push({ ...rect, texture }); gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, rect.width, rect.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, rect.x, rect.y, rect.width, rect.height);
        if (gl.getError() !== gl.NO_ERROR) throw new Error("Cached map tile copy failed");
      }
      entry.tiles.push(...tiles); entry.bytes += bytes; this.cachedBytes += bytes;
      this.trimViewCache(allowance);
      const complete = entry.tiles.length === entry.plan.length;
      if (!complete) this.lastFrame = null;
      return complete && this.viewCache.has(key);
    } catch {
      for (const tile of tiles) gl.deleteTexture(tile.texture);
      // Optional cache failure cannot interrupt the actual terrain renderer.
      entry.plan = entry.plan.slice(0, entry.tiles.length); this.viewFade = null; return false;
    } finally { gl.bindTexture(gl.TEXTURE_2D, null); }
  }

  /** Save at most 4 MiB of resolved opaque terrain after presentProgressive().
   * This is intentionally separate from complete views: unresolved sky is unknown,
   * and replaying a pre-composited alpha pass would tint water a second time.
   */
  cacheProgressView(input: CachedViewFrame, maxCacheBytes: number, now: number): boolean {
    const state = this.progressive;
    if (!state || state.dirty || !state.resolved || state.transparent || state.tile > 0 || this.disposed || this.viewCacheUnavailable ||
      this.gl.isContextLost() === true || this.state !== "ready" || !this.revision || !Number.isFinite(now) ||
      !viewTileTransform(input, input) || cachedViewKey(input) !== cachedViewKey({ ...state.options, binding: input.binding })) return false;
    const allowance = Math.max(0, Math.min(VIEW_CACHE_BYTES, maxCacheBytes));
    if (!Number.isFinite(allowance)) return false;
    const plan = planViewTiles(input.pixelWidth, input.pixelHeight, Math.min(allowance, VIEW_COPY_BYTES_PER_FRAME));
    if (!plan.length) { this.trimViewCache(allowance); return false; }
    const bytes = plan.reduce((total, rect) => total + rect.width * rect.height * 4, 0);
    let entry = this.progressPreview;
    const reusable = entry && entry.frame.binding === input.binding && entry.tiles.length === plan.length &&
      entry.tiles.every((tile, index) => tile.width === plan[index].width && tile.height === plan[index].height);
    if (!reusable) { this.clearProgressPreview(); entry = null; }
    // Reserve the entire optional allocation before creating a single GPU handle.
    this.trimViewCache(allowance - (entry ? 0 : bytes));
    if (entry && this.progressPreview !== entry) entry = null;
    const gl = this.gl, created: CachedGraphicsTile[] = [];
    try {
      // Owned targets survive browser drawing-buffer discard. The caller has just
      // presented the current tile into canvasOutput when physical tiling is used.
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.canvasOutput || state.output); gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.activeTexture(gl.TEXTURE0);
      for (let index = 0; index < plan.length; index++) {
        const rect = plan[index], reused = entry?.tiles[index];
        const texture = reused?.texture || gl.createTexture(); if (!texture) throw new Error("Map progress preview allocation failed");
        if (!reused) created.push({ ...rect, texture });
        gl.bindTexture(gl.TEXTURE_2D, texture);
        if (!reused) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, rect.width, rect.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, rect.x, rect.y, rect.width, rect.height);
        if (gl.getError() !== gl.NO_ERROR) throw new Error("Map progress preview copy failed");
      }
      const frame = { ...input, view: { ...input.view } };
      if (entry) {
        entry.key = cachedViewKey(input); entry.frame = frame; entry.used = now; entry.plan = plan;
        entry.tiles = entry.tiles.map((tile, index) => ({ ...plan[index], texture: tile.texture }));
      } else {
        this.progressPreview = { key: cachedViewKey(input), frame, tiles: created, plan, bytes, used: now };
        this.cachedBytes += bytes;
      }
      this.progressPreviewGeneration++; this.lastFrame = null; return true;
    } catch {
      for (const tile of created) gl.deleteTexture(tile.texture);
      // A failed recopy may have changed only part of a reused tile set.
      this.clearProgressPreview(); return false;
    } finally { gl.bindTexture(gl.TEXTURE_2D, null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
  }

  private cachedCandidates(input: CachedViewFrame) {
    return [...this.viewCache.values()].filter(entry => !!viewTileTransform(entry.frame, input))
      // Worse zoom matches draw first, then the best/native level covers them.
      .sort((a, b) => Math.abs(b.frame.view.zoom - input.view.zoom) - Math.abs(a.frame.view.zoom - input.view.zoom) || a.used - b.used);
  }

  private drawCachedTiles(input: CachedViewFrame, entries: CachedGraphicsView[], opacity: number) {
    const gl = this.gl;
    this.cachedTileProgram ??= program(gl, cachedTileFragment, cachedTileVertex);
    const shader = this.cachedTileProgram;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, input.pixelWidth, input.pixelHeight);
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);
    if (opacity < 1) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND);
    gl.useProgram(shader); gl.bindVertexArray(null); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uniform(shader, "uTile"), 0); gl.uniform1f(this.uniform(shader, "uOpacity"), opacity);
    gl.uniform2f(this.uniform(shader, "uScreen"), input.pixelWidth, input.pixelHeight);
    for (const entry of entries) for (const tile of entry.tiles) {
      const rect = transformedViewTile(tile, entry.frame, input);
      if (!rect || rect.x + rect.width <= 0 || rect.y + rect.height <= 0 || rect.x >= input.pixelWidth || rect.y >= input.pixelHeight) continue;
      gl.uniform4f(this.uniform(shader, "uRect"), rect.x, rect.y, rect.width, rect.height);
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      // Include the final CSS enlargement: a tiny intermediate minification
      // must not blur texels that will be magnified many times on screen.
      const magnified = Math.max(rect.width / tile.width * input.width / input.pixelWidth,
        rect.height / tile.height * input.height / input.pixelHeight) >= 1;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, magnified ? gl.NEAREST : gl.LINEAR);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindTexture(gl.TEXTURE_2D, null); gl.disable(gl.BLEND); gl.depthMask(true);
    // A later exact terrain frame must not treat cached/faded pixels as its own draw.
    this.lastFrame = null;
  }

  /** A partial cache is useful only over a freshly rendered background. */
  drawCachedView(input: CachedViewFrame, now: number, requireFull = true): boolean {
    if (this.disposed || this.viewCacheUnavailable || this.gl.isContextLost() === true || this.state !== "ready" || !Number.isFinite(now)) return false;
    const entries = this.cachedCandidates(input);
    const projected = entries.flatMap(entry => entry.tiles.map(tile => transformedViewTile(tile, entry.frame, input)).filter((tile): tile is ViewTileRect => !!tile));
    const coverage = viewTileUnionCoverage(projected, input.pixelWidth, input.pixelHeight);
    if (!entries.length || coverage <= 0 || requireFull && coverage < 1 - 1e-9) return false;
    try { this.drawCachedTiles(input, entries, 1); }
    catch { this.clearViewCache(); this.viewCacheUnavailable = true; this.lastFrame = null; return false; }
    this.cachedHits++;
    for (const entry of entries) entry.used = now;
    this.lastPreview = entries.map(entry => entry.key); this.viewFade = null;
    return true;
  }

  /** Returns true only while another exact terrain redraw is needed for the fade. */
  blendCachedView(input: CachedViewFrame, now: number, reducedMotion = false): boolean {
    if (this.disposed || this.viewCacheUnavailable || this.gl.isContextLost() === true || this.state !== "ready") return false;
    const fade = this.viewFade;
    if (!fade || reducedMotion || !Number.isFinite(now) || cachedViewKey(input) !== fade.target || now - fade.started >= VIEW_FADE_MS || now < fade.started) {
      this.viewFade = null; return false;
    }
    const entries = fade.keys.map(key => this.viewCache.get(key)).filter((entry): entry is CachedGraphicsView => !!entry && !!viewTileTransform(entry.frame, input));
    if (!entries.length) { this.viewFade = null; return false; }
    try { this.drawCachedTiles(input, entries, 1 - (now - fade.started) / VIEW_FADE_MS); }
    catch { this.clearViewCache(); this.viewCacheUnavailable = true; this.lastFrame = null; return false; }
    return true;
  }

  get progressiveKey() { return this.progressive?.options.key ?? null; }
  get progressiveTileIndex() { return this.progressive?.tile ?? 0; }
  get progressiveTileCount() { return this.progressive?.tiles.length ?? 0; }

  /** A resized canvas loses its pixels, but previously authorized tile textures remain reusable. */
  invalidateDrawingBuffer() { this.lastFrame = null; this.lastShadow = null; this.resetProgressive(); this.clearDrawRanges(); this.viewFade = null; }

  private clearDrawRanges() { this.fullDrawRanges = null; this.visibleGeometry = null; this.visibleDrawRanges = []; }
  get drawPlanStats() { return { fullBuilds: this.fullRangeBuilds, visibleBuilds: this.visibleRangeBuilds }; }

  /** Content/context invalidation must also remove every old cached projection. */
  invalidateFrame() { this.invalidateDrawingBuffer(); this.clearViewCache(); this.viewCacheUnavailable = false; }

  private uniform(shader: WebGLProgram, name: string) {
    let locations = this.uniforms.get(shader);
    if (!locations) { locations = new Map(); this.uniforms.set(shader, locations); }
    if (!locations.has(name)) locations.set(name, this.gl.getUniformLocation(shader, name));
    return locations.get(name)!;
  }

  private createShadow() {
    const gl = this.gl, texture = gl.createTexture(), framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) { if (texture) gl.deleteTexture(texture); if (framebuffer) gl.deleteFramebuffer(framebuffer); return; }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) { this.shadow = texture; this.framebuffer = framebuffer; }
    else { gl.deleteTexture(texture); gl.deleteFramebuffer(framebuffer); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Returns true for a new epoch. Same-camera additions never clear earlier material/depth. */
  beginProgressive(input: ProgressiveFrame): boolean {
    const gl = this.gl;
    const baseBytes = this.bytes - (this.progressive?.bytes || 0), maximum = input.maxBytes ?? MESH_CACHE_BYTES;
    const allocationMaximum = input.maxAllocationBytes ?? maximum - baseBytes;
    if (!Number.isFinite(allocationMaximum) || allocationMaximum <= 0) throw new Error("Invalid progressive allocation budget");
    const plan = progressiveTilePlan(input.pixelWidth, input.pixelHeight, Math.min(maximum - baseBytes, allocationMaximum)), size = plan.bytes;
    if (this.disposed || gl.isContextLost() === true || this.state !== "ready" || !this.revision) throw new Error("Progressive map is unavailable");
    if (!input.key || ![input.width, input.height, ...Object.values(input.view).filter(v => typeof v === "number"), input.light.daylight, ...input.light.direction].every(Number.isFinite) ||
      input.width <= 0 || input.height <= 0 || !["surface", "isometric"].includes(input.view.map) || input.light.daylight < 0 || input.light.daylight > 1 ||
      input.light.direction.length !== 3 || Math.hypot(...input.light.direction) < 1e-8 || !Number.isFinite(maximum) || maximum <= 0 || size + baseBytes > maximum || maximum > MESH_CACHE_BYTES) {
      throw new Error("Progressive map exceeds the graphics budget or has an invalid frame");
    }
    const signature = [input.key, ...Object.values(input.view), input.width, input.height, input.pixelWidth, input.pixelHeight, plan.tileWidth, plan.tileHeight, input.light.daylight, ...input.light.direction, this.revision];
    if (this.progressive && sameValues(this.progressive.signature, signature)) return false;
    this.resetProgressive();
    if (!this.shadow || !this.framebuffer || !gl.getExtension("EXT_color_buffer_float") || gl.getParameter(gl.MAX_DRAW_BUFFERS) < 2 || gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) < 2) {
      throw new Error("Full-resolution progressive rendering requires floating-point framebuffer support");
    }
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (input.pixelWidth > maxTexture || input.pixelHeight > maxTexture) throw new Error("Progressive framebuffer exceeds device dimensions");
    if (!this.materialProgram || !this.resolveProgram || !this.presentProgram) {
      let material: WebGLProgram | null = null, resolve: WebGLProgram | null = null;
      try {
        material = program(gl, materialFragment);
        resolve = program(gl, resolveFragment, screenVertex);
        const present = program(gl, presentFragment, screenVertex);
        this.materialProgram = material; this.resolveProgram = resolve; this.presentProgram = present;
      } catch (error) { if (material) gl.deleteProgram(material); if (resolve) gl.deleteProgram(resolve); throw error; }
    }
    const textures: WebGLTexture[] = [], framebuffers: WebGLFramebuffer[] = [];
    try {
      const texture = (internal: number, format: number, type: number, width = plan.tileWidth, height = plan.tileHeight) => {
        const value = gl.createTexture(); if (!value) throw new Error("Progressive texture allocation failed"); textures.push(value);
        gl.bindTexture(gl.TEXTURE_2D, value);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return value;
      };
      const framebuffer = () => {
        const value = gl.createFramebuffer(); if (!value) throw new Error("Progressive framebuffer allocation failed"); framebuffers.push(value); return value;
      };
      const color = texture(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), normal = texture(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
      const depth = texture(gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT), result = texture(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
      const material = framebuffer(), output = framebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, material);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, normal, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Progressive material framebuffer is incomplete");
      gl.bindFramebuffer(gl.FRAMEBUFFER, output);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, result, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE || gl.getError() !== gl.NO_ERROR) throw new Error("Progressive output framebuffer allocation failed");
      let canvasResult: WebGLTexture | null = null, canvasOutput: WebGLFramebuffer | null = null;
      if (plan.tiles.length > 1) {
        canvasResult = texture(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, input.pixelWidth, input.pixelHeight);
        canvasOutput = framebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, canvasOutput);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, canvasResult, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE || gl.getError() !== gl.NO_ERROR) throw new Error("Progressive canvas framebuffer allocation failed");
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(.07 + .73 * input.light.daylight, .10 + .76 * input.light.daylight, .16 + .70 * input.light.daylight, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      const matrix = progressiveTileMatrix(cameraMatrix(input.view, input.width, input.height), input.pixelWidth, input.pixelHeight, plan.tiles[0]);
      this.progressive = { options: { ...input, view: { ...input.view }, light: { ...input.light, direction: [...input.light.direction] as Vec3 } }, signature,
        bytes: size, material, output, color, normal, depth, result, matrix, inverse: inverseMapCamera(matrix),
        shadowMatrix: directionalShadowMatrix(input.view, input.width, input.height, input.light.direction, -2050, 2050),
        dirty: true, resolved: false, transparent: false, lastDepth: -Infinity,
        tile: 0, tiles: plan.tiles, tileWidth: plan.tileWidth, tileHeight: plan.tileHeight, canvasResult, canvasOutput };
      gl.disable(gl.SCISSOR_TEST); gl.depthMask(true); gl.clearDepth(1); gl.clearColor(0, 0, 0, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, material); gl.viewport(0, 0, plan.tiles[0].width, plan.tiles[0].height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer); gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
      this.lastFrame = null; this.lastShadow = null; this.lastGeometry = null;
      return true;
    } catch (error) {
      this.progressive = null;
      for (const value of framebuffers) gl.deleteFramebuffer(value);
      for (const value of textures) gl.deleteTexture(value);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
      throw error;
    }
  }

  private requireProgressive() {
    if (!this.progressive || this.disposed || this.gl.isContextLost() === true || this.state !== "ready" || this.progressive.signature.at(-1) !== this.revision) {
      throw new Error("Progressive map epoch is unavailable");
    }
    return this.progressive;
  }

  private validateProgressiveBatch(chunks: readonly MapDrawChunk[], passes: number) {
    let indices = 0;
    for (const chunk of chunks) {
      if (!Number.isSafeInteger(chunk.count) || chunk.count < 0 || chunk.count % 3 || !Number.isSafeInteger(chunk.firstIndex || 0) || (chunk.firstIndex || 0) < 0 ||
        ![chunk.x, chunk.z, chunk.minY, chunk.maxY].every(Number.isFinite) || chunk.minY > chunk.maxY) throw new Error("Invalid progressive draw batch");
      if (chunk.instances && ((chunk.firstIndex || 0) % 6 || chunk.count % 6 || ((chunk.firstIndex || 0) + chunk.count) / 6 > chunk.instances.count)) throw new Error("Invalid progressive instance range");
      indices += chunk.count;
      if (indices * passes > PROGRESSIVE_MAX_DRAW_INDICES) throw new Error("Progressive draw batch exceeds the frame budget");
    }
  }

  private progressiveUniforms(shader: WebGLProgram, state: ProgressiveState) {
    const gl = this.gl, { view, light } = state.options;
    gl.useProgram(shader);
    gl.uniformMatrix4fv(this.uniform(shader, "uMatrix"), false, shader === this.depth ? state.shadowMatrix : state.matrix);
    gl.uniformMatrix4fv(this.uniform(shader, "uShadowMatrix"), false, state.shadowMatrix);
    gl.uniform1i(this.uniform(shader, "uAtlas"), 0);
    gl.uniform3fv(this.uniform(shader, "uLight"), light.direction);
    gl.uniform1f(this.uniform(shader, "uDaylight"), light.daylight);
    gl.uniform1f(this.uniform(shader, "uShadowReady"), 1);
    gl.uniform1f(this.uniform(shader, "uShadowTexel"), 1 / this.shadowSize);
    gl.uniform1i(this.uniform(shader, "uShadow"), 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    // A shadow depth draw must not sample the texture it is currently writing.
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, shader === this.depth ? null : this.shadow);
    gl.activeTexture(gl.TEXTURE0);
    return view;
  }

  private progressiveRanges(shader: WebGLProgram, entries: readonly MapDrawChunk[], merge: boolean) {
    const gl = this.gl, view = this.requireProgressive().options.view, offsets = new Map<MapDrawPack, Float32Array>();
    for (const chunk of merge ? mergedDrawRanges(entries) : entries) {
      gl.bindVertexArray(chunk.vao);
      gl.uniform1i(this.uniform(shader, "uInstanced"), chunk.instances ? 1 : 0);
      gl.uniform1i(this.uniform(shader, "uPacked"), chunk.pack ? 1 : 0);
      if (chunk.pack) {
        let values = offsets.get(chunk.pack);
        if (!values) {
          values = new Float32Array(12);
          for (let slot = 0; slot < Math.min(4, chunk.pack.offsets.length); slot++) {
            const coordinate = chunk.pack.offsets[slot]; values.set([coordinate.x * 16 - view.x, -view.y, coordinate.z * 16 - view.z], slot * 3);
          }
          offsets.set(chunk.pack, values);
        }
        gl.uniform3fv(this.uniform(shader, "uChunkOffsets[0]"), values);
      } else gl.uniform3f(this.uniform(shader, "uOffset"), chunk.x * 16 - view.x, -view.y, chunk.z * 16 - view.z);
      if (chunk.instances) {
        const first = (chunk.firstIndex || 0) / 6;
        if (this.instanceStarts.get(chunk.vao) !== first) { bindQuadInstanceAttributes(gl, chunk.instances.buffer, first, false); this.instanceStarts.set(chunk.vao, first); }
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0, chunk.count / 6);
      } else gl.drawElements(gl.TRIANGLES, chunk.count, gl.UNSIGNED_INT, (chunk.firstIndex || 0) * 4);
    }
  }

  /** Upload/draw admission is caller-owned; this API never retains the supplied mesh handles. */
  appendProgressiveOpaque(chunks: readonly MapDrawChunk[]) {
    const state = this.requireProgressive(), gl = this.gl;
    if (state.transparent) throw new Error("Opaque geometry cannot follow progressive transparency");
    this.validateProgressiveBatch(chunks, 2);
    if (!chunks.length) return;
    gl.disable(gl.SCISSOR_TEST); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer); gl.viewport(0, 0, this.shadowSize, this.shadowSize);
    this.progressiveUniforms(this.depth, state);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.2, 2); this.progressiveRanges(this.depth, chunks, true); gl.disable(gl.POLYGON_OFFSET_FILL);
    const tile = state.tiles[state.tile];
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.material); gl.viewport(0, 0, tile.width, tile.height);
    this.progressiveUniforms(this.materialProgram!, state);
    this.progressiveRanges(this.materialProgram!, visibleDrawChunks(state.options.view, state.options.width, state.options.height, chunks), true);
    gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null); state.dirty = true;
  }

  /** Late discovery preserves captured opaque material, but every alpha chunk must be replayed. */
  reopenProgressiveOpaque() {
    const state = this.requireProgressive();
    state.transparent = false; state.lastDepth = -Infinity; state.dirty = true; state.resolved = false;
  }

  /** Re-light all accumulated opaque pixels without replaying evicted geometry. */
  resolveProgressive() {
    const state = this.requireProgressive(), gl = this.gl;
    if (state.transparent) throw new Error("Resolving opaque lighting would erase progressive transparency");
    if (state.resolved && !state.dirty) return;
    const shader = this.resolveProgram!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.output);
    // Detach sampled depth from the draw FBO to avoid WebGL texture feedback.
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, null, 0);
    const tile = state.tiles[state.tile];
    gl.viewport(0, 0, tile.width, tile.height);
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false); gl.bindVertexArray(null); gl.useProgram(shader);
    for (const [unit, texture, name] of [[0, state.color, "uMaterialColor"], [1, state.normal, "uMaterialNormal"], [2, state.depth, "uMaterialDepth"], [3, this.shadow!, "uShadow"]] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture); gl.uniform1i(this.uniform(shader, name), unit);
    }
    gl.uniformMatrix4fv(this.uniform(shader, "uInverseCamera"), false, state.inverse);
    gl.uniformMatrix4fv(this.uniform(shader, "uShadowMatrix"), false, state.shadowMatrix);
    gl.uniform2f(this.uniform(shader, "uPixelSize"), tile.width, tile.height);
    gl.uniform3fv(this.uniform(shader, "uLight"), state.options.light.direction);
    gl.uniform1f(this.uniform(shader, "uDaylight"), state.options.light.daylight);
    gl.uniform1f(this.uniform(shader, "uShadowTexel"), 1 / this.shadowSize);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (let unit = 0; unit < 4; unit++) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, null); }
    // The exact same opaque depth is now available to the original alpha shader, without a second depth allocation.
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, state.depth, 0);
    gl.depthMask(true); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.activeTexture(gl.TEXTURE0);
    state.dirty = false; state.resolved = true;
  }

  /** Caller supplies the original global back-to-front chunk order, across every batch. */
  appendProgressiveTransparent(chunks: readonly MapDrawChunk[]) {
    const state = this.requireProgressive(), gl = this.gl;
    if (!state.resolved || state.dirty) throw new Error("Opaque geometry must be resolved before transparency");
    this.validateProgressiveBatch(chunks, 1);
    const view = state.options.view, back = cameraBasis(view).back;
    let lastDepth = state.lastDepth;
    for (const chunk of chunks) {
      const depth = (chunk.x * 16 + 8 - view.x) * back[0] + ((chunk.minY + chunk.maxY) / 2 - view.y) * back[1] + (chunk.z * 16 + 8 - view.z) * back[2];
      if (depth < lastDepth) throw new Error("Progressive transparency is out of global depth order");
      lastDepth = depth;
    }
    if (!chunks.length) return;
    const tile = state.tiles[state.tile];
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.output); gl.viewport(0, 0, tile.width, tile.height);
    gl.disable(gl.SCISSOR_TEST); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    this.progressiveUniforms(this.main, state); gl.uniform1f(this.uniform(this.main, "uPass"), 1);
    this.progressiveRanges(this.main, visibleDrawChunks(view, state.options.width, state.options.height, chunks), false);
    gl.depthMask(true); gl.disable(gl.BLEND); gl.bindVertexArray(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    state.lastDepth = lastDepth; state.transparent = true;
  }

  /** Default framebuffer may be discarded by the browser; the owned color target remains intact. */
  presentProgressive() {
    const state = this.requireProgressive(), gl = this.gl;
    if (!state.resolved || state.dirty) throw new Error("Progressive map has not been resolved");
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
    if (state.canvasResult) {
      const tile = state.tiles[state.tile];
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.output); gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, state.canvasResult);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, tile.x, tile.y, 0, 0, tile.width, tile.height);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, state.options.pixelWidth, state.options.pixelHeight);
    // A textured fullscreen triangle also works with an antialiased default framebuffer;
    // single-sample -> multisample blits are not portable in WebGL2.
    gl.useProgram(this.presentProgram!); gl.bindVertexArray(null); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, state.canvasResult || state.result);
    gl.uniform1i(this.uniform(this.presentProgram!, "uResult"), 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.depthMask(true);
  }

  /** Replay original geometry for the next physical-pixel tile; completed colors remain resident. */
  advanceProgressiveTile() {
    const state = this.requireProgressive(), gl = this.gl;
    if (!state.resolved || state.dirty) throw new Error("Current progressive tile is incomplete");
    if (state.tile + 1 >= state.tiles.length) return false;
    this.presentProgressive(); state.tile++;
    const tile = state.tiles[state.tile];
    state.matrix = progressiveTileMatrix(cameraMatrix(state.options.view, state.options.width, state.options.height), state.options.pixelWidth, state.options.pixelHeight, tile);
    state.inverse = inverseMapCamera(state.matrix);
    state.dirty = true; state.resolved = false; state.transparent = false; state.lastDepth = -Infinity;
    gl.disable(gl.SCISSOR_TEST); gl.depthMask(true); gl.clearDepth(1); gl.clearColor(0, 0, 0, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, state.material); gl.viewport(0, 0, tile.width, tile.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // Replaying all current casters keeps a tile's lighting independent of
    // mesh residency and of which tile happened to be completed first.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return true;
  }

  /** Hide expired authorization immediately, retaining private targets for same-epoch renewal. */
  hideProgressive() {
    if (this.disposed || this.gl.isContextLost() === true) return;
    const gl = this.gl, daylight = this.progressive?.options.light.daylight ?? 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.disable(gl.SCISSOR_TEST); gl.depthMask(true);
    gl.clearColor(.07 + .73 * daylight, .10 + .76 * daylight, .16 + .70 * daylight, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  resetProgressive() {
    const state = this.progressive;
    if (!state) return;
    this.progressive = null;
    for (const value of [state.material, state.output, state.canvasOutput]) if (value) this.gl.deleteFramebuffer(value);
    for (const value of [state.color, state.normal, state.depth, state.result, state.canvasResult]) if (value) this.gl.deleteTexture(value);
    this.lastFrame = null; this.lastShadow = null; this.lastGeometry = null;
    this.clearDrawRanges();
  }

  ensureAssets() {
    if (this.disposed || this.state === "ready" || this.loading || Date.now() < this.retryAt) return;
    this.loading = this.loadAssets().finally(() => { this.loading = null; this.redraw(); });
  }

  private async loadAssets() {
    let bitmap: ImageBitmap | null = null;
    try {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(60_000)]);
      const manifestBody = await mapAsset("/api/map/assets?file=manifest", "control", 2 * 1024 * 1024, signal, "no-store");
      const manifest = JSON.parse(await manifestBody.text());
      if (!manifest || typeof manifest.revision !== "string" || !Number.isInteger(manifest.width) || !Number.isInteger(manifest.height)
        || manifest.width < 1 || manifest.height < 1 || manifest.width > 8192 || manifest.height > 8192) throw new Error("Invalid block atlas");
      const atlas = await mapAsset(`/api/map/assets?file=atlas&revision=${encodeURIComponent(manifest.revision)}`, "data", 32 * 1024 * 1024, signal, "force-cache");
      // Decode and GPU uploads do not occupy either shared network slot.
      bitmap = await browserAtlas(atlas, manifest.width, manifest.height);
      if (this.disposed || signal.aborted) return;
      const maximumSize = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
      if (bitmap.width !== manifest.width / 4 || bitmap.height !== manifest.height / 4 || bitmap.width > maximumSize || bitmap.height > maximumSize) throw new Error("Block atlas exceeds GPU support");
      const gl = this.gl;
      // Upload can change the texture before a later allocation check fails.
      this.invalidateFrame();
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      // Reserve the whole requested allocation even when a later mip/filter
      // operation fails; the driver may already hold the base image at that point.
      this.atlasBytes = Math.ceil(bitmap.width * bitmap.height * 4 * 1.25);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      // One-pixel extruded gutters and inset UVs isolate the first mip. Deeper
      // levels would mix neighboring blocks, so never generate/sample them.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 1); gl.generateMipmap(gl.TEXTURE_2D);
      const anisotropic = gl.getExtension("EXT_texture_filter_anisotropic");
      if (anisotropic) gl.texParameterf(gl.TEXTURE_2D, anisotropic.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
      if (gl.getError() !== 0) throw new Error("Block atlas GPU allocation failed");
      this.revision = manifest.revision; this.missingTextures = Array.isArray(manifest.missingTextures) ? manifest.missingTextures.length : 0; this.state = "ready";
    } catch { if (!this.disposed) { this.state = "error"; this.retryAt = Date.now() + 10_000; } }
    finally { bitmap?.close(); }
  }

  invalidateAssets() { this.invalidateFrame(); this.state = "pending"; this.revision = ""; this.retryAt = 0; }

  draw(view: View3D, width: number, height: number, pixelWidth: number, pixelHeight: number, light: { daylight: number; direction: Vec3 }, chunks: MapDrawChunk[], preview?: { frame: CachedViewFrame; now: number }) {
    const gl = this.gl;
    if (this.disposed) return;
    this.resetProgressive();
    if (gl.isContextLost() === true) { this.invalidateFrame(); return; }
    const underlay = preview && Number.isFinite(preview.now) && !this.viewCacheUnavailable && this.state === "ready" && this.progressPreview &&
      cachedViewKey(preview.frame) === cachedViewKey({ view, width, height, pixelWidth, pixelHeight, binding: preview.frame.binding }) &&
      viewTileTransform(this.progressPreview.frame, preview.frame) ? this.progressPreview : null;
    const frame = [view.x, view.y, view.z, view.zoom, view.yaw, view.pitch, view.map, width, height, pixelWidth, pixelHeight,
      light.daylight, ...light.direction, this.revision, underlay ? this.progressPreviewGeneration : 0];
    const unchangedGeometry = sameGeometry(this.lastGeometry, chunks);
    // Polls, loading labels and player overlays do not alter the terrain canvas.
    if (unchangedGeometry && sameValues(this.lastFrame, frame)) return;
    if (!unchangedGeometry) this.fullDrawRanges = null;
    const visible = visibleDrawChunks(view, width, height, chunks);
    // The camera changes more often than these immutable GPU ranges. Validate
    // membership once, then reuse packed draw plans across rotation and lighting.
    if (!sameGeometry(this.visibleGeometry, visible)) {
      this.visibleGeometry = visible.map(chunk => ({ ...chunk }));
      this.visibleDrawRanges = mergedDrawRanges(visible); this.visibleRangeBuilds++;
    }
    let minY = view.y, maxY = view.y;
    for (const chunk of chunks) { minY = Math.min(minY, chunk.minY); maxY = Math.max(maxY, chunk.maxY); }
    const shadowMatrix = directionalShadowMatrix(view, width, height, light.direction, minY, maxY);
    // Orbit angles and display pixel ratio do not affect this light-space projection.
    const shadow = [view.x, view.y, view.z, view.map, ...shadowMatrix, this.revision];
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    const packOffsets = new Map<MapDrawPack, Float32Array>();
    const draw = (shader: WebGLProgram, entries: readonly MapDrawChunk[]) => {
      const offset = this.uniform(shader, "uOffset");
      for (const chunk of entries) {
        gl.bindVertexArray(chunk.vao);
        gl.uniform1i(this.uniform(shader, "uInstanced"), chunk.instances ? 1 : 0);
        gl.uniform1i(this.uniform(shader, "uPacked"), chunk.pack ? 1 : 0);
        if (chunk.pack) {
          let offsets = packOffsets.get(chunk.pack);
          if (!offsets) {
            offsets = new Float32Array(12);
            for (let slot = 0; slot < Math.min(4, chunk.pack.offsets.length); slot++) {
              const coordinate = chunk.pack.offsets[slot];
              offsets.set([coordinate.x * 16 - view.x, -view.y, coordinate.z * 16 - view.z], slot * 3);
            }
            packOffsets.set(chunk.pack, offsets);
          }
          gl.uniform3fv(this.uniform(shader, "uChunkOffsets[0]"), offsets);
        } else gl.uniform3f(offset, chunk.x * 16 - view.x, -view.y, chunk.z * 16 - view.z);
        if (chunk.instances) {
          const first = (chunk.firstIndex || 0) / 6, count = chunk.count / 6;
          // Preserve exact selected member ranges and primitive order, including the alpha pass.
          if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 0 || count < 0 || first + count > chunk.instances.count) throw new Error("Invalid quad instance draw range");
          if (this.instanceStarts.get(chunk.vao) !== first) {
            bindQuadInstanceAttributes(gl, chunk.instances.buffer, first, false);
            this.instanceStarts.set(chunk.vao, first);
          }
          gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0, count);
        } else gl.drawElements(gl.TRIANGLES, chunk.count, gl.UNSIGNED_INT, (chunk.firstIndex || 0) * 4);
      }
    };
    const unchangedShadow = sameValues(this.lastShadow, shadow);
    if (this.framebuffer && (!unchangedGeometry || !unchangedShadow)) {
      // During loading, another immutable chunk need not resubmit every earlier
      // caster. With the same projection, alpha-tested depth is the minimum of
      // all caster depths regardless of submission order. Never reuse old depth
      // after a removal, replacement, light change, or projection change.
      const additions = unchangedShadow ? addedGeometry(this.lastGeometry, chunks) : null;
      if (!additions && !this.fullDrawRanges) { this.fullDrawRanges = mergedDrawRanges(chunks); this.fullRangeBuilds++; }
      const casters = additions ? mergedDrawRanges(additions) : this.fullDrawRanges!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer); gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      if (!additions) gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.depth);
      gl.uniformMatrix4fv(this.uniform(this.depth, "uMatrix"), false, shadowMatrix);
      gl.uniformMatrix4fv(this.uniform(this.depth, "uShadowMatrix"), false, shadowMatrix);
      gl.uniform1i(this.uniform(this.depth, "uAtlas"), 0);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.2, 2); draw(this.depth, casters); gl.disable(gl.POLYGON_OFFSET_FILL);
      this.lastShadow = shadow;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.clearColor(.07 + .73 * light.daylight, .10 + .76 * light.daylight, .16 + .70 * light.daylight, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (underlay && preview) {
      try {
        this.drawCachedTiles(preview.frame, [underlay], 1);
        underlay.used = preview.now; this.progressPreviewHits++;
      } catch {
        this.clearProgressPreview(); this.viewCacheUnavailable = true;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      }
      // Cached pixels have no depth. Fresh opaque and water passes must remain on
      // top, with the original atlas, depth test and transparent ordering intact.
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    }
    gl.useProgram(this.main);
    gl.uniformMatrix4fv(this.uniform(this.main, "uMatrix"), false, cameraMatrix(view, width, height));
    gl.uniformMatrix4fv(this.uniform(this.main, "uShadowMatrix"), false, shadowMatrix);
    gl.uniform3fv(this.uniform(this.main, "uLight"), light.direction);
    gl.uniform1f(this.uniform(this.main, "uDaylight"), light.daylight);
    gl.uniform1f(this.uniform(this.main, "uShadowReady"), this.shadow ? 1 : 0);
    gl.uniform1f(this.uniform(this.main, "uShadowTexel"), 1 / this.shadowSize);
    gl.uniform1i(this.uniform(this.main, "uAtlas"), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.shadow || this.atlas);
    gl.uniform1i(this.uniform(this.main, "uShadow"), 1);
    gl.uniform1f(this.uniform(this.main, "uPass"), 0); gl.depthMask(true); draw(this.main, this.visibleDrawRanges);
    // Chunk ordering makes distant water/glass composite behind nearer structures; opaque surfaces still own depth.
    const back = cameraBasis(view).back;
    const depth = (chunk: MapDrawChunk) => (chunk.x * 16 + 8 - view.x) * back[0] + ((chunk.minY + chunk.maxY) / 2 - view.y) * back[1] + (chunk.z * 16 + 8 - view.z) * back[2];
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    // Compute depth once per chunk rather than repeatedly in O(n log n) comparisons.
    // Stable sorting still starts with the identical visible input order.
    const transparent = visible.map(chunk => ({ chunk, depth: depth(chunk) })).sort((a, b) => a.depth - b.depth);
    gl.uniform1f(this.uniform(this.main, "uPass"), 1); draw(this.main, transparent.map(entry => entry.chunk));
    gl.depthMask(true); gl.disable(gl.BLEND); gl.bindVertexArray(null); gl.activeTexture(gl.TEXTURE0);
    this.lastFrame = frame;
    if (!unchangedGeometry) this.lastGeometry = chunks.map(chunk => ({ ...chunk }));
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.controller.abort();
    this.invalidateFrame(); this.lastGeometry = null; this.uniforms.clear();
    this.gl.deleteProgram(this.main); this.gl.deleteProgram(this.depth); this.gl.deleteTexture(this.atlas);
    if (this.materialProgram) this.gl.deleteProgram(this.materialProgram); if (this.resolveProgram) this.gl.deleteProgram(this.resolveProgram); if (this.presentProgram) this.gl.deleteProgram(this.presentProgram);
    if (this.cachedTileProgram) this.gl.deleteProgram(this.cachedTileProgram);
    if (this.shadow) this.gl.deleteTexture(this.shadow); if (this.framebuffer) this.gl.deleteFramebuffer(this.framebuffer);
  }
}
