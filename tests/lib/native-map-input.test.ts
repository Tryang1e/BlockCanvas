import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import ts from "typescript";
import { cameraBasis, pixelsPerBlock, projectPoint, decodeChunkMesh, surfaceHeights, visibleSavedChunks, chunkHeightBounds, MESH_CACHE_BYTES, type ChunkMetadata, type SavedChunkSnapshot, type View3D } from "../../src/lib/native-map/client-3d.ts";
import { MeshGPUUpload, GPU_UPLOAD_BYTES_PER_FRAME } from "../../src/lib/native-map/gpu-mesh-upload.ts";
import { meshETag, matchesMeshETag } from "../../src/lib/native-map/mesh-http.ts";
import * as meshBatch from "../../src/lib/native-map/mesh-batch.ts";
import type { MeshBatchRequest, MeshBatchEntry } from "../../src/lib/native-map/mesh-batch.ts";
import * as meshBatchClient from "../../src/lib/native-map/mesh-batch-client.ts";
import { ProgressiveMapFrame } from "../../src/lib/native-map/progressive-frame.ts";
import { progressiveAllocationBytes, visibleDrawChunks, type MapDrawChunk } from "../../src/lib/native-map/map-graphics.ts";
import { cachedViewKey, chooseCachedView, planViewTiles, viewTileCoverage, viewTileTransform, terrainRasterSize, type CachedViewFrame, type ViewTileRect } from "../../src/lib/native-map/view-tile-cache.ts";
import * as quadInstances from "../../src/lib/native-map/quad-instances.ts";
import { MapViewSession } from "../../src/lib/native-map/view-session.ts";
import * as mapServiceStatus from "../../src/lib/native-map/service-status.ts";
import * as zoneMesh from "../../src/lib/native-map/zone-mesh.ts";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import type { MapExplorerCommand, MapExplorerState, MapSnapshot } from "../../src/lib/map-explorer.ts";
import type { CachedMesh, MeshCacheKey } from "../../src/lib/native-map/browser-mesh-cache.ts";

const compile = (source: string, jsx = false) => ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: jsx ? ts.JsxEmit.ReactJSX : undefined,
} }).outputText;
const mathCode = compile(readFileSync(new URL("../../src/lib/native-map/client-3d.ts", import.meta.url), "utf8"));
const orbitCode = compile(readFileSync(new URL("../../src/lib/native-map/orbit.ts", import.meta.url), "utf8"));
const zoneClientCode = compile(readFileSync(new URL("../../src/lib/native-map/zone-client.ts", import.meta.url), "utf8"));
const coverageCode = compile(readFileSync(new URL("../../src/lib/native-map/coverage-proof.ts", import.meta.url), "utf8"));
const savedPagesCode = compile(readFileSync(new URL("../../src/lib/native-map/saved-chunk-pages.ts", import.meta.url), "utf8"));
const requestQueueCode = compile(readFileSync(new URL("../../src/lib/native-map/client-request-queue.ts", import.meta.url), "utf8"));
// Expose the real scene only inside this VM; production exports and DOM bindings remain unchanged.
const sceneCode = compile(readFileSync(new URL("../../src/app/map/NativeMap3D.tsx", import.meta.url), "utf8") + "\nexport { NativeScene as TestNativeScene };", true);
type EventInput = { button?: number; pointerId?: number; clientX?: number; clientY?: number; altKey?: boolean; deltaY?: number; deltaMode?: number; key?: string };
type EventValue = EventInput & { prevented: boolean; preventDefault(): void };
type Scene = { command(command: MapExplorerCommand): void; updateSnapshot(): void; dispose(): void };
type SharedMeshCache = Map<string, { key: MeshCacheKey; value: CachedMesh }>;
const cacheId = (key: MeshCacheKey) => JSON.stringify([key.scope, key.world, key.x, key.z, key.assetsRevision, ...(key.pageRevision ? [key.pageRevision] : [])]);

function harness(initial: Partial<View3D> = {}, options: { readyMeshes?: boolean; reducedMotion?: boolean; unavailable?: boolean; gpuOutOfMemory?: boolean; oldSavedIndex?: boolean; conditionalMeshes?: boolean; deferNotModified?: boolean; sharedCache?: SharedMeshCache; cacheScope?: string; responseScope?: string | null; meshStatus?: number; metadata?: boolean; strongResponseETag?: boolean; batchSize?: number; decompressionStream?: boolean; zones?: boolean; nativeCodecDelayMs?: number; instances?: boolean } = {}) {
  const listeners = new Map<string, Set<(event: EventValue) => void>>(), captured = new Set<number>();
  let resize: ((entries: unknown[]) => void) | undefined;
  const frames = new Map<number, () => void>(), timers = new Map<number, () => void>();
  const deadlines = new Map<number, { at: number; interval: number }>();
  let nextId = 1, disconnects = 0, selected = 0, programsDeleted = 0, fetches = 0, aborted = 0, bitmapCreated = 0, bitmapClosed = 0, now = 1000, drawn = 0, gpuDeleted = 0;
  let savedChunks = [[0, 0], [1, 0], [-1, 0]];
  let manifestStatus = options.unavailable ? 503 : 200;
  let manifestRetryAfter: string | null = null, manifestIssue: string | null = null, malformedManifest = false;
  let deferManifest = false;
  const deferredManifests: (() => void)[] = [];
  let meshBodies = 0, meshRevision = options.metadata || options.batchSize || options.zones ? "b".repeat(64) : "mesh-v2", meshHeight = 65, message = "", meshVertexCount = 4, meshTimestamp = 123;
  let assetsRevision = options.metadata || options.batchSize || options.zones ? "a".repeat(64) : "assets-test", metadataAssetsRevision = assetsRevision, metadataScope = options.cacheScope;
  let metadataRevision: string | undefined, metadataHeights: [number, number] = [64, 65];
  let metadataEnabled = !!options.metadata, deferSelection = false;
  const deferredSelections: (() => void)[] = [];
  let graphicsBytes = 0, deferDecode = false, deferCachePut = false;
  const deferredDecodes: (() => void)[] = [];
  const deferredCachePuts: (() => void)[] = [], chunkRevisions = new Map<string, string>(), chunkVertexCounts = new Map<string, number>();
  const batchRequests: MeshBatchRequest[] = [], batchChunkStatuses = new Map<string, MeshBatchEntry["status"]>();
  const nativeCodecJobs = new Set<Promise<ArrayBuffer>>();
  const zoneRequests: { world: string; zones: { x: number; z: number }[] }[] = [], zonePages = new Map<string, Uint8Array>();
  const missingZones = new Set<string>();
  const deferredZonePages: (() => void)[] = [];
  let deferZonePage = false, zonePageStatus = 200;
  let deferFirstAlphaPage = false, heldAlphaPage = false;
  let sourceRevision = "c".repeat(64), sourceSequence = 100, coverageStatus = 200, coverageRequests = 0;
  let coverageIssue: string | null = null, coverageRetryAfter = "1";
  let progressiveBytes = 0, progressiveBegins = 0, progressiveResets = 0, progressiveHides = 0, progressiveResolves = 0;
  let progressiveTiles = 1, progressiveTile = 0;
  const cachedViews = new Map<string, { frame: CachedViewFrame; tiles: ViewTileRect[]; count: number }>();
  let progressPreview: { frame: CachedViewFrame; tiles: ViewTileRect[]; count: number } | null = null;
  let progressPreviewCaptures = 0, progressPreviewHits = 0;
  const progressPreviewBytes = () => progressPreview?.tiles.reduce((bytes, tile) => bytes + tile.width * tile.height * 4, 0) || 0;
  let viewCacheHits = 0, viewCacheCaptures = 0, viewCacheClears = 0, viewCacheFullHits = 0;
  const viewCacheBytes = () => progressPreviewBytes() + [...cachedViews.values()].reduce((sum, value) => sum + value.tiles.reduce((bytes, tile) => bytes + tile.width * tile.height * 4, 0), 0);
  const progressiveMaterials = new Map<string, { x: number; z: number; vao: unknown; count: number; instances?: quadInstances.QuadGPUInstances }>();
  const progressiveAlpha: { x: number; z: number }[] = [];
  const bumpSource = () => { sourceRevision = (++sourceSequence).toString(16).padStart(64, "0"); };
  const deferredBatches: (() => void)[] = [];
  let deferBatch = false, batchResponseWorld: string | undefined;
  let batchFault: "length" | "body" | "gzip" | undefined, batchBodyCancels = 0;
  let batchWirePayloadBytes = 0, batchRawPayloadBytes = 0;
  let meshStatus = options.meshStatus ?? 200, responseScope = options.responseScope === undefined ? options.cacheScope : options.responseScope;
  let cacheHits = 0, cacheDeletes = 0, selections = 0, renderFrames = 0, gpuCreated = 0, zoneDecodes = 0;
  let drawnChunks: { x: number; z: number; vao: unknown; instances?: quadInstances.QuadGPUInstances }[] = [];
  let frameNumber = 0, buffersCreated = 0, buffersDeleted = 0;
  const uploadFrames = new Map<number, number>(), deletedVAOs: unknown[] = [], deletedBuffers: unknown[] = [];
  const selectionMetadata: (readonly ChunkMetadata[] | undefined)[] = [];
  const deferredNotModified: (() => void)[] = [];
  const requests: { url: string; signal: AbortSignal; etag: string | null }[] = [];
  const noOp = () => {};
  const meshBuffer = (x: number, z: number) => {
    const vertexCount = chunkVertexCounts.get(x + ":" + z) ?? meshVertexCount;
    const bytes = new ArrayBuffer(64 + vertexCount * 64 + 6 * 4), header = new DataView(bytes);
    header.setUint32(0, 0x324d4342, true); header.setUint32(4, 2, true); header.setUint32(8, vertexCount, true); header.setUint32(12, 6, true);
    header.setInt32(16, x, true); header.setInt32(20, z, true);
    header.setFloat32(24, 64, true); header.setFloat32(28, meshHeight, true); header.setFloat32(32, meshHeight, true); header.setFloat64(40, meshTimestamp, true);
    const vertices = new Float32Array(bytes, 64, vertexCount * 16), points = [[0,0], [0,16], [16,16], [16,0]];
    for (let i = 0; i < vertexCount; i++) {
      const point = points[i % 4];
      vertices.set([point[0],meshHeight,point[1],0,1,0,1,1,1,point[0],point[1],0,0,1,1,0], i*16);
    }
    new Uint32Array(bytes, 64 + vertexCount * 64, 6).set([0,1,2,0,2,3]);
    return bytes;
  };
  const gl = new Proxy({
    createProgram: () => ({}), createShader: () => ({}), getShaderParameter: () => true,
    getProgramParameter: () => true, getUniformLocation: () => ({}), getError: () => options.gpuOutOfMemory ? 0x505 : 0,
    getParameter: () => options.instances ? 16 : 0,
    deleteProgram: () => { programsDeleted++; },
    createVertexArray: () => ({ id: ++gpuCreated }), createBuffer: () => ({ id: ++buffersCreated }),
    deleteVertexArray: (vao: unknown) => { gpuDeleted++; deletedVAOs.push(vao); },
    deleteBuffer: (buffer: unknown) => { buffersDeleted++; deletedBuffers.push(buffer); },
    bufferSubData: (_target: number, _offset: number, data: Uint8Array) => { uploadFrames.set(frameNumber, (uploadFrames.get(frameNumber) || 0) + data.byteLength); },
    NO_ERROR: 0, ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, FLOAT: 0x1406,
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x100, OUT_OF_MEMORY: 0x505,
  } as Record<string, unknown>, { get(target, name: string) { return target[name] ?? noOp; } });
  const context2d = new Proxy({} as Record<string, unknown>, { get(target, name: string) { return target[name] ?? noOp; } });
  const bounds = { left: 100, top: 40, width: 800, height: 600 };
  const canvas = {
    width: 0, height: 0, getContext: () => gl, getBoundingClientRect: () => bounds, focus: noOp,
    setPointerCapture: (id: number) => { captured.add(id); },
    hasPointerCapture: (id: number) => captured.has(id), releasePointerCapture: (id: number) => { captured.delete(id); },
    addEventListener: (name: string, handler: (event: EventValue) => void) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name)!.add(handler); },
    removeEventListener: (name: string, handler: (event: EventValue) => void) => { listeners.get(name)?.delete(handler); },
  };
  const overlay = { width: 0, height: 0, getContext: () => context2d };
  const snapshot: MapSnapshot = { worlds: [{ name: "plotworld", title: "Plots", maps: [{ name: "isometric", title: "3D" }, { name: "surface", title: "Top" }], center: { x: 0, y: 64, z: 0 }, time: 6000 }], players: [], playersAvailable: false, updatedAt: 123, cacheScope: options.cacheScope };
  let state: MapExplorerState | undefined;
  const latest = { snapshot, onState: (value: MapExplorerState) => { state = value; },
    plots: [{ id: "0;0", world: "plotworld", status: "empty", owner: "", price: 0, minX: -10, minZ: -10, maxX: 10, maxZ: 10 }],
    onPlotSelect: () => { selected++; },
  };
  const mathExports = {};
  runInNewContext(mathCode, { exports: mathExports, Float32Array, Uint32Array, DataView, ArrayBuffer });
  const orbitExports = {};
  runInNewContext(orbitCode, { exports: orbitExports });
  const exports: { TestNativeScene?: new (...args: unknown[]) => Scene } = {}, zoneExports = {}, coverageExports = {}, savedPagesExports = {}, requestQueueExports = {};
  const environment = {
    exports, console, process: { env: { NODE_ENV: "production" } }, Float32Array, Uint32Array, Uint8Array, DataView, ArrayBuffer, AbortController, AbortSignal, Blob, TextEncoder, TextDecoder, Headers, DOMException,
    ...(options.decompressionStream === false ? {} : { DecompressionStream }),
    Date: class extends Date { static now() { return now; } },
    createImageBitmap: async () => { bitmapCreated++; return { width: 512, height: 512, close: () => { bitmapClosed++; } }; },
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: !!options.reducedMotion }), addEventListener: canvas.addEventListener, removeEventListener: canvas.removeEventListener },
    document: { hidden: false, addEventListener: canvas.addEventListener, removeEventListener: canvas.removeEventListener }, performance: { now: () => now },
    requestAnimationFrame: (callback: () => void) => { const id = nextId++; frames.set(id, callback); return id; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
    setTimeout: (callback: () => void, delay = 0) => { const id = nextId++; timers.set(id, callback); deadlines.set(id, { at: now + delay, interval: 0 }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); deadlines.delete(id); },
    setInterval: (callback: () => void, delay: number) => { const id = nextId++; timers.set(id, callback); deadlines.set(id, { at: now + delay, interval: delay }); return id; },
    clearInterval: (id: number) => { timers.delete(id); deadlines.delete(id); },
    ResizeObserver: class {
      private callback: (entries: unknown[]) => void;
      constructor(callback: (entries: unknown[]) => void) { this.callback = callback; resize = callback; }
      observe() { this.callback([{ contentRect: { width: 800, height: 600 } }]); }
      disconnect() { disconnects++; }
    },
    fetch: (url: string, input: { signal: AbortSignal; headers?: HeadersInit; method?: string; body?: string }) => {
      fetches++;
      const etag = new Headers(input.headers).get("If-None-Match");
      requests.push({ url, signal: input.signal, etag });
      if (url.startsWith("/api/map/coverage?")) {
        coverageRequests++;
        if (coverageStatus !== 200) return Promise.resolve(new Response(null, { status: coverageStatus, headers: { "Retry-After": coverageRetryAfter,
          ...(coverageIssue ? { "X-Map-Service-Error": coverageIssue } : {}) } }));
        const world = new URL(url, "https://example.invalid").searchParams.get("world");
        const xs = savedChunks.map(([x]) => x), zs = savedChunks.map(([, z]) => z);
        const regionBounds = savedChunks.length ? { minX: Math.floor(Math.min(...xs) / 32) * 32, maxX: Math.floor(Math.max(...xs) / 32) * 32 + 31,
          minZ: Math.floor(Math.min(...zs) / 32) * 32, maxZ: Math.floor(Math.max(...zs) / 32) * 32 + 31 } : null;
        return Promise.resolve(Response.json({ version: 1, available: true, world, cacheScope: latest.snapshot.cacheScope,
          assetsRevision, sourceRevision, checkedAt: now, serverNow: now, expiresAt: now + 90_000, rechecking: false, regionBounds }));
      }
      if (url.startsWith("/api/map/chunks?")) {
        const query = new URL(url, "https://example.invalid").searchParams;
        const bounds = { minX:Number(query.get("minX")), maxX:Number(query.get("maxX")), minZ:Number(query.get("minZ")), maxZ:Number(query.get("maxZ")) };
        const chunks = savedChunks.filter(([x,z]) => x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ);
        const response = () => Response.json({ source:malformedManifest ? "loaded" : "saved", bounds, available: manifestStatus === 200, updatedAt: options.oldSavedIndex ? 0 : now,
          chunks, cacheScope: metadataScope,
          ...(query.get("sourceRevision") === sourceRevision ? { sourceRevision, assetsRevision } : {}),
          ...(options.batchSize ? { batchSize: options.batchSize } : {}),
          ...(options.zones ? { zoneSize: 2 } : {}),
          ...(metadataEnabled ? { metadata: chunks.map(([x, z]) => [x, z, ...metadataHeights, metadataRevision ?? chunkRevisions.get(`${x}:${z}`) ?? meshRevision]), assetsRevision: metadataAssetsRevision, cacheScope: metadataScope } : {}),
          bytesPerSecond:4194304, concurrency:2 }, { status:manifestStatus, headers: {
            ...(manifestRetryAfter === null ? {} : { "Retry-After": manifestRetryAfter }),
            ...(manifestIssue === null ? {} : { "X-Map-Service-Error": manifestIssue }),
          } });
        return deferManifest ? new Promise<Response>(resolve => deferredManifests.push(() => resolve(response()))) : Promise.resolve(response());
      }
      if (options.zones && url === "/api/map/zones") {
        const request = JSON.parse(input.body!) as { world: string; zones: { x: number; z: number }[]; sourceRevision?: string }; zoneRequests.push(request);
        const zones = request.zones.map(({ x, z }) => {
          if (missingZones.has(`${x}:${z}`)) return { x, z, status: "missing" };
          const members = savedChunks.filter(([cx, cz]) => Math.floor(cx / 2) === x && Math.floor(cz / 2) === z).map(([cx, cz]) => {
            const buffer = meshBuffer(cx, cz); return { revision: geometryRevision(buffer), buffer };
          });
          const built = encodeZonePages({ zoneX: x, zoneZ: z, assetsRevision, members });
          for (const page of built.pages) zonePages.set(page.revision, page.bytes);
          return { x, z, status: members.length ? "ready" : "missing", revision: built.revision, members: built.members,
            pages: built.pages.map(page => ({ revision: page.revision, bytes: page.bytes.byteLength, slots: page.slots })) };
        });
        return Promise.resolve(Response.json({ version: 1, world: request.world, cacheScope: responseScope, assetsRevision, zones,
          ...(request.sourceRevision === sourceRevision ? { sourceRevision } : {}) }, { headers: { "X-Map-Cache-Scope": responseScope || "" } }));
      }
      if (options.zones && url.startsWith("/api/map/zones/")) {
        const revision = url.split("/").at(-1)!, bytes = zonePages.get(revision);
        const response = () => {
          if (zonePageStatus !== 200 || !bytes) return new Response(null, { status: zonePageStatus !== 200 ? zonePageStatus : 409, headers: { "X-Map-Cache-Scope": responseScope || "", "Retry-After": "1" } });
          meshBodies++;
          return new Response(Uint8Array.from(bytes), { headers: { "Content-Type": "application/vnd.blockcanvas.zone", "Content-Length": String(bytes.length), "X-Map-Decoded-Length": String(bytes.length),
            "X-Map-Cache-Scope": responseScope || "", "X-Map-Assets-Revision": assetsRevision, "X-Map-Revision": revision } });
        };
        const holdAlpha = deferFirstAlphaPage && !heldAlphaPage && (scene as Scene & { progressive: ProgressiveMapFrame }).progressive.phase === "transparent";
        if (holdAlpha) heldAlphaPage = true;
        if (!deferZonePage && !holdAlpha) return Promise.resolve(response());
        return new Promise((resolve, reject) => {
          deferredZonePages.push(() => resolve(response()));
          input.signal.addEventListener("abort", () => { aborted++; reject(new Error("aborted")); }, { once: true });
        });
      }
      if (options.readyMeshes && url === "/api/map/mesh-batch") {
        assert.equal(input.method, "POST");
        assert.equal(new Headers(input.headers).get("Content-Type"), "application/json");
        const request: MeshBatchRequest = JSON.parse(input.body!);
        batchRequests.push(request);
        const encoding = request.encoding ?? "identity";
        if (meshStatus !== 200) return Promise.resolve(new Response(null, { status: meshStatus }));
        const bodies: Uint8Array[] = [];
        const entries: MeshBatchEntry[] = request.chunks.map(chunk => {
          const revision = chunkRevisions.get(`${chunk.x}:${chunk.z}`) ?? meshRevision;
          const status = batchChunkStatuses.get(`${chunk.x}:${chunk.z}`) ??
            (options.conditionalMeshes && chunk.revision === revision && chunk.assetsRevision === assetsRevision ? "not-modified" : "ready");
          let bytes = 0, wireBytes = 0;
          if (status === "ready") {
            const raw = new Uint8Array(meshBuffer(chunk.x, chunk.z)), body = encoding === "gzip" ? gzipSync(raw) : raw;
            if (batchFault === "gzip" && encoding === "gzip") body[0] = 0;
            bodies.push(body); bytes = raw.byteLength; wireBytes = body.byteLength; meshBodies++;
            batchWirePayloadBytes += wireBytes; batchRawPayloadBytes += bytes;
          }
          return { x: chunk.x, z: chunk.z, status, bytes, wireBytes, encoding,
            ...(["ready", "not-modified"].includes(status) ? { revision } : {}),
            ...(["queued", "busy", "error"].includes(status) ? { retryAfter: 1 } : {}) };
        });
        const prefix = meshBatch.encodeMeshBatchHeader({ version: 2, world: batchResponseWorld ?? request.world, cacheScope: responseScope || "", assetsRevision, entries });
        const body = new Uint8Array(prefix.byteLength + bodies.reduce((sum, part) => sum + part.byteLength, 0));
        body.set(prefix); let offset = prefix.byteLength;
        for (const part of bodies) { body.set(part, offset); offset += part.byteLength; }
        if (batchFault === "body") body[0] = 0;
        const response = () => new Response(batchFault === "length" ? new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(body); },
          cancel() { batchBodyCancels++; },
        }) : body, { headers: { "Content-Type": "application/vnd.blockcanvas.mesh-batch", "X-Map-Cache-Scope": responseScope || "", "X-Map-Assets-Revision": assetsRevision,
          "Content-Length": String(batchFault === "length" ? meshBatch.MAX_ENCODED_BATCH_BYTES + 1 : body.byteLength) } });
        if (!deferBatch) return Promise.resolve(response());
        return new Promise((resolve, reject) => {
          deferredBatches.push(() => resolve(response()));
          input.signal.addEventListener("abort", () => { aborted++; reject(new Error("aborted")); }, { once: true });
        });
      }
      if (options.readyMeshes && url.includes("/mesh/")) {
        if (meshStatus !== 200) return Promise.resolve(new Response(null, { status: meshStatus }));
        const coordinates = url.split("/").slice(-2).map(Number), revision = chunkRevisions.get(coordinates.join(":")) ?? meshRevision;
        const currentTag = options.strongResponseETag ? meshETag(assetsRevision, revision).slice(2) : meshETag(assetsRevision, revision);
        const scopeHeader = responseScope ? { "X-Map-Cache-Scope": responseScope } : {};
        if (options.conditionalMeshes && matchesMeshETag(etag, assetsRevision, revision)) {
          const response = () => new Response(null, { status:304, headers:{ ETag:currentTag, ...scopeHeader } });
          return options.deferNotModified ? new Promise(resolve => deferredNotModified.push(() => resolve(response()))) : Promise.resolve(response());
        }
        meshBodies++;
        const bytes = meshBuffer(coordinates[0], coordinates[1]);
        return Promise.resolve(new Response(bytes, { headers: { "Content-Type": "application/vnd.blockcanvas.mesh", "X-Map-Revision": revision, "X-Map-Assets-Revision": assetsRevision, ETag:currentTag, ...scopeHeader } }));
      }
      return new Promise((_resolve, reject) => input.signal.addEventListener("abort", () => { aborted++; reject(new Error("aborted")); }, { once: true }));
    },
    require(name: string) {
      if (name === "@/lib/native-map/client-request-queue") return requestQueueExports;
      if (name === "@/lib/native-map/service-status") return mapServiceStatus;
      if (name === "@/lib/native-map/quad-instances") return quadInstances;
      if (name === "@/lib/native-map/saved-chunk-pages") return savedPagesExports;
      if (name === "@/lib/native-map/coverage-proof") return coverageExports;
      if (name === "@/lib/native-map/progressive-frame") return { ProgressiveMapFrame };
      if (name === "react") return { forwardRef: (render: unknown) => render };
      if (name === "react/jsx-runtime") return { jsx: noOp, jsxs: noOp };
      if (name === "@/lib/native-map/client-3d") return mathExports;
      if (name === "@/lib/native-map/orbit") return orbitExports;
      if (name === "@/lib/native-map/gpu-mesh-upload") return { MeshGPUUpload, GPU_UPLOAD_BYTES_PER_FRAME };
      if (name === "@/lib/native-map/mesh-http") return { meshETag, matchesMeshETag };
      if (name === "@/lib/native-map/mesh-batch") return meshBatch;
      if (name === "@/lib/native-map/mesh-batch-client") return { ...meshBatchClient,
        decodeMeshBatchEntry: (...args: Parameters<typeof meshBatchClient.decodeMeshBatchEntry>) => {
          // DecompressionStream uses real native work; it cannot follow the scene's fake clock.
          const job = options.nativeCodecDelayMs ? new Promise<void>(resolve => setTimeout(resolve, options.nativeCodecDelayMs))
            .then(() => meshBatchClient.decodeMeshBatchEntry(...args)) : meshBatchClient.decodeMeshBatchEntry(...args);
          nativeCodecJobs.add(job);
          void job.then(() => nativeCodecJobs.delete(job), () => nativeCodecJobs.delete(job));
          return job;
        },
      };
      if (name === "@/lib/native-map/zone-client") return zoneExports;
      if (name === "@/lib/native-map/view-session") return { MapViewSession };
      if (name === "@/lib/native-map/view-tile-cache") return { terrainRasterSize };
      if (name === "@/lib/native-map/browser-mesh-cache") return { BrowserMeshCache: class {
        closed = false;
        async getRevision(key: MeshCacheKey) {
          return !this.closed ? options.sharedCache?.get(cacheId(key))?.value.revision ?? null : null;
        }
        async getRevisions(keys: readonly MeshCacheKey[]) {
          return keys.map(key => !this.closed ? options.sharedCache?.get(cacheId(key))?.value.revision ?? null : null);
        }
        async get(key: MeshCacheKey) {
          const entry = !this.closed && options.sharedCache?.get(cacheId(key));
          if (!entry) return null;
          cacheHits++;
          return { revision: entry.value.revision, buffer: entry.value.buffer.slice(0) };
        }
        async put(key: MeshCacheKey, value: CachedMesh) {
          if (deferCachePut) await new Promise<void>(resolve => deferredCachePuts.push(resolve));
          if (!this.closed) options.sharedCache?.set(cacheId(key), { key: { ...key }, value: { revision: value.revision, buffer: value.buffer.slice(0) } });
        }
        async delete(key: MeshCacheKey) { if (options.sharedCache?.delete(cacheId(key))) cacheDeletes++; }
        async deleteWorld(scope: string, world: string) {
          for (const [id, entry] of options.sharedCache ?? []) if (entry.key.scope === scope && entry.key.world === world) {
            options.sharedCache!.delete(id); cacheDeletes++;
          }
        }
        close() { this.closed = true; }
      } };
      if (name === "@/lib/native-map/mesh-processing") return { MapMeshProcessor: class {
        chunks: [number, number][] = [];
        metadata: readonly ChunkMetadata[] = [];
        setChunks(chunks: [number, number][], metadata?: readonly ChunkMetadata[]) { this.chunks = chunks; this.metadata = metadata || []; selectionMetadata.push(metadata); }
        updateHeights(metadata: readonly ChunkMetadata[]) {
          const merged = new Map(this.metadata.map(entry => [`${entry[0]}:${entry[1]}`, entry]));
          const changed = metadata.some(entry => {
            const old = merged.get(`${entry[0]}:${entry[1]}`);
            return !old || old[2] !== entry[2] || old[3] !== entry[3];
          });
          for (const entry of metadata) merged.set(`${entry[0]}:${entry[1]}`, entry);
          this.metadata = [...merged.values()];
          return changed;
        }
        async select(view: View3D, width: number, height: number) {
          selections++;
          const result = new Float64Array(visibleSavedChunks(view, width, height, this.chunks, chunkHeightBounds(this.metadata)).flatMap(({ x, z, distance }) => [x, z, distance]));
          if (deferSelection) await new Promise<void>(resolve => deferredSelections.push(resolve));
          return result;
        }
        async decode(buffer: ArrayBuffer) {
          if (deferDecode) await new Promise<void>(resolve => deferredDecodes.push(resolve));
          const mesh = decodeChunkMesh(buffer);
          if (options.instances) mesh.quads = quadInstances.packQuadInstances(mesh);
          return { mesh, heights: surfaceHeights(mesh) };
        }
        async decodeZone(buffer: ArrayBuffer) {
          zoneDecodes++;
          if (deferDecode) await new Promise<void>(resolve => deferredDecodes.push(resolve));
          const page = zoneMesh.decodeZonePage(buffer);
          if (options.instances) page.quads = quadInstances.packQuadInstances(page);
          return page;
        }
        dispose() {}
      } };
      if (name === "@/lib/native-map/map-graphics") return { progressiveAllocationBytes, MapGraphics: class {
        state = "ready"; missingTextures = 0;
        private epoch = "";
        private transparent = false;
        private resolved = false;
        private projection: { view: View3D; width: number; height: number } | null = null;
        get progressiveTileIndex() { return progressiveTile; }
        get progressiveTileCount() { return progressiveTiles; }
        get bytes() { return graphicsBytes + progressiveBytes + viewCacheBytes(); }
        get viewCacheBytes() { return viewCacheBytes(); }
        get viewCachePending() { return false; }
        get viewCacheStats() { return { hits: viewCacheHits, captures: viewCacheCaptures, tiles: [...cachedViews.values()].reduce((n, value) => n + value.tiles.length, 0),
          previewBytes: progressPreviewBytes(), previewTiles: progressPreview?.tiles.length || 0, previewHits: progressPreviewHits }; }
        clearViewCache() { cachedViews.clear(); progressPreview = null; viewCacheClears++; }
        trimViewCache(maxBytes: number) {
          for (const key of cachedViews.keys()) { if (viewCacheBytes() <= maxBytes) break; cachedViews.delete(key); }
          if (viewCacheBytes() > maxBytes) progressPreview = null;
        }
        cacheCompletedView(frame: CachedViewFrame, maxBytes: number) {
          progressPreview = null;
          const key = cachedViewKey(frame);
          if (cachedViews.has(key)) return true;
          const tiles = planViewTiles(frame.pixelWidth, frame.pixelHeight, maxBytes);
          if (!tiles.length) return false;
          const bytes = tiles.reduce((n, tile) => n + tile.width * tile.height * 4, 0);
          this.trimViewCache(Math.max(0, maxBytes - bytes));
          cachedViews.set(key, { frame: { ...frame, view: { ...frame.view } }, tiles, count: drawn }); viewCacheCaptures++;
          return true;
        }
        cacheProgressView(frame: CachedViewFrame, maxBytes: number) {
          if (!this.epoch || !this.resolved || this.transparent || progressiveTile > 0) return false;
          const tiles = planViewTiles(frame.pixelWidth, frame.pixelHeight, Math.min(4 * 1024 * 1024, maxBytes));
          if (!tiles.length) return false;
          const bytes = tiles.reduce((total, tile) => total + tile.width * tile.height * 4, 0);
          progressPreview = null; this.trimViewCache(Math.max(0, maxBytes - bytes));
          progressPreview = { frame: { ...frame, view: { ...frame.view } }, tiles, count: progressiveMaterials.size };
          progressPreviewCaptures++; return true;
        }
        drawCachedView(frame: CachedViewFrame, _now: number, requireFull = true) {
          const entry = chooseCachedView([...cachedViews.values()], frame);
          if (!entry || requireFull && viewTileCoverage(entry.tiles, entry.frame, frame) < 1 - 1e-9) return false;
          viewCacheHits++; if (requireFull) viewCacheFullHits++;
          drawn = entry.count; return true;
        }
        blendCachedView() { return false; }
        get revision() { return assetsRevision; }
        ensureAssets() {}
        invalidateDrawingBuffer() { this.resetProgressive(); }
        invalidateFrame() { this.resetProgressive(); this.clearViewCache(); }
        invalidateAssets() { this.resetProgressive(); this.clearViewCache(); this.state = "pending"; }
        beginProgressive(input: { key: string; view: View3D; width: number; height: number; pixelWidth: number; pixelHeight: number; maxBytes: number; maxAllocationBytes?: number }) {
          if (this.epoch === input.key) return false;
          this.resetProgressive(); const bytes = progressiveAllocationBytes(input.pixelWidth, input.pixelHeight, Math.min(input.maxBytes - graphicsBytes - viewCacheBytes(), input.maxAllocationBytes ?? Infinity));
          if (graphicsBytes + viewCacheBytes() + bytes > input.maxBytes) throw new Error("Progressive mock exceeds graphics budget");
          this.epoch = input.key; this.projection = { view: { ...input.view }, width: input.width, height: input.height }; progressiveBytes = bytes; progressiveBegins++; return true;
        }
        advanceProgressiveTile() {
          if (progressiveTile + 1 >= progressiveTiles) return false;
          progressiveTile++; this.transparent = false; this.resolved = false; progressiveMaterials.clear(); progressiveAlpha.length = 0;
          return true;
        }
        appendProgressiveOpaque(chunks: MapDrawChunk[]) {
          assert.equal(this.transparent, false); assert.ok(chunks.reduce((sum, chunk) => sum + chunk.count * 2, 0) <= 12_000_000);
          this.resolved = false;
          // Real progressive rendering retains offscreen casters in shadow depth,
          // but clips them out of the material/color framebuffer.
          assert.ok(this.projection);
          for (const chunk of visibleDrawChunks(this.projection.view, this.projection.width, this.projection.height, chunks)) progressiveMaterials.set(`${chunk.x}:${chunk.z}`, { ...chunk });
        }
        resolveProgressive() { assert.equal(this.transparent, false); this.resolved = true; progressiveResolves++; }
        reopenProgressiveOpaque() { this.transparent = false; progressiveAlpha.length = 0; }
        appendProgressiveTransparent(chunks: { x: number; z: number; count: number }[]) {
          assert.ok(chunks.reduce((sum, chunk) => sum + chunk.count, 0) <= 12_000_000);
          this.transparent = true; progressiveAlpha.push(...chunks.map(({ x, z }) => ({ x, z })));
        }
        presentProgressive() { assert.equal(this.resolved, true, "The working tile must resolve even while its first page is still pending"); renderFrames++; drawn = progressiveMaterials.size; drawnChunks = [...progressiveMaterials.values()]; }
        hideProgressive() { progressiveHides++; drawn = 0; drawnChunks = []; }
        resetProgressive() { if (this.epoch) progressiveResets++; this.epoch = ""; progressiveBytes = 0; progressiveTile = 0; this.transparent = false; progressiveMaterials.clear(); progressiveAlpha.length = 0; }
        draw(_view: unknown, _w: unknown, _h: unknown, _pw: unknown, _ph: unknown, _light: unknown, chunks: { x: number; z: number; vao: unknown }[], preview?: { frame: CachedViewFrame; now: number }) {
          this.resetProgressive();
          if (preview && progressPreview && viewTileTransform(progressPreview.frame, preview.frame)) progressPreviewHits++;
          renderFrames++; drawn = chunks.length; drawnChunks = chunks.map(chunk => ({ ...chunk }));
        }
        dispose() { this.resetProgressive(); this.clearViewCache(); programsDeleted++; }
      } };
      if (name.endsWith(".module.css")) return {};
      throw new Error(`Unexpected scene dependency ${name}`);
    },
  };
  runInNewContext(requestQueueCode, { ...environment, exports: requestQueueExports, Math: Object.assign(Object.create(Math), { random: () => 0 }) });
  runInNewContext(coverageCode, { ...environment, exports: coverageExports });
  runInNewContext(savedPagesCode, { ...environment, exports: savedPagesExports, require(name: string) {
    if (name === "./client-3d") return mathExports;
    if (name === "./coverage-proof") return coverageExports;
    throw new Error(`Unexpected saved pages dependency ${name}`);
  } });
  runInNewContext(zoneClientCode, { ...environment, exports: zoneExports, require(name: string) {
    if (name === "./client-request-queue") return requestQueueExports;
    if (name === "./service-status") return mapServiceStatus;
    if (name === "./client-3d") return mathExports;
    if (name === "./zone-mesh") return zoneMesh;
    if (name === "./coverage-proof") return coverageExports;
    throw new Error(`Unexpected zone client dependency ${name}`);
  } });
  runInNewContext(sceneCode, environment);
  const scene = new exports.TestNativeScene!(canvas, overlay, {}, () => latest,
    { world: "plotworld", x: 0, y: 64, z: 0, zoom: 4, yaw: 45, pitch: 55, map: "isometric", ...initial }, (value:string) => { message=value; });
  function dispatch(name: string, fields: EventInput = {}) {
    now += 16;
    const event: EventValue = { button: 0, pointerId: 1, clientX: 500, clientY: 340, altKey: false, deltaY: 0, deltaMode: 0,
      ...fields, prevented: false, preventDefault() { this.prevented = true; } };
    for (const handler of listeners.get(name) || []) handler(event);
    return event;
  }
  const current = () => { scene.command({ action: "sync" }); assert.ok(state); return state!; };
  const frame = () => { frameNumber++; const entries = [...frames]; frames.clear(); for (const [, callback] of entries) callback(); };
  const runTimers = () => {
    for (const [id, deadline] of [...deadlines]) if (deadline.at <= now && timers.has(id)) {
      const callback = timers.get(id)!;
      if (deadline.interval) deadlines.set(id, { ...deadline, at: now + deadline.interval });
      else { deadlines.delete(id); timers.delete(id); }
      callback();
    }
  };
  const waitForNativeCodecs = async () => {
    if (!nativeCodecJobs.size) return;
    // Native compression follows real wall time, not this scene's fake clock.
    // Do not consume authorization leases while libuv is still processing bytes.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.allSettled([...nativeCodecJobs]), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Native mesh decoding did not settle within five seconds")), 5000);
      })]);
    } finally { if (timeout) clearTimeout(timeout); }
    await new Promise(resolve => setImmediate(resolve));
  };
  // Drain Promise/stream/worker continuations and the frames they schedule without
  // advancing retry deadlines. Future timers only run when the fake clock advances.
  const flush = async () => {
    for (let turn = 0; turn < 40; turn++) {
      runTimers(); frame();
      await new Promise(resolve => setImmediate(resolve));
      // Deliberately paused network, cache, worker and GPU work remain paused.
      await waitForNativeCodecs();
      if (!frames.size && ![...deadlines.values()].some(timer => timer.at <= now)) return;
    }
    assert.fail("Scene did not settle after 40 asynchronous frame turns");
  };
  const advance = (ms: number) => { now += ms; scene.command({ action: "sync" }); };
  const until = async (condition: () => boolean, label: string, timeout = 3000) => {
    const end = now + timeout;
    await flush();
    while (!condition() && now < end) { advance(100); await flush(); }
    assert.ok(condition(), `${label}; drawn=${drawn}, bodies=${meshBodies}, requests=${requests.length}, status=${message}`);
  };
  const revokeWorld = () => { latest.snapshot = { ...latest.snapshot, worlds: [] }; scene.updateSnapshot(); };
  const nextFrame = async () => { now += 16; runTimers(); frame(); await new Promise(resolve => setImmediate(resolve)); await waitForNativeCodecs(); };
  const untilFrame = async (condition: () => boolean, label: string) => {
    for (let turn = 0; turn < 100 && !condition(); turn++) await nextFrame();
    assert.ok(condition(), label);
  };
  return { setManifestStatus:(value:number,retryAfter:string|null=null,issue:string|null=null) => { manifestStatus=value; manifestRetryAfter=retryAfter; manifestIssue=issue; },
    raster: () => ({ terrain: [canvas.width, canvas.height], overlay: [overlay.width, overlay.height] }),
    setPixelRatio: (ratio: number) => { environment.window.devicePixelRatio = ratio; scene.command({ action: "sync" }); },
    setHidden: (hidden: boolean) => { environment.document.hidden = hidden; dispatch("visibilitychange"); },
    setVisible: (visible: boolean) => { resize?.([{ contentRect: { width: visible ? 800 : 0, height: visible ? 600 : 0 } }]); },
    setViewport: (width: number, height: number) => { Object.assign(bounds, { width, height }); resize?.([{ contentRect: { width, height } }]); },
    setMalformedManifest:() => { malformedManifest=true; }, scene, dispatch, current, frame, nextFrame, untilFrame, flush, until, captured, listeners, frames, timers, requests, revokeWorld, advance,
    setDeferredManifest: (value: boolean) => { deferManifest = value; },
    resolveManifests: () => { for (const resolve of deferredManifests.splice(0)) resolve(); },
    setSaved: (chunks: number[][]) => { savedChunks = chunks; bumpSource(); },
    setMeshRevision: (value: string) => { meshRevision = value; bumpSource(); },
    setMeshTimestamp: (value: number) => { meshTimestamp = value; bumpSource(); },
    setCoverageStatus: (value: number, issue: string | null = null, retryAfter = "1") => { coverageStatus = value; coverageIssue = issue; coverageRetryAfter = retryAfter; },
    setSourceRevision: (value: string) => { sourceRevision = value; },
    zoneRequests,
    setDeferredZonePage: (value: boolean) => { deferZonePage = value; },
    setDeferredFirstAlphaPage: (value: boolean) => { deferFirstAlphaPage = value; },
    resolveZonePages: () => { for (const resolve of deferredZonePages.splice(0)) resolve(); },
    setZonePageStatus: (value: number) => { zonePageStatus = value; },
    setMissingZone: (x: number, z: number) => { missingZones.add(`${x}:${z}`); bumpSource(); },
    setChunkRevision: (x: number, z: number, value: string) => { chunkRevisions.set(`${x}:${z}`, value); bumpSource(); },
    setMeshVertexCount: (value: number) => { meshVertexCount = value; bumpSource(); },
    setChunkVertexCount: (x: number, z: number, value: number) => { chunkVertexCounts.set(x + ":" + z, value); bumpSource(); },
    setGraphicsBytes: (value: number) => { graphicsBytes = value; },
    setResidentDrawCost: (count: number) => {
      const renderer = scene as Scene & { cache: Map<string, { gpu: { count: number } | null }>; frameDirty: boolean; redraw(): void };
      for (const chunk of renderer.cache.values()) if (chunk.gpu) chunk.gpu.count = count;
      renderer.frameDirty = true; renderer.redraw();
    },
    setProgressiveTiles: (value: number) => { progressiveTiles = value; },
    setDeferredDecode: (value: boolean) => { deferDecode = value; },
    resolveDecodes: () => { for (const resolve of deferredDecodes.splice(0)) resolve(); },
    setDeferredCachePut: (value: boolean) => { deferCachePut = value; },
    resolveCachePuts: () => { for (const resolve of deferredCachePuts.splice(0)) resolve(); },
    setAssetsRevision: (value: string) => { assetsRevision = value; },
    setMetadataEnabled: (value: boolean) => { metadataEnabled = value; },
    setDeferredSelection: (value: boolean) => { deferSelection = value; },
    resolveSelections: () => { for (const resolve of deferredSelections.splice(0)) resolve(); },
    setMetadata: (value: { assetsRevision?: string; scope?: string; revision?: string; heights?: [number, number] }) => {
      if (value.assetsRevision !== undefined) metadataAssetsRevision = value.assetsRevision;
      if (value.scope !== undefined) metadataScope = value.scope;
      if (value.revision !== undefined) metadataRevision = value.revision;
      if (value.heights !== undefined) metadataHeights = value.heights;
    },
    setMeshHeight: (value: number) => { meshHeight = value; bumpSource(); },
    setMeshStatus: (value: number) => { meshStatus = value; },
    batchRequests,
    setBatchChunkStatus: (x: number, z: number, status?: MeshBatchEntry["status"]) => { if (status) batchChunkStatuses.set(`${x}:${z}`, status); else batchChunkStatuses.delete(`${x}:${z}`); },
    setDeferredBatch: (value: boolean) => { deferBatch = value; },
    resolveBatches: () => { for (const resolve of deferredBatches.splice(0)) resolve(); },
    setBatchResponseWorld: (value: string) => { batchResponseWorld = value; },
    setBatchFault: (value: "length" | "body" | "gzip") => { batchFault = value; },
    setResponseScope: (value: string | null) => { responseScope = value; },
    setCacheScope: (value: string) => { if (!metadataEnabled) metadataScope = value; latest.snapshot = { ...latest.snapshot, cacheScope: value }; scene.updateSnapshot(); },
    addWorld: (name: string) => { latest.snapshot = { ...latest.snapshot, worlds: [...latest.snapshot.worlds, { ...snapshot.worlds[0], name }] }; scene.updateSnapshot(); },
    evictGPU: () => { (scene as Scene & { trimGPU(limit: number): void }).trimGPU(0); },
    resolveNotModified: () => { for (const resolve of deferredNotModified.splice(0)) resolve(); },
    stats: () => ({ selected, disconnects, programsDeleted, fetches, aborted, bitmapCreated, bitmapClosed, drawn, drawnChunks, gpuDeleted, gpuCreated, meshBodies, message, cacheHits, cacheDeletes, selections, renderFrames, now, frameNumber, uploadFrames, deletedVAOs, buffersCreated, buffersDeleted, deletedBuffers, selectionMetadata, deferredDecodes: deferredDecodes.length, deferredCachePuts: deferredCachePuts.length,
      memoryUsage: (scene as Scene & { memoryUsage(): number }).memoryUsage(),
      pendingMeshes: (scene as Scene & { pending: Map<string, unknown> }).pending.size,
      stagingMeshes: (scene as Scene & { uploading: unknown }).uploading ? 1 : 0,
      zonePending: (scene as Scene & { zonePending: Map<string, unknown> }).zonePending.size,
      zoneStaging: (scene as Scene & { zoneUploading: unknown }).zoneUploading ? 1 : 0,
      zoneDecodes, coverageRequests, progressiveBytes, progressiveBegins, progressiveResets, progressiveHides, progressiveResolves, progressiveTile, progressiveAlpha: [...progressiveAlpha], heldAlphaPage,
      viewCacheHits, viewCacheFullHits, viewCacheCaptures, viewCacheClears, viewCacheBytes: viewCacheBytes(), cachedViews: [...cachedViews.values()],
      progressPreviewCaptures, progressPreviewHits, progressPreviewBytes: progressPreviewBytes(), progressPreview,
      progressiveCaptured: (scene as Scene & { progressive: ProgressiveMapFrame }).progressive.capturedCount,
      progressivePhase: (scene as Scene & { progressive: ProgressiveMapFrame }).progressive.phase,
      zoneTargets: (scene as Scene & { zoneTargets: { x: number; z: number; foreground: boolean }[] }).zoneTargets,
      zoneOwners: [...(scene as Scene & { zoneOwners: Map<string, { bytes: number; references: number }> }).zoneOwners.values()],
      cached: [...(scene as Scene & { cache: Map<string, { gpu: { owner?: unknown; bytes: number; firstIndex?: number } | null }> }).cache.entries()],
      deferredSelections: deferredSelections.length,
      selectionKey: (scene as Scene & { selectionKey: string }).selectionKey,
      wanted: [...(scene as Scene & { wanted: Map<string, unknown> }).wanted.keys()],
      deferredBatches: deferredBatches.length, batchBodyCancels, batchWirePayloadBytes, batchRawPayloadBytes }) };
}

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
const camera = (state: MapExplorerState): View3D => ({ ...state.center, zoom: state.zoom, yaw: state.yaw!, pitch: state.pitch!, map: state.map as View3D["map"] });
const pointUnderCursor = (view: View3D, px: number, py: number) => {
  const { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
  return [view.x, view.y, view.z].map((value, axis) => value + right[axis] * (px - 400) / scale + up[axis] * (300 - py) / scale) as [number, number, number];
};

test("terrain sampling stays capped through zoom and rotation while overlays retain display resolution", async () => {
  for (const map of ["surface", "isometric"] as const) {
    const h = harness({ zoom: 3, map });
    try {
      await h.flush(); assert.deepEqual(h.raster(), { terrain: [800, 600], overlay: [800, 600] });
      h.scene.command({ action: "zoom", delta: 5 }); await h.flush();
      assert.deepEqual(h.raster(), { terrain: [25, 18], overlay: [800, 600] });
      h.scene.command({ action: "rotate", delta: 45 }); await h.flush();
      assert.deepEqual(h.raster().terrain, [25, 18], "Rotation must not restore full-resolution terrain");
      h.setPixelRatio(2); await h.flush();
      assert.deepEqual(h.raster(), { terrain: [25, 18], overlay: [1600, 1200] });
      h.scene.command({ action: "zoom", delta: -7 }); await h.flush();
      assert.deepEqual(h.raster(), { terrain: [1600, 1200], overlay: [1600, 1200] }, "Distant views keep their original display density");
    } finally { h.scene.dispose(); }
  }
});

test("a complete 16px-per-block tile survives maximum zoom and reuses the same original block geometry", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: 3, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]);
    await h.until(() => h.stats().viewCacheCaptures > 0, "Capture the complete 16px/block terrain");
    const before = h.stats(), bodies = () => h.requests.filter(request => request.url.startsWith("/api/map/zones/")).length;
    const downloads = bodies();
    h.scene.command({ action: "zoom", delta: 5 }); await h.flush();
    assert.ok(h.stats().viewCacheFullHits > before.viewCacheFullHits);
    assert.equal(bodies(), downloads, "Zooming a warm tile must not download unchanged block data again");
    assert.equal(h.stats().gpuCreated, before.gpuCreated, "The existing original block meshes remain reusable");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
    h.advance(150); await h.until(() => h.stats().cachedViews.some(entry => entry.frame.view.zoom === 8), "Cache the settled maximum zoom");
    const capture = h.stats().cachedViews.find(entry => entry.frame.view.zoom === 8)!;
    assert.equal(capture.frame.pixelWidth, 25); assert.equal(capture.frame.pixelHeight, 18);
    assert.equal(capture.tiles.reduce((sum, tile) => sum + tile.width * tile.height * 4, 0), 25 * 18 * 4);
  } finally { h.scene.dispose(); }
});

test("completed near-view tiles reuse an adjacent zoom during motion but never flatten a different rotation", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: 2, yaw: 45, pitch: 55 }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]);
    await h.until(() => h.stats().viewCacheCaptures > 0, "A complete authorized near view should be cached");
    const before = h.stats(), bodies = () => h.requests.filter(request => request.url.startsWith("/api/map/zones/")).length;
    const downloads = bodies();
    h.scene.command({ action: "zoom", delta: .5 }); await h.flush();
    assert.ok(h.stats().viewCacheFullHits > before.viewCacheFullHits, "Zooming in can use the previously complete full-detail projection immediately");
    assert.equal(bodies(), downloads, "A warm zoom must not repeat unchanged page downloads");
    const hits = h.stats().viewCacheHits;
    h.dispatch("pointerdown", { button: 1 }); h.dispatch("pointermove", { button: 1, clientX: 540, clientY: 350 }); await h.flush();
    assert.equal(h.stats().viewCacheHits, hits, "A different 3D angle must render original geometry, never the prior flat projection");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
    assert.ok([...h.stats().uploadFrames.values()].every(bytes => bytes <= GPU_UPLOAD_BYTES_PER_FRAME));
  } finally { h.scene.dispose(); }
});

test("an unfinished overview keeps a bounded opaque preview for pan and zoom without claiming full completion", async () => {
  const h = harness({ x: 128, y: 65, z: 16, zoom: -1 }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved(Array.from({ length: 16 }, (_, x) => [[x, 0], [x, 1]]).flat()); h.setMeshVertexCount(9000);
    await h.untilFrame(() => h.stats().progressPreviewCaptures > 0, "Capture already rendered blocks before all overview pages arrive");
    const initial = h.stats();
    assert.equal(initial.progressivePhase, "opaque"); assert.ok(initial.progressiveCaptured > 0 && initial.progressiveCaptured < 32);
    assert.equal(initial.viewCacheCaptures, 0); assert.ok(initial.progressPreviewBytes > 0 && initial.progressPreviewBytes <= 4 * 1024 * 1024);
    await h.nextFrame(); assert.equal(h.stats().progressPreviewCaptures, initial.progressPreviewCaptures, "Preview copying remains at the bounded cadence");
    h.setDeferredZonePage(true);
    h.dispatch("pointerdown"); h.dispatch("pointermove", { clientX: 520 }); await h.flush();
    assert.ok(h.stats().progressPreviewHits > initial.progressPreviewHits);
    assert.equal(h.stats().viewCacheFullHits, initial.viewCacheFullHits, "Unresolved sky never counts as full coverage");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
    const hits = h.stats().progressPreviewHits;
    h.dispatch("pointerup", { clientX: 520 }); h.dispatch("pointerdown", { button: 1 });
    h.dispatch("pointermove", { button: 1, clientX: 550, clientY: 360 }); await h.flush();
    assert.equal(h.stats().progressPreviewHits, hits, "A rotated camera must use actual geometry");
    h.revokeWorld(); await h.flush(); assert.equal(h.stats().progressPreviewBytes, 0);
  } finally { h.scene.dispose(); h.resolveZonePages(); }
});

test("expired coverage suppresses cached pixels and world revocation deletes them immediately", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: 2, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]);
    await h.until(() => h.stats().viewCacheCaptures > 0, "Warm a verified cache");
    h.setCoverageStatus(429); h.advance(90_001); await h.flush();
    const hits = h.stats().viewCacheHits;
    h.scene.command({ action: "zoom", delta: .5 }); await h.flush();
    assert.equal(h.stats().viewCacheHits, hits, "Neither preview nor transition may display an expired authorization epoch");
    h.revokeWorld(); await h.flush();
    assert.equal(h.stats().viewCacheBytes, 0); assert.equal(h.stats().cachedViews.length, 0);
  } finally { h.scene.dispose(); }
});

test("tile capture waits for all required geometry and optional near-view proof failures do not block terrain", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: 2, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]); h.setDeferredZonePage(true); h.setCoverageStatus(503);
    await h.flush(); assert.equal(h.stats().viewCacheCaptures, 0);
    h.setDeferredZonePage(false); h.resolveZonePages();
    await h.until(() => h.stats().drawn === 4, "Optional image-cache verification must not block ordinary near terrain");
    assert.equal(h.stats().viewCacheCaptures, 0);
    h.setCoverageStatus(200); h.advance(3001);
    await h.until(() => h.stats().viewCacheCaptures > 0, "Cache becomes available only after matching source verification");
    h.setCacheScope("d".repeat(64));
    assert.equal(h.stats().viewCacheBytes, 0, "Account scope replacement removes all old rendered pixels synchronously");
  } finally { h.scene.dispose(); }
});

test("a broad positive-zoom viewport also enables full-view terrain accumulation", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: .25, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]);
    await h.until(() => h.stats().progressivePhase === "complete" && h.stats().progressiveCaptured === 4, "Positive zoom must use full-view accumulation when screen coverage is broad");
  } finally { h.scene.dispose(); }
});

test("completed framebuffer tiles replay authorized pages without another network body or framebuffer allocation", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64), sharedCache: new Map() });
  try {
    h.setProgressiveTiles(3); h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]);
    await h.until(() => h.stats().progressiveTile === 2 && h.stats().progressivePhase === "complete",
      "All framebuffer tiles must finish their own opaque and transparent replay");
    assert.equal(h.stats().progressiveBegins, 1); assert.equal(h.stats().progressiveCaptured, 4);
    assert.equal(h.stats().zoneDecodes, 1); assert.equal(h.stats().gpuCreated, 1);
    assert.equal(h.stats().progressiveAlpha.length, 4);
  } finally { h.scene.dispose(); }
});

test("the per-frame index limit also promotes a close resident view to bounded multi-frame completion", async () => {
  const h = harness({ x: 64, z: 32, y: 65, zoom: 1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  const chunks = Array.from({ length: 8 }, (_, x) => Array.from({ length: 4 }, (_, z) => [x, z])).flat();
  try {
    h.setSaved(chunks); await h.until(() => h.stats().drawn === chunks.length, "Load the resident test geometry");
    assert.equal(h.stats().progressiveBegins, 0);
    // Simulate the validated maximum index count of each resident chunk. The
    // graphics harness asserts every opaque/alpha batch stays within 12M.
    h.setResidentDrawCost(600_000);
    await h.until(() => h.stats().progressivePhase === "complete" && h.stats().progressiveCaptured === chunks.length,
      "The draw-index ceiling must split work across frames instead of omitting terrain");
    assert.equal(h.stats().drawn, chunks.length); assert.ok(h.stats().progressiveResolves > 2);
    assert.doesNotMatch(h.stats().message, /한도/);
  } finally { h.scene.dispose(); }
});

test("progressive NativeScene completes a view larger than its geometry work set by evicting captured pages, with global alpha order", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({ x: 128, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64), sharedCache });
  const chunks = Array.from({ length: 16 }, (_, x) => [[x, 0], [x, 1]]).flat();
  try {
    h.setSaved(chunks); h.setMeshVertexCount(512);
    h.setGraphicsBytes(MESH_CACHE_BYTES - 800 * 600 * 24 - 192 * 1024);
    await h.until(() => h.stats().progressivePhase === "complete" && h.stats().progressiveCaptured === chunks.length, "Every chunk must enter the accumulated frame under a one-page geometry work set", 15_000);
    const stats = h.stats();
    assert.equal(stats.drawn, chunks.length); assert.ok(stats.gpuDeleted > 0);
    assert.ok(stats.zoneOwners.length <= 1); assert.ok(stats.memoryUsage <= MESH_CACHE_BYTES);
    assert.ok(stats.progressiveResolves > 1); assert.equal(stats.progressiveAlpha.length, chunks.length);
    assert.equal(new Set(stats.progressiveAlpha.map(({ x, z }) => `${x}:${z}`)).size, chunks.length);
    const currentView = camera(h.current()), basis = cameraBasis(currentView).back;
    const expected = stats.wanted.map(key => { const [, x, z] = key.split(":"); return { x: Number(x), z: Number(z) }; })
      .sort((a, b) => (a.x * 16 + 8 - currentView.x) ** 2 + (a.z * 16 + 8 - currentView.z) ** 2 -
        ((b.x * 16 + 8 - currentView.x) ** 2 + (b.z * 16 + 8 - currentView.z) ** 2))
      .sort((a, b) => (a.x - b.x) * 16 * basis[0] + (a.z - b.z) * 16 * basis[2]);
    assert.deepEqual(stats.progressiveAlpha, expected);
    assert.ok(stats.meshBodies <= 9, "Captured opaque pages must not repeatedly download while the first pass advances");
  } finally { h.scene.dispose(); }
});

test("progressive NativeScene hides expired authority and restores the same accumulated image after a same-source proof renewal", async () => {
  const h = harness({ zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().progressivePhase === "complete" && h.stats().drawn === 4, "Finish an authorized accumulated image");
    const warm = h.stats(); h.setCoverageStatus(429); h.advance(90_001); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.ok(h.stats().progressiveHides > warm.progressiveHides);
    assert.equal(h.stats().progressiveBegins, warm.progressiveBegins, "Expiry hides the result without allocating another framebuffer");
    h.setCoverageStatus(200); h.advance(3001);
    await h.until(() => h.stats().drawn === 4 && h.stats().progressivePhase === "complete", "A new same-source proof should restore the private retained result");
    assert.equal(h.stats().progressiveBegins, warm.progressiveBegins);
    assert.equal(h.stats().gpuCreated, warm.gpuCreated); assert.equal(h.stats().meshBodies, warm.meshBodies);
    const resumed = h.stats(); h.setVisible(false); h.advance(5000); await h.flush();
    assert.equal(h.stats().fetches, resumed.fetches); h.setVisible(true); await h.flush();
    assert.equal(h.stats().drawn, 4); assert.equal(h.stats().progressiveBegins, warm.progressiveBegins);
  } finally { h.scene.dispose(); }
});

test("progressive NativeScene discards the old accumulated epoch when the authenticated source changes", async () => {
  const h = harness({ zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().progressivePhase === "complete" && h.stats().drawn === 4, "Finish the old source epoch");
    const old = h.stats(); h.setMeshHeight(80); h.advance(10_001);
    await h.until(() => h.stats().progressiveBegins > old.progressiveBegins && h.stats().progressivePhase === "complete" && h.stats().drawn === 4, "Rebuild the accumulated image from the new source epoch");
    assert.ok(h.stats().progressiveResets > old.progressiveResets); assert.ok(h.stats().gpuDeleted > old.gpuDeleted);
    assert.ok(h.stats().drawnChunks.every(chunk => !old.drawnChunks.some(previous => previous.vao === chunk.vao)));
    assert.equal(h.stats().progressiveAlpha.length, 4);
  } finally { h.scene.dispose(); }
});

test("progressive NativeScene cannot draw later transparent pages while the next global prefix page is delayed", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({ x: 128, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64), sharedCache });
  try {
    h.setSaved(Array.from({ length: 16 }, (_, x) => [[x, 0], [x, 1]]).flat()); h.setMeshVertexCount(512);
    h.setGraphicsBytes(MESH_CACHE_BYTES - 800 * 600 * 24 - 192 * 1024);
    h.setDeferredFirstAlphaPage(true);
    // The second pass normally reuses IDB. Force a cache miss only for the ordered
    // alpha working set, without changing the source or its authenticated epoch.
    const originalGet = sharedCache.get.bind(sharedCache);
    sharedCache.get = key => h.stats().progressivePhase === "transparent" ? undefined : originalGet(key);
    await h.until(() => h.stats().heldAlphaPage, "Hold the first missing global alpha page", 15_000);
    const count = h.stats().progressiveAlpha.length;
    h.advance(1000); await h.flush();
    assert.equal(h.stats().progressiveAlpha.length, count, "Later resident or downloaded chunks must not overtake the unavailable prefix");
    h.setDeferredFirstAlphaPage(false); sharedCache.get = originalGet; h.resolveZonePages();
    await h.until(() => h.stats().progressivePhase === "complete", "Finish in order after releasing the missing prefix", 15_000);
    assert.equal(h.stats().progressiveAlpha.length, 32);
  } finally { h.scene.dispose(); h.resolveZonePages(); }
});

test("progressive NativeScene restores authenticated missing-member captures after a same-source camera reset without re-requesting its catalog", async () => {
  const h = harness({ zoom: -1, map: "isometric" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]); h.setMissingZone(0, 0);
    await h.until(() => h.stats().progressiveCaptured === 4 && h.stats().progressivePhase === "complete", "The fresh missing-zone response must complete all four empty slots");
    const before = h.stats(), catalogs = h.zoneRequests.length;
    h.scene.command({ action: "rotate", delta: 15 }); h.advance(151);
    await h.until(() => h.stats().progressiveBegins > before.progressiveBegins && h.stats().progressiveCaptured === 4 && h.stats().progressivePhase === "complete", "Restore empty captures from the still-authenticated catalog in the new camera epoch");
    assert.equal(h.zoneRequests.length, catalogs); assert.equal(h.stats().meshBodies, 0); assert.equal(h.stats().gpuCreated, 0);
  } finally { h.scene.dispose(); }
});

test("progressive NativeScene can recycle a warm offscreen owner that is outside the current saved membership", async () => {
  const h = harness({ x: 8, y: 65, z: 8, zoom: 1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1], [64, 0], [65, 0], [64, 1], [65, 1]]); h.setMeshVertexCount(512);
    h.setGraphicsBytes(MESH_CACHE_BYTES - 800 * 600 * 24 - 192 * 1024);
    await h.until(() => h.stats().drawn === 4, "Retain the close-view origin zone");
    const old = h.stats().zoneOwners[0];
    h.scene.command({ action: "goto", x: 1032, y: 65, z: 8, zoom: -1, map: "surface" }); h.advance(151);
    await h.until(() => h.stats().progressiveCaptured === 4 && h.stats().progressivePhase === "complete", "The offscreen warm allocation cannot permanently block the current progressive page", 10_000);
    assert.ok(!h.stats().zoneOwners.includes(old)); assert.ok(h.stats().gpuDeleted >= 1);
    assert.ok(h.stats().drawnChunks.every(chunk => chunk.x >= 64)); assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
  } finally { h.scene.dispose(); }
});

test("progressive framebuffer allocation is released if a reduced shared graphics allowance cannot contain the framebuffer alone", async () => {
  const h = harness({ zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0]]); await h.until(() => h.stats().progressivePhase === "complete" && h.stats().drawn === 1, "Allocate a complete progressive framebuffer");
    assert.equal(h.stats().progressiveBytes, 800 * 600 * 24);
    (h.scene as Scene & { trimGPU(limit: number): void }).trimGPU(8 * 1024 ** 2);
    assert.equal(h.stats().progressiveBytes, 0); assert.equal(h.stats().progressiveCaptured, 0);
    assert.ok(h.stats().memoryUsage <= 8 * 1024 ** 2);
  } finally { h.scene.dispose(); }
});

test("overview dragging reuses resident geometry without allocating accumulation frames until release", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: "a".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, 1], [1, 0], [1, 1]]);
    await h.until(() => h.stats().progressivePhase === "complete", "Initial overview completes");
    const before = h.stats().progressiveBegins;
    h.dispatch("pointerdown");
    for (let step = 1; step <= 8; step++) {
      h.dispatch("pointermove", { clientX: 400 + step, clientY: 300 });
      await h.flush();
      assert.equal(h.stats().progressiveBegins, before);
    }
    h.advance(200); await h.flush();
    assert.equal(h.stats().progressiveBegins, before, "Holding the pointer stays in resident rendering");
    h.dispatch("pointerup", { clientX: 408, clientY: 300 });
    await h.until(() => h.stats().progressivePhase === "complete" && h.stats().progressiveBegins > before, "Release resumes accumulation even after the idle timer expired");
  } finally { h.scene.dispose(); }
});

test("middle mouse drag follows reference directions and angle limits, suppresses autoscroll and never selects plots", () => {
  const h = harness();
  try {
    h.frame();
    // A real left click proves the hit-test fixture can select the visible plot.
    h.dispatch("pointerdown"); h.dispatch("pointerup"); assert.equal(h.stats().selected, 1);
    assert.equal(h.dispatch("mousedown", { button: 1 }).prevented, true);
    const down = h.dispatch("pointerdown", { button: 1 }); assert.equal(down.prevented, true); assert.ok(h.captured.has(1));
    h.dispatch("pointermove", { button: 1, clientX: 600, clientY: 1040 });
    let state = h.current(); near(state.yaw!, 5); near(state.pitch!, 90);
    near(state.center.x, 0); near(state.center.z, 0);
    h.dispatch("pointermove", { button: 1, clientX: 500, clientY: 1540 });
    state = h.current(); near(state.yaw!, 45); near(state.pitch!, 90);
    h.dispatch("pointerup", { button: 1, clientX: 500, clientY: 1540 });
    assert.equal(h.dispatch("auxclick", { button: 1 }).prevented, true);
    assert.equal(h.stats().selected, 1);
    h.dispatch("pointerdown", { button: 1 }); h.dispatch("pointerup", { button: 1 });
    assert.equal(h.stats().selected, 1, "stationary middle clicks must not purchase/select a plot");
  } finally { h.scene.dispose(); }
});

test("surface mode ignores middle drag, keyboard and command rotations and imported surface angles", () => {
  const h = harness({ map: "surface", yaw: 210, pitch: 260 });
  const fixed = () => { const state = h.current(); near(state.yaw!, 0); near(state.pitch!, 90); assert.equal(state.map, "surface"); return state; };
  try {
    const initial = fixed();
    assert.equal(h.dispatch("pointerdown", { button: 1 }).prevented, true);
    assert.equal(h.captured.has(1), false);
    h.dispatch("pointermove", { button: 1, clientX: 800, clientY: 1040 });
    h.dispatch("pointerup", { button: 1, clientX: 800, clientY: 1040 });
    for (const key of ["q", "Q", "e", "E", "[", "]"]) assert.equal(h.dispatch("keydown", { key }).prevented, true);
    h.scene.command({ action: "rotate", delta: 170 });
    const unchanged = fixed();
    near(unchanged.center.x, initial.center.x); near(unchanged.center.y, initial.center.y); near(unchanged.center.z, initial.center.z);
    assert.equal(h.stats().selected, 0);
    h.scene.command({ action: "goto", map: "surface", x: 20, z: -10, yaw: 320, pitch: 200 });
    fixed();
    h.scene.command({ action: "map", map: "isometric" });
    const restored = h.current(); near(restored.yaw!, 45); near(restored.pitch!, 55);
  } finally { h.scene.dispose(); }
});

test("surface mode keeps Alt-left pan, wheel zoom and two-finger pan/pinch without twisting", () => {
  const h = harness({ map: "surface" });
  try {
    const initial = h.current(), anchor = { ...initial.center };
    h.dispatch("pointerdown", { altKey: true });
    h.dispatch("pointermove", { altKey: true, clientX: 580, clientY: 380 });
    h.dispatch("pointerup", { altKey: true, clientX: 580, clientY: 380 });
    const panned = h.current(), screen = projectPoint(camera(panned), 800, 600, anchor.x, anchor.y, anchor.z);
    near(screen.x, 480); near(screen.y, 340); near(panned.yaw!, 0); near(panned.pitch!, 90); near(panned.center.y, initial.center.y);
    h.dispatch("wheel", { deltaY: -120 });
    const wheel = h.current(); assert.ok(wheel.zoom > panned.zoom); near(wheel.yaw!, 0); near(wheel.pitch!, 90);
    h.dispatch("pointerdown", { pointerId: 11, clientX: 400, clientY: 300 });
    h.dispatch("pointerdown", { pointerId: 12, clientX: 500, clientY: 300 });
    h.dispatch("pointermove", { pointerId: 12, clientX: 550, clientY: 350 });
    const pinched = h.current(); assert.ok(pinched.zoom > wheel.zoom);
    assert.notEqual(pinched.center.x, wheel.center.x); near(pinched.center.y, wheel.center.y);
    near(pinched.yaw!, 0); near(pinched.pitch!, 90);
    h.dispatch("pointerup", { pointerId: 11 }); h.dispatch("pointerup", { pointerId: 12 });
    assert.equal(h.stats().selected, 0);
  } finally { h.scene.dispose(); }
});

test("returning from surface restores the last 3D orbit while explicit 3D goto angles take precedence", () => {
  const h = harness({ yaw: 123, pitch: 271 });
  try {
    h.scene.command({ action: "map", map: "surface" });
    h.scene.command({ action: "goto", map: "surface", yaw: 80, pitch: 30 });
    h.scene.command({ action: "rotate", delta: 90 });
    h.scene.command({ action: "view", map: "isometric" });
    let state = h.current(); near(state.yaw!, 123); near(state.pitch!, 90);
    h.scene.command({ action: "map", map: "surface" });
    h.scene.command({ action: "goto", map: "isometric" });
    state = h.current(); near(state.yaw!, 123); near(state.pitch!, 90);
    h.scene.command({ action: "map", map: "surface" });
    h.scene.command({ action: "goto", map: "isometric", yaw: -45, pitch: -70 });
    state = h.current(); near(state.yaw!, 315); near(state.pitch!, 30);
    h.scene.command({ action: "map", map: "surface" }); h.scene.command({ action: "map", map: "isometric" });
    state = h.current(); near(state.yaw!, 315); near(state.pitch!, 30);
    // The far-away overview is still a 3D view when isometric remains selected.
    h.scene.command({ action: "goto", zoom: -100 }); h.frame();
    h.scene.command({ action: "rotate", delta: 45 });
    near(h.current().yaw!, 0);
  } finally { h.scene.dispose(); }
});

test("switching between surface and 3D cancels the current gesture before another movement arrives", () => {
  const h = harness();
  try {
    h.dispatch("pointerdown", { button: 1 });
    h.dispatch("pointermove", { button: 1, clientX: 560, clientY: 400 });
    const beforeSwitch = h.current();
    h.scene.command({ action: "map", map: "surface" }); h.scene.command({ action: "map", map: "isometric" });
    h.dispatch("pointermove", { button: 1, clientX: 1000, clientY: 1200 });
    h.dispatch("pointerup", { button: 1, clientX: 1000, clientY: 1200 });
    const after = h.current(); near(after.yaw!, beforeSwitch.yaw!); near(after.pitch!, beforeSwitch.pitch!);
    h.scene.command({ action: "map", map: "surface" });
    h.dispatch("pointerdown");
    h.scene.command({ action: "map", map: "isometric" });
    const beforeMove = h.current();
    h.dispatch("pointermove", { clientX: 750, clientY: 500 }); h.dispatch("pointerup");
    const unchanged = h.current(); near(unchanged.center.x, beforeMove.center.x); near(unchanged.center.y, beforeMove.center.y); near(unchanged.center.z, beforeMove.center.z);
    assert.equal(h.stats().selected, 0);
  } finally { h.scene.dispose(); }
});

test("released orbit keeps its pivot and decays through RAF after the normal lostpointercapture event", () => {
  const h = harness();
  try {
    h.frame();
    h.dispatch("pointerdown", { button: 1 });
    h.dispatch("pointermove", { button: 1, clientX: 560, clientY: 350 });
    h.dispatch("pointermove", { button: 1, clientX: 620, clientY: 360 });
    h.dispatch("pointerup", { button: 1, clientX: 620, clientY: 360 });
    const released = h.current();
    h.dispatch("lostpointercapture", { button: 1 });
    h.advance(16); h.frame();
    const moving = h.current();
    assert.notEqual(moving.yaw, released.yaw, "Automatic capture release must not kill newly started inertia");
    near(moving.center.x, released.center.x); near(moving.center.y, released.center.y); near(moving.center.z, released.center.z);
    assert.ok(moving.pitch! >= 30 && moving.pitch! <= 90);
    let frames = 0;
    while (h.frames.size && frames++ < 180) { h.advance(16); h.frame(); }
    assert.ok(frames < 180, "Decaying motion must stop scheduling RAF work");
    const settled = h.current();
    h.advance(100); h.frame(); near(h.current().yaw!, settled.yaw!); near(h.current().pitch!, settled.pitch!);
    near(settled.center.x, released.center.x); near(settled.center.y, released.center.y); near(settled.center.z, released.center.z);
  } finally { h.scene.dispose(); }
});

test("new pointer, wheel, keyboard and camera commands stop ongoing orbit momentum", () => {
  const actions = [
    (h: ReturnType<typeof harness>) => h.dispatch("pointerdown"),
    (h: ReturnType<typeof harness>) => h.dispatch("wheel", { deltaY: -120 }),
    (h: ReturnType<typeof harness>) => h.dispatch("keydown", { key: "ArrowUp" }),
    (h: ReturnType<typeof harness>) => h.scene.command({ action: "rotate", delta: 45 }),
    (h: ReturnType<typeof harness>) => h.scene.command({ action: "goto", x: 20, z: 30 }),
    (h: ReturnType<typeof harness>) => h.scene.command({ action: "world", world: "plotworld" }),
    (h: ReturnType<typeof harness>) => h.scene.command({ action: "map", map: "surface" }),
  ];
  for (const stop of actions) {
    const h = harness();
    try {
      h.dispatch("pointerdown", { button: 1 });
      h.dispatch("pointermove", { button: 1, clientX: 560, clientY: 350 });
      h.dispatch("pointerup", { button: 1, clientX: 560, clientY: 350 });
      stop(h);
      const stopped = h.current(); h.advance(50); h.frame();
      const after = h.current(); near(after.yaw!, stopped.yaw!); near(after.pitch!, stopped.pitch!);
      near(after.center.x, stopped.center.x); near(after.center.y, stopped.center.y); near(after.center.z, stopped.center.z);
    } finally { h.scene.dispose(); }
  }
});

test("cancelled captures and reduced-motion preference disable release momentum", () => {
  for (const cancellation of ["pointercancel", "lostpointercapture", "reduced-motion"]) {
    const h = harness({}, { reducedMotion: cancellation === "reduced-motion" });
    try {
      h.dispatch("pointerdown", { button: 1 });
      h.dispatch("pointermove", { button: 1, clientX: 560, clientY: 350 });
      if (cancellation !== "reduced-motion") h.dispatch(cancellation, { button: 1 });
      h.dispatch("pointerup", { button: 1, clientX: 560, clientY: 350 });
      const stopped = h.current(); h.advance(50); h.frame();
      near(h.current().yaw!, stopped.yaw!); near(h.current().pitch!, stopped.pitch!);
    } finally { h.scene.dispose(); }
  }
});

test("window blur cancels held captures, inertia and settle timers so a missing pointerup cannot stall loading", () => {
  for (const released of [false, true]) {
    const h = harness();
    try {
      h.dispatch("pointerdown", { button: 1 }); h.dispatch("pointermove", { button: 1, clientX: 560, clientY: 350 });
      if (released) h.dispatch("pointerup", { button: 1, clientX: 560, clientY: 350 });
      const before = h.current(); h.dispatch("blur");
      const scene = h.scene as Scene & { pointers: Map<number, unknown>; momentum: { active: boolean }; motionUntil: number; motionTimer: unknown };
      assert.equal(scene.pointers.size, 0); assert.equal(scene.momentum.active, false);
      assert.equal(scene.motionUntil, 0); assert.equal(scene.motionTimer, null);
      if (!released) assert.equal(h.captured.size, 0);
      h.dispatch("pointermove", { button: 1, clientX: 750, clientY: 500 }); h.advance(1000); h.frame();
      near(h.current().yaw!, before.yaw!); near(h.current().pitch!, before.pitch!);
    } finally { h.scene.dispose(); }
  }
});

test("left drag pans without rotation; right drag is ignored and cancelled pointers stop moving", () => {
  const h = harness();
  try {
    const start = h.current();
    h.dispatch("pointerdown"); h.dispatch("pointermove", { clientX: 580, clientY: 380 }); h.dispatch("pointerup", { clientX: 580, clientY: 380 });
    const panned = h.current(); assert.notEqual(panned.center.x, start.center.x); assert.notEqual(panned.center.z, start.center.z);
    const draggedPoint = projectPoint(camera(panned), 800, 600, start.center.x, start.center.y, start.center.z);
    near(draggedPoint.x, 480); near(draggedPoint.y, 340);
    near(panned.yaw!, start.yaw!); near(panned.pitch!, start.pitch!); assert.equal(h.stats().selected, 0);
    const right = h.dispatch("pointerdown", { button: 2, pointerId: 9 });
    assert.equal(right.prevented, false); assert.equal(h.captured.has(9), false);
    h.dispatch("pointermove", { button: 2, pointerId: 9, clientX: 700, clientY: 500 });
    let after = h.current(); near(after.center.x, panned.center.x); near(after.center.z, panned.center.z);
    h.dispatch("pointerdown", { pointerId: 3 }); h.dispatch("pointercancel", { pointerId: 3 });
    h.dispatch("pointermove", { pointerId: 3, clientX: 750, clientY: 500 });
    after = h.current(); near(after.center.x, panned.center.x); near(after.center.z, panned.center.z);
  } finally { h.scene.dispose(); }
});

test("wheel zoom keeps the visible point under the pointer at every orbit angle and handles pixel/line/page deltas", () => {
  for (const pitch of [55, 0, 180, 270, 359.99]) {
    const h = harness({ pitch });
    try {
      const initial = h.current(), anchor = pointUnderCursor(camera(initial), 650, 150);
      const event = h.dispatch("wheel", { clientX: 750, clientY: 190, deltaY: -120, deltaMode: 0 });
      assert.equal(event.prevented, true);
      const zoomed = h.current(), projected = projectPoint(camera(zoomed), 800, 600, ...anchor);
      assert.ok(zoomed.zoom > initial.zoom); near(projected.x, 650); near(projected.y, 150);
      const lineZoom = zoomed.zoom;
      h.dispatch("wheel", { deltaY: 3, deltaMode: 1 }); assert.ok(h.current().zoom < lineZoom);
      const pageZoom = h.current().zoom;
      h.dispatch("wheel", { deltaY: -1, deltaMode: 2 }); assert.ok(h.current().zoom > pageZoom);
    } finally { h.scene.dispose(); }
  }
});

test("at minimum zoom wheel-out leaves the camera position fixed", () => {
  const h = harness({ pitch: 0 });
  try {
    h.scene.command({ action: "goto", zoom: -100 });
    const before = h.current(); assert.equal(before.zoom, before.minZoom);
    h.dispatch("wheel", { clientX: 750, clientY: 190, deltaY: 1000 });
    const after = h.current(); near(after.zoom, before.zoom); near(after.center.x, before.center.x); near(after.center.y, before.center.y); near(after.center.z, before.center.z);
  } finally { h.scene.dispose(); }
});

test("old far-zoom URLs clamp to one CSS pixel per block across resizing and 2D/3D switches", () => {
  const h = harness({ zoom: -16 });
  try {
    for (const map of ["surface", "isometric"] as const) {
      h.scene.command({ action: "map", map });
      for (const [width, height] of [[800, 600], [1920, 1080], [390, 844]]) {
        h.setViewport(width, height); h.scene.command({ action: "goto", zoom: -100 }); h.frame();
        const view = h.current();
        assert.equal(view.minZoom, -1); assert.equal(view.zoom, -1);
        assert.equal(pixelsPerBlock(view.zoom), 1);
        h.setPixelRatio(2); h.frame();
        assert.equal(h.current().zoom, view.zoom, "DPR must not change the CSS-space zoom limit");
      }
    }
  } finally { h.scene.dispose(); }
});

test("all zoom levels in 2D and 3D stream detailed chunks, never PNG or height-mass substitutes", async () => {
  const h = harness();
  try {
    await h.until(() => h.requests.some(request => request.url.includes("/mesh/")), "Initial selection must start a mesh request");
    const nearRequests = h.requests.filter(request => request.url.includes("/mesh/")); assert.ok(nearRequests.length > 0);
    h.scene.command({ action: "goto", zoom: -1.5 }); h.frame();
    const far = h.current(); assert.ok(far.zoom < 0); assert.ok(far.minZoom < 0);
    h.dispatch("pointerdown", { button: 1 });
    h.dispatch("pointermove", { button: 1, clientY: 340 + 55 / .3 }); h.dispatch("pointerup", { button: 1 }); h.frame();
    near(h.current().zoom, far.zoom);
    h.scene.command({ action: "map", map: "surface" }); h.frame();
    h.scene.command({ action: "goto", zoom: 4 }); h.frame();
    assert.ok(h.requests.every(request => request.url.startsWith("/api/map/chunks?") || request.url.includes("/mesh/")));
    assert.equal(h.requests.filter(request => request.url.includes("/mesh/") && !request.signal.aborted).length, 1);
  } finally { h.scene.dispose(); }
});

test("unavailable saved-file catalog makes no disk mesh request", async () => {
  const h = harness({ zoom: -1 }, { unavailable: true });
  try {
    await h.flush();
    assert.ok(h.requests.length > 0);
    assert.equal(h.requests.some(request => request.url.includes("/mesh/")), false);
  } finally { h.scene.dispose(); }
});

test("processor connection failures are shown explicitly and a successful retry restores terrain", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  try {
    h.setManifestStatus(503, "2", "processor_unavailable"); await h.flush();
    assert.match(h.stats().message, /지도 처리 서비스에 연결할 수 없습니다/);
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().meshBodies, 0);
    const requests = h.requests.length;
    h.advance(1999); await h.flush();
    assert.equal(h.requests.length, requests, "Connection failures must respect the server retry delay");
    h.setManifestStatus(200); h.advance(2); await h.flush();
    await h.until(() => h.stats().drawn === 3, "A recovered metadata service must unlock the original terrain");
    assert.doesNotMatch(h.stats().message, /연결할 수 없습니다|연결 설정/);
  } finally { h.scene.dispose(); }
});

test("switching worlds clears the previous processor issue while the new world's metadata is pending", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  try {
    h.setManifestStatus(503, "2", "processor_configuration"); await h.flush();
    assert.match(h.stats().message, /지도 서비스 연결 설정/);
    h.addWorld("otherworld"); h.setDeferredManifest(true); h.setManifestStatus(200);
    h.scene.command({ action: "world", world: "otherworld" }); await h.flush();
    assert.match(h.stats().message, /저장된 지도 청크를 확인/);
    assert.doesNotMatch(h.stats().message, /연결 설정/);
    h.setDeferredManifest(false); h.resolveManifests();
    await h.until(() => h.stats().drawn === 3, "New-world success must render normally");
    assert.ok(h.stats().wanted.every(key => key.startsWith("otherworld:")));
  } finally { h.resolveManifests(); h.scene.dispose(); }
});

test("service outages retain old terrain only until its original access lease expires", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  try {
    await h.until(() => h.stats().drawn === 3, "Initial authorized terrain must render");
    const before = h.stats();
    h.setManifestStatus(503, "2", "processor_unavailable"); h.advance(10_001); await h.flush();
    assert.match(h.stats().message, /지도 처리 서비스에 연결할 수 없습니다/);
    assert.equal(h.stats().drawn, 3, "A temporary service outage must not discard still-authorized terrain");
    assert.equal(h.stats().gpuCreated, before.gpuCreated);
    h.advance(80_001); await h.flush();
    assert.equal(h.stats().drawn, 0, "Retry responses cannot renew drawing authority for stale private data");
    assert.match(h.stats().message, /지도 처리 서비스에 연결할 수 없습니다/);
    h.setManifestStatus(200); h.advance(2001); await h.flush();
    await h.until(() => h.stats().drawn === 3, "Fresh authorization permits rendering after recovery");
    assert.doesNotMatch(h.stats().message, /연결할 수 없습니다/);
  } finally { h.scene.dispose(); }
});

test("saved geometry remains available without a Minecraft heartbeat or recent file timestamp", async () => {
  const h = harness({ zoom: -1 }, { oldSavedIndex: true });
  try {
    for(let i=0;i<4;i++) { h.advance(2001); await h.flush(); }
    assert.equal(h.requests.some(request=>request.url.includes('/mesh/')),true);
  } finally { h.scene.dispose(); }
});

test("saved mesh remains visible beyond live-feed TTL and fresh authorization denial clears it", async () => {
  const h=harness({zoom:-1},{readyMeshes:true,oldSavedIndex:true});
  try {
    await h.until(() => h.stats().drawn === 3, "Saved meshes should upload");
    assert.ok(h.stats().drawn>0);
    const manifests=()=>h.requests.filter(request=>request.url.startsWith('/api/map/chunks?')).length;
    const before=manifests();
    h.advance(5000);await h.flush();
    assert.ok(h.stats().drawn>0);assert.equal(manifests(),before,"Saved data does not need a 2-second heartbeat");
    h.setManifestStatus(403);h.advance(5001);await h.flush();
    assert.equal(h.stats().drawn,0);assert.ok(h.stats().gpuDeleted>0);
  } finally {h.scene.dispose();}
});

test("a fresh outer page cannot draw expired page geometry while visibility selection is deferred", async () => {
  const h = harness({ zoom: -4, pitch: 30 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  try {
    h.setSaved([[0, 0], [0, -128], [-128, 0], [-128, -128]]);
    await h.until(() => h.stats().drawnChunks.some(chunk => chunk.x === 0 && chunk.z === 0), "The first center page must draw before discovery finishes");
    const oldVAO = h.stats().drawnChunks.find(chunk => chunk.x === 0 && chunk.z === 0)!.vao;
    h.setDeferredManifest(true); h.setDeferredSelection(true);
    h.advance(201); await h.flush();
    assert.equal(h.requests.filter(request => request.url.startsWith("/api/map/chunks?")).length, 2);
    // Advance the clock without a paint: the new response must itself retire old GPU/wanted state.
    h.advance(90_001); h.resolveManifests();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!h.stats().wanted.includes("plotworld:0:0"), "Expired membership is removed before an async worker can commit");
    assert.ok(!h.stats().deletedVAOs.includes(oldVAO), "Expired geometry may remain resident, but cannot regain drawing authority from another page");
    await h.flush();
    assert.ok(h.stats().deferredSelections > 0);
    assert.ok(!h.stats().drawnChunks.some(chunk => chunk.x === 0 && chunk.z === 0));
  } finally { h.scene.dispose(); }
});

for (const kind of ["document", "panel"] as const) test(`${kind} tab return reuses resident GPU buffers and pauses hidden work`, async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  const hide = (value: boolean) => kind === "document" ? h.setHidden(value) : h.setVisible(!value);
  try {
    await h.until(() => h.stats().drawn === 3, "Initial terrain must render");
    const before = h.stats(), vaos = before.drawnChunks.map(chunk => chunk.vao);
    hide(true); h.advance(5000); await h.flush();
    assert.equal(h.stats().gpuDeleted, before.gpuDeleted);
    assert.equal(h.stats().fetches, before.fetches, "Hidden maps must not poll or transfer terrain");
    assert.equal(h.stats().renderFrames, before.renderFrames, "Hidden maps must not render");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
    hide(false); await h.flush();
    assert.equal(h.stats().drawn, 3);
    assert.deepEqual(h.stats().drawnChunks.map(chunk => chunk.vao), vaos);
    assert.equal(h.stats().gpuCreated, before.gpuCreated);
  } finally { h.scene.dispose(); }
});

test("return after the access lease expires hides cached GPU until fresh authorization, then reuses it", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  try {
    await h.until(() => h.stats().drawn === 3, "Initial terrain must render");
    const before = h.stats();
    h.setHidden(true); h.advance(90_001); h.setDeferredManifest(true); h.setHidden(false); await h.flush();
    assert.equal(h.stats().drawn, 0, "An expired authorization lease cannot draw cached terrain");
    assert.equal(h.stats().gpuDeleted, before.gpuDeleted, "Revalidation must not destroy reusable buffers");
    h.setDeferredManifest(false); h.resolveManifests();
    await h.until(() => h.stats().drawn === 3, "Fresh saved membership unlocks unchanged resident terrain");
    assert.equal(h.stats().gpuCreated, before.gpuCreated);
    assert.equal(h.stats().gpuDeleted, before.gpuDeleted);
  } finally { h.resolveManifests(); h.scene.dispose(); }
});

test("permission denial on a long tab return purges retained terrain", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "e".repeat(64) });
  try {
    await h.until(() => h.stats().drawn === 3, "Initial terrain must render");
    h.setHidden(true); h.advance(90_001); h.setManifestStatus(403); h.setHidden(false); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().gpuDeleted, 3);
    assert.equal(h.stats().memoryUsage, 0);
  } finally { h.scene.dispose(); }
});

test("panning out of saved coverage refreshes a bounded manifest without waiting 10 seconds", async () => {
  const h=harness({map:'surface',zoom:4},{readyMeshes:true});
  try {
    await h.flush();
    const first=new URL(h.requests.find(r=>r.url.startsWith('/api/map/chunks?'))!.url,'https://example.invalid');
    h.scene.command({action:'goto',x:10000,z:10000});await h.flush();h.advance(201);await h.flush();h.advance(151);await h.flush();
    const manifests=h.requests.filter(r=>r.url.startsWith('/api/map/chunks?'));
    assert.equal(manifests.length,2);
    const next=new URL(manifests[1].url,'https://example.invalid');
    assert.notEqual(next.searchParams.get('minX'),first.searchParams.get('minX'));
    assert.ok(Number(next.searchParams.get('minX'))<=625 && Number(next.searchParams.get('maxX'))>=625);
  } finally {h.scene.dispose();}
});

test("saved textured geometry is disposed on saved-file removal and world permission revocation", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true });
  try {
    await h.until(() => h.stats().drawn === 3, "Saved meshes should upload before removal");
    assert.ok(h.stats().drawn > 0);
    h.setSaved([]); h.advance(10001); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.ok(h.stats().gpuDeleted > 0);
    h.setSaved([[0,0]]); h.advance(10001);
    await h.until(() => h.stats().drawn === 1, "A newly saved mesh should upload again");
    assert.equal(h.stats().drawn, 1);
    h.revokeWorld(); h.frame();
    assert.equal(h.stats().drawn, 0); assert.ok(h.stats().gpuDeleted >= 2);
  } finally { h.scene.dispose(); }
});

test("disposing the scene removes handlers, timers, RAF work and pending network requests", async () => {
  const h = harness(); await h.flush();
  assert.ok(h.stats().fetches > 0); assert.ok(h.timers.size > 0);
  h.scene.dispose();
  await Promise.resolve();
  assert.equal([...h.listeners.values()].reduce((sum, handlers) => sum + handlers.size, 0), 0);
  assert.equal(h.timers.size, 0); assert.equal(h.frames.size, 0);
  assert.equal(h.stats().disconnects, 1); assert.equal(h.stats().programsDeleted, 1);
  assert.ok(h.requests.every(request => request.signal.aborted || request.url.startsWith("/api/map/chunks?")));
});

test("GPU-budget refusal does not repeatedly download the same visible chunk while coverage is unchanged", async () => {
  const h = harness({ zoom:-1 }, { readyMeshes:true, gpuOutOfMemory:true });
  try {
    await h.until(() => h.stats().meshBodies === 3, "Every over-budget mesh should be attempted once");
    const meshes = () => h.requests.filter(request=>request.url.includes('/mesh/')).length;
    assert.equal(meshes(),3);
    for(let i=0;i<20;i++) { h.advance(2001); await h.flush(); }
    assert.equal(meshes(),3,"Polling saved membership must not restart a stationary over-budget request loop");
    assert.equal(h.stats().drawn,0);
  } finally { h.scene.dispose(); }
});

test("unchanged visible meshes revalidate without body downloads or GPU rebuilds, while changed revisions replace geometry", async () => {
  const h=harness({zoom:-1},{readyMeshes:true,conditionalMeshes:true});
  const settle=async()=>{for(let i=0;i<6;i++){h.advance(150);await h.flush();}};
  try {
    await h.until(() => h.stats().drawn === 3, "All initial meshes should upload before validation");
    assert.equal(h.stats().drawn,3);assert.equal(h.stats().meshBodies,3);
    h.advance(10001);h.frame();await settle();
    const checks=h.requests.filter(r=>r.url.includes('/mesh/')&&r.etag);
    assert.equal(checks.length,3);assert.ok(checks.every(r=>r.etag==='W/"assets-test:mesh-v2"'));
    assert.equal(h.stats().meshBodies,3);assert.equal(h.stats().gpuDeleted,0);assert.equal(h.stats().drawn,3);
    h.advance(5000);h.frame();await settle();
    assert.equal(h.requests.filter(r=>r.url.includes('/mesh/')).length,6,"304 should retain the ordinary 10-second validation interval");
    h.setMeshRevision('mesh-v3');h.advance(5001);h.frame();await settle();
    assert.equal(h.stats().meshBodies,6);assert.equal(h.stats().drawn,3);assert.equal(h.stats().gpuDeleted,3);
  } finally {h.scene.dispose();}
});

test("a delayed 304 cannot recreate geometry evicted under GPU pressure", async () => {
  const h=harness({zoom:-1},{readyMeshes:true,conditionalMeshes:true,deferNotModified:true});
  try {
    await h.until(() => h.stats().drawn === 3, "Meshes should upload before the deferred validation");
    assert.equal(h.stats().drawn,3);
    h.advance(10001);await h.flush();
    assert.ok(h.requests.some(r=>r.etag));
    const before=h.requests.length;
    h.evictGPU();h.frame();assert.equal(h.stats().drawn,0);
    h.resolveNotModified();await h.flush();
    assert.equal(h.stats().drawn,0,"304 has no data from which to recreate an evicted VAO");
    h.advance(151);await h.flush();
    const retries=h.requests.slice(before).filter(r=>r.url.includes('/mesh/'));
    assert.ok(retries.some(r=>r.etag===null),"Evicted geometry must request a full body instead of renewing its old tag");
    assert.ok(h.stats().meshBodies>3);
  } finally {h.scene.dispose();h.resolveNotModified();}
});

test("transient manifest responses retain authorized geometry and honor Retry-After", async () => {
  for (const status of [202,429,503]) {
    const h=harness({zoom:-1},{readyMeshes:true,conditionalMeshes:true});
    const tick=()=>h.flush();
    const manifests=()=>h.requests.filter(r=>r.url.startsWith('/api/map/chunks?')).length;
    try {
      await h.until(() => h.stats().drawn === 3, "All initial meshes should upload before throttling");
      assert.equal(h.stats().drawn,3);
      h.setManifestStatus(status,'8');h.advance(10001);await tick();
      assert.equal(h.stats().drawn,3);assert.equal(h.stats().gpuDeleted,0);
      const before=manifests();
      h.advance(7999);await tick();assert.equal(manifests(),before);
      h.advance(1);await tick();assert.equal(manifests(),before+1);
      assert.equal(h.stats().drawn,3);assert.equal(h.stats().gpuDeleted,0);
      h.setManifestStatus(200);h.advance(8000);await tick();
      assert.equal(h.stats().drawn,3);assert.equal(h.stats().gpuDeleted,0);
    } finally {h.scene.dispose();}
  }
});

test("manifest throttling cannot be bypassed by panning outside previous coverage", async () => {
  const h=harness({map:'surface',zoom:4},{readyMeshes:true,conditionalMeshes:true});
  const tick=()=>h.flush();
  const manifests=()=>h.requests.filter(r=>r.url.startsWith('/api/map/chunks?')).length;
  try {
    for(let i=0;i<6;i++){h.advance(150);await tick();}
    h.setManifestStatus(429,'8');h.advance(10001);await tick();
    const before=manifests();
    h.scene.command({action:'goto',x:10000,z:10000});await tick();
    h.advance(7999);await tick();assert.equal(manifests(),before);
    h.advance(1);await tick();
    h.advance(151);await tick();
    assert.equal(manifests(),before+1);
  } finally {h.scene.dispose();}
});

test("repeated transient manifests never extend the last authorization beyond 90 seconds", async () => {
  const h=harness({zoom:-1},{readyMeshes:true,conditionalMeshes:true});
  const tick=()=>h.flush();
  try {
    await h.until(() => h.stats().drawn === 3, "All initial meshes should upload before expiry");
    assert.equal(h.stats().drawn,3);
    h.setManifestStatus(503,'3');
    for(let i=0;i<8;i++){h.advance(10000);await tick();assert.equal(h.stats().drawn,3);}
    h.advance(10000);await tick();
    assert.equal(h.stats().drawn,0);assert.equal(h.stats().gpuDeleted,0, "Transient expiry hides but retains bounded GPU data");
  } finally {h.scene.dispose();}
});

test("a malformed successful manifest still clears geometry immediately", async () => {
  const h=harness({zoom:-1},{readyMeshes:true,conditionalMeshes:true});
  const tick=()=>h.flush();
  try {
    await h.until(() => h.stats().drawn === 3, "All initial meshes should upload before invalid manifest");
    assert.equal(h.stats().drawn,3);
    h.setMalformedManifest();h.advance(10001);await tick();
    assert.equal(h.stats().drawn,0);assert.ok(h.stats().gpuDeleted>=3);
  } finally {h.scene.dispose();}
});

test("expired near meshes alternate with new farther geometry so both queues make progress", async () => {
  const h=harness({map:'surface',zoom:-1},{readyMeshes:true,conditionalMeshes:true});
  const tick=()=>h.flush();
  try {
    await h.until(() => h.stats().drawn === 3, "All initial meshes should upload before adding distant chunks");
    assert.equal(h.stats().drawn,3);
    const before=h.requests.length;
    h.setSaved([[0,0],[1,0],[-1,0],[2,0],[-2,0],[3,0]]);
    h.advance(10001);await tick();
    for(let i=0;i<8;i++){h.advance(150);await tick();}
    const meshRequests=h.requests.slice(before).filter(r=>r.url.includes('/mesh/'));
    assert.deepEqual(meshRequests.map(r=>r.etag?'refresh':'new'),['refresh','new','refresh','new','refresh','new']);
    assert.deepEqual(meshRequests.filter(r=>!r.etag).map(r=>r.url.split('/').slice(-2).map(Number)),[[-2,0],[2,0],[3,0]],'New chunks retain near-first ordering');
    assert.equal(h.stats().drawn,6);assert.equal(h.stats().meshBodies,6);
  } finally {h.scene.dispose();}
});

test("cached validation reaches distant chunks even when a full pass takes longer than the refresh period", async () => {
  const h=harness({map:'surface',zoom:-1},{readyMeshes:true,conditionalMeshes:true});
  const tick=()=>h.flush();
  const chunks=Array.from({length:80},(_,i)=>[i%10-5,Math.floor(i/10)-4]);
  try {
    h.setSaved(chunks);
    for(let i=0;i<200&&h.stats().drawn<chunks.length;i++){h.advance(250);await tick();}
    assert.equal(h.stats().drawn,chunks.length);
    const before=h.requests.length;
    // Eighty checks at four requests/second require 20s, twice the 10s refresh interval.
    h.advance(10001);
    for(let i=0;i<chunks.length;i++){h.advance(250);await tick();}
    const checks=h.requests.slice(before).filter(r=>r.url.includes('/mesh/'));
    assert.equal(checks.length,chunks.length);
    assert.ok(checks.every(r=>r.etag));
    assert.equal(new Set(checks.map(r=>r.url)).size,chunks.length,'Near chunks becoming eligible again must not starve older far chunks');
    assert.equal(h.stats().meshBodies,chunks.length);assert.equal(h.stats().gpuDeleted,0);
  } finally {h.scene.dispose();}
});

test("visible new geometry shows measured ETA and a new area starts estimating again", async () => {
  const h=harness({map:'surface',zoom:-1},{readyMeshes:true,conditionalMeshes:true});
  const tick=()=>h.flush();
  const chunks=Array.from({length:25},(_,i)=>[i%5-2,Math.floor(i/5)-2]);
  try {
    h.setSaved(chunks);
    h.advance(400);await tick();
    assert.match(h.stats().message,/예상 시간 계산 중/);
    for(let i=0;i<7;i++){h.advance(400);await tick();}
    assert.ok(h.stats().drawn>=3&&h.stats().drawn<chunks.length);
    assert.match(h.stats().message,/남은 시간 약 \d+초 \(예상\)/);
    h.setSaved(chunks.map(([x,z])=>[x+625,z+625]));
    h.scene.command({action:'goto',x:10000,z:10000});await tick();
    h.advance(151);await tick();
    h.advance(400);await tick();
    assert.match(h.stats().message,/예상 시간 계산 중/);
  } finally {h.scene.dispose();}
});

const viewerA = "a".repeat(64), viewerB = "b".repeat(64);

async function seedBrowserCache(scope = viewerA, sharedCache: SharedMeshCache = new Map()) {
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: scope, sharedCache });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The first visit must download and render the saved mesh");
    assert.equal(h.stats().meshBodies, 1);
    assert.ok([...sharedCache.values()].some(entry => entry.key.scope === scope));
  } finally { h.scene.dispose(); }
  return sharedCache;
}

test("a new scene restores a browser-cached mesh only after authorized 304 validation, without another body", async () => {
  const sharedCache = await seedBrowserCache();
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, deferNotModified: true, cacheScope: viewerA, sharedCache });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.requests.some(request => request.etag), "A revisited mesh must be conditionally authorized");
    assert.equal(h.stats().cacheHits, 1);
    assert.equal(h.stats().drawn, 0, "A local body cannot bypass the pending server authorization");
    assert.equal(h.stats().gpuCreated, 0);
    assert.equal(h.requests.find(request => request.etag)!.etag, 'W/"assets-test:mesh-v2"');
    h.resolveNotModified();
    await h.until(() => h.stats().drawn === 1, "The authorized stored body must be decoded and uploaded");
    assert.equal(h.stats().meshBodies, 0);
    assert.equal(h.stats().gpuCreated, 1);
    near(h.current().center.y, 65);
  } finally { h.scene.dispose(); h.resolveNotModified(); }
});

test("a changed server revision replaces the persisted body and renders the updated mesh", async () => {
  const sharedCache = await seedBrowserCache();
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: viewerA, sharedCache });
  try {
    h.setSaved([[0, 0]]); h.setMeshRevision("mesh-v3"); h.setMeshHeight(70);
    await h.until(() => h.stats().drawn === 1, "A changed cached mesh must load its new body");
    assert.equal(h.stats().cacheHits, 1);
    assert.equal(h.requests.find(request => request.url.includes("/mesh/"))!.etag, 'W/"assets-test:mesh-v2"');
    assert.equal(h.stats().meshBodies, 1);
    assert.equal([...sharedCache.values()][0].value.revision, "mesh-v3");
    near(h.current().center.y, 70);
  } finally { h.scene.dispose(); }
});

test("viewer scopes isolate stored bodies and a login change clears the previous GPU view", async () => {
  const sharedCache = await seedBrowserCache();
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: viewerB, sharedCache });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "A different viewer must fetch their own authorized body");
    assert.equal(h.stats().cacheHits, 0);
    assert.equal(h.stats().meshBodies, 1);
    assert.equal(h.requests.find(request => request.url.includes("/mesh/"))!.etag, null);
    assert.equal(sharedCache.size, 2);
    const previousVAO = h.stats().drawnChunks[0].vao;
    h.setCacheScope(viewerA); h.setResponseScope(viewerA);
    await h.until(() => h.stats().drawn === 1, "Switching viewers must reauthorize the correct stored body");
    assert.equal(h.stats().cacheHits, 1);
    assert.equal(h.stats().meshBodies, 1);
    assert.equal(h.stats().gpuDeleted, 1);
    assert.notEqual(h.stats().drawnChunks[0].vao, previousVAO);
  } finally { h.scene.dispose(); }
});

test("missing or mismatched cache scope on a 304 cannot revive a stored mesh", async () => {
  for (const responseScope of [null, viewerB]) {
    const sharedCache = await seedBrowserCache();
    const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: viewerA, responseScope, sharedCache });
    try {
      h.setSaved([[0, 0]]);
      await h.until(() => h.current().updateFailed, "A mismatched authorization scope must block the world");
      assert.equal(h.stats().cacheHits, 1);
      assert.equal(h.stats().drawn, 0);
      assert.equal(h.stats().gpuCreated, 0);
      assert.equal(h.stats().meshBodies, 0);
      assert.match(h.stats().message, /접근할 수 없습니다/);
    } finally { h.scene.dispose(); }
  }
});

test("mesh permission denial clears that viewer's stored world without exposing or deleting another scope", async () => {
  for (const meshStatus of [401, 403]) {
    const sharedCache = await seedBrowserCache();
    await seedBrowserCache(viewerB, sharedCache);
    const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: viewerA, meshStatus, sharedCache });
    try {
      h.setSaved([[0, 0]]);
      await h.until(() => h.current().updateFailed, "Denied mesh access must block cached rendering");
      assert.equal(h.stats().cacheHits, 1);
      assert.equal(h.stats().drawn, 0);
      assert.equal(h.stats().gpuCreated, 0);
      assert.equal(h.stats().meshBodies, 0);
      assert.equal(h.stats().cacheDeletes, 1);
      assert.equal(sharedCache.size, 1);
      assert.equal([...sharedCache.values()][0].key.scope, viewerB);
    } finally { h.scene.dispose(); }
  }
});

test("queued or throttled scoped mesh responses without a scope header retain cache and retry instead of denying access", async () => {
  for (const meshStatus of [202, 429, 503]) {
    const sharedCache = await seedBrowserCache();
    const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: viewerA, meshStatus, sharedCache });
    try {
      h.setSaved([[0, 0]]);
      const meshes = () => h.requests.filter(request => request.url.includes("/mesh/"));
      await h.until(() => meshes().length === 1, "The first scoped request should reach the queue response");
      assert.equal(h.stats().cacheHits, 1);
      assert.equal(h.current().updateFailed, false, `${meshStatus} without a scope header is not an authorization denial`);
      assert.equal(h.stats().drawn, 0, "A queued response cannot authorize cached geometry yet");
      assert.equal(h.stats().gpuCreated, 0);
      assert.equal(h.stats().cacheDeletes, 0);
      assert.equal(sharedCache.size, 1);
      h.setMeshStatus(200);
      const delay = meshStatus === 202 ? 1000 : 3000;
      h.advance(delay - 1); await h.flush();
      assert.equal(meshes().length, 1, "The queued request must honor its retry delay");
      h.advance(1);
      await h.until(() => h.stats().drawn === 1, "An authorized retry should restore the cached mesh");
      assert.equal(meshes().length, 2);
      assert.ok(meshes().every(request => request.etag === 'W/"assets-test:mesh-v2"'));
      assert.equal(h.stats().meshBodies, 0);
      assert.equal(h.stats().cacheDeletes, 0);
    } finally { h.scene.dispose(); }
  }
});

test("a corrupt stored body is discarded and a later retry requests valid geometry without its old ETag", async () => {
  const sharedCache = await seedBrowserCache();
  // Keep the valid envelope but corrupt a vertex, exercising worker validation.
  new DataView([...sharedCache.values()][0].value.buffer).setFloat32(64, Number.NaN, true);
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, cacheScope: viewerA, sharedCache });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().cacheDeletes === 1, "The invalid stored body must be evicted after decoding fails");
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().gpuCreated, 0);
    assert.equal(h.stats().meshBodies, 0); assert.equal(sharedCache.size, 0);
    h.advance(10_001);
    await h.until(() => h.stats().drawn === 1, "A bounded retry must recover from the server body");
    const requests = h.requests.filter(request => request.url.includes("/mesh/"));
    assert.deepEqual(requests.map(request => request.etag), ['W/"assets-test:mesh-v2"', null]);
    assert.equal(h.stats().meshBodies, 1);
    assert.equal(sharedCache.size, 1);
    assert.ok(Number.isFinite(new DataView([...sharedCache.values()][0].value.buffer).getFloat32(64, true)));
  } finally { h.scene.dispose(); }
});

test("moving outside manifest bounds preserves earlier GPU chunks for a return visit", async () => {
  const h = harness({ map: "surface", zoom: 4 }, { readyMeshes: true, conditionalMeshes: true });
  try {
    h.setSaved([[0, 0], [625, 625]]);
    await h.until(() => h.stats().drawnChunks.some(chunk => chunk.x === 0 && chunk.z === 0), "The initial area should render");
    const firstVAO = h.stats().drawnChunks[0].vao;
    h.scene.command({ action: "goto", x: 10000, z: 10000 });
    await h.until(() => h.stats().drawnChunks.some(chunk => chunk.x === 625 && chunk.z === 625), "The second area should render");
    assert.equal(h.stats().gpuDeleted, 0, "An old chunk outside the new manifest is not a deleted chunk");
    assert.equal(h.stats().meshBodies, 2); assert.equal(h.stats().gpuCreated, 2);
    h.scene.command({ action: "goto", x: 0, z: 0 });
    await h.until(() => h.stats().drawnChunks.some(chunk => chunk.x === 0 && chunk.z === 0), "Returning should reuse the retained GPU chunk");
    assert.equal(h.stats().drawnChunks[0].vao, firstVAO);
    assert.equal(h.stats().gpuDeleted, 0);
    assert.equal(h.stats().gpuCreated, 2);
    assert.equal(h.stats().meshBodies, 2);
  } finally { h.scene.dispose(); }
});

test("continuous rotation draws every frame while bounding expensive manifest selections", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true });
  try {
    await h.until(() => h.stats().drawn === 3, "Initial geometry should be ready before orbiting");
    h.advance(200); await h.flush();
    h.dispatch("pointerdown", { button: 1 });
    const before = h.stats();
    for (let frame = 0; frame < 60; frame++) {
      h.dispatch("pointermove", { button: 1, clientX: 501 + frame, clientY: 340 });
      await h.flush();
    }
    const after = h.stats(), elapsed = after.now - before.now;
    const selections = after.selections - before.selections;
    assert.ok(after.renderFrames - before.renderFrames >= 60, "Selection throttling must not throttle camera drawing");
    assert.ok(selections >= 4, "Selection must continue following the moving camera");
    assert.ok(selections <= Math.ceil(elapsed / 150) + 1, `${selections} selections exceeded the bounded cadence over ${elapsed}ms`);
    h.dispatch("pointercancel", { button: 1 });
  } finally { h.scene.dispose(); }
});

test("two decoded small meshes publish together before one terrain draw without increasing the queue", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "1".repeat(64), batchSize: 8 });
  try {
    h.setSaved([[0, 0], [1, 0]]);
    await h.untilFrame(() => h.batchRequests.length === 1, "Start one authorized batch");
    for (let turn = 0; turn < 200 && h.stats().pendingMeshes < 2; turn++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.stats().pendingMeshes, 2, "Both decoded bodies should wait for the same animation frame");
    const before = h.stats();
    assert.equal(before.gpuCreated, 0);
    h.frame();
    const after = h.stats();
    assert.equal(after.drawn, 2); assert.equal(after.gpuCreated, 2);
    assert.equal(after.renderFrames - before.renderFrames, 1, "Draw once after both complete");
    assert.equal(after.pendingMeshes, 0); assert.equal(after.stagingMeshes, 0);
    assert.equal(after.uploadFrames.get(after.frameNumber), 2 * (4 * 64 + 6 * 4));
    assert.equal(after.memoryUsage, 2 * (4 * 64 + 6 * 4 + 1024));
  } finally { h.scene.dispose(); }
});

test("held-pointer rendering limits GPU uploads to 256KiB then releases full-detail geometry after settling", async () => {
  const h = harness({ zoom: 2 }, { readyMeshes: true, metadata: true, cacheScope: "1".repeat(64), batchSize: 8, decompressionStream: false });
  const vertexCount = 100_000, bytes = vertexCount * 64 + 6 * 4;
  try {
    h.setSaved([[0, 0]]); h.setMeshVertexCount(vertexCount);
    await h.untilFrame(() => h.batchRequests.length === 1, "Start an authorized mesh download");
    for (let turn = 0; turn < 200 && h.stats().pendingMeshes < 1; turn++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.stats().pendingMeshes, 1);
    h.dispatch("pointerdown", { button: 1 });
    const before = h.stats().frameNumber;
    for (let turn = 0; turn < 4; turn++) h.frame();
    const during = [...h.stats().uploadFrames].filter(([frame]) => frame > before);
    assert.equal(during.length, 4); assert.ok(during.every(([, transferred]) => transferred <= 256 * 1024));
    assert.equal(h.stats().drawn, 0, "Incomplete geometry cannot be published to fake a faster first frame");
    h.dispatch("pointerup", { button: 1 }); h.advance(150);
    await h.until(() => h.stats().drawn === 1 && h.stats().stagingMeshes === 0, "Full original geometry finishes when the gesture settles");
    assert.equal([...h.stats().uploadFrames.values()].reduce((total, value) => total + value, 0), bytes);
    assert.ok([...h.stats().uploadFrames.values()].every(value => value <= GPU_UPLOAD_BYTES_PER_FRAME));
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
  } finally { h.scene.dispose(); }
});

test("a partial large upload shares its finishing frame budget with the next smaller mesh", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: "1".repeat(64), batchSize: 8, decompressionStream: false });
  const firstBytes = 35_000 * 64 + 6 * 4, secondBytes = 32_000 * 64 + 6 * 4;
  try {
    h.setSaved([[0, 0], [1, 0]]); h.setChunkVertexCount(0, 0, 35_000); h.setChunkVertexCount(1, 0, 32_000);
    await h.untilFrame(() => h.batchRequests.length === 1, "Start one authorized batch");
    for (let turn = 0; turn < 200 && h.stats().pendingMeshes < 2; turn++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.stats().pendingMeshes, 2);
    h.frame();
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().drawn, 0);
    assert.equal(h.stats().pendingMeshes, 1); assert.equal(h.stats().stagingMeshes, 1);
    const beforeSecond = h.stats();
    h.frame();
    const second = h.stats();
    assert.equal(second.uploadFrames.get(second.frameNumber), GPU_UPLOAD_BYTES_PER_FRAME, "The finishing slice and next mesh must share exactly one 2MiB budget");
    assert.equal(second.renderFrames - beforeSecond.renderFrames, 1);
    assert.equal(second.gpuCreated, 2); assert.equal(second.drawn, 1, "The second incomplete mesh must not be published");
    assert.equal(second.pendingMeshes, 0); assert.equal(second.stagingMeshes, 1);
    assert.equal(second.memoryUsage, firstBytes + secondBytes + 2 * 1024, "Only one staging allocation is retained");
    h.frame();
    const complete = h.stats();
    assert.equal(complete.drawn, 2); assert.equal(complete.stagingMeshes, 0);
    const transfers = [...complete.uploadFrames.values()];
    assert.equal(transfers.length, 3);
    assert.equal(transfers.reduce((sum, bytes) => sum + bytes, 0), firstBytes + secondBytes);
    assert.ok(transfers.every(bytes => bytes <= GPU_UPLOAD_BYTES_PER_FRAME));
  } finally { h.scene.dispose(); }
  assert.equal(h.stats().gpuCreated, h.stats().gpuDeleted);
  assert.equal(h.stats().buffersCreated, h.stats().buffersDeleted);
});

test("large mesh replacements upload at most 2MiB per animation frame and retain the previous GPU until completion", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The original mesh should render");
    const previousVAO = h.stats().drawnChunks[0].vao, beforeFrame = h.stats().frameNumber;
    const vertexCount = 100_000, totalBytes = vertexCount * 64 + 6 * 4;
    h.setMeshVertexCount(vertexCount); h.setMeshRevision("mesh-v3"); h.advance(10_001);
    await h.untilFrame(() => h.stats().gpuCreated === 2, "The replacement should begin staging");
    assert.equal(h.stats().drawnChunks[0].vao, previousVAO);
    assert.equal(h.stats().gpuDeleted, 0, "The first upload slice must not delete the visible mesh");
    assert.equal(h.stats().memoryUsage, (4 * 64 + 6 * 4 + 1024) + totalBytes + 1024, "Peak accounting includes both resident and unfinished mesh allocations");
    let partialFrames = 0;
    while (h.stats().gpuDeleted === 0 && partialFrames < 10) {
      assert.equal(h.stats().drawnChunks[0].vao, previousVAO, "An incomplete replacement must never be drawn");
      partialFrames++;
      await h.nextFrame();
    }
    assert.ok(partialFrames >= 2, "A multi-megabyte body should yield between several upload slices");
    assert.equal(h.stats().gpuDeleted, 1);
    assert.notEqual(h.stats().drawnChunks[0].vao, previousVAO);
    const transferred = [...h.stats().uploadFrames].filter(([frame]) => frame > beforeFrame).map(([, bytes]) => bytes);
    assert.equal(transferred.reduce((sum, bytes) => sum + bytes, 0), totalBytes, "Every vertex and index byte must be uploaded without geometry loss");
    assert.equal(transferred.length, Math.ceil(totalBytes / GPU_UPLOAD_BYTES_PER_FRAME));
    assert.ok(transferred.every(bytes => bytes <= GPU_UPLOAD_BYTES_PER_FRAME), "The combined vertex/index frame budget is 2MiB");
    assert.equal(h.stats().meshBodies, 2, "Staging must not start duplicate mesh requests");
  } finally { h.scene.dispose(); }
  assert.equal(h.stats().gpuCreated, h.stats().gpuDeleted);
  assert.equal(h.stats().buffersCreated, h.stats().buffersDeleted);
});

for (const cancellation of ["dispose", "permission revoked", "context lost"] as const) {
  test(`a partial GPU upload frees its unfinished resources exactly once when ${cancellation}`, async () => {
    const h = harness({}, { readyMeshes: true, conditionalMeshes: true });
    let disposed = false;
    try {
      h.setSaved([[0, 0]]);
      await h.until(() => h.stats().drawn === 1, "The previous mesh should render");
      h.setMeshVertexCount(100_000); h.setMeshRevision("mesh-v3"); h.advance(10_001);
      await h.untilFrame(() => h.stats().gpuCreated === 2, "The replacement should be partially uploaded");
      const uploaded = [...h.stats().uploadFrames.values()].reduce((sum, bytes) => sum + bytes, 0);
      assert.equal(h.stats().gpuDeleted, 0);
      if (cancellation === "dispose") { h.scene.dispose(); disposed = true; }
      else if (cancellation === "permission revoked") h.revokeWorld();
      else assert.equal(h.dispatch("webglcontextlost").prevented, true);
      await h.flush(); h.advance(20_000); await h.flush();
      assert.equal([...h.stats().uploadFrames.values()].reduce((sum, bytes) => sum + bytes, 0), uploaded, "Cancelled staging must never resume");
      assert.equal(h.stats().gpuCreated, 2, "A cancelled or unauthorized scene must not allocate replacement geometry");
      assert.equal(h.stats().deletedVAOs.filter(vao => (vao as { id: number }).id === 2).length, 1);
      for (const id of [3, 4]) assert.equal(h.stats().deletedBuffers.filter(buffer => (buffer as { id: number }).id === id).length, 1);
      assert.equal(new Set(h.stats().deletedVAOs).size, h.stats().gpuDeleted);
      assert.equal(new Set(h.stats().deletedBuffers).size, h.stats().buffersDeleted);
    } finally { if (!disposed) h.scene.dispose(); }
  });
}

test("GPU admission releases the old mesh only when necessary so an in-budget replacement cannot stall forever", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true });
  try {
    const vertexCount = 100_000, residentBytes = vertexCount * 64 + 6 * 4 + 1024;
    h.setSaved([[0, 0]]); h.setMeshVertexCount(vertexCount);
    await h.until(() => h.stats().drawn === 1, "The original detailed mesh should render");
    const previousVAO = h.stats().drawnChunks[0].vao;
    // One completed mesh fits, but keeping it alongside its replacement does not.
    h.setGraphicsBytes(MESH_CACHE_BYTES - Math.floor(residentBytes * 1.5));
    h.setMeshRevision("mesh-v3"); h.advance(10_001);
    await h.untilFrame(() => h.stats().gpuCreated === 2, "The new revision should begin uploading within the current budget");
    assert.equal(h.stats().gpuDeleted, 1, "The old GPU must be released before allocating a replacement that cannot coexist");
    assert.equal(h.stats().drawn, 0, "The unfinished replacement must leave a temporary gap rather than draw incomplete data");
    assert.ok(h.stats().deletedVAOs.includes(previousVAO));
    for (let turn = 0; turn < 10 && h.stats().drawn !== 1; turn++) {
      assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES, "Every upload frame must stay within the peak memory budget");
      await h.nextFrame();
    }
    assert.equal(h.stats().drawn, 1, "The new mesh must finish without waiting for the memory budget to grow");
    assert.equal(h.stats().gpuCreated, 2); assert.equal(h.stats().gpuDeleted, 1);
    assert.notEqual(h.stats().drawnChunks[0].vao, previousVAO);
    assert.equal(h.stats().meshBodies, 2, "A single body should finish the replacement without retry churn");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
  } finally { h.scene.dispose(); }
});

test("a full GPU cache can refresh its farthest resident chunk by evicting a nearer chunk", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    const residentBytes = 100_000 * 64 + 6 * 4 + 1024;
    h.setSaved([[0, 0], [1, 0], [2, 0]]); h.setMeshVertexCount(100_000);
    await h.until(() => h.stats().drawn === 3, "The initial three meshes should fill the cache");
    const previousFarVAO = h.stats().drawnChunks.find(chunk => chunk.x === 2)!.vao;
    const previousNearVAO = h.stats().drawnChunks.find(chunk => chunk.x === 1)!.vao;
    h.setGraphicsBytes(MESH_CACHE_BYTES - residentBytes * 3);
    h.setChunkRevision(2, 0, "c".repeat(64)); h.advance(10_001);
    await h.untilFrame(() => h.stats().gpuCreated === 4, "The farthest changed resident mesh must not be permanently rejected by distance priority");
    assert.ok(h.stats().deletedVAOs.includes(previousNearVAO), "Refreshing an existing far mesh may evict a nearer cached mesh for peak headroom");
    assert.ok(!h.stats().deletedVAOs.includes(previousFarVAO), "Use other eviction candidates before removing the mesh being replaced");
    assert.equal(h.stats().drawnChunks.find(chunk => chunk.x === 2)?.vao, previousFarVAO);
    for (let turn = 0; turn < 10 && h.stats().drawnChunks.find(chunk => chunk.x === 2)?.vao === previousFarVAO; turn++) {
      assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
      await h.nextFrame();
    }
    const updated = h.stats().drawnChunks.find(chunk => chunk.x === 2);
    assert.ok(updated, "The farthest chunk should remain visible after its replacement commits");
    assert.notEqual(updated.vao, previousFarVAO);
    assert.equal(h.stats().meshBodies, 4, "Only the changed chunk needs a new body to complete this replacement");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
  } finally { h.scene.dispose(); }
});

test("an oversized replacement that cannot fit alone retains the old mesh and backs off", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The small original mesh should render");
    const previousVAO = h.stats().drawnChunks[0].vao;
    h.setGraphicsBytes(MESH_CACHE_BYTES - 1024 * 1024);
    h.setMeshVertexCount(100_000); h.setMeshRevision("mesh-v3"); h.advance(10_001);
    await h.until(() => h.stats().meshBodies === 2, "The changed body should reach admission"); await h.flush();
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().gpuDeleted, 0);
    assert.equal(h.stats().drawnChunks[0].vao, previousVAO);
    h.advance(10_000); await h.flush();
    assert.equal(h.stats().meshBodies, 2, "A replacement that cannot fit by itself must not create a download loop");
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
  } finally { h.scene.dispose(); }
});

test("a delayed decode cannot publish a mesh revision superseded by a later authorized manifest", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The original authorized mesh should render");
    const previousVAO = h.stats().drawnChunks[0].vao;
    h.setMeshRevision("c".repeat(64)); h.setMeshHeight(70); h.setDeferredDecode(true); h.advance(10_001);
    await h.until(() => h.stats().deferredDecodes === 1, "The first changed revision should wait in the worker");
    h.setMeshRevision("d".repeat(64)); h.setMeshHeight(80); h.advance(10_001); await h.flush();
    assert.equal(h.stats().gpuCreated, 1);
    h.resolveDecodes();
    await h.until(() => h.stats().meshBodies === 3 && h.stats().deferredDecodes === 1, "The newer manifest should force a request for the latest mesh revision", 5000);
    assert.equal(h.stats().gpuCreated, 1, "The stale worker result must never allocate or replace the current GPU mesh");
    assert.equal(h.stats().gpuDeleted, 0); assert.equal(h.stats().drawnChunks[0].vao, previousVAO);
    h.setDeferredDecode(false); h.resolveDecodes();
    await h.until(() => h.stats().gpuCreated === 2, "The current manifest revision should render once its decode finishes");
    assert.equal(h.stats().gpuDeleted, 1); near(h.current().center.y, 80);
  } finally { h.resolveDecodes(); h.scene.dispose(); }
});

test("a delayed browser-cache write cannot renew an old same-revision GPU after newer manifest metadata arrives", async () => {
  const sharedCache: SharedMeshCache = new Map();
  // Return 200 bodies even for a matching tag to exercise the same-revision 200 path.
  const h = harness({}, { readyMeshes: true, metadata: true, cacheScope: "1".repeat(64), sharedCache });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The original authorized mesh should render");
    h.setDeferredCachePut(true); h.setMetadata({ revision: "c".repeat(64) }); h.advance(10_001);
    await h.until(() => h.stats().deferredCachePuts === 1, "The unchanged HTTP body should wait for its browser-cache transaction");
    assert.equal(h.stats().meshBodies, 2); assert.equal(h.stats().gpuCreated, 1);
    h.setMeshRevision("d".repeat(64)); h.setMeshHeight(80); h.setMetadata({ revision: "d".repeat(64) }); h.advance(10_001); await h.flush();
    h.setDeferredCachePut(false); h.resolveCachePuts();
    await h.until(() => h.stats().gpuCreated === 2, "The stale cache write must not postpone the required current-revision fetch by another 10 seconds");
    assert.equal(h.stats().meshBodies, 3); assert.equal(h.stats().gpuDeleted, 1);
    assert.equal([...sharedCache.values()][0].value.revision, "d".repeat(64));
    near(h.current().center.y, 80);
  } finally { h.resolveCachePuts(); h.scene.dispose(); }
});

test("fresh matching manifest metadata validates resident meshes together and only changed revisions request a body", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    await h.until(() => h.stats().drawn === 3, "All authorized meshes should render");
    const bodies = h.stats().meshBodies, meshRequests = () => h.requests.filter(request => request.url.includes("/mesh/"));
    const beforeRequests = meshRequests().length, beforeManifests = h.requests.length - beforeRequests;
    for (let refresh = 0; refresh < 4; refresh++) { h.advance(10_001); await h.flush(); }
    assert.ok(h.requests.length - meshRequests().length >= beforeManifests + 4, "Authorization and metadata must still refresh every 10 seconds");
    assert.equal(meshRequests().length, beforeRequests, "An unchanged authorized manifest replaces per-chunk validation requests");
    assert.equal(h.stats().meshBodies, bodies); assert.equal(h.stats().gpuCreated, 3);
    h.setMeshRevision("c".repeat(64)); h.advance(10_001);
    await h.until(() => h.stats().gpuCreated === 6, "Changed metadata revisions should request and replace each mesh");
    assert.equal(h.stats().meshBodies, bodies + 3);
    assert.equal(h.stats().gpuDeleted, 3);
    assert.ok(meshRequests().slice(beforeRequests).every(request => request.etag === meshETag("a".repeat(64), "b".repeat(64))));
  } finally { h.scene.dispose(); }
});

test("metadata from another viewer fails closed and removes the previously authorized geometry", async () => {
  const scope = "1".repeat(64), sharedCache: SharedMeshCache = new Map();
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: scope, sharedCache });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The current viewer should initially see the mesh");
    assert.equal(sharedCache.size, 1);
    const before = h.requests.filter(request => request.url.includes("/mesh/")).length;
    h.setMetadata({ scope: "2".repeat(64) }); h.advance(10_001); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().gpuDeleted, 1);
    assert.equal(sharedCache.size, 0, "Mismatched authorization must invalidate this viewer's stored world");
    const afterDenial = h.requests.filter(request => request.url.includes("/mesh/")).length;
    assert.equal(afterDenial, before, "A pending metadata authorization check must not race an unnecessary mesh validation");
    h.advance(30_000); await h.flush();
    assert.equal(h.requests.filter(request => request.url.includes("/mesh/")).length, afterDenial);
  } finally { h.scene.dispose(); }
});

test("metadata for a different atlas cannot renew resident geometry validation", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The initial authorized mesh should render");
    const meshRequests = () => h.requests.filter(request => request.url.includes("/mesh/"));
    h.setMetadata({ assetsRevision: "d".repeat(64) }); h.advance(10_001);
    await h.until(() => meshRequests().length === 2, "Mismatched atlas metadata must fall back to individual mesh validation");
    assert.equal(meshRequests()[1].etag, meshETag("a".repeat(64), "b".repeat(64)));
    assert.equal(JSON.stringify(h.stats().selectionMetadata.at(-1)), JSON.stringify([[0, 0, 64, 65, "b".repeat(64)]]), "Only the independently validated current-atlas GPU bounds may survive incompatible metadata");
    assert.equal(h.stats().meshBodies, 1); assert.equal(h.stats().gpuCreated, 1);
  } finally { h.scene.dispose(); }
});

test("asset changes discard old height metadata and restore conservative selection until matching metadata arrives", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    h.setSaved([[0, 0], [10, 10]]);
    await h.until(() => h.stats().drawn === 1, "The nearby chunk should render");
    assert.ok(h.stats().selectionMetadata.at(-1)?.some(([x, z]) => x === 10 && z === 10));
    assert.ok(!h.requests.some(request => request.url.endsWith("/mesh/plotworld/10/10")), "Matching low height bounds should cull the distant chunk");
    const selections = h.stats().selections;
    h.setAssetsRevision("d".repeat(64)); h.advance(151);
    await h.until(() => h.stats().selections > selections, "An asset change must invalidate the selection even without camera movement");
    assert.equal(h.stats().selectionMetadata.at(-1), undefined, "Old atlas height metadata cannot constrain the new asset revision");
    await h.until(() => h.requests.some(request => request.url.endsWith("/mesh/plotworld/10/10")), "Conservative bounds should permit geometry whose new height is not known yet");
    h.setMetadata({ assetsRevision: "d".repeat(64), heights: [64, 70] }); h.advance(10_001); await h.flush();
    assert.equal(h.stats().selectionMetadata.at(-1)?.[0][3], 70, "New matching metadata should become eligible for culling");
  } finally { h.scene.dispose(); }
});

test("legacy strong response ETags still validate a weak conditional request without rebuilding geometry", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, strongResponseETag: true });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "Initial legacy response should render");
    h.advance(10_001); await h.flush();
    assert.equal(h.requests.filter(request => request.url.includes("/mesh/")).at(-1)?.etag, meshETag("assets-test", "mesh-v2"));
    assert.equal(h.stats().meshBodies, 1); assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().gpuDeleted, 0);
  } finally { h.scene.dispose(); }
});

test("fresh resident heights survive metadata omissions without repeated stationary selections", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    await h.until(() => h.stats().drawn === 3, "The authoritative first view should populate resident bounds");
    h.setMetadataEnabled(false); h.advance(10_001); await h.flush();
    const metadata = h.stats().selectionMetadata.at(-1);
    assert.equal(metadata?.length, 3, "A region metadata omission must retain confirmed resident bounds");
    assert.ok(metadata?.every(entry => entry[2] === 64 && entry[3] === 65));
    const selections = h.stats().selections;
    h.advance(151); await h.flush(); h.advance(1000); await h.flush();
    assert.equal(h.stats().selections, selections, "Unchanged bounds and a stationary camera must not invalidate useful selections");
    assert.equal(h.stats().gpuCreated, 3);
  } finally { h.scene.dispose(); }
});

type ZoneHeightHint = { metadata: ChunkMetadata; expiresAt: number; sourceRevision?: string };
type HeightHintScene = Scene & {
  zoneHints: Map<string, ZoneHeightHint>; saved: SavedChunkSnapshot; savedWorld: string; savedAllowed: Set<string>;
  coverageProof: { revision: string; expiresAt: number; checkedAt: number }; selectionHeightsExpireAt: number;
  cache: Map<string, { gpu: { heightValidUntil: number } | null }>;
  zoneHintExpiresAt(key: string, hint: ZoneHeightHint, now: number): number;
  selectionMetadata(source: SavedChunkSnapshot, now: number): readonly ChunkMetadata[] | undefined;
};

test("source-bound zone heights survive 30-second TTL and follow same-epoch proof renewal without another catalog or GPU upload", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, cacheScope: "1".repeat(64) });
  const scene = h.scene as HeightHintScene;
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().drawn === 4 && [...scene.zoneHints.values()].some(hint => !!hint.sourceRevision), "Receive immutable heights under a verified source epoch");
    const [key, hint] = [...scene.zoneHints][0], before = h.stats(), catalogCount = h.zoneRequests.length, expiry = scene.coverageProof.expiresAt;
    assert.equal(scene.saved.metadata, undefined, "The test must rely on zone heights, not manifest bounds");
    h.advance(35_000);
    assert.ok(h.stats().now > hint.expiresAt);
    assert.equal(scene.zoneHintExpiresAt(key, hint, h.stats().now), expiry);
    assert.equal(scene.selectionMetadata(scene.saved, h.stats().now)?.length, 4);
    assert.equal(scene.selectionHeightsExpireAt, expiry);
    await h.flush();
    assert.ok(scene.coverageProof.expiresAt > expiry);
    assert.equal(scene.zoneHintExpiresAt(key, hint, h.stats().now), scene.coverageProof.expiresAt);
    assert.equal(h.zoneRequests.length, catalogCount); assert.equal(h.stats().gpuCreated, before.gpuCreated);
    assert.equal(h.stats().meshBodies, before.meshBodies);
  } finally { h.scene.dispose(); }
});

test("a busy coverage refresh retains verified terrain but never extends its original proof expiry", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, cacheScope: "1".repeat(64) });
  const scene = h.scene as Scene & { coverageProof: { expiresAt: number } | null; coverageCurrent(): boolean };
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().progressivePhase === "complete", "Finish the original verified terrain");
    const proof = scene.coverageProof, before = h.stats();
    assert.ok(proof);
    h.setCoverageStatus(503, "processor_busy"); h.advance(10_001); await h.flush();
    assert.ok(h.stats().coverageRequests > before.coverageRequests);
    assert.equal(scene.coverageProof, proof, "A temporary service queue cannot invalidate current source proof");
    assert.equal(h.stats().progressiveResets, before.progressiveResets, "Already captured geometry must not flicker or restart");
    assert.equal(h.stats().progressivePhase, "complete");
    h.advance(90_001); await h.flush();
    assert.equal(scene.coverageCurrent(), false, "Busy responses must not keep stale authorization alive");
    assert.equal(scene.coverageProof, null);
  } finally { h.scene.dispose(); }
});

test("pending coverage uses Retry-After without parsing a missing proof or discarding the current terrain", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, cacheScope: "1".repeat(64) });
  const scene = h.scene as Scene & { coverageProof: unknown; coverageRetryAt: number };
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().progressivePhase === "complete", "Finish a valid source frame");
    const proof = scene.coverageProof, before = h.stats();
    h.setCoverageStatus(202, null, "12"); h.advance(10_001); await h.flush();
    assert.equal(h.stats().coverageRequests, before.coverageRequests + 1);
    assert.ok(scene.coverageRetryAt - h.stats().now > 10_000, "Pending is not a JSON parse failure with a fixed three-second retry");
    assert.equal(scene.coverageProof, proof); assert.equal(h.stats().progressiveResets, before.progressiveResets);
    h.advance(4000); await h.flush();
    assert.equal(h.stats().coverageRequests, before.coverageRequests + 1);
  } finally { h.scene.dispose(); }
});

test("expired source-bound heights remain dormant without GPU fallback and revive only after verified same-source renewal", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, cacheScope: "1".repeat(64) });
  const scene = h.scene as HeightHintScene;
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().drawn === 4 && [...scene.zoneHints.values()].every(hint => !!hint.sourceRevision), "Load source-bound bounds");
    const [key, hint] = [...scene.zoneHints][0], gpu = scene.cache.get(key)!.gpu!;
    h.setCoverageStatus(429); h.advance(90_001);
    gpu.heightValidUntil = h.stats().now + 30_000;
    assert.equal(scene.zoneHintExpiresAt(key, hint, h.stats().now), 0);
    assert.equal(scene.selectionMetadata(scene.saved, h.stats().now), undefined);
    assert.equal(gpu.heightValidUntil, 0); assert.equal(scene.zoneHints.get(key), hint);
    await h.flush(); h.setCoverageStatus(200); h.advance(3001);
    await h.until(() => scene.zoneHintExpiresAt(key, hint, h.stats().now) > h.stats().now &&
      h.stats().selectionMetadata.at(-1)?.length === 4, "Renewal must restore current height hints to the worker selection", 10_000);
  } finally { h.scene.dispose(); }
});

test("source epoch, assets, membership and changed member bounds cannot reuse a stale narrowed zone height", async () => {
  const h = harness({ x: 16, y: 65, z: 16, zoom: -1, map: "surface" }, { zones: true, cacheScope: "1".repeat(64) });
  const scene = h.scene as HeightHintScene;
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().drawn === 4 && [...scene.zoneHints.values()].every(hint => !!hint.sourceRevision), "Load source-bound bounds");
    const [key, original] = [...scene.zoneHints][0], saved = scene.saved, proof = scene.coverageProof, world = scene.savedWorld;
    for (const altered of [
      { ...original, sourceRevision: "0".repeat(64) },
      { ...original, metadata: [original.metadata[0], original.metadata[1], original.metadata[2], original.metadata[3], "0".repeat(64)] as ChunkMetadata },
      { ...original, metadata: [original.metadata[0], original.metadata[1], original.metadata[2], original.metadata[3] + 1, original.metadata[4]] as ChunkMetadata },
    ]) {
      scene.zoneHints.set(key, altered); scene.cache.get(key)!.gpu!.heightValidUntil = h.stats().now + 30_000;
      assert.equal(scene.zoneHintExpiresAt(key, altered, h.stats().now), 0);
      assert.ok(!scene.selectionMetadata(scene.saved, h.stats().now)?.some(entry => entry[0] === altered.metadata[0] && entry[1] === altered.metadata[1]));
    }
    scene.zoneHints.set(key, original);
    for (const changed of [
      { ...saved, sourceRevision: "0".repeat(64) }, { ...saved, assetsRevision: "0".repeat(64) }, { ...saved, cacheScope: "0".repeat(64) },
    ]) { scene.saved = changed; assert.equal(scene.zoneHintExpiresAt(key, original, h.stats().now), 0); }
    scene.saved = saved; scene.savedWorld = "different-world";
    assert.equal(scene.zoneHintExpiresAt(key, original, h.stats().now), 0); scene.savedWorld = world;
    scene.savedAllowed.delete(key); assert.equal(scene.zoneHintExpiresAt(key, original, h.stats().now), 0); scene.savedAllowed.add(key);
    scene.coverageProof = { ...proof, checkedAt: h.stats().now + 1 };
    assert.equal(scene.zoneHintExpiresAt(key, original, h.stats().now), 0); scene.coverageProof = proof;
    const legacy = { metadata: original.metadata, expiresAt: h.stats().now + 30_000 };
    assert.equal(scene.zoneHintExpiresAt(key, legacy, h.stats().now), legacy.expiresAt);
    assert.ok(scene.zoneHintExpiresAt(key, legacy, legacy.expiresAt + 1) < legacy.expiresAt + 1);
  } finally { h.scene.dispose(); }
});

test("expired resident bounds restore unknown coverage and discover a newly taller offscreen building", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true });
  try {
    h.setSaved([[10, 10]]);
    await h.until(() => h.stats().gpuCreated === 1 && !h.stats().wanted.includes("plotworld:10:10"), "Known low terrain should stop requesting a distant unknown-height candidate");
    h.advance(10_001); await h.flush();
    assert.ok(h.stats().selectionMetadata.at(-1)?.some(entry => entry[0] === 10 && entry[1] === 10), "A fresh manifest without metadata retains recently confirmed bounds");
    assert.equal(h.stats().meshBodies, 1);
    h.setMeshRevision("mesh-v3"); h.setMeshHeight(800);
    h.advance(21_001);
    await h.until(() => h.stats().gpuCreated === 2, "Expired low bounds must permit discovery of the changed taller mesh");
    assert.ok(h.stats().wanted.includes("plotworld:10:10"), "The actual tall geometry remains visible after refreshed height pruning");
    assert.equal(h.stats().meshBodies, 2);
  } finally { h.scene.dispose(); }
});

test("a delayed camera selection cannot enqueue geometry for a view that has already moved", async () => {
  const h = harness({}, { readyMeshes: true, metadata: true, cacheScope: "1".repeat(64) });
  try {
    h.setSaved([[0, 0], [40, 0]]); h.setDeferredSelection(true);
    await h.until(() => h.stats().deferredSelections === 1, "The initial worker selection should be in flight");
    h.scene.command({ action: "goto", x: 640, z: 0, y: 64 }); h.advance(151); await h.flush();
    h.resolveSelections(); await h.flush();
    assert.equal(h.requests.filter(request => request.url.includes("/mesh/")).length, 0, "An old camera result must not start obsolete downloads");
    assert.equal(h.stats().selectionKey, "");
    h.setDeferredSelection(false); h.resolveSelections();
    await h.until(() => h.stats().drawn === 1, "The latest view must continue selecting after stale work finishes");
    assert.ok(h.requests.some(request => request.url.endsWith("/mesh/plotworld/40/0")));
    assert.ok(!h.requests.some(request => request.url.endsWith("/mesh/plotworld/0/0")));
  } finally { h.setDeferredSelection(false); h.resolveSelections(); h.scene.dispose(); }
});

test("a mesh height update supersedes an in-flight selection even when the camera is unchanged", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true });
  try {
    h.setSaved([[10, 10]]); h.setDeferredDecode(true);
    await h.until(() => h.stats().deferredDecodes === 1, "The distant candidate should wait for decoded bounds");
    h.setDeferredSelection(true); h.scene.command({ action: "rotate", delta: 1 }); h.advance(151);
    await h.until(() => h.stats().deferredSelections === 1, "Selection should capture the still-unknown bounds");
    h.setDeferredDecode(false); h.resolveDecodes();
    await h.until(() => h.stats().gpuCreated === 1, "The confirmed mesh should publish tighter bounds while selection waits");
    h.resolveSelections(); await h.flush();
    assert.equal(h.stats().selectionKey, "", "The old height generation cannot become the committed selection");
    h.setDeferredSelection(false); h.resolveSelections();
    await h.until(() => !h.stats().wanted.includes("plotworld:10:10"), "The current bounded selection must replace the stale unknown-height result");
  } finally { h.setDeferredSelection(false); h.resolveSelections(); h.setDeferredDecode(false); h.resolveDecodes(); h.scene.dispose(); }
});

const batchScope = "1".repeat(64);
const nearbyBatchChunks = [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1]];
const zoneFourChunks = [[0, 0], [1, 0], [0, 1], [1, 1]];

test("evicting one packed zone visits only its four member keys and preserves a newer owner at the same key", async () => {
  const h = harness({ x: 32, y: 65, z: 16, zoom: 1, map: "surface" }, { zones: true, metadata: true, cacheScope: batchScope });
  type Owner = { memberKeys: readonly string[]; references: number };
  type Chunk = { gpu: { owner: Owner } | null };
  const scene = h.scene as Scene & { cache: Map<string, Chunk>; discard(key: string): void; evictZone(owner: Owner): void };
  let alias: string | undefined;
  try {
    h.setSaved(Array.from({ length: 4 }, (_, x) => [[x, 0], [x, 1]]).flat());
    await h.until(() => h.stats().drawn === 8, "Load two genuine packed GPU owners");
    const entries = [...scene.cache], owner = entries.find(([, chunk]) => !!chunk.gpu)![1].gpu!.owner;
    assert.equal(owner.memberKeys.length, 4);
    const foreign = entries.find(([, chunk]) => chunk.gpu && chunk.gpu.owner !== owner)![1];
    alias = owner.memberKeys[0]; scene.discard(alias); scene.cache.set(alias, foreign);
    const before = h.stats(), cache = scene.cache, get = cache.get, iterator = cache[Symbol.iterator], values = cache.values, entryIterator = cache.entries;
    let lookups = 0;
    cache.get = function(key) { lookups++; return get.call(this, key); };
    cache[Symbol.iterator] = cache.entries = cache.values = () => { throw new Error("Zone eviction must not traverse the entire resident cache"); };
    try { scene.evictZone(owner); }
    finally { cache.get = get; cache[Symbol.iterator] = iterator; cache.values = values; cache.entries = entryIterator; }
    assert.equal(lookups, 4); assert.equal(scene.cache.get(alias), foreign);
    assert.equal(owner.references, 0); assert.equal(h.stats().gpuDeleted, before.gpuDeleted + 1);
    for (const key of owner.memberKeys.slice(1)) assert.equal(scene.cache.get(key)?.gpu, null);
    assert.equal(h.stats().zoneOwners.length, 1);
    scene.cache.delete(alias); alias = undefined;
  } finally { if (alias) scene.cache.delete(alias); h.scene.dispose(); }
});

test("instanced detailed zones keep logical members while accounting compressed GPU bytes and releasing shared handles", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, zones: true, metadata: true, cacheScope: "a".repeat(64), instances: true });
  try {
    h.setSaved([[0, 0], [1, 0], [0, 1], [1, 1]]);
    await h.until(() => h.stats().drawn === 4, "All four original chunk members should draw from one instance stream");
    assert.equal(h.stats().zoneOwners.length, 1);
    assert.equal(h.stats().zoneOwners[0].bytes, 4 * 128 + 28 + 4 * 1024);
    assert.ok(h.stats().drawnChunks.every(chunk => chunk.instances?.count === 4));
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().buffersCreated, 3);
    h.revokeWorld(); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().buffersDeleted, 3);
    assert.equal(new Set(h.stats().deletedBuffers).size, 3);
  } finally { h.scene.dispose(); }
});

test("individual chunk instancing accounts and releases its shared corner buffer on disposal", async () => {
  const h = harness({}, { readyMeshes: true, instances: true });
  h.setSaved([[0, 0]]);
  try {
    await h.until(() => h.stats().drawn === 1, "The original detailed chunk should use one quad instance");
    assert.equal(h.stats().cached[0][1].gpu?.bytes, 128 + 28 + 1024);
    assert.equal(h.stats().drawnChunks[0].instances?.count, 1);
  } finally { h.scene.dispose(); }
  assert.equal(h.stats().buffersCreated, 3); assert.equal(h.stats().buffersDeleted, 3);
  assert.equal(h.stats().gpuCreated, h.stats().gpuDeleted);
});

test("a prepared four-chunk zone shares one VAO and three buffers with one memory reservation", async () => {
  const h = harness({ zoom: 1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(zoneFourChunks);
    await h.until(() => h.stats().drawn === 4, "One prepared page should display every member");
    const stats = h.stats(), bytes = 4 * (4 * 64 + 6 * 4 + 4 + 1024);
    assert.equal(stats.gpuCreated, 1); assert.equal(stats.buffersCreated, 3); assert.equal(stats.meshBodies, 1);
    assert.equal(stats.zoneOwners.length, 1); assert.equal(stats.zoneOwners[0].references, 4);
    assert.equal(stats.zoneOwners[0].bytes, bytes); assert.equal(stats.memoryUsage, bytes);
    assert.ok(stats.cached.every(([, chunk]) => chunk.gpu?.bytes === 0 && chunk.gpu.owner));
    assert.equal(new Set(stats.drawnChunks.map(chunk => chunk.vao)).size, 1);
    assert.equal(h.requests.filter(request => request.url.includes("/mesh/") || request.url === "/api/map/mesh-batch").length, 0);
    const discard = (key: string) => (h.scene as Scene & { discard(key: string): void }).discard(key);
    for (const [x, z] of zoneFourChunks.slice(0, 3)) discard(`plotworld:${x}:${z}`);
    assert.equal(h.stats().gpuDeleted, 0); assert.equal(h.stats().buffersDeleted, 0); assert.equal(h.stats().zoneOwners[0].references, 1);
    discard("plotworld:1:1");
    assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().buffersDeleted, 3); assert.equal(h.stats().memoryUsage, 0);
  } finally { h.scene.dispose(); }
});

test("prepared zone source timestamps and source-only revisions keep the existing shared GPU allocation", async () => {
  const h = harness({ zoom: 1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(zoneFourChunks);
    await h.until(() => h.stats().drawn === 4, "Prepare one resident zone");
    const owner = h.stats().zoneOwners[0], vao = h.stats().drawnChunks[0].vao;
    h.setMeshTimestamp(987654321); h.setMeshRevision("e".repeat(64)); h.advance(10_001); await h.flush();
    assert.ok(h.zoneRequests.length >= 2, "The current zone manifest must still be revalidated");
    assert.equal(h.stats().zoneOwners[0], owner); assert.equal(h.stats().drawnChunks[0].vao, vao);
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().gpuDeleted, 0); assert.equal(h.stats().meshBodies, 1);
  } finally { h.scene.dispose(); }
});

test("transient zone page failures show the service state and recover without resetting the map catalog", async () => {
  const h = harness({}, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setZonePageStatus(503);
    await h.flush();
    assert.match(h.stats().message, /지도 데이터를 받지 못했습니다/);
    const catalogs = h.zoneRequests.length;
    h.setZonePageStatus(200);
    h.advance(3000); await h.flush();
    await h.until(() => h.stats().drawn > 0, "zone page recovers after backoff");
    assert.equal(h.zoneRequests.length, catalogs, "a retry must reuse the ready zone catalog");
    assert.doesNotMatch(h.stats().message, /지도 데이터를 받지 못했습니다/);
  } finally { h.scene.dispose(); }
});

test("prepared zone pages preserve exact member selection while keeping their shared allocation", async () => {
  const h = harness({ zoom: -1, map: "surface" }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(zoneFourChunks);
    await h.until(() => h.stats().drawn === 4, "Start with the whole zone visible");
    const vao = h.stats().drawnChunks[0].vao;
    h.scene.command({ action: "goto", x: 8, z: 8, y: 65, zoom: 6, map: "surface" }); h.advance(151);
    await h.until(() => h.stats().drawn === 1, "A zoomed view should render only its selected member");
    assert.deepEqual(Array.from(h.stats().drawnChunks, chunk => `${chunk.x}:${chunk.z}`), ["0:0"]);
    assert.equal(h.stats().drawnChunks[0].vao, vao); assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().zoneOwners[0].references, 4);
  } finally { h.scene.dispose(); }
});

test("paged saved coverage includes the complete detailed zone beyond the former center crop", async () => {
  const h = harness({ x: 1, z: 1, y: 64, zoom: -1, yaw: 45, pitch: 30 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    // At the tighter zoom limit this tall, distant zone needs a taller viewport
    // to be genuinely visible; its chunk coordinates still exceed the old crop.
    h.setViewport(1280, 1024);
    h.setSaved([[180, 180], [181, 180], [180, 181], [181, 181]]);
    h.setMeshHeight(2048); h.setMetadata({ heights: [64, 2048] });
    await h.until(() => h.stats().drawn === 4, "All four individually detailed members beyond the former crop must render");
    assert.ok(h.requests.filter(request => request.url.startsWith("/api/map/chunks?")).length > 1);
    assert.deepEqual(Array.from(h.stats().drawnChunks, chunk => `${chunk.x}:${chunk.z}`).sort(), ["180:180", "180:181", "181:180", "181:181"]);
    assert.equal(h.stats().zoneOwners.length, 1); assert.equal(h.stats().zoneOwners[0].references, 4);
    assert.equal(h.stats().cached.length, 4); assert.equal(h.stats().meshBodies, 1); assert.equal(h.stats().zoneDecodes, 1);
  } finally { h.scene.dispose(); }
});

for (const matchingAtlas of [true, false]) {
  test(`only ${matchingAtlas ? "matching" : "mismatched"} source height metadata controls foreground zone discovery`, async () => {
    const h = harness({}, { zones: true, metadata: true, cacheScope: batchScope });
    try {
      h.setSaved([[10, 10], [12, 12], [14, 14]]); h.setMeshHeight(800);
      h.setMetadata({ heights: [64, 800], ...(matchingAtlas ? {} : { assetsRevision: "d".repeat(64) }) });
      await h.until(() => h.zoneRequests.length > 0, "The initial zone catalog should be requested");
      assert.equal(h.zoneRequests[0].zones.length, 3, "Both foreground and bounded unknown discovery should reach every requested zone in this small view");
    } finally { h.scene.dispose(); }
  });
}

test("fresh taller source bounds are not narrowed by an older low prepared zone", async () => {
  const h = harness({}, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved([[10, 10]]); h.setMetadata({ heights: [64, 800] });
    await h.until(() => h.stats().gpuCreated === 1, "Display the previously prepared low page while a taller source is known");
    h.advance(151); await h.flush();
    assert.ok(h.stats().wanted.includes("plotworld:10:10"), "Neither zone metadata nor resident mesh validation may overwrite the fresh taller source bounds");
    h.setMeshHeight(800); h.setMeshRevision("c".repeat(64)); h.advance(10_001);
    await h.until(() => h.stats().gpuCreated === 2, "The eventual taller prepared page must still be requested");
    assert.equal(h.stats().drawn, 1);
  } finally { h.scene.dispose(); }
});

test("zone metadata refresh keeps loading progress on foreground chunks while target classification is throttled", async () => {
  const h = harness({}, { zones: true, cacheScope: batchScope });
  try {
    h.setSaved([[0, 0], [10, 10], [12, 12], [14, 14]]); h.setDeferredZonePage(true);
    await h.flush();
    const scene = h.scene as Scene & { zoneTargetKey: string; zoneTargetAt: number; zoneForeground: Set<string> };
    const stats = h.stats(), foreground = scene.zoneForeground.size;
    assert.ok(h.zoneRequests.length > 0, "A real zone catalog response must invalidate its height priorities");
    assert.equal(scene.zoneTargetKey, "");
    assert.ok(scene.zoneTargetAt > stats.now, "The next target classification is still throttled");
    assert.ok(foreground > 0 && stats.wanted.length > foreground, "Unknown-height discovery candidates must outnumber the visible loading set");
    assert.match(stats.message, new RegExp(`블록 청크 0/${foreground} ·`), "A dirty target key must not inflate loading progress to every discovery candidate");
    assert.equal(h.zoneRequests[0].zones.length, 4, "Foreground and up to sixteen unknown zones share one bounded metadata request");
  } finally { h.scene.dispose(); h.setDeferredZonePage(false); h.resolveZonePages(); }
});

test("continuous zone rotation draws every frame while target classification stays at the bounded cadence", async () => {
  const h = harness({ zoom: 1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(nearbyBatchChunks);
    await h.until(() => h.stats().drawn === 8, "Populate the retained zone geometry");
    const before = h.stats(); let previousTargets = before.zoneTargets, rebuilt = 0;
    for (let frame = 0; frame < 60; frame++) {
      h.scene.command({ action: "rotate", delta: 1 }); await h.nextFrame();
      const nextTargets = h.stats().zoneTargets;
      if (nextTargets !== previousTargets) { rebuilt++; previousTargets = nextTargets; }
    }
    const elapsed = h.stats().now - before.now;
    assert.ok(h.stats().renderFrames - before.renderFrames >= 60);
    assert.ok(rebuilt >= 4, "Download priorities must continue following the rotating view");
    assert.ok(rebuilt <= Math.ceil(elapsed / 150) + 1, `Target reconstruction ran ${rebuilt} times over ${elapsed}ms`);
  } finally { h.scene.dispose(); }
});

test("an impossible zone replacement retains the old owner and does not re-decode on viewport changes", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({ zoom: 1, map: "surface" }, { zones: true, metadata: true, cacheScope: batchScope, sharedCache });
  try {
    h.setSaved(zoneFourChunks);
    await h.until(() => h.stats().drawn === 4, "Keep a complete initial zone");
    const owner = h.stats().zoneOwners[0];
    h.setGraphicsBytes(MESH_CACHE_BYTES - 2 * 1024 * 1024);
    h.setMeshVertexCount(9000); h.setMeshRevision("c".repeat(64)); h.advance(10_001);
    await h.until(() => h.stats().zoneDecodes === 2, "The larger replacement should be validated once");
    await h.flush();
    assert.equal(h.stats().zoneOwners[0], owner); assert.equal(h.stats().gpuDeleted, 0); assert.equal(h.stats().gpuCreated, 1);
    for (const x of [8, 24, 8, 24]) {
      h.scene.command({ action: "goto", x, z: 8, y: 65, zoom: 6, map: "surface" }); h.advance(151); await h.flush();
    }
    assert.equal(h.stats().zoneDecodes, 2, "A page that cannot fit alone must keep its rejection backoff through camera-only changes");
    assert.equal(h.stats().gpuDeleted, 0); assert.equal(h.stats().zoneOwners[0], owner);
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
    for (let refresh = 0; refresh < 4; refresh++) { h.advance(30_001); await h.flush(); }
    assert.equal(h.stats().zoneDecodes, 2, "Elapsed time and catalog revalidation must not repeatedly decode an impossible page");
    h.setGraphicsBytes(0); h.advance(1000);
    await h.until(() => h.stats().gpuCreated === 2, "A recovered GPU budget must allow the prepared replacement to load");
    assert.equal(h.stats().zoneDecodes, 3);
  } finally { h.scene.dispose(); }
});

test("a resident budget refusal switches a stationary close view to accumulation and completes every chunk", async () => {
  const h = harness({ x: 64, z: 32, y: 65, zoom: 1, map: "surface" }, { zones: true, metadata: true, cacheScope: batchScope, sharedCache: new Map() });
  const chunks = Array.from({ length: 8 }, (_, x) => Array.from({ length: 4 }, (_, z) => [x, z])).flat();
  try {
    h.setSaved(chunks); h.setMeshVertexCount(9000); h.setGraphicsBytes(MESH_CACHE_BYTES - 16 * 1024 * 1024);
    await h.untilFrame(() => h.stats().progressivePhase === "complete" && h.stats().progressiveCaptured === chunks.length,
      "The same camera must finish the far pages without another gesture");
    assert.ok(h.stats().gpuDeleted > 0); assert.equal(h.current().zoom, 1);
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES); assert.doesNotMatch(h.stats().message, /한도/);
  } finally { h.scene.dispose(); }
});

test("a smaller replacement releases enough GPU space for a rejected neighbor without moving the camera", async () => {
  const h = harness({ x: 8, z: 8, y: 65, zoom: 1, map: "surface" }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(nearbyBatchChunks); h.setMeshVertexCount(9000); h.setGraphicsBytes(MESH_CACHE_BYTES - 4 * 1024 * 1024);
    await h.until(() => h.stats().zoneDecodes === 2 && h.stats().gpuCreated === 1, "Initially only one zone fits");
    for (const [x, z] of zoneFourChunks) { h.setChunkVertexCount(x, z, 4); h.setChunkRevision(x, z, "c".repeat(64)); }
    h.advance(10_001);
    await h.until(() => h.stats().drawn === 8, "The edited smaller zone must free space for its previously rejected neighbor");
    assert.equal(h.stats().gpuCreated, 3); assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().zoneDecodes, 4);
    assert.ok(h.stats().memoryUsage <= MESH_CACHE_BYTES);
    h.advance(30_001); await h.flush(); assert.equal(h.stats().zoneDecodes, 4);
  } finally { h.scene.dispose(); }
});

test("large prepared zone pages upload at most 2MiB per animation frame without partial publication", async () => {
  const h = harness({ zoom: -1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(zoneFourChunks); h.setMeshVertexCount(30_000);
    await h.untilFrame(() => h.stats().zoneStaging === 1, "The combined page should begin bounded staging");
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().zoneOwners.length, 0);
    assert.equal(h.stats().buffersCreated, 3);
    await h.untilFrame(() => h.stats().drawn === 4, "The complete combined allocation should publish all members together");
    const bytes = 4 * (30_000 * 65 + 6 * 4);
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().zoneStaging, 0);
    assert.equal([...h.stats().uploadFrames.values()].reduce((sum, n) => sum + n, 0), bytes);
    assert.ok([...h.stats().uploadFrames.values()].every(n => n <= GPU_UPLOAD_BYTES_PER_FRAME));
    assert.equal(h.stats().memoryUsage, bytes + 4 * 1024 + h.stats().progressiveBytes + h.stats().viewCacheBytes);
  } finally { h.scene.dispose(); }
});

for (const interruption of ["dispose", "revoke", "scope", "world", "context"] as const) {
  test(`partial prepared zone upload frees all three buffers exactly once after ${interruption}`, async () => {
    const h = harness({ zoom: -1 }, { zones: true, metadata: true, cacheScope: batchScope });
    try {
      h.setSaved(zoneFourChunks); h.setMeshVertexCount(30_000);
      if (interruption === "world") h.addWorld("otherworld");
      await h.untilFrame(() => h.stats().zoneStaging === 1, "Hold an incomplete shared allocation");
      assert.equal(h.stats().drawn, 0); assert.equal(h.stats().gpuCreated, 1);
      if (interruption === "dispose") h.scene.dispose();
      else if (interruption === "revoke") h.revokeWorld();
      else if (interruption === "scope") h.setCacheScope("2".repeat(64));
      else if (interruption === "world") { h.setSaved([]); h.scene.command({ action: "world", world: "otherworld" }); }
      else h.dispatch("webglcontextlost");
      await h.flush();
      assert.equal(h.stats().zoneStaging, 0); assert.equal(h.stats().zoneOwners.length, 0);
      assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().buffersDeleted, 3);
      assert.equal(new Set(h.stats().deletedBuffers).size, 3); assert.equal(h.stats().memoryUsage, 0);
    } finally { h.scene.dispose(); }
  });
}

test("a superseded prepared zone decode cannot publish geometry from an older zone manifest", async () => {
  const h = harness({ zoom: -1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(zoneFourChunks); h.setDeferredDecode(true);
    await h.until(() => h.stats().deferredDecodes === 1, "Pause the old zone in the worker");
    assert.equal(h.stats().gpuCreated, 0);
    h.setMeshHeight(80); h.setMeshRevision("c".repeat(64)); h.advance(10_001); await h.flush();
    assert.ok(h.zoneRequests.length >= 2);
    h.setDeferredDecode(false); h.resolveDecodes();
    await h.until(() => h.stats().drawn === 4, "Only the latest zone should publish");
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().gpuDeleted, 0); assert.equal(h.stats().meshBodies, 2);
    near(h.current().center.y, 80);
  } finally { h.resolveDecodes(); h.scene.dispose(); }
});

test("a newer prepared zone manifest cancels a partially uploaded old page before publication", async () => {
  const h = harness({ zoom: 1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved([[0, 0]]); h.setMeshVertexCount(120_000);
    await h.untilFrame(() => h.stats().zoneStaging === 1, "Start a multi-frame page upload");
    assert.equal(h.stats().drawn, 0);
    h.setMeshHeight(80); h.setMeshRevision("c".repeat(64)); h.advance(10_001);
    (h.scene as Scene & { pumpZones(): void }).pumpZones();
    // Deliver the newer catalog between two animation frames, while the earlier buffers are partial.
    for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(h.zoneRequests.length >= 2); assert.equal(h.stats().zoneStaging, 1);
    h.frame();
    assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().buffersDeleted, 3); assert.equal(h.stats().drawn, 0);
    await h.untilFrame(() => h.stats().drawn === 1, "Publish only the newer complete page");
    assert.equal(h.stats().gpuCreated, 2); assert.equal(h.stats().gpuDeleted, 1);
    assert.ok([...h.stats().uploadFrames.values()].every(n => n <= GPU_UPLOAD_BYTES_PER_FRAME));
    near(h.current().center.y, 80);
  } finally { h.scene.dispose(); }
});

test("a prepared zone browser cache restores after fresh authorization without another payload", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({ zoom: -1 }, { zones: true, metadata: true, cacheScope: batchScope, sharedCache });
  seed.setSaved(zoneFourChunks);
  try { await seed.until(() => seed.stats().drawn === 4, "Persist the prepared page"); } finally { seed.scene.dispose(); }
  const h = harness({ zoom: -1 }, { zones: true, metadata: true, cacheScope: batchScope, sharedCache });
  try {
    h.setSaved(zoneFourChunks);
    await h.until(() => h.stats().drawn === 4, "Fresh authorized zone metadata should restore the page");
    assert.ok(h.zoneRequests.length >= 1); assert.equal(h.stats().meshBodies, 0); assert.equal(h.stats().cacheHits, 1); assert.equal(h.stats().gpuCreated, 1);
  } finally { h.scene.dispose(); }
});

test("a prepared zone edit replaces only its own shared allocation and retains an unchanged neighboring zone", async () => {
  const h = harness({ zoom: 1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(nearbyBatchChunks);
    await h.until(() => h.stats().drawn === 8, "Display two neighboring prepared zones");
    const old = new Map(h.stats().drawnChunks.map(chunk => [`${chunk.x}:${chunk.z}`, chunk.vao]));
    assert.equal(h.stats().gpuCreated, 2);
    h.setChunkVertexCount(0, 0, 8); h.setChunkRevision(0, 0, "c".repeat(64)); h.advance(10_001);
    await h.until(() => h.stats().gpuCreated === 3, "Replace the one changed zone");
    assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().meshBodies, 3); assert.equal(h.stats().zoneOwners.length, 2);
    for (const chunk of h.stats().drawnChunks) {
      if (chunk.x >= 2) assert.equal(chunk.vao, old.get(`${chunk.x}:${chunk.z}`));
      else assert.notEqual(chunk.vao, old.get(`${chunk.x}:${chunk.z}`));
    }
  } finally { h.scene.dispose(); }
});

test("a removed prepared zone member disappears without losing the other members", async () => {
  const h = harness({ zoom: -1 }, { zones: true, metadata: true, cacheScope: batchScope });
  try {
    h.setSaved(zoneFourChunks);
    await h.until(() => h.stats().drawn === 4, "Display the original membership");
    h.setSaved(zoneFourChunks.filter(([x, z]) => x !== 1 || z !== 0)); h.advance(10_001);
    await h.until(() => h.stats().drawn === 3 && h.stats().gpuCreated === 2, "Rebuild only the sparse zone membership");
    assert.deepEqual(Array.from(h.stats().drawnChunks, chunk => `${chunk.x}:${chunk.z}`).sort(), ["0:0", "0:1", "1:1"]);
    assert.equal(h.stats().gpuDeleted, 1); assert.equal(h.stats().buffersDeleted, 3); assert.equal(h.stats().zoneOwners[0].references, 3);
  } finally { h.scene.dispose(); }
});

test("batch transport requests the visible nearest chunks together and leaves offscreen chunks out", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    h.setSaved([...nearbyBatchChunks, [1000, 1000]]);
    await h.until(() => h.stats().drawn === nearbyBatchChunks.length, "All visible detailed chunks should render from one bounded request");
    assert.equal(h.batchRequests.length, 1);
    assert.equal(h.batchRequests[0].chunks.length, 8);
    assert.equal(h.batchRequests[0].encoding, "gzip", "Browsers with DecompressionStream should request individually compressed artifacts");
    assert.deepEqual(h.batchRequests[0].chunks[0], { x: 0, z: 0 });
    const distances = h.batchRequests[0].chunks.map(({ x, z }) => (x * 16 + 8) ** 2 + (z * 16 + 8) ** 2);
    assert.deepEqual(distances, [...distances].sort((a, b) => a - b), "Visible chunks must be batched in camera-near order");
    assert.ok(h.batchRequests.every(request => request.world === "plotworld" && request.chunks.every(({ x }) => x !== 1000)));
    assert.equal(h.requests.filter(request => request.url.includes("/mesh/")).length, 0, "Advertised batch support should replace individual HTTP mesh fetches");
    assert.equal(h.stats().meshBodies, 8); assert.equal(h.stats().gpuCreated, 8);
    assert.ok(h.stats().batchWirePayloadBytes < h.stats().batchRawPayloadBytes, "All eight independent gzip members must decompress to their original mesh bodies");
  } finally { h.scene.dispose(); }
});

test("viewports larger than one batch finish through bounded groups without duplicate chunk requests", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    const chunks = Array.from({ length: 12 }, (_, index) => [index % 4, Math.floor(index / 4)]);
    h.setSaved(chunks);
    await h.until(() => h.stats().drawn === 12, "The second group must continue loading after the first batch has drained");
    assert.deepEqual(h.batchRequests.map(request => request.chunks.length), [8, 4]);
    const requested = h.batchRequests.flatMap(request => request.chunks.map(chunk => `${chunk.x}:${chunk.z}`));
    assert.equal(new Set(requested).size, 12);
    assert.equal(h.stats().meshBodies, 12); assert.equal(h.stats().gpuCreated, 12);
  } finally { h.scene.dispose(); }
});

test("a browser without DecompressionStream explicitly requests a lossless identity batch", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8, decompressionStream: false });
  try {
    h.setSaved(nearbyBatchChunks);
    await h.until(() => h.stats().drawn === 8, "The fallback should render every detailed chunk without a native gzip decoder");
    assert.equal(h.batchRequests.length, 1); assert.equal(h.batchRequests[0].encoding, "identity");
    assert.equal(h.stats().batchWirePayloadBytes, h.stats().batchRawPayloadBytes);
    assert.equal(h.stats().gpuCreated, 8);
  } finally { h.scene.dispose(); }
});

test("batched revisits restore byte-identical local geometry from a fresh authorized manifest without payload HTTP", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved(nearbyBatchChunks);
  try { await seed.until(() => seed.stats().drawn === 8, "The first visit should persist all requested mesh data"); }
  finally { seed.scene.dispose(); }
  assert.equal(sharedCache.size, 8);
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks);
    await h.until(() => h.stats().drawn === 8, "The fresh authorized manifest should recover stored geometry");
    assert.equal(h.batchRequests.length, 0, "Exact authorized cache hits need no mesh validation request");
    assert.ok(h.requests.some(request => request.url.startsWith("/api/map/chunks?")), "Local storage cannot replace server authorization");
    assert.equal(h.stats().meshBodies, 0); assert.equal(h.stats().cacheHits, 8); assert.equal(h.stats().gpuCreated, 8);
  } finally { h.scene.dispose(); }
});

test("a fresh batch manifest downloads only the changed chunk and preserves other resident GPU objects", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks);
    await h.until(() => h.stats().drawn === 8, "The initial batch must render before an incremental update");
    const previous = new Map(h.stats().drawnChunks.map(chunk => [`${chunk.x}:${chunk.z}`, chunk.vao]));
    h.setChunkRevision(3, 1, "c".repeat(64)); h.advance(10_001);
    await h.until(() => h.stats().gpuCreated === 9, "Only the changed revision should create replacement geometry");
    assert.equal(h.stats().meshBodies, 9); assert.equal(h.stats().gpuDeleted, 1);
    assert.equal(h.batchRequests.length, 2);
    assert.deepEqual(h.batchRequests[1].chunks, [{ x: 3, z: 1, revision: "b".repeat(64), assetsRevision: "a".repeat(64) }]);
    for (const chunk of h.stats().drawnChunks) {
      if (chunk.x === 3 && chunk.z === 1) assert.notEqual(chunk.vao, previous.get("3:1"));
      else assert.equal(chunk.vao, previous.get(`${chunk.x}:${chunk.z}`));
    }
    h.advance(10_001); await h.flush();
    assert.equal(h.batchRequests.length, 2, "An unchanged subsequent manifest should not issue another payload batch");
  } finally { h.scene.dispose(); }
});

test("a warm batch restores unchanged bodies locally and requests only its changed revision", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved(nearbyBatchChunks);
  try { await seed.until(() => seed.stats().drawn === 8, "Seed every detailed body"); }
  finally { seed.scene.dispose(); }
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks); h.setChunkRevision(3, 1, "c".repeat(64));
    await h.until(() => h.stats().drawn === 8, "Restore seven bodies and download the one changed chunk");
    assert.equal(h.stats().cacheHits, 7); assert.equal(h.stats().meshBodies, 1); assert.equal(h.batchRequests.length, 1);
    assert.deepEqual(h.batchRequests[0].chunks, [{ x: 3, z: 1, revision: "b".repeat(64), assetsRevision: "a".repeat(64) }]);
  } finally { h.scene.dispose(); }
});

for (const fault of ["evicted", "coordinates", "body"] as const) {
  test(`a warm batch repairs a ${fault} cache entry in the same request without sending its old validator`, async () => {
    const seedCache: SharedMeshCache = new Map();
    const seed = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache: seedCache, batchSize: 8 });
    seed.setSaved([[0, 0]]);
    try { await seed.until(() => seed.stats().drawn === 1, "Seed a complete local body"); }
    finally { seed.scene.dispose(); }
    let reads = 0;
    const sharedCache: SharedMeshCache = new class extends Map<string, { key: MeshCacheKey; value: CachedMesh }> {
      override get(id: string) {
        const entry = super.get(id);
        if (++reads === 2 && entry) {
          if (fault === "evicted") { this.delete(id); return undefined; }
          if (fault === "coordinates") new DataView(entry.value.buffer).setInt32(16, 10, true);
          else new DataView(entry.value.buffer).setUint32(0, 0, true);
        }
        return entry;
      }
    }(seedCache);
    const h = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
    try {
      h.setSaved([[0, 0]]);
      await h.until(() => h.stats().drawn === 1, "An invalid local body must fall through immediately to the server");
      assert.equal(h.batchRequests.length, 1); assert.equal(h.stats().meshBodies, 1); assert.equal(h.stats().gpuCreated, 1);
      assert.deepEqual(h.batchRequests[0].chunks, [{ x: 0, z: 0 }]);
      assert.equal(sharedCache.size, 1, "The valid server body repairs local storage");
    } finally { h.scene.dispose(); }
  });
}

test("large warm-cache batches preserve decode and GPU backpressure without payload HTTP", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved(nearbyBatchChunks); seed.setMeshVertexCount(60_000);
  try {
    for (let frame = 0; frame < 5000 && seed.stats().drawn < 8; frame++) await seed.nextFrame();
    assert.equal(seed.stats().drawn, 8, "Seed large detailed meshes");
  }
  finally { seed.scene.dispose(); }
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks);
    for (let frame = 0; frame < 1000 && h.stats().drawn < 8; frame++) {
      await h.nextFrame();
      assert.ok(h.stats().pendingMeshes <= 2, "Cached bodies must obey the same decoded-mesh budget");
      assert.ok(h.stats().stagingMeshes <= 1);
    }
    assert.equal(h.stats().drawn, 8); assert.equal(h.batchRequests.length, 0); assert.equal(h.stats().meshBodies, 0);
    assert.ok([...h.stats().uploadFrames.values()].every(bytes => bytes <= GPU_UPLOAD_BYTES_PER_FRAME));
  } finally { h.scene.dispose(); }
});

test("warm cached geometry cannot bypass an unavailable authorized manifest", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved([[0, 0]]);
  try { await seed.until(() => seed.stats().drawn === 1, "Seed the previous viewer session's body"); }
  finally { seed.scene.dispose(); }
  const h = harness({}, { readyMeshes: true, metadata: true, unavailable: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().cacheHits, 0); assert.equal(h.batchRequests.length, 0);
    assert.ok(h.requests.some(request => request.url.startsWith("/api/map/chunks?")));
  } finally { h.scene.dispose(); }
});

test("revoking access during warm-cache batch decoding prevents any late local geometry", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved([[0, 0]]);
  try { await seed.until(() => seed.stats().drawn === 1, "Seed a locally restorable body"); }
  finally { seed.scene.dispose(); }
  const h = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]); h.setDeferredDecode(true);
    await h.until(() => h.stats().deferredDecodes === 1, "Pause local recovery in the worker");
    assert.equal(h.batchRequests.length, 0);
    h.revokeWorld(); h.resolveDecodes(); await h.flush();
    assert.equal(h.stats().gpuCreated, 0); assert.equal(h.stats().drawn, 0); assert.equal(sharedCache.size, 0);
  } finally { h.resolveDecodes(); h.scene.dispose(); }
});

test("an expired or superseded manifest cannot publish a warm-cache batch decode", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved([[0, 0]]);
  try { await seed.until(() => seed.stats().drawn === 1, "Seed the previous revision"); }
  finally { seed.scene.dispose(); }
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]); h.setDeferredDecode(true);
    await h.until(() => h.stats().deferredDecodes === 1, "Pause the cached revision before publication");
    h.setMeshRevision("c".repeat(64)); h.setMeshHeight(80); h.advance(10_001); await h.flush();
    h.setDeferredDecode(false); h.resolveDecodes();
    await h.until(() => h.stats().drawn === 1, "The newly authorized revision should replace the old cached result");
    assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().meshBodies, 1); assert.equal(h.batchRequests.length, 1);
    near(h.current().center.y, 80);
  } finally { h.resolveDecodes(); h.scene.dispose(); }
});

test("a warm-cache batch requires HTTP validation when manifest freshness expires into backoff", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved([[0, 0]]);
  try { await seed.until(() => seed.stats().drawn === 1, "Seed the local body"); }
  finally { seed.scene.dispose(); }
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]); h.setDeferredDecode(true);
    await h.until(() => h.stats().deferredDecodes === 1, "Pause recovery while the manifest is fresh");
    h.setManifestStatus(503, "30"); h.setDeferredBatch(true); h.advance(10_001); await h.flush();
    h.setDeferredDecode(false); h.resolveDecodes();
    await h.until(() => h.batchRequests.length === 1, "The old manifest must fall back to HTTP revision validation");
    assert.equal(h.stats().gpuCreated, 0, "The 90-second access grace period is not fresh cache validation");
    h.setDeferredBatch(false); h.resolveBatches();
    await h.until(() => h.stats().drawn === 1, "The authorized not-modified response may restore the local bytes");
    assert.equal(h.stats().meshBodies, 0); assert.equal(h.stats().gpuCreated, 1);
  } finally { h.resolveDecodes(); h.resolveBatches(); h.scene.dispose(); }
});

test("native gzip completion does not consume the scene's virtual retry deadlines", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8, nativeCodecDelayMs: 25 });
  try {
    h.setSaved([[0, 0], [1, 0]]); h.setBatchChunkStatus(1, 0, "queued");
    const before = h.stats().now;
    await h.until(() => h.stats().drawn === 1, "The actual gzip body must finish before advancing fake retry time");
    assert.equal(h.stats().now, before, "Native codec wall time must not become simulated scene time");
    assert.equal(h.batchRequests.length, 1); assert.equal(h.stats().meshBodies, 1);
    assert.deepEqual(Array.from(h.stats().drawnChunks, chunk => [chunk.x, chunk.z]), [[0, 0]]);
  } finally { h.scene.dispose(); }
});

test("mixed ready, queued, missing, and error batch entries retain independent retry decisions", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    h.setSaved([[0, 0], [1, 0], [2, 0], [3, 0]]);
    h.setBatchChunkStatus(1, 0, "queued"); h.setBatchChunkStatus(2, 0, "missing"); h.setBatchChunkStatus(3, 0, "error");
    await h.until(() => h.stats().drawn === 1, "One ready chunk should display without waiting for queued neighbors");
    assert.equal(h.batchRequests.length, 1); assert.equal(h.stats().meshBodies, 1);
    h.setBatchChunkStatus(1, 0); h.setBatchChunkStatus(3, 0);
    h.advance(1100);
    await h.until(() => h.stats().drawn === 3, "Ready neighbors should join the map after their individual retry delay", 10_000);
    assert.equal(h.stats().meshBodies, 3);
    assert.ok(h.batchRequests.slice(1).every(request => request.chunks.every(chunk => chunk.x !== 2)), "A missing chunk must keep its longer retry delay");
  } finally { h.scene.dispose(); }
});

test("large batches apply backpressure before decoding or staging all chunks at once", async () => {
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks); h.setMeshVertexCount(60_000);
    let maxPending = 0, maxStaging = 0;
    for (let frame = 0; frame < 5000 && h.stats().drawn < 8; frame++) {
      await h.nextFrame();
      maxPending = Math.max(maxPending, h.stats().pendingMeshes);
      maxStaging = Math.max(maxStaging, h.stats().stagingMeshes);
      assert.ok(h.stats().pendingMeshes <= 2, "A downloaded batch must not expand into eight decoded meshes on the main thread");
      assert.ok(h.stats().stagingMeshes <= 1);
    }
    assert.equal(h.stats().drawn, 8, "Every detailed mesh should finish despite bounded staging");
    assert.equal(h.batchRequests.length, 1); assert.equal(h.stats().meshBodies, 8);
    assert.ok(maxPending > 0); assert.equal(maxStaging, 1);
    assert.ok([...h.stats().uploadFrames.values()].every(bytes => bytes <= GPU_UPLOAD_BYTES_PER_FRAME));
  } finally { h.scene.dispose(); }
});

test("a batched not-modified entry whose local body disappeared retries without a revision", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const seed = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  seed.setSaved([[0, 0]]);
  try { await seed.until(() => seed.stats().drawn === 1, "Seed the persistent body"); }
  finally { seed.scene.dispose(); }
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]); h.setDeferredBatch(true); h.setMetadata({ assetsRevision: "d".repeat(64) });
    await h.until(() => h.batchRequests.length === 1, "The current viewer should validate the cached revision");
    assert.equal(h.batchRequests[0].chunks[0].revision, "b".repeat(64));
    sharedCache.clear(); h.setDeferredBatch(false); h.resolveBatches();
    await h.until(() => h.stats().drawn === 1, "A missing local body must fall back to the server's full current body", 15_000);
    assert.equal(h.batchRequests.length, 2); assert.equal(h.stats().meshBodies, 1);
    assert.equal(h.batchRequests[1].chunks[0].revision, undefined);
  } finally { h.resolveBatches(); h.scene.dispose(); }
});

test("a batched viewer-scope mismatch clears existing authorized GPU and persistent geometry", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The initial viewer should display the map");
    h.setResponseScope("2".repeat(64)); h.setMeshRevision("c".repeat(64)); h.advance(10_001);
    await h.until(() => h.batchRequests.length === 2, "A changed chunk should request a new batch"); await h.flush();
    assert.equal(h.stats().drawn, 0); assert.equal(h.stats().gpuCreated, 1); assert.equal(h.stats().gpuDeleted, 1);
    assert.equal(sharedCache.size, 0, "A login mismatch must purge this viewer's world cache");
    assert.equal(h.requests.filter(request => request.url === "/api/map/mesh-batch").at(-1)?.signal.aborted, true, "Invalid-scope responses must release the transport controller");
    const requests = h.batchRequests.length; h.advance(30_000); await h.flush();
    assert.equal(h.batchRequests.length, requests, "A blocked scene must not keep requesting private data");
  } finally { h.scene.dispose(); }
});

test("a batch for a different world cannot publish geometry even with matching chunk coordinates", async () => {
  const h = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]); h.setBatchResponseWorld("another_world");
    await h.until(() => h.batchRequests.length === 1, "The viewport should request one batch"); await h.flush();
    assert.equal(h.stats().gpuCreated, 0); assert.equal(h.stats().drawn, 0);
  } finally { h.scene.dispose(); }
});

test("revoking access during a batch request aborts the group and never publishes late entries", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks); h.setDeferredBatch(true);
    await h.until(() => h.batchRequests.length === 1, "The first group should wait for transport");
    const request = h.requests.find(request => request.url === "/api/map/mesh-batch")!;
    h.revokeWorld(); h.resolveBatches(); await h.flush(); h.advance(30_000); await h.flush();
    assert.equal(request.signal.aborted, true);
    assert.equal(h.stats().gpuCreated, 0); assert.equal(h.stats().drawn, 0); assert.equal(sharedCache.size, 0);
    assert.equal(h.batchRequests.length, 1);
  } finally { h.resolveBatches(); h.scene.dispose(); }
});

test("a viewer switch during batched decoding cannot publish any late meshes for the previous viewer", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({ zoom: -1 }, { readyMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved(nearbyBatchChunks); h.setDeferredDecode(true);
    await h.until(() => h.stats().deferredDecodes === 1, "Only one batch entry should be waiting for the mesh worker");
    assert.equal(h.stats().gpuCreated, 0);
    h.setCacheScope("2".repeat(64)); h.resolveDecodes(); await h.flush();
    assert.equal(h.stats().gpuCreated, 0); assert.equal(h.stats().drawn, 0);
    assert.ok([...sharedCache.values()].every(entry => entry.key.scope === batchScope), "No previous body may be stored under the new viewer's scope");
    assert.equal(h.batchRequests.length, 1, "A new viewer must obtain a matching authorized manifest before mesh requests resume");
  } finally { h.resolveDecodes(); h.scene.dispose(); }
});

test("a delayed batch cannot replace resident geometry with a revision superseded by a newer manifest", async () => {
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The first revision should render");
    const old = h.stats().drawnChunks[0].vao;
    h.setDeferredBatch(true); h.setMeshRevision("c".repeat(64)); h.advance(10_001);
    await h.until(() => h.batchRequests.length === 2, "The intermediate revision should be in flight");
    h.setMeshRevision("d".repeat(64)); h.setMeshHeight(80); h.advance(10_001); await h.flush();
    h.setDeferredBatch(false); h.resolveBatches();
    await h.until(() => h.stats().gpuCreated === 2, "Only the latest saved revision should replace the GPU");
    assert.equal(h.stats().gpuDeleted, 1); assert.notEqual(h.stats().drawnChunks[0].vao, old);
    assert.equal(h.batchRequests.length, 3); near(h.current().center.y, 80);
  } finally { h.resolveBatches(); h.scene.dispose(); }
});

test("a late missing batch entry cannot erase geometry after a newer manifest confirms the chunk exists", async () => {
  const sharedCache: SharedMeshCache = new Map();
  const h = harness({}, { readyMeshes: true, conditionalMeshes: true, metadata: true, cacheScope: batchScope, sharedCache, batchSize: 8 });
  try {
    h.setSaved([[0, 0]]);
    await h.until(() => h.stats().drawn === 1, "The original saved chunk should render");
    const old = h.stats().drawnChunks[0].vao;
    h.setDeferredBatch(true); h.setBatchChunkStatus(0, 0, "missing"); h.setMetadata({ revision: "c".repeat(64) }); h.advance(10_001);
    await h.until(() => h.batchRequests.length === 2, "The earlier missing result should remain in flight");
    h.setBatchChunkStatus(0, 0); h.setMeshRevision("d".repeat(64)); h.setMeshHeight(80); h.setMetadata({ revision: "d".repeat(64) });
    h.advance(10_001); await h.flush(); h.resolveBatches();
    await h.until(() => h.batchRequests.length === 3, "The newer existence proof must trigger an immediate current-revision request");
    assert.equal(h.stats().drawnChunks[0]?.vao, old, "The late missing result must not create a temporary hole");
    assert.equal(h.stats().gpuDeleted, 0); assert.equal(sharedCache.size, 1, "The current user's stored geometry must survive the stale missing result");
    h.setDeferredBatch(false); h.resolveBatches();
    await h.until(() => h.stats().gpuCreated === 2, "The newly confirmed revision should replace the original mesh");
    assert.equal(h.stats().gpuDeleted, 1); near(h.current().center.y, 80);
  } finally { h.resolveBatches(); h.scene.dispose(); }
});

for (const fault of ["length", "body", "gzip"] as const) {
  test(`an invalid batch ${fault} releases its transport without publishing geometry`, async () => {
    const h = harness({}, { readyMeshes: true, metadata: true, cacheScope: batchScope, batchSize: 8 });
    try {
      h.setSaved([[0, 0]]); h.setBatchFault(fault);
      await h.until(() => h.batchRequests.length === 1, "The malformed response should reach the batch client"); await h.flush();
      assert.equal(h.requests.find(request => request.url === "/api/map/mesh-batch")?.signal.aborted, true);
      assert.equal(h.stats().gpuCreated, 0); assert.equal(h.stats().drawn, 0);
      if (fault === "length") assert.equal(h.stats().batchBodyCancels, 1, "Length rejection must cancel the unread body exactly once");
    } finally { h.scene.dispose(); }
  });
}
