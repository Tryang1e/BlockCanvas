"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { MapExplorerCommand, MapExplorerState, MapSnapshot, MapPlotOverlay, MapPlotSelection, MapPlayerSelection, MapExplorerPlayer } from "@/lib/map-explorer";
import {
  boundedCoordinate, cameraBasis, pixelsPerBlock, ChunkLoadProgress, chunkLoadEstimateLabel, decodeSavedChunks, fullSavedChunkBounds, lightingFor, MAX_3D_ZOOM,
  MAX_VISIBLE_CHUNKS, MIN_MAP_ZOOM, MESH_CACHE_BYTES, MESH_MAX_VERTICES, MESH_MAX_INDICES, MESH_VERTEX_BYTES,
  MAP_CHUNK_REFRESH_MS, MAP_DEFAULT_BYTES_PER_SECOND, mapDragMode, mapRetryDelay, normalizeYaw, orbitAngles, orbitChunkIntersectsPivotRay, orbitPitch, orbitSurfacePivot, panInScreenPlane,
  projectPoint, savedBoundsKey, selectAfterMapDrag, suppressMiddleMouseDefault, surfaceHeightAt,
  wheelZoomDelta, zoomAtPointer, type ChunkMesh, type ChunkMetadata, type SavedChunkSnapshot, type OrbitSurface, type View3D,
} from "@/lib/native-map/client-3d";
import { OrbitMomentum } from "@/lib/native-map/orbit";
import { planSavedPages, readSavedPageResponse, SavedChunkPages, type SavedPagePlan } from "@/lib/native-map/saved-chunk-pages";
import { MapGraphics, progressiveAllocationBytes, type MapDrawChunk, type MapDrawPack } from "@/lib/native-map/map-graphics";
import { ProgressiveMapFrame } from "@/lib/native-map/progressive-frame";
import { parseCoverageProof, type CoverageProof } from "@/lib/native-map/coverage-proof";
import { MAP_SERVICE_ERROR_HEADER, mapServiceIssue, mapServiceIssueLabel, type MapServiceIssue } from "@/lib/native-map/service-status";
import { BrowserMeshCache, type MeshCacheKey } from "@/lib/native-map/browser-mesh-cache";
import { clientMapRequests, type MapClientRequestLease } from "@/lib/native-map/client-request-queue";
import { MapViewSession } from "@/lib/native-map/view-session";
import { terrainRasterSize } from "@/lib/native-map/view-tile-cache";
import { MapMeshProcessor } from "@/lib/native-map/mesh-processing";
import { meshETag, matchesMeshETag } from "@/lib/native-map/mesh-http";
import { GPU_UPLOAD_BYTES_PER_FRAME, MeshGPUUpload } from "@/lib/native-map/gpu-mesh-upload";
import { meshGPUBytes, supportsQuadInstances, type QuadGPUInstances } from "@/lib/native-map/quad-instances";
import { readMeshBatchResponse, decodeMeshBatchEntry } from "@/lib/native-map/mesh-batch-client";
import { ZoneStream, spreadZoneTargets, type ZoneContext, type ZoneInfo, type ZoneTarget } from "@/lib/native-map/zone-client";
import type { DecodedZonePage } from "@/lib/native-map/zone-mesh";
import type { InitialMapLocation, NativeMapHandle } from "./NativeMapCanvas";
import styles from "./map.module.css";

type LightingMode = "server" | "day" | "night";
type Initial3DLocation = InitialMapLocation & { map?: string; yaw?: number; pitch?: number; lighting?: LightingMode };
type Camera = View3D & { world: string; players: boolean; lighting: LightingMode };
type Props = {
  snapshot: MapSnapshot; initial: Initial3DLocation; onState: (state: MapExplorerState) => void;
  plots?: MapPlotOverlay[]; onPlotSelect?: (selection: MapPlotSelection) => void; onPlayerSelect?: (selection: MapPlayerSelection) => void;
};
type Latest = { snapshot: MapSnapshot; onState: Props["onState"]; plots: MapPlotOverlay[]; onPlotSelect?: Props["onPlotSelect"]; onPlayerSelect?: Props["onPlayerSelect"] };
type ZoneOwner = { vao: WebGLVertexArrayObject; vertex: WebGLBuffer; index: WebGLBuffer; slot?: WebGLBuffer; instances?: QuadGPUInstances; bytes: number; references: number; revision: string; world: string; pack: MapDrawPack; memberKeys: readonly string[] };
type GPUChunk = { vao: WebGLVertexArrayObject; vertex: WebGLBuffer; index: WebGLBuffer; slot?: WebGLBuffer; instances?: QuadGPUInstances; count: number; bytes: number; groundY: number; minY: number; maxY: number; revision: string; assetsRevision: string; heights: Float32Array; heightValidUntil: number; owner?: ZoneOwner; firstIndex?: number; pack?: MapDrawPack };
type PendingZone = { page: DecodedZonePage; context: ZoneContext };
type Chunk = { world: string; x: number; z: number; gpu: GPUChunk | null; retryAt: number; state: "ready" | "pending" | "missing" | "error" | "budget" };
type PendingMesh = { chunk: Chunk; mesh: ChunkMesh; heights: Float32Array; revision: string; assetsRevision: string; scope?: string; source: SavedChunkSnapshot | null };
type Point = { x: number; y: number };
type Hit = { player: MapExplorerPlayer; x: number; y: number } | { plot: MapPlotOverlay; polygon: Point[] };
const NO_PLOTS: MapPlotOverlay[] = [];
const MAX_DRAW_INDICES = 12_000_000;
const MAX_RESPONSE_BYTES = 64 + MESH_MAX_VERTICES * MESH_VERTEX_BYTES + MESH_MAX_INDICES * 4;
// The server permits ten minutes of progress under the shared download budget.
const MESH_REQUEST_TIMEOUT_MS = 10 * 60_000 + 15_000;
// Unbound/legacy heights expire quickly so new taller buildings remain discoverable.
// Source-bound zone heights instead follow the renewed proof for that exact geometry.
const RESIDENT_HEIGHT_TTL_MS = 30_000;
// Keep a small, optional image of already drawn opaque blocks during pan/zoom.
// This is part of the existing GPU ceiling, never an additional allocation cap.
const PROGRESS_PREVIEW_BYTES = 4 * 1024 * 1024;
// Hidden maps still own buffers: include them in the same shared GPU ceiling.
const residentScenes = new Set<NativeScene>();

function initialCamera(snapshot: MapSnapshot, initial: Initial3DLocation): Camera {
  const requested = snapshot.worlds.find((world) => world.name === initial.world), world = requested || snapshot.worlds[0];
  const useCoordinates = !initial.world || !!requested, map = initial.map === "surface" ? "surface" : "isometric";
  return {
    world: world?.name || "", x: boundedCoordinate((useCoordinates ? initial.x : undefined) ?? world?.center.x ?? 0),
    y: (useCoordinates ? initial.y : undefined) ?? world?.center.y ?? 64,
    z: boundedCoordinate((useCoordinates ? initial.z : undefined) ?? world?.center.z ?? 0),
    zoom: Math.max(MIN_MAP_ZOOM, Math.min(MAX_3D_ZOOM, initial.zoom ?? 2)), map,
    yaw: map === "surface" ? 0 : normalizeYaw(initial.yaw ?? 45), pitch: map === "surface" ? 90 : orbitPitch(initial.pitch ?? 55),
    players: true, lighting: initial.lighting === "day" || initial.lighting === "night" ? initial.lighting : "server",
  };
}

function insidePolygon(point: Point, polygon: Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Owns GPU resources and bounded streaming; React only receives throttled camera/status updates. */
class NativeScene {
  private gl: WebGL2RenderingContext;
  private graphics: MapGraphics;
  private camera: Camera;
  private orbit = { yaw: 45, pitch: 55 };
  private momentum = new OrbitMomentum();
  private orbitGesture = false;
  private motionUntil = 0;
  private motionTimer: ReturnType<typeof setTimeout> | null = null;
  private viewCacheRequested = false;
  private completedViewCacheKey = "";
  private progressPreviewAt = -Infinity;
  private progressPreviewKey = "";
  private catalog: MapSnapshot;
  private width = 1;
  private height = 1;
  private readonly minimumZoom = MIN_MAP_ZOOM;
  private cache = new Map<string, Chunk>();
  private browserCache = new BrowserMeshCache();
  private viewSession: MapViewSession;
  private zoneStream: ZoneStream | null = null;
  private zoneOwners = new Map<string, ZoneOwner>();
  private zonePending = new Map<string, PendingZone>();
  private zoneUploading: { entry: PendingZone; upload: MeshGPUUpload; bytes: number } | null = null;
  private zoneHints = new Map<string, { metadata: ChunkMetadata; expiresAt: number; sourceRevision?: string }>();
  private zoneTargetKey = "";
  private zoneTargetAt = 0;
  private zoneTargetTimer: ReturnType<typeof setTimeout> | null = null;
  private zoneWantedSource: unknown = null;
  private zoneTargets: ZoneTarget[] = [];
  private zoneForeground = new Set<string>();
  private zoneRejected = new Map<string, number>();
  private zoneRetryOnViewChange = new Set<string>();
  private zoneBudgetNeeded = new Map<string, number>();
  private zoneBudgetLimit = 0;
  private zoneBudgetViewKey = "";
  private processor: MapMeshProcessor;
  private selectionSource: SavedChunkSnapshot | null = null;
  private selectionCommittedSource: SavedChunkSnapshot | null = null;
  private selectionAssets = "";
  private savedRevisions = new Map<string, string>();
  private savedMetadata = new Map<string, ChunkMetadata>();
  private savedAllowed = new Set<string>();
  private selectionHeightEpoch = 0;
  private selectionHeightsExpireAt = Infinity;
  private selectionHintsDormant = false;
  private selectionKey = "";
  private selectionBusy = false;
  private selectionAt = 0;
  private selectionTimer: ReturnType<typeof setTimeout> | null = null;
  private frameDirty = true;
  private frameData = { drawing: [] as MapDrawChunk[], loaded: 0, missing: 0, errors: 0, pending: 0, limited: false };
  private saved: SavedChunkSnapshot | null = null;
  private savedWorld = "";
  private savedRequest: AbortController | null = null;
  private savedPages = new SavedChunkPages();
  private savedPageContext = "";
  private savedPlan: SavedPagePlan | null = null;
  private savedPlanKey = "";
  private savedRetryAt = 0;
  private savedBackoff = false;
  private savedIssue: MapServiceIssue | null = null;
  private savedExpiresAt = 0;
  private savedWantedKey = "";
  private savedWantedAt = 0;
  private savedRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private nextRequestAt = 0;
  private preferNewChunk = true;
  private loadingProgress = new ChunkLoadProgress();
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private groundY = 64;
  private active = new Map<string, AbortController>();
  private pending = new Map<string, PendingMesh>();
  private batchActive: AbortController | null = null;
  private uploading: { key: string; entry: PendingMesh; upload: MeshGPUUpload; bytes: number; wasAlreadyReady: boolean; assetsRevision: string; scope?: string } | null = null;
  private wanted = new Map<string, { world: string; x: number; z: number }>();
  private gpuBytes = 0;
  private gpuUploads = 0;
  private firstTerrainAt = 0;
  private resumeAt = 0;
  private resumeGeneration = 0;
  private resumeDuration = 0;
  private animation = 0;
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private visible = false;
  private lost = false;
  private blockedWorld = "";
  private coverageProof: CoverageProof | null = null;
  private coverageBounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;
  private coverageRequest: AbortController | null = null;
  private coverageRetryAt = 0;
  private progressive = new ProgressiveMapFrame();
  private progressiveKey = "";
  private progressiveError = "";
  private progressiveBudgetView = "";
  private progressivePageBytes = 0;
  private progressivePages = new Map<string, string[]>();
  private progressiveMissingSource: unknown = null;
  private groundKey = "";
  private autoGround = true;
  private hasGround = false;
  private hits: Hit[] = [];
  private lastStatus = "";
  private pointers = new Map<number, Point>();
  private press: { x: number; y: number; moved: boolean; mode: "pan" | "orbit" } | null = null;
  private resizeObserver: ResizeObserver;
  private timer: ReturnType<typeof setInterval>;

  constructor(
    private canvas: HTMLCanvasElement,
    private overlay: HTMLCanvasElement,
    private holder: HTMLDivElement,
    private latest: () => Latest,
    initial: Initial3DLocation,
    private status: (message: string) => void,
  ) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: true, powerPreference: "low-power", preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;
    this.graphics = new MapGraphics(gl, () => this.redraw());
    this.processor = new MapMeshProcessor();
    this.camera = initialCamera(latest().snapshot, initial);
    this.viewSession = new MapViewSession(latest().snapshot.cacheScope, this.camera.world, initial);
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    const restored = this.viewSession.read(this.camera.world, navigation?.type || "navigate");
    if (restored) this.camera = { ...initialCamera(latest().snapshot, restored), players: restored.players };
    if (this.camera.map === "isometric") this.orbit = { yaw: this.camera.yaw, pitch: this.camera.pitch };
    this.groundY = this.camera.y;
    this.catalog = latest().snapshot;
    this.resizeObserver = new ResizeObserver(([entry]) => {
      if (this.disposed) return;
      const visible = entry.contentRect.width > 0 && entry.contentRect.height > 0;
      if (this.visible !== visible) {
        this.visible = visible;
        if (visible) {
          residentScenes.add(this);
          const budget = this.memoryBudget();
          for (const scene of residentScenes) scene.trimGPU(budget);
          this.resumeAt = performance.now(); this.resumeGeneration++;
          this.frameDirty = true;
        } else {
          this.suspend();
        }
      }
      // display:none must not replace the last usable viewport with a 1px view.
      if (!visible) return;
      this.width = Math.max(1, entry.contentRect.width); this.height = Math.max(1, entry.contentRect.height);
      this.syncRasterSize();
      this.redraw();
    });
    this.resizeObserver.observe(holder);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("mousedown", this.onMiddleMouse);
    canvas.addEventListener("auxclick", this.onMiddleMouse);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("lostpointercapture", this.onPointerCancel);
    canvas.addEventListener("contextmenu", this.onContextMenu);
    canvas.addEventListener("dblclick", this.onDoubleClick);
    canvas.addEventListener("keydown", this.onKeyDown);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("blur", this.onBlur);
    this.timer = setInterval(() => { if (!document.hidden) this.redraw(); }, 1000);
    this.redraw();
  }

  private setStatus(message: string) { if (message !== this.lastStatus) { this.lastStatus = message; this.status(message); } }
  private isBlocked() { return !!this.blockedWorld && this.blockedWorld === this.camera.world; }

  private syncRasterSize() {
    // The terrain buffer is also the source of cached tiles. Cap its sampling,
    // not the block models, and let CSS enlarge those pixels without smoothing.
    const { pixelWidth, pixelHeight } = terrainRasterSize(this.camera.zoom, this.width, this.height, window.devicePixelRatio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth; this.canvas.height = pixelHeight;
      this.resetProgressive(); this.graphics.invalidateDrawingBuffer();
      this.frameDirty = true;
    }
    // Labels, player markers and picking stay in full-resolution CSS coordinates.
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const overlayWidth = Math.max(1, Math.round(this.width * ratio)), overlayHeight = Math.max(1, Math.round(this.height * ratio));
    if (this.overlay.width !== overlayWidth || this.overlay.height !== overlayHeight) {
      this.overlay.width = overlayWidth; this.overlay.height = overlayHeight;
    }
  }

  private wideView() {
    const chunkPixels = 16 * pixelsPerBlock(this.camera.zoom);
    // A large viewport can exceed the resident work set even at a positive zoom.
    return this.saved?.zoneSize === 2 && (this.progressiveBudgetView === this.budgetViewKey() || this.camera.zoom <= 0 ||
      Math.ceil(this.width / chunkPixels) * Math.ceil(this.height / chunkPixels) > 256);
  }
  private budgetViewKey() { return `${this.catalog.cacheScope}:${this.graphics.revision}:${this.selectionViewKey()}`; }
  private continuePastGraphicsLimit() {
    if (this.saved?.zoneSize !== 2 || this.progressiveBudgetView === this.budgetViewKey()) return;
    // The resident renderer protects visible geometry. Once it fills up, switch
    // this camera to accumulation so captured pages can be recycled at any zoom.
    this.progressiveBudgetView = this.budgetViewKey();
    this.coverageRetryAt = 0; this.frameDirty = true; this.redraw();
  }
  private coverageCurrent() {
    const proof = this.coverageProof;
    return !!proof && proof.expiresAt > Date.now() && proof.world === this.camera.world &&
      proof.scope === this.catalog.cacheScope && proof.assetsRevision === this.graphics.revision && !this.isBlocked();
  }

  private resetProgressive() {
    this.graphics.resetProgressive(); this.progressive.reset(); this.progressivePages.clear();
    this.progressPreviewKey = "";
    this.progressiveMissingSource = null;
    this.progressiveKey = ""; this.progressiveError = "";
    this.zoneTargetKey = ""; this.zoneWantedSource = null;
  }

  private refreshCoverage() {
    if ((!this.wideView() && !this.viewCacheRequested) || this.disposed || !this.visible || document.hidden || this.lost || this.isBlocked() ||
      !this.catalog.cacheScope || this.graphics.state !== "ready" || this.coverageRequest || Date.now() < this.coverageRetryAt) return;
    const context = { world: this.camera.world, scope: this.catalog.cacheScope, assetsRevision: this.graphics.revision };
    if (!context.world) return;
    const controller = new AbortController(), requestedAt = Date.now(); this.coverageRequest = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    const valid = () => !controller.signal.aborted && !this.disposed && this.camera.world === context.world &&
      this.catalog.cacheScope === context.scope && this.graphics.revision === context.assetsRevision;
    void (async () => {
      let lease: MapClientRequestLease | null = null, response: Response | undefined;
      try {
        lease = await clientMapRequests.acquire("control", signal);
        if (!valid() || signal.aborted) return;
        response = await fetch(`/api/map/coverage?world=${encodeURIComponent(context.world)}`, {
          cache: "no-store", signal,
        });
        lease.observe(response);
        if (!valid()) return;
        if ([401, 403, 404].includes(response.status)) {
          this.blockedWorld = context.world; this.clearWorld(context.world); this.coverageProof = null;
          return;
        }
        if (response.status === 202 || !response.ok) {
          // Pending/busy refreshes are not a new source epoch. Keep already
          // verified pixels until the existing proof expires, without extending
          // its authorization or accepting a pending response as a fresh proof.
          const busy = response.status === 503 && response.headers.get(MAP_SERVICE_ERROR_HEADER) === "processor_busy";
          if (response.status === 503 && (!busy || !this.coverageCurrent())) { this.coverageProof = null; this.resetProgressive(); }
          this.coverageRetryAt = Date.now() + mapRetryDelay(response.status, response.headers.get("Retry-After"), Date.now());
          return;
        }
        if (!response.body) throw new Error("Missing map coverage proof");
        const reader = response.body.getReader(), parts: Uint8Array[] = []; let bytes = 0;
        try {
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            bytes += value.byteLength; if (bytes > 16_384) throw new Error("Large map coverage proof"); parts.push(value);
          }
        } catch (error) { await reader.cancel().catch(() => {}); throw error; }
        finally { reader.releaseLock(); }
        lease.release(); lease = null;
        const body = new Uint8Array(bytes); let offset = 0;
        for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
        const raw = JSON.parse(new TextDecoder().decode(body));
        if (!valid()) return;
        if (raw.assetsRevision && raw.assetsRevision !== context.assetsRevision) { this.clearWorld(context.world); this.coverageProof = null; this.graphics.invalidateAssets(); return; }
        const proof = parseCoverageProof(raw, context, requestedAt, Date.now()), bounds = raw.regionBounds;
        if (!proof || !(bounds === null || bounds && [bounds.minX, bounds.maxX, bounds.minZ, bounds.maxZ].every(value =>
          Number.isSafeInteger(value) && Math.abs(value) <= 1_875_000) && bounds.minX <= bounds.maxX && bounds.minZ <= bounds.maxZ))
          throw new Error("Invalid map coverage proof");
        const previous = this.coverageProof;
        if (previous && (previous.revision !== proof.revision || previous.scope !== proof.scope || previous.world !== proof.world || previous.assetsRevision !== proof.assetsRevision)) {
          this.clearWorld(context.world); this.savedPages.reset(); this.saved = null; this.savedExpiresAt = 0;
          this.savedRetryAt = 0; this.savedPlanKey = ""; this.savedPlan = null;
        }
        if (!previous && this.saved && this.saved.sourceRevision !== proof.revision) {
          this.savedPages.reset(); this.saved = null; this.savedExpiresAt = 0; this.savedRetryAt = 0;
          this.savedPlanKey = ""; this.savedPlan = null;
        }
        // Resident-only catalogs have no source-epoch echo. Revalidate that small
        // metadata immediately when accumulation is first enabled; otherwise warm
        // GPU pages cannot be captured and can repeatedly displace one another.
        if (!previous) this.zoneStream?.reset();
        this.coverageProof = proof; this.coverageBounds = bounds;
        this.savedPages.setCoverageProof(proof); this.zoneStream?.setCoverageProof(proof);
        // A failed/expired proof may have widened the worker's bounds. Rebuild
        // once after renewal, not continuously while authorization is pending.
        if (this.selectionHintsDormant) this.selectionSource = null;
        const renewed = this.savedPages.snapshot(Date.now());
        if (this.saved && renewed) this.savedExpiresAt = renewed.expiresAt;
        // Refresh only the small world proof. Unchanged source files validate the
        // existing page generation without 31,000 individual catalog refreshes.
        this.coverageRetryAt = Date.now() + 10_000;
      } catch {
        if (valid()) this.coverageRetryAt = Date.now() + 3000;
      } finally {
        controller.abort();
        if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
        lease?.release();
        if (this.coverageRequest === controller) this.coverageRequest = null; this.redraw();
      }
    })();
  }

  private drawChunk(chunk: Chunk): MapDrawChunk {
    const gpu = chunk.gpu!;
    return { vao: gpu.vao, count: gpu.count, x: chunk.x, z: chunk.z, minY: gpu.minY, maxY: gpu.maxY,
      firstIndex: gpu.firstIndex, pack: gpu.pack, instances: gpu.instances };
  }

  private progressivePageRetained(revision: string) {
    const keys = this.progressivePages.get(revision);
    return !!this.progressiveKey && this.progressive.phase === "opaque" && !!keys && this.progressive.pageCaptured(revision, keys);
  }

  private capturableChunk(key: string, chunk: Chunk) {
    return !!chunk.gpu?.owner && chunk.world === this.camera.world && this.savedAllowed.has(key) &&
      this.coverageCurrent() && this.saved?.sourceRevision === this.coverageProof!.revision &&
      !!this.zoneStream?.sourcePageCurrent(Math.floor(chunk.x / 2), Math.floor(chunk.z / 2), chunk.gpu.owner.revision);
  }

  private paintProgressive(light: ReturnType<typeof lightingFor>, discoveryComplete: boolean) {
    if (!this.coverageCurrent()) {
      this.frameData = { drawing: [], loaded: 0, missing: 0, errors: 0, pending: this.wanted.size, limited: false };
      this.graphics.hideProgressive(); return;
    }
    const view = this.camera;
    const key = [this.coverageProof!.revision, view.world, view.x, view.y, view.z, view.yaw, view.pitch, view.zoom,
      view.map, view.lighting, this.width, this.height, this.canvas.width, this.canvas.height, this.graphics.revision].join(":");
    if (this.progressiveKey !== key) {
      this.resetProgressive();
      try {
        // Leave room for the largest observed immutable page. If a larger page
        // arrives later, rebuild with smaller working tiles rather than reject it.
        const baseBytes = this.graphics.bytes;
        const allocation = progressiveAllocationBytes(this.canvas.width, this.canvas.height,
          this.memoryBudget() - baseBytes - this.progressivePageBytes);
        this.trimGPU(this.memoryBudget() - allocation);
        this.graphics.beginProgressive({ key, view: { ...view }, width: this.width, height: this.height,
          pixelWidth: this.canvas.width, pixelHeight: this.canvas.height, light,
          // trimGPU can remove optional view-cache textures. Do not turn that
          // reclaimed space into a larger framebuffer than the plan reserved.
          maxBytes: Math.min(this.graphics.bytes + allocation,
            this.memoryBudget() - this.gpuBytes - (this.uploading?.bytes || 0) - (this.zoneUploading?.bytes || 0)),
          maxAllocationBytes: allocation });
        this.graphics.resolveProgressive(); this.progressiveKey = key;
        for (const [chunkKey, chunk] of this.cache) if (chunk.gpu?.owner) {
          const revision = chunk.gpu.owner.revision, keys = this.progressivePages.get(revision) || [];
          keys.push(chunkKey); this.progressivePages.set(revision, keys);
        }
        this.zoneRejected.clear(); this.zoneRetryOnViewChange.clear(); this.zoneBudgetNeeded.clear();
      } catch {
        this.progressiveKey = key; this.progressiveError = "현재 그래픽 메모리에서 이 화면 해상도의 전체 지도를 구성할 수 없습니다.";
      }
    }
    if (this.progressiveError) {
      this.frameData = { drawing: [], loaded: 0, missing: 0, errors: 1, pending: this.wanted.size, limited: false };
      this.graphics.hideProgressive(); return;
    }
    const oldPhase = this.progressive.phase;
    this.progressive.targets(this.wanted);
    if (this.progressiveMissingSource !== this.wanted) {
      for (const [chunkKey, chunk] of this.wanted) if (this.zoneStream?.sourceMissing(chunk.x, chunk.z)) this.progressive.accept({
        key: chunkKey, x: chunk.x, z: chunk.z, minY: 0, maxY: 0, count: 0,
        revision: `missing:${this.coverageProof!.revision}`, pageRevision: `missing:${Math.floor(chunk.x / 2)}:${Math.floor(chunk.z / 2)}`,
      });
      this.progressiveMissingSource = this.wanted;
    }
    if (oldPhase !== "opaque" && this.progressive.phase === "opaque") this.graphics.reopenProgressiveOpaque();
    let more = false, submittedIndices = 0;
    if (this.progressive.phase === "opaque") {
      const chunks: Chunk[] = []; let indices = 0;
      for (const [chunkKey, chunk] of this.cache) {
        const gpu = chunk.gpu;
        if (!gpu || !this.capturableChunk(chunkKey, chunk) || this.progressive.captured(chunkKey, gpu.revision)) continue;
        if ((indices + gpu.count) * 2 > MAX_DRAW_INDICES) { more = true; continue; }
        indices += gpu.count; chunks.push(chunk);
      }
      if (chunks.length) {
        this.graphics.appendProgressiveOpaque(chunks.map(chunk => this.drawChunk(chunk)));
        submittedIndices += indices * 2;
        for (const chunk of chunks) {
          const gpu = chunk.gpu!, chunkKey = `${view.world}:${chunk.x}:${chunk.z}`;
          if (!this.progressive.accept({ key: chunkKey, x: chunk.x, z: chunk.z, minY: gpu.minY, maxY: gpu.maxY,
            revision: gpu.revision, pageRevision: gpu.owner?.revision || gpu.revision, count: gpu.count })) {
            this.resetProgressive(); this.redraw(); return;
          }
        }
        this.graphics.resolveProgressive();
      }
      if (this.progressive.seal(view, discoveryComplete)) {
        this.graphics.resolveProgressive(); this.zoneTargetKey = ""; this.zoneWantedSource = null; more = true;
      }
    }
    if (this.progressive.phase === "transparent") {
      const chunks = this.progressive.transparentBatch(item => this.cache.get(item.key)?.gpu?.revision === item.revision, MAX_DRAW_INDICES - submittedIndices);
      if (chunks.length) {
        this.graphics.appendProgressiveTransparent(chunks.map(item => this.drawChunk(this.cache.get(item.key)!)));
        this.progressive.committedTransparent(chunks); this.zoneTargetKey = ""; this.zoneWantedSource = null; more = true;
      }
    }
    this.graphics.presentProgressive();
    const loaded = this.progressive.capturedCount;
    this.frameData = { drawing: [], loaded, missing: 0, errors: 0, pending: this.wanted.size - loaded, limited: false };
    if (loaded) {
      if (!this.firstTerrainAt) this.firstTerrainAt = Math.round(performance.now());
      if (this.resumeAt) { this.resumeDuration = Math.round(performance.now() - this.resumeAt); this.resumeAt = 0; }
    }
    if (this.progressive.phase === "complete" && this.graphics.advanceProgressiveTile()) {
      // Full-detail pixels from completed tiles remain in the result texture.
      // Replay immutable pages through the next bounded working tile, preferring
      // the bounded local cache (evicted entries use the existing transfer QoS).
      this.progressive.reset(); this.progressiveMissingSource = null;
      // The next tile may wait for an evicted page. Resolve its empty background
      // now so presenting completed tiles remains valid while that page is read.
      this.graphics.resolveProgressive();
      this.zoneTargetKey = ""; this.zoneWantedSource = null;
      this.frameData = { drawing: [], loaded: 0, missing: 0, errors: 0, pending: this.wanted.size, limited: false };
      more = true;
    }
    if (more && this.progressive.phase !== "complete") this.redraw();
  }

  private suspend() {
    this.viewSession.write(this.camera, true);
    this.cancelGesture();
    cancelAnimationFrame(this.animation); this.animation = 0;
    this.savedRequest?.abort(); this.savedRequest = null;
    this.coverageRequest?.abort(); this.coverageRequest = null;
    for (const controller of this.active.values()) controller.abort(); this.active.clear(); this.pending.clear();
    this.cancelUpload(); this.cancelZoneUpload(); this.zoneStream?.pause(); this.zonePending.clear();
    this.hits = []; this.frameDirty = true;
  }

  private onVisibilityChange = () => {
    if (document.hidden) this.suspend();
    else { this.resumeAt = performance.now(); this.resumeGeneration++; this.frameDirty = true; this.redraw(); }
  };
  private onPageHide = () => { this.viewSession.write(this.camera, true); };
  private onBlur = () => { this.cancelGesture(); this.frameDirty = true; this.redraw(); };

  private cancelGesture() {
    this.momentum.stop(); this.orbitGesture = false;
    this.motionUntil = 0;
    if (this.motionTimer) clearTimeout(this.motionTimer);
    this.motionTimer = null;
    for (const pointer of this.pointers.keys()) if (this.canvas.hasPointerCapture?.(pointer)) this.canvas.releasePointerCapture(pointer);
    this.pointers.clear(); this.press = null;
  }

  private *orbitSurfaces(): Generator<OrbitSurface> {
    for (const target of this.drawingData().drawing) {
      const gpu = this.cache.get(`${this.camera.world}:${target.x}:${target.z}`)?.gpu;
      if (!gpu || !orbitChunkIntersectsPivotRay(this.camera, target.x, target.z, gpu.minY, gpu.maxY)) continue;
      for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
        const y = gpu.heights[x + z * 16];
        if (Number.isFinite(y)) yield { minX: target.x * 16 + x, minZ: target.z * 16 + z,
          maxX: target.x * 16 + x + 1, maxZ: target.z * 16 + z + 1, y };
      }
    }
  }

  private lockOrbitPivot() {
    if (this.camera.map !== "isometric") return;
    const pivot = orbitSurfacePivot(this.camera, this.orbitSurfaces());
    this.autoGround = false; this.hasGround = true; this.groundY = pivot.y;
    this.change(pivot);
  }

  private startOrbit() {
    this.lockOrbitPivot();
    this.momentum.begin(performance.now()); this.orbitGesture = true;
  }

  private redraw = () => {
    if (!this.disposed && this.visible && !document.hidden && !this.lost && !this.animation) this.animation = requestAnimationFrame(this.paint);
  };

  private memoryBudget() { return Math.floor(MESH_CACHE_BYTES / Math.max(1, residentScenes.size)); }
  private memoryUsage() { return this.gpuBytes + this.graphics.bytes + (this.uploading?.bytes || 0) + (this.zoneUploading?.bytes || 0); }

  private zoneMeshBudget(requiredBytes = 0) {
    const available = this.memoryBudget() - this.graphics.bytes;
    // Reserve only the part of the preview allowance not already accounted for
    // in graphics.bytes. An unusually large page may use this optional reserve.
    const reserve = this.wideView() ? Math.max(0, PROGRESS_PREVIEW_BYTES - this.graphics.viewCacheBytes) : 0;
    return requiredBytes > available - reserve ? available : available - reserve;
  }

  private trimOptionalViewCache(requiredBytes = 0) {
    const excess = this.memoryUsage() + requiredBytes - this.memoryBudget();
    if (excess > 0) this.graphics.trimViewCache(Math.max(0, this.graphics.viewCacheBytes - excess));
  }

  private viewCacheFrame(light: ReturnType<typeof lightingFor>) {
    const latest = this.latest(), proof = this.coverageProof;
    if (!proof || !this.coverageCurrent() || this.isBlocked() || this.graphics.state !== "ready" ||
      latest.snapshot.cacheScope !== this.catalog.cacheScope || !latest.snapshot.worlds.some(world => world.name === this.camera.world) ||
      !this.saved?.available || this.savedWorld !== this.camera.world || Date.now() >= this.savedExpiresAt || this.saved.sourceRevision !== proof.revision) return null;
    return { binding: JSON.stringify([proof.scope, proof.world, proof.assetsRevision, proof.revision, this.camera.lighting, light.daylight, ...light.direction]),
      view: { ...this.camera }, width: this.width, height: this.height, pixelWidth: this.canvas.width, pixelHeight: this.canvas.height };
  }

  private completeResidentView() {
    for (const [key, chunk] of this.wanted) {
      if (this.zoneStream?.sourceMissing(chunk.x, chunk.z)) continue;
      const cached = this.cache.get(key);
      if (!cached?.gpu || !this.capturableChunk(key, cached)) return false;
    }
    return this.wanted.size > 0;
  }

  private trimGPU(limit: number) {
    if (this.memoryUsage() > limit) this.graphics.trimViewCache(Math.max(0, this.graphics.viewCacheBytes - (this.memoryUsage() - limit)));
    if (this.memoryUsage() <= limit) return;
    if (this.uploading && this.uploading.bytes + this.graphics.bytes > limit) this.cancelUpload();
    if (this.zoneUploading && this.zoneUploading.bytes + this.graphics.bytes > limit) this.cancelZoneUpload();
    this.frameDirty = true;
    const candidates = [...this.cache.entries()].sort(([a, ac], [b, bc]) => {
      if (this.wanted.has(a) !== this.wanted.has(b)) return this.wanted.has(a) ? 1 : -1;
      const distance = (chunk: Chunk) => (chunk.x * 16 + 8 - this.camera.x) ** 2 + (chunk.z * 16 + 8 - this.camera.z) ** 2;
      return distance(bc) - distance(ac);
    });
    for (const [key, chunk] of candidates) {
      if (this.memoryUsage() <= limit) break;
      if (!chunk.gpu) continue;
      if (chunk.gpu.owner) { this.evictZone(chunk.gpu.owner); continue; }
      this.destroyGPU(chunk.gpu);
      this.cache.set(key, { ...chunk, gpu: null, state: "budget", retryAt: Infinity });
    }
    // A hidden full-resolution framebuffer participates in the same ceiling.
    // Another scene can reduce this scene's share below its framebuffer alone.
    if (this.memoryUsage() > limit && this.progressiveKey) this.resetProgressive();
    if (this.memoryUsage() > limit) { this.cancelUpload(); this.cancelZoneUpload(); }
    this.redraw();
  }

  private publish = () => {
    this.publishTimer = null;
    if (this.disposed) return;
    const current = this.latest(), view = this.camera;
    this.viewSession.write(view);
    // Bounded diagnostics let loading/cache behavior be verified without
    // exposing source data or adding work to camera frames.
    if (this.holder.dataset) {
      const stats = this.zoneStream?.stats();
      const processing = this.processor.stats();
      const requests = clientMapRequests.stats();
      Object.assign(this.holder.dataset, {
        mapLoaded: String(this.frameData.loaded), mapWanted: String(this.wanted.size), mapGpuBytes: String(this.memoryUsage()),
        mapGpuUploads: String(this.gpuUploads), mapFirstTerrainMs: String(this.firstTerrainAt),
        mapResumeMs: String(this.resumeDuration), mapResumeGeneration: String(this.resumeGeneration), mapZoom: String(view.zoom),
        mapVisible: String(this.visible && !document.hidden),
        mapServiceState: this.savedIssue || stats?.serviceIssue || (this.saved?.available ? "ready" : "loading"),
        mapComputeBackend: processing.backend, mapSelectionMs: processing.elapsedMs.toFixed(2), mapSelectionInput: String(processing.inputCount), mapWorker: String(processing.worker),
        mapCacheHits: String(stats?.cacheHits || 0), mapNetworkPages: String(stats?.networkPages || 0), mapDecodedPages: String(stats?.decodedPages || 0),
        mapViewCacheHits: String(this.graphics.viewCacheStats.hits), mapViewCacheTiles: String(this.graphics.viewCacheStats.tiles),
        mapViewCacheBytes: String(this.graphics.viewCacheBytes),
        mapProgressPreviewBytes: String(this.graphics.viewCacheStats.previewBytes || 0),
        mapProgressPreviewHits: String(this.graphics.viewCacheStats.previewHits || 0),
        mapRequestActive: String(requests.active), mapRequestQueued: String(requests.pending),
        mapRequestCooldownMs: String(requests.cooldownMs), mapRequestLimitedResponses: String(requests.limitedResponses),
        mapRequestUnavailableResponses: String(requests.unavailableResponses),
        mapRasterWidth: String(this.canvas.width), mapRasterHeight: String(this.canvas.height),
        mapRasterPixelsPerBlock: (pixelsPerBlock(view.zoom) * this.canvas.width / this.width).toFixed(2),
        mapRenderMode: this.progressiveKey ? "progressive" : "resident", mapRenderPhase: this.progressiveKey ? this.progressive.phase : "resident",
        mapCapturedChunks: String(this.progressive.capturedCount), mapResidentChunks: String([...this.cache.values()].filter(chunk => chunk.gpu).length),
        mapTransparentDone: String(this.progressive.transparentDone),
        mapTransparentTotal: String(this.progressive.transparentTotal), mapCoverageValid: String(this.coverageCurrent()),
      });
    }
    current.onState({
      world: view.world, map: view.map, worlds: current.snapshot.worlds, players: current.snapshot.players,
      center: { x: view.x, y: view.y, z: view.z }, zoom: view.zoom, minZoom: this.minimumZoom, maxZoom: MAX_3D_ZOOM,
      playersVisible: view.players, playersAvailable: current.snapshot.playersAvailable, lastUpdateAt: current.snapshot.updatedAt,
      yaw: view.yaw, pitch: view.map === "surface" ? 90 : view.pitch, lighting: view.lighting,
      updateFailed: this.lost || this.isBlocked(),
    });
  };

  private destroyGPU(gpu: GPUChunk | null) {
    if (!gpu) return;
    if (gpu.owner) {
      const owner = gpu.owner;
      if (owner.references <= 0 || --owner.references > 0) return;
      this.gl.deleteVertexArray(owner.vao); this.gl.deleteBuffer(owner.vertex); this.gl.deleteBuffer(owner.index);
      if (owner.slot) this.gl.deleteBuffer(owner.slot);
      this.gpuBytes -= owner.bytes;
      if (this.zoneOwners.get(owner.revision) === owner) this.zoneOwners.delete(owner.revision);
      return;
    }
    this.gl.deleteVertexArray(gpu.vao); this.gl.deleteBuffer(gpu.vertex); this.gl.deleteBuffer(gpu.index);
    if (gpu.slot) this.gl.deleteBuffer(gpu.slot);
    this.gpuBytes -= gpu.bytes;
  }

  private discard(key: string) {
    if (this.uploading?.key === key) this.cancelUpload();
    if (this.zoneUploading?.entry.page.members.some(member => `${this.zoneUploading!.entry.context.world}:${member.x}:${member.z}` === key)) this.cancelZoneUpload();
    this.frameDirty = true;
    this.destroyGPU(this.cache.get(key)?.gpu || null);
    this.cache.delete(key); this.pending.delete(key);
    this.zoneHints.delete(key);
  }

  private clearWorld(world: string) {
    this.graphics.clearViewCache(); this.completedViewCacheKey = ""; this.viewCacheRequested = false;
    this.resetProgressive();
    this.progressiveBudgetView = "";
    this.progressivePageBytes = 0;
    if (this.zoneUploading?.entry.context.world === world) this.cancelZoneUpload();
    for (const [key, entry] of this.zonePending) if (entry.context.world === world) this.zonePending.delete(key);
    for (const key of this.zoneHints.keys()) if (key.startsWith(`${world}:`)) this.zoneHints.delete(key);
    this.zoneStream?.reset(); this.zoneTargetKey = ""; this.zoneWantedSource = null; this.zoneForeground.clear();
    this.zoneTargetAt = 0;
    if (this.zoneTargetTimer) clearTimeout(this.zoneTargetTimer); this.zoneTargetTimer = null;
    this.zoneRejected.clear(); this.zoneRetryOnViewChange.clear(); this.zoneBudgetNeeded.clear();
    if (this.uploading?.entry.chunk.world === world) this.cancelUpload();
    this.frameDirty = true;
    for (const [key, chunk] of this.cache) if (chunk.world === world) this.discard(key);
    for (const [key, queued] of this.pending) if (queued.chunk.world === world) this.pending.delete(key);
    for (const [key, controller] of this.active) if (key.startsWith(`${world}:`)) { controller.abort(); this.active.delete(key); }
  }

  updateSnapshot() {
    const snapshot = this.latest().snapshot, freshCatalog = snapshot !== this.catalog;
    if (snapshot.cacheScope !== this.catalog.cacheScope) {
      this.viewSession = new MapViewSession(snapshot.cacheScope, this.camera.world, this.camera);
      this.savedPages.reset(); this.savedPageContext = "";
      for (const world of this.catalog.worlds) this.clearWorld(world.name);
      this.savedRequest?.abort(); this.savedRequest = null; this.saved = null; this.savedWorld = ""; this.savedRetryAt = 0; this.savedExpiresAt = 0; this.savedIssue = null;
      this.wanted = new Map(); this.selectionKey = ""; this.frameDirty = true;
    }
    for (const world of this.catalog.worlds) if (!snapshot.worlds.some((next) => next.name === world.name) && this.catalog.cacheScope) {
      void this.browserCache.deleteWorld(this.catalog.cacheScope, world.name);
    }
    this.catalog = snapshot;
    const allowed = new Set(snapshot.worlds.map((world) => world.name));
    for (const [key, chunk] of this.cache) if (!allowed.has(chunk.world)) this.discard(key);
    for (const [key, queued] of this.pending) if (!allowed.has(queued.chunk.world)) this.pending.delete(key);
    for (const [key, controller] of this.active) if (!allowed.has(key.split(":")[0])) { controller.abort(); this.active.delete(key); }
    if (!allowed.has(this.camera.world)) {
      this.savedPages.reset(); this.savedPageContext = "";
      this.cancelGesture();
      this.clearWorld(this.camera.world);
      this.savedRequest?.abort(); this.savedRequest = null; this.saved = null; this.savedWorld = ""; this.savedRetryAt = 0; this.savedBackoff = false; this.savedExpiresAt = 0; this.savedIssue = null;
      this.loadingProgress.reset(Date.now());
      const next = this.latest().snapshot.worlds[0];
      if (next) { this.camera = { ...this.camera, world: next.name, ...next.center }; this.groundY = next.center.y; this.groundKey = ""; this.autoGround = true; this.hasGround = false; }
      else this.camera.world = "";
    }
    // Only a new, authorized catalog response can recover from a tile permission denial.
    if (this.blockedWorld && freshCatalog && allowed.has(this.blockedWorld)) this.blockedWorld = "";
    this.redraw();
  }

  command(command: MapExplorerCommand) {
    const view = this.camera;
    const world = this.latest().snapshot.worlds.find((entry) => entry.name === (command.world || view.world));
    if (!world) return;
    if (["world", "spawn", "goto", "zoom", "view", "map", "rotate"].includes(command.action)) this.momentum.stop();
    switch (command.action) {
      case "world": this.change({ world: world.name, ...world.center }, true); break;
      case "spawn": this.change({ world: world.name, ...world.center }, true); break;
      case "goto":
        this.change({
          world: world.name, x: Number.isFinite(command.x) ? command.x! : world.center.x, z: Number.isFinite(command.z) ? command.z! : world.center.z,
          y: command.y ?? world.center.y, zoom: command.zoom ?? view.zoom,
          ...(Number.isFinite(command.yaw) ? { yaw: command.yaw! } : {}), ...(Number.isFinite(command.pitch) ? { pitch: command.pitch! } : {}),
          map: command.map === "surface" || command.map === "isometric" ? command.map : view.map,
        }, true);
        break;
      case "zoom": this.zoomAt(view.zoom + (command.delta || 0), this.width / 2, this.height / 2); break;
      case "players": this.change({ players: command.visible ?? true }); break;
      case "view":
      case "map": if (command.map === "surface" || command.map === "isometric") this.change({ map: command.map }); break;
      case "rotate":
        if (view.map === "isometric") { this.lockOrbitPivot(); this.change({ yaw: view.yaw + (command.delta || 0) }); }
        break;
      case "lighting": if (command.mode === "server" || command.mode === "day" || command.mode === "night") this.change({ lighting: command.mode }); break;
      case "sync": this.publish(); this.redraw(); break;
    }
  }

  private change(update: Partial<Camera>, resetHeight = false) {
    const previousCamera = this.camera;
    const previousWorld = this.camera.world, previousMap = this.camera.map;
    if (previousMap === "isometric") this.orbit = { yaw: this.camera.yaw, pitch: this.camera.pitch };
    this.camera = { ...this.camera, ...update };
    const view = this.camera;
    view.x = boundedCoordinate(view.x); view.z = boundedCoordinate(view.z);
    if (view.map === "surface") { view.yaw = 0; view.pitch = 90; }
    else {
      view.yaw = normalizeYaw(previousMap === "surface" ? update.yaw ?? this.orbit.yaw : view.yaw);
      view.pitch = orbitPitch(previousMap === "surface" ? update.pitch ?? this.orbit.pitch : view.pitch);
      this.orbit = { yaw: view.yaw, pitch: view.pitch };
    }
    if (previousMap !== view.map || previousWorld !== view.world) this.cancelGesture();
    view.zoom = Math.max(this.minimumZoom, Math.min(MAX_3D_ZOOM, view.zoom));
    if (["x", "y", "z", "zoom", "yaw", "pitch"].some(key => previousCamera[key as keyof Camera] !== view[key as keyof Camera])) {
      // Reuse resident block geometry during gestures instead of allocating and
      // clearing an overview framebuffer on every pointer/momentum frame.
      this.motionUntil = Date.now() + 120;
      if (this.motionTimer) clearTimeout(this.motionTimer);
      this.motionTimer = setTimeout(() => { this.motionTimer = null; this.frameDirty = true; this.redraw(); }, 120);
      this.frameDirty = true;
    }
    if (resetHeight || previousWorld !== view.world) { this.groundY = view.y; this.groundKey = ""; this.autoGround = true; this.hasGround = false; }
    if (previousWorld !== view.world) {
      this.savedPages.reset(); this.savedPageContext = "";
      this.savedRequest?.abort(); this.savedRequest = null; this.saved = null; this.savedWorld = ""; this.savedRetryAt = 0; this.savedBackoff = false; this.savedExpiresAt = 0; this.savedIssue = null;
      this.loadingProgress.reset(Date.now());
      this.clearWorld(previousWorld); this.hits = [];
      for (const [key, controller] of this.active) if (!key.startsWith(`${view.world}:`)) { controller.abort(); this.active.delete(key); }
      for (const [key, queued] of this.pending) if (queued.chunk.world !== view.world) this.pending.delete(key);
    }
    this.redraw();
  }

  private zoomAt(zoom: number, px: number, py: number) {
    this.momentum.stop();
    this.autoGround = false; this.hasGround = true;
    this.change(zoomAtPointer(this.camera, this.width, this.height, zoom, px, py, this.minimumZoom));
  }

  private cancelUpload() { this.uploading?.upload.dispose(); this.uploading = null; }

  private cancelZoneUpload() { this.zoneUploading?.upload.dispose(); this.zoneUploading = null; }

  private evictZone(owner: ZoneOwner) {
    // A zone owns at most four chunks. Never rescan the entire resident cache
    // for each allocation recycled while a large view is streaming.
    for (const key of owner.memberKeys) {
      const chunk = this.cache.get(key);
      if (chunk?.gpu?.owner !== owner) continue;
      this.destroyGPU(chunk.gpu);
      // The progressive ledger retains the captured metadata and pixels. Keep
      // this working set bounded instead of scanning every retired chunk.
      if (this.progressiveKey) this.cache.delete(key);
      else this.cache.set(key, { ...chunk, gpu: null, state: "budget", retryAt: Infinity });
    }
    if (!this.progressiveKey) {
      this.zoneRejected.set(owner.revision, Infinity); this.zoneBudgetNeeded.set(owner.revision, owner.bytes);
      this.zoneRetryOnViewChange.add(owner.revision);
    }
    this.frameDirty = true;
  }

  private zonesValid() {
    return !this.disposed && !this.lost && this.visible && !document.hidden && !this.isBlocked() && this.saved?.zoneSize === 2 &&
      this.savedWorld === this.camera.world && Date.now() < this.savedExpiresAt && this.graphics.state === "ready" &&
      this.catalog.cacheScope === this.latest().snapshot.cacheScope &&
      this.latest().snapshot.worlds.some(world => world.name === this.camera.world);
  }

  private zoneEntryValid(entry: PendingZone) {
    const { page, context } = entry;
    return this.zonesValid() && context.world === this.camera.world && context.scope === this.catalog.cacheScope &&
      context.assetsRevision === this.graphics.revision && !!this.zoneStream?.current(page, context) &&
      // Holes between fetched pages are unknown, not proof that a straddling zone was deleted.
      page.members.every(member => !this.savedPages.confirmedMissing(member.x, member.z, Date.now())) &&
      page.members.some(member => this.wanted.has(`${context.world}:${member.x}:${member.z}`));
  }

  private uploadZoneOne(maxBytes: number): number {
    if (!this.zoneUploading) {
      const next = this.zonePending.entries().next().value;
      if (!next) return 0;
      const [revision, entry] = next; this.zonePending.delete(revision);
      if (!this.zoneEntryValid(entry) || this.zoneOwners.has(revision)) return 0;
      const { page } = entry, bytes = meshGPUBytes(this.gl, page) + page.members.length * 1024;
      const largerPage = bytes > this.progressivePageBytes;
      this.progressivePageBytes = Math.max(this.progressivePageBytes, bytes);
      // In a wide view, recycle captured geometry before discarding the small
      // image that makes the next gesture responsive. A page that cannot fit
      // alone may still reclaim all optional images.
      if (!this.wideView() || bytes > this.memoryBudget() - this.graphics.bytes) this.trimOptionalViewCache(bytes);
      if (largerPage && this.progressiveKey && !this.progressiveError && bytes > this.memoryBudget() - this.graphics.bytes) {
        this.resetProgressive(); this.zonePending.set(revision, entry); this.frameDirty = true; return 0;
      }
      const budget = this.zoneMeshBudget(bytes);
      const fits = () => this.gpuBytes + bytes <= budget;
      if (bytes > budget) {
        if (this.progressiveKey) this.progressiveError = "현재 그래픽 메모리에 한 묶음의 원본 블록을 올릴 공간이 부족합니다.";
        // An impossible replacement must not evict a complete old allocation first.
        this.zoneRejected.set(revision, Infinity); this.zoneBudgetNeeded.set(revision, bytes);
        this.zoneRetryOnViewChange.delete(revision); this.frameDirty = true;
        for (const member of page.members) {
          const key = `${entry.context.world}:${member.x}:${member.z}`;
          if (!this.cache.get(key)?.gpu) this.cache.set(key, { world: entry.context.world, x: member.x, z: member.z, gpu: null, state: "budget", retryAt: Infinity });
        }
        return 0;
      }
      const distance = (x: number, z: number) => (x * 16 + 8 - this.camera.x) ** 2 + (z * 16 + 8 - this.camera.z) ** 2;
      const nearest = Math.min(...page.members.map(member => distance(member.x, member.z)));
      const progressive = !!this.progressiveKey && !this.progressiveError && this.coverageCurrent();
      const alphaHead = progressive && this.progressive.phase === "transparent" ? this.progressive.nextTransparent(1)[0]?.key : undefined;
      if (!fits()) {
        const candidates = [...this.cache.entries()].sort(([a, ac], [b, bc]) => Number(this.wanted.has(a)) - Number(this.wanted.has(b)) || distance(bc.x, bc.z) - distance(ac.x, ac.z));
        for (const [key, chunk] of candidates) {
          if (fits()) break;
          if (!chunk.gpu) continue;
          const replacing = page.members.some(member => member.x === chunk.x && member.z === chunk.z);
          if (progressive) {
            if (!replacing && (this.progressive.phase === "opaque" && this.capturableChunk(key, chunk) && !this.progressive.captured(key, chunk.gpu.revision) || key === alphaHead)) continue;
          } else if (!replacing && this.wanted.has(key) && distance(chunk.x, chunk.z) <= nearest) continue;
          const owner = chunk.gpu.owner;
          // A shared allocation is evicted as a unit; protect its nearer visible members too.
          if (owner && !replacing && owner.memberKeys.some(otherKey => {
            const other = this.cache.get(otherKey);
            return other?.gpu?.owner === owner &&
              (progressive ? this.progressive.phase === "opaque" && this.capturableChunk(otherKey, other) && !this.progressive.captured(otherKey, other.gpu.revision) || otherKey === alphaHead :
                this.wanted.has(otherKey) && distance(other.x, other.z) <= nearest);
          })) continue;
          if (owner) this.evictZone(owner); else this.discard(key);
        }
      }
      if (!fits()) {
        if (progressive) {
          // Existing opaque work is committed below this frame. Keep the decoded
          // page under the same two-page backpressure limit, then recycle next frame.
          this.zonePending.set(revision, entry); this.frameDirty = true; return 0;
        }
        this.zoneRejected.set(revision, Infinity);
        this.zoneBudgetNeeded.set(revision, bytes);
        this.zoneRetryOnViewChange.add(revision);
        for (const member of page.members) {
          const key = `${entry.context.world}:${member.x}:${member.z}`;
          if (!this.cache.get(key)?.gpu) this.cache.set(key, { world: entry.context.world, x: member.x, z: member.z, gpu: null, state: "budget", retryAt: Infinity });
        }
        this.frameDirty = true; return 0;
      }
      try { this.zoneUploading = { entry, bytes, upload: new MeshGPUUpload(this.gl, { ...page, stride: 16 }) }; }
      catch { this.zoneRejected.set(revision, Date.now() + 30_000); this.zoneRetryOnViewChange.delete(revision); return 0; }
    }
    const job = this.zoneUploading, { page, context } = job.entry;
    if (!this.zoneEntryValid(job.entry)) { this.cancelZoneUpload(); return 0; }
    let uploaded = 0;
    try {
      if (this.memoryUsage() > this.memoryBudget()) throw new Error("Zone GPU budget changed");
      uploaded = Math.min(maxBytes, job.upload.remainingBytes);
      if (!job.upload.step(maxBytes)) return uploaded;
      const handles = job.upload.commit(); this.zoneUploading = null; this.gpuUploads++;
      const pack: MapDrawPack = { offsets: Array.from({ length: 4 }, (_, slot) => ({ x: page.zoneX * 2 + slot % 2, z: page.zoneZ * 2 + Math.floor(slot / 2) })) };
      const owner: ZoneOwner = { ...handles, bytes: job.bytes, references: page.members.length, revision: page.revision, world: context.world, pack,
        memberKeys: page.members.map(member => `${context.world}:${member.x}:${member.z}`) };
      this.zoneOwners.set(page.revision, owner); this.gpuBytes += job.bytes;
      if (this.progressiveKey) this.progressivePages.set(page.revision, page.members.map(member => `${context.world}:${member.x}:${member.z}`));
      for (const member of page.members) {
        const key = `${context.world}:${member.x}:${member.z}`, previous = this.cache.get(key)?.gpu || null;
        const gpu: GPUChunk = { ...handles, owner, pack, firstIndex: member.firstIndex, count: member.indexCount, bytes: 0,
          groundY: member.groundY, minY: member.minY, maxY: member.maxY, revision: member.revision, assetsRevision: page.assetsRevision, heights: member.heights, heightValidUntil: 0 };
        this.cache.set(key, { world: context.world, x: member.x, z: member.z, gpu, state: "ready", retryAt: Infinity });
        this.destroyGPU(previous); this.validateResidentHeight(key); this.loadingProgress.ready(key, Date.now(), !!previous);
      }
      this.groundKey = ""; this.frameDirty = true;
    } catch { this.cancelZoneUpload(); this.zoneRejected.set(page.revision, Date.now() + 30_000); this.zoneRetryOnViewChange.delete(page.revision); }
    return uploaded;
  }

  private zoneMetadata(info: ZoneInfo) {
    if (info.status !== "ready" && info.status !== "missing") return;
    const world = this.camera.world, members = info.members || [], now = Date.now();
    const proof = this.coverageProof, source = this.saved;
    const sourceRevision = proof && this.coverageCurrent() && Number.isFinite(proof.expiresAt) &&
      this.savedWorld === world && source?.sourceRevision === proof.revision && source.assetsRevision === this.graphics.revision &&
      source.cacheScope === this.catalog.cacheScope && this.zoneStream?.sourceZoneCurrent(info.x, info.z) ? proof.revision : undefined;
    const updates: ChunkMetadata[] = [];
    for (let slot = 0; slot < 4; slot++) {
      const x = info.x * 2 + slot % 2, z = info.z * 2 + Math.floor(slot / 2), key = `${world}:${x}:${z}`;
      const member = members.find(value => value.slot === slot);
      if (!member) {
        if (this.cache.has(key)) this.discard(key); this.zoneHints.delete(key);
        if (this.progressiveKey && this.coverageCurrent() && this.savedAllowed.has(key) && this.zoneStream?.sourceZoneCurrent(info.x, info.z) && !this.progressive.accept({
          key, x, z, minY: 0, maxY: 0, revision: `missing:${this.coverageProof!.revision}`, pageRevision: `missing:${info.x}:${info.z}`, count: 0,
        })) this.resetProgressive();
        continue;
      }
      if (!this.savedAllowed.has(key)) continue;
      const metadata: ChunkMetadata = [x, z, member.minY, member.maxY, member.revision];
      const previous = this.zoneHints.get(key)?.metadata;
      const hint = { metadata, expiresAt: now + RESIDENT_HEIGHT_TTL_MS, ...(sourceRevision ? { sourceRevision } : {}) };
      this.zoneHints.set(key, hint);
      this.selectionHeightsExpireAt = Math.min(this.selectionHeightsExpireAt, this.zoneHintExpiresAt(key, hint, now));
      if (!previous || previous[2] !== metadata[2] || previous[3] !== metadata[3] || previous[4] !== metadata[4]) {
        const bounds = this.sourceHeightBounds(key, metadata[2], metadata[3])!;
        updates.push([x, z, bounds[0], bounds[1], metadata[4]]);
      }
      this.validateResidentHeight(key);
    }
    if (updates.length && this.processor.updateHeights(updates)) { this.selectionHeightEpoch++; this.selectionKey = ""; }
    this.zoneTargetKey = ""; this.frameDirty = true;
  }

  private pumpZones() {
    if (!this.zonesValid() || !this.catalog.cacheScope) return;
    // Time alone cannot make an over-budget page fit. Retry after the view or
    // available budget changes, not by repeatedly decoding the same large page.
    const budget = this.memoryBudget() - this.graphics.bytes, free = this.memoryBudget() - this.memoryUsage();
    for (const [revision, needed] of this.zoneBudgetNeeded) if (needed <= free || budget > this.zoneBudgetLimit && needed <= budget) {
      this.zoneRejected.delete(revision); this.zoneRetryOnViewChange.delete(revision); this.zoneBudgetNeeded.delete(revision);
    }
    this.zoneBudgetLimit = budget;
    this.zoneStream ??= new ZoneStream(this.browserCache, {
      valid: () => this.zonesValid(), depth: () => this.zonePending.size + Number(!!this.zoneUploading),
      retained: revision => this.progressivePageRetained(revision) ||
        // Ordered alpha compositing may retain only one page on a small GPU.
        // Do not download later pages while the required prefix is waiting.
        this.progressiveKey !== "" && this.progressive.phase === "transparent" && this.progressive.nextTransparent(1)[0]?.pageRevision !== revision ||
        this.zoneOwners.has(revision) || this.zonePending.has(revision) || this.zoneUploading?.entry.page.revision === revision || (this.zoneRejected.get(revision) || 0) > Date.now(),
      decode: buffer => this.processor.decodeZone(buffer, supportsQuadInstances(this.gl)),
      stage: (page, context) => {
        if (this.zoneEntryValid({ page, context }) && this.zonePending.size < 2) { this.zonePending.set(page.revision, { page, context }); this.redraw(); }
        else this.zoneRejected.set(page.revision, Date.now() + 1000);
      },
      metadata: info => this.zoneMetadata(info),
      denied: () => { const world = this.camera.world, scope = this.catalog.cacheScope; this.blockedWorld = world; this.clearWorld(world); if (scope) void this.browserCache.deleteWorld(scope, world); },
      assetsChanged: () => { this.clearWorld(this.camera.world); this.graphics.invalidateAssets(); }, redraw: this.redraw,
    });
    if (this.coverageCurrent()) this.zoneStream.setCoverageProof(this.coverageProof!);
    if (this.progressiveKey && this.progressive.phase !== "opaque") {
      const targets = new Map<string, ZoneTarget>();
      for (const chunk of this.progressive.nextTransparent(1)) {
        const x = Math.floor(chunk.x / 2), z = Math.floor(chunk.z / 2);
        targets.set(`${x}:${z}`, { x, z, foreground: true });
      }
      this.zoneStream.tick({ world: this.camera.world, scope: this.catalog.cacheScope, assetsRevision: this.graphics.revision, targets: [...targets.values()] });
      return;
    }
    const now = Date.now(), viewKey = this.selectionViewKey();
    for (const [revision, until] of this.zoneRejected) if (until <= now) { this.zoneRejected.delete(revision); this.zoneRetryOnViewChange.delete(revision); }
    const targetsDirty = this.zoneWantedSource !== this.wanted || this.zoneTargetKey !== viewKey;
    if (targetsDirty && now >= this.zoneTargetAt) {
      // Camera frames draw retained geometry immediately. Reclassify downloads only at the
      // worker selection cadence, in one linear pass rather than sorting the full viewport.
      const view = this.camera, { right, up } = cameraBasis(view), scale = pixelsPerBlock(view.zoom);
      const halfWidth = this.width / (2 * scale), halfHeight = this.height / (2 * scale);
      const xExtent = 10 * (Math.abs(right[0]) + Math.abs(right[2])), yExtent = 10 * (Math.abs(up[0]) + Math.abs(up[2]));
      const zones = new Map<string, ZoneTarget>(); this.zoneForeground.clear();
      for (const [key, chunk] of this.wanted) {
        const hint = this.zoneHints.get(key), gpu = this.cache.get(key)?.gpu;
        const known = hint && this.zoneHintExpiresAt(key, hint, now) > now ? [hint.metadata[2], hint.metadata[3]] :
          !hint?.sourceRevision && gpu && gpu.heightValidUntil > now ? [gpu.minY, gpu.maxY] : undefined;
        const bounds = this.sourceHeightBounds(key, known?.[0], known?.[1]) || [view.y - 16, view.y + 16];
        const minHeight = Math.min(up[1] * (bounds[0] - view.y), up[1] * (bounds[1] - view.y));
        const maxHeight = Math.max(up[1] * (bounds[0] - view.y), up[1] * (bounds[1] - view.y));
        const dx = chunk.x * 16 + 8 - view.x, dz = chunk.z * 16 + 8 - view.z;
        const sx = right[0] * dx + right[2] * dz, sy = up[0] * dx + up[2] * dz;
        const primary = sx + xExtent >= -halfWidth && sx - xExtent <= halfWidth && sy + maxHeight + yExtent >= -halfHeight && sy + minHeight - yExtent <= halfHeight;
        const x = Math.floor(chunk.x / 2), z = Math.floor(chunk.z / 2), id = `${x}:${z}`;
        const existing = zones.get(id);
        if (existing) existing.foreground ||= primary; else zones.set(id, { x, z, foreground: primary });
      }
      for (const [key, chunk] of this.wanted) if (zones.get(`${Math.floor(chunk.x / 2)}:${Math.floor(chunk.z / 2)}`)?.foreground) this.zoneForeground.add(key);
      const foreground: ZoneTarget[] = [], unknown: ZoneTarget[] = [];
      for (const zone of zones.values()) (zone.foreground ? foreground : unknown).push(zone);
      this.zoneTargets = [...(this.wideView() ? spreadZoneTargets(foreground) : foreground), ...unknown]; this.zoneTargetAt = now + 150;
      this.zoneWantedSource = this.wanted; this.zoneTargetKey = viewKey; this.frameDirty = true;
    } else if (targetsDirty && !this.zoneTargetTimer) {
      this.zoneTargetTimer = setTimeout(() => { this.zoneTargetTimer = null; this.redraw(); }, Math.max(0, this.zoneTargetAt - now));
    }
    this.zoneStream.tick({ world: this.camera.world, scope: this.catalog.cacheScope, assetsRevision: this.graphics.revision, targets: this.zoneTargets });
  }

  private revisionCurrent(source: SavedChunkSnapshot | null, key: string, revision: string) {
    // A manifest received during an older request must not be overwritten by that request.
    // The same manifest may predate a genuinely newer HTTP response, so it is not a veto.
    if (source === this.saved || this.saved?.assetsRevision !== this.graphics.revision || this.saved?.cacheScope !== this.catalog.cacheScope) return true;
    const current = this.savedRevisions.get(key);
    return !current || current === revision;
  }

  private sourceHeightBounds(key: string, minY?: number, maxY?: number): readonly [number, number] | undefined {
    const source = this.saved;
    const metadata = source?.assetsRevision === this.graphics.revision && source?.cacheScope === this.catalog.cacheScope ? this.savedMetadata.get(key) : undefined;
    if (!metadata) return minY === undefined || maxY === undefined ? undefined : [minY, maxY];
    // A freshly prepared chunk may be newer than the last assembled zone. Its verified
    // extent must not be narrowed away while the replacement page is still being built.
    return [Math.min(metadata[2], minY ?? metadata[2]), Math.max(metadata[3], maxY ?? metadata[3])];
  }

  private zoneHintExpiresAt(key: string, hint: { metadata: ChunkMetadata; expiresAt: number; sourceRevision?: string }, now: number) {
    if (!hint.sourceRevision) return hint.expiresAt;
    const proof = this.coverageProof, source = this.saved, [x, z, minY, maxY, revision] = hint.metadata;
    // Immutable zone heights can outlive their catalog request, but never the renewed
    // authorization/source proof or the exact member geometry that established them.
    if (!proof || !this.coverageCurrent() || !Number.isFinite(proof.expiresAt) || proof.expiresAt <= now || proof.checkedAt > now ||
      hint.sourceRevision !== proof.revision || source?.sourceRevision !== proof.revision || this.savedWorld !== this.camera.world ||
      source.assetsRevision !== this.graphics.revision || source.cacheScope !== this.catalog.cacheScope || !this.savedAllowed.has(key) ||
      !this.zoneStream?.sourceZoneCurrent(Math.floor(x / 2), Math.floor(z / 2))) return 0;
    const member = this.zoneStream.member(x, z);
    return member?.revision === revision && member.minY === minY && member.maxY === maxY ? proof.expiresAt : 0;
  }

  /** Called only after a current manifest or mesh response validates this resident revision. */
  private validateResidentHeight(key: string) {
    const source = this.saved, chunk = this.cache.get(key), gpu = chunk?.gpu;
    if (!source || !gpu || chunk.world !== this.savedWorld || !this.savedAllowed.has(key) ||
      this.savedWorld !== this.camera.world || gpu.assetsRevision !== this.graphics.revision ||
      this.catalog.cacheScope !== this.latest().snapshot.cacheScope || Date.now() >= this.savedExpiresAt || this.isBlocked()) return;
    const serverMetadata = source.assetsRevision === this.graphics.revision && source.cacheScope === this.catalog.cacheScope;
    const serverRevision = gpu.owner ? this.zoneStream?.member(chunk.x, chunk.z)?.revision : serverMetadata ? this.savedRevisions.get(key) : undefined;
    if (gpu.owner && !serverRevision) return;
    if (serverRevision && serverRevision !== gpu.revision) return;
    const hint = this.zoneHints.get(key), now = Date.now();
    gpu.heightValidUntil = hint?.sourceRevision ? hint.metadata[4] === gpu.revision && hint.metadata[2] === gpu.minY && hint.metadata[3] === gpu.maxY ?
      this.zoneHintExpiresAt(key, hint, now) : 0 : now + RESIDENT_HEIGHT_TTL_MS;
    if (gpu.heightValidUntil <= now) return;
    // Authoritative server bounds take precedence over the resident copy, even when revisions match.
    if ((serverRevision && !gpu.owner) || this.selectionSource !== source || this.selectionAssets !== this.graphics.revision) return;
    const bounds = this.sourceHeightBounds(key, gpu.minY, gpu.maxY)!;
    const metadata: ChunkMetadata = [chunk.x, chunk.z, bounds[0], bounds[1], gpu.revision];
    this.selectionHeightsExpireAt = Math.min(this.selectionHeightsExpireAt, gpu.heightValidUntil);
    if (this.processor.updateHeights([metadata])) {
      this.selectionHeightEpoch++; this.selectionKey = ""; this.redraw();
    }
  }

  private selectionMetadata(source: SavedChunkSnapshot, now: number): readonly ChunkMetadata[] | undefined {
    const metadata = source.assetsRevision === this.graphics.revision && source.cacheScope === this.catalog.cacheScope ? source.metadata : undefined;
    const merged = new Map((metadata || []).map(entry => [`${this.savedWorld}:${entry[0]}:${entry[1]}`, entry]));
    this.selectionHeightsExpireAt = Infinity;
    this.selectionHintsDormant = false;
    for (const [key, hint] of this.zoneHints) {
      const expiresAt = this.zoneHintExpiresAt(key, hint, now);
      if (expiresAt <= now) {
        // Keep a source-bound hint dormant across a brief proof renewal gap. It may
        // become usable again only after all epoch/member checks pass above.
        if (!hint.sourceRevision) this.zoneHints.delete(key);
        else {
          this.selectionHintsDormant = true;
          const gpu = this.cache.get(key)?.gpu; if (gpu) gpu.heightValidUntil = 0;
        }
        continue;
      }
      if (!this.savedAllowed.has(key)) continue;
      const bounds = this.sourceHeightBounds(key, hint.metadata[2], hint.metadata[3])!;
      merged.set(key, [hint.metadata[0], hint.metadata[1], bounds[0], bounds[1], hint.metadata[4]]);
      this.selectionHeightsExpireAt = Math.min(this.selectionHeightsExpireAt, expiresAt);
    }
    for (const [key, chunk] of this.cache) {
      const gpu = chunk.gpu;
      if (merged.has(key) || !this.savedAllowed.has(key) || chunk.world !== this.savedWorld || !gpu ||
        gpu.assetsRevision !== this.graphics.revision || gpu.heightValidUntil <= now) continue;
      merged.set(key, [chunk.x, chunk.z, gpu.minY, gpu.maxY, gpu.revision]);
      this.selectionHeightsExpireAt = Math.min(this.selectionHeightsExpireAt, gpu.heightValidUntil);
    }
    return merged.size ? [...merged.values()] : metadata;
  }

  private selectionViewKey() {
    const view = this.camera;
    return `${view.world}:${view.map}:${view.x}:${view.y}:${view.z}:${view.zoom}:${view.yaw}:${view.pitch}:${this.width}:${this.height}`;
  }

  private uploadOne(maxBytes: number): number {
    if (!this.uploading) {
      const next = this.pending.entries().next().value;
      if (!next) return 0;
      const [key, entry] = next, { chunk, mesh } = entry;
      this.pending.delete(key);
      if (!this.wanted.has(key) || entry.assetsRevision !== this.graphics.revision || entry.scope !== this.catalog.cacheScope ||
        entry.scope !== this.latest().snapshot.cacheScope || !this.revisionCurrent(entry.source, key, entry.revision) ||
        !this.latest().snapshot.worlds.some(world => world.name === chunk.world)) return 0;
      const bytes = meshGPUBytes(this.gl, mesh) + 256 * 4;
      this.trimOptionalViewCache(bytes);
      const budget = this.memoryBudget() - this.graphics.bytes;
      let previous = this.cache.get(key)?.gpu || null;
      const wasAlreadyReady = !!previous;
      const fits = () => this.gpuBytes + bytes <= budget;
      const distance = (item: { x: number; z: number }) => (item.x * 16 + 8 - this.camera.x) ** 2 + (item.z * 16 + 8 - this.camera.z) ** 2;
      const candidates = !fits() || this.cache.size >= MAX_VISIBLE_CHUNKS ? [...this.cache.entries()].sort(([a, ac], [b, bc]) => {
        if (this.wanted.has(a) !== this.wanted.has(b)) return this.wanted.has(a) ? 1 : -1;
        return distance(bc) - distance(ac);
      }) : [];
      for (const [oldKey, oldChunk] of candidates) {
        if (fits() && this.cache.size < MAX_VISIBLE_CHUNKS) break;
        if (oldKey === key || (!previous && oldChunk.gpu && this.wanted.has(oldKey) && distance(oldChunk) <= distance(chunk))) continue;
        this.discard(oldKey);
      }
      // A replacement must eventually progress even when old+new cannot coexist.
      // Release the old mesh only after other candidates, and only if the new one fits alone.
      if (!fits() && previous && this.gpuBytes - previous.bytes + bytes <= budget) {
        this.destroyGPU(previous); previous = null;
        this.cache.set(key, { ...chunk, gpu: null, state: "pending", retryAt: 0 }); this.frameDirty = true;
      }
      if (!fits()) { this.cache.set(key, { ...chunk, gpu: previous, state: previous ? "ready" : "budget", retryAt: previous ? Date.now() + 30_000 : Infinity }); this.frameDirty = true; return 0; }
      try { this.uploading = { key, entry, bytes, wasAlreadyReady, assetsRevision: entry.assetsRevision, scope: entry.scope, upload: new MeshGPUUpload(this.gl, mesh) }; }
      catch (error) { this.uploadFailed(key, chunk, error); return 0; }
    }
    const job = this.uploading, { key, entry: { chunk, mesh, heights, revision }, bytes, wasAlreadyReady } = job;
    if (!this.wanted.has(key) || chunk.world !== this.camera.world || job.assetsRevision !== this.graphics.revision ||
      job.scope !== this.catalog.cacheScope || job.scope !== this.latest().snapshot.cacheScope ||
      !this.revisionCurrent(job.entry.source, key, revision) || !this.latest().snapshot.worlds.some(world => world.name === chunk.world)) { this.cancelUpload(); return 0; }
    let uploadedBytes = 0;
    try {
      if (this.memoryUsage() > this.memoryBudget()) {
        throw Object.assign(new Error("GPU budget changed during upload"), { code: "OUT_OF_MEMORY" });
      }
      // Reserve the slice even if a driver exception interrupts it; a second mesh
      // must never exceed the shared frame budget after a partial failed copy.
      uploadedBytes = Math.min(maxBytes, job.upload.remainingBytes);
      if (!job.upload.step(maxBytes)) return uploadedBytes;
      const handles = job.upload.commit(); this.uploading = null; this.gpuUploads++;
      const gpu: GPUChunk = { ...handles, count: mesh.indices.length, bytes, groundY: mesh.groundY, minY: mesh.minY, maxY: mesh.maxY, revision, assetsRevision: this.graphics.revision, heights, heightValidUntil: 0 };
      this.destroyGPU(this.cache.get(key)?.gpu || null); this.gpuBytes += bytes;
      this.cache.set(key, { ...chunk, gpu, state: "ready", retryAt: Date.now() + MAP_CHUNK_REFRESH_MS }); this.frameDirty = true;
      this.validateResidentHeight(key);
      this.loadingProgress.ready(key, Date.now(), wasAlreadyReady);
      if (chunk.x === Math.floor(this.camera.x / 16) && chunk.z === Math.floor(this.camera.z / 16)) this.groundKey = "";
    } catch (error) { this.cancelUpload(); this.uploadFailed(key, chunk, error); }
    return uploadedBytes;
  }

  private uploadFailed(key: string, chunk: Chunk, error: unknown) {
    const gpu = this.cache.get(key)?.gpu || null;
    const budget = !!error && typeof error === "object" && "code" in error && error.code === "OUT_OF_MEMORY";
    this.cache.set(key, { ...chunk, gpu, state: budget && !gpu ? "budget" : gpu ? "ready" : "error", retryAt: budget && !gpu ? Infinity : Date.now() + 30_000 });
    this.frameDirty = true;
  }

  /** Camera frames never scan/sort the full saved-world manifest. */
  private selectChunks(manifestReady: boolean) {
    if (!manifestReady || this.isBlocked()) {
      if (this.wanted.size) { this.wanted = new Map(); this.frameDirty = true; }
      this.selectionKey = "";
      return;
    }
    const source = this.saved!, view = { ...this.camera }, now = Date.now(), assetsRevision = this.graphics.revision, scope = this.catalog.cacheScope;
    const selectionAssets = this.graphics.revision;
    if (this.selectionSource !== source || this.selectionAssets !== selectionAssets || now >= this.selectionHeightsExpireAt) {
      this.processor.setChunks(source.chunks, this.selectionMetadata(source, now));
      this.selectionHeightEpoch++;
      this.selectionSource = source; this.selectionAssets = selectionAssets; this.selectionKey = "";
    }
    const key = this.selectionViewKey(), heightEpoch = this.selectionHeightEpoch, width = this.width, height = this.height;
    if (this.selectionBusy || key === this.selectionKey) return;
    if (now < this.selectionAt) {
      if (!this.selectionTimer) this.selectionTimer = setTimeout(() => { this.selectionTimer = null; this.redraw(); }, this.selectionAt - now);
      return;
    }
    this.selectionBusy = true; this.selectionAt = now + 150;
    const valid = () => !this.disposed && !this.lost && this.visible && this.saved === source &&
      this.selectionAssets === selectionAssets && this.graphics.revision === assetsRevision && this.catalog.cacheScope === scope && this.latest().snapshot.cacheScope === scope &&
      this.selectionHeightEpoch === heightEpoch && this.selectionViewKey() === key && Date.now() < this.savedExpiresAt && !this.isBlocked();
    void (async () => {
      try {
        const targets = await this.processor.select(view, width, height);
        if (!valid()) return;
        const wanted = new Map<string, { world: string; x: number; z: number }>();
        let changed = targets.length / 3 !== this.wanted.size;
        // Bound the remaining main-thread work even for a 131k-chunk overview.
        for (let i = 0; i < targets.length; i += 3) {
          const x = targets[i], z = targets[i + 1];
          wanted.set(`${view.world}:${x}:${z}`, { world: view.world, x, z });
          if (!this.wanted.has(`${view.world}:${x}:${z}`)) changed = true;
          if (i > 0 && i % (4096 * 3) === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            if (!valid()) return;
          }
        }
        if (!valid()) return;
        if (changed || this.zoneBudgetViewKey !== key) {
          for (const revision of this.zoneRetryOnViewChange) { this.zoneRejected.delete(revision); this.zoneBudgetNeeded.delete(revision); }
          this.zoneRetryOnViewChange.clear();
          for (const chunk of this.cache.values()) if (chunk.state === "budget") chunk.retryAt = 0;
        }
        this.zoneBudgetViewKey = key;
        if (changed) this.loadingProgress.reset(Date.now());
        this.wanted = wanted; this.selectionKey = key; this.frameDirty = true;
        this.selectionCommittedSource = source;
        // Finish bounded in-flight downloads during small pans: they remain useful on return.
      } catch { /* A newer manifest can supersede a pending selection. */ }
      finally { this.selectionBusy = false; this.redraw(); }
    })();
  }

  private drawingData() {
    if (!this.frameDirty) return this.frameData;
    this.frameDirty = false;
    const counted = this.saved?.zoneSize === 2 ? this.zoneForeground : this.wanted;
    const data = { drawing: [] as MapDrawChunk[], loaded: 0, missing: 0, errors: 0, pending: counted.size, limited: false };
    let indexCount = 0;
    const ready: Chunk[] = [];
    // The retained GPU cache is bounded; do not traverse all 131k absent chunks every camera frame.
    for (const [key, chunk] of this.cache) {
      // Camera selection runs asynchronously. Keep still-authorized warm chunks
      // available to the renderer while it catches up with a pan or rotation.
      if (!this.wanted.has(key) && !(Date.now() < this.motionUntil && this.savedAllowed.has(key))) continue;
      const gpu = chunk.gpu;
      if (gpu) {
        if (counted.has(key)) data.pending--;
        ready.push(chunk);
      } else if (counted.has(key)) {
        if (chunk.state === "missing") { data.missing++; data.pending--; }
        else if (chunk.state === "error") { data.errors++; data.pending--; }
        else if (chunk.state === "budget") { data.limited = true; data.pending--; }
      }
    }
    const distance = (chunk: Chunk) => (chunk.x * 16 + 8 - this.camera.x) ** 2 + (chunk.z * 16 + 8 - this.camera.z) ** 2;
    ready.sort((a, b) => distance(a) - distance(b));
    for (const chunk of ready) {
      const gpu = chunk.gpu!;
      if (indexCount + gpu.count > MAX_DRAW_INDICES) { data.limited = true; continue; }
      data.drawing.push({ vao: gpu.vao, count: gpu.count, x: chunk.x, z: chunk.z, minY: gpu.minY, maxY: gpu.maxY, firstIndex: gpu.firstIndex, pack: gpu.pack, instances: gpu.instances });
      indexCount += gpu.count; data.loaded++;
    }
    this.frameData = data;
    return data;
  }

  private paint = () => {
    this.animation = 0;
    if (this.disposed || !this.visible || document.hidden || this.lost) return;
    if (this.momentum.active && this.camera.map === "isometric") {
      const motion = this.momentum.step(performance.now(), this.camera.pitch);
      if (motion.dx || motion.dy) this.change(orbitAngles(this.camera, motion.dx, motion.dy));
      if (motion.active) this.redraw();
    }
    const view = this.camera, current = this.latest();
    view.zoom = Math.max(this.minimumZoom, Math.min(MAX_3D_ZOOM, view.zoom));
    this.syncRasterSize();
    this.graphics.ensureAssets();
    this.refreshCoverage();
    this.refreshSaved();
    const manifestReady = this.savedWorld === view.world && this.saved?.available && Date.now() < this.savedExpiresAt;
    const coverage = this.savedPages.progress(Date.now());
    const coveragePending = coverage.pending;
    this.selectChunks(!!manifestReady);
    // Expired proof hides the map while it is revalidated, but does not destroy
    // immutable GPU data. A denied/removed world still clears it immediately.
    // Publish up to two already decoded meshes before one terrain draw. The
    // existing pending limit and a single shared 2MiB transfer budget stay intact.
    const moving = Date.now() < this.motionUntil || this.momentum.active || this.pointers.size > 0;
    // Keep interaction frames short without dropping a single block. The same
    // staged page resumes at the normal upload budget after the gesture ends.
    let uploadBudget = moving ? Math.min(GPU_UPLOAD_BYTES_PER_FRAME, 256 * 1024) : GPU_UPLOAD_BYTES_PER_FRAME;
    for (let attempt = 0; attempt < 2 && uploadBudget > 0 && (this.uploading || this.pending.size || this.zoneUploading || this.zonePending.size); attempt++) {
      uploadBudget -= this.saved?.zoneSize === 2 ? this.uploadZoneOne(uploadBudget) : this.uploadOne(uploadBudget);
    }
    const centerKey = `${view.world}:${Math.floor(view.x / 16)}:${Math.floor(view.z / 16)}`;
    const center = this.cache.get(centerKey)?.gpu;
    const heightKey = `${centerKey}:${Math.floor(view.x)}:${Math.floor(view.z)}:${center?.revision || ""}`;
    if (center && (!this.hasGround || this.autoGround) && this.groundKey !== heightKey) {
      view.y = surfaceHeightAt(center.heights, view.x, view.z, center.groundY); this.groundY = view.y; this.groundKey = heightKey; this.hasGround = true;
    }
    const world = current.snapshot.worlds.find((entry) => entry.name === view.world), light = lightingFor(view.lighting, world?.time);
    const cacheFrame = this.viewCacheFrame(light), frameTime = performance.now();
    // A same-orientation cached projection is exact for pan/zoom. Rotation must
    // use real block geometry; a flat image cannot expose newly visible faces.
    const cachedMotion = !!cacheFrame && moving && this.graphics.drawCachedView(cacheFrame, frameTime);
    const progressive = this.wideView() && !moving;
    if (!progressive && this.progressiveKey) { this.resetProgressive(); this.frameDirty = true; }
    if (progressive && this.graphics.state === "ready" && manifestReady) {
      try { this.paintProgressive(light, !!manifestReady && !coverage.pending && !coverage.limited && this.selectionCommittedSource === this.saved && this.selectionKey === this.selectionViewKey()); }
      catch {
        this.progressiveError = "전체 지도 그래픽 처리에 실패했습니다. 시점을 변경해 다시 시도해 주세요.";
        this.frameData = { drawing: [], loaded: 0, missing: 0, errors: 1, pending: this.wanted.size, limited: false };
        this.graphics.hideProgressive();
      }
    } else if (progressive) {
      this.frameData = { drawing: [], loaded: 0, missing: 0, errors: 0, pending: this.wanted.size, limited: false };
      this.graphics.hideProgressive();
    }
    const { drawing, loaded, missing, errors, pending, limited } = progressive ? this.frameData : this.drawingData();
    const tileProgress = progressive && this.graphics.progressiveTileCount > 1
      ? `화면 구역 ${this.graphics.progressiveTileIndex + 1}/${this.graphics.progressiveTileCount} · ` : "";
    if (!progressive && limited) this.continuePastGraphicsLimit();
    if (!progressive && !cachedMotion) this.graphics.draw(view, this.width, this.height, this.canvas.width, this.canvas.height, light,
      manifestReady && this.graphics.state === "ready" ? drawing : [], moving && cacheFrame ? { frame: cacheFrame, now: frameTime } : undefined);
    // A whole-world frame can take minutes to finish. Preserve useful opaque
    // progress before that point; it is an underlay, never proof of completion.
    if (progressive && cacheFrame && this.progressive.phase === "opaque" && this.progressive.capturedCount > 0 &&
      this.graphics.progressiveTileIndex === 0 && frameTime - this.progressPreviewAt >= 500) {
      const previewKey = `${cacheFrame.binding}:${this.progressiveKey}:${this.progressive.capturedCount}`;
      if (previewKey !== this.progressPreviewKey) {
        const allowance = Math.max(0, this.memoryBudget() - this.memoryUsage() + this.graphics.viewCacheBytes);
        if (this.graphics.cacheProgressView(cacheFrame, allowance, frameTime)) this.progressPreviewKey = previewKey;
        this.progressPreviewAt = frameTime;
      }
    }
    const viewComplete = !moving && !!manifestReady && !coveragePending && !coverage.limited && !errors && !limited && pending === 0 && loaded > 0 &&
      this.selectionKey === this.selectionViewKey() && this.selectionCommittedSource === this.saved &&
      (!progressive || this.progressive.phase === "complete" && this.graphics.progressiveTileIndex + 1 === this.graphics.progressiveTileCount);
    // Near views get their first terrain without waiting on optional image-cache
    // authorization. The same bounded proof cadence validates later cache reuse.
    if (viewComplete && this.saved?.zoneSize === 2 && !this.viewCacheRequested) { this.viewCacheRequested = true; this.redraw(); }
    if (cacheFrame) {
      if (viewComplete && (progressive || this.completeResidentView())) {
        const cacheKey = `${cacheFrame.binding}:${this.selectionViewKey()}:${this.canvas.width}:${this.canvas.height}`;
        if (this.completedViewCacheKey !== cacheKey || !this.graphics.viewCacheBytes) {
          const allowance = Math.max(0, this.memoryBudget() - this.memoryUsage() + this.graphics.viewCacheBytes);
          if (this.graphics.cacheCompletedView(cacheFrame, allowance, frameTime)) this.completedViewCacheKey = cacheKey;
          if (this.graphics.viewCachePending) this.redraw();
        }
        if (this.graphics.blendCachedView(cacheFrame, frameTime, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)) this.redraw();
      } else if (!cachedMotion) this.graphics.drawCachedView(cacheFrame, frameTime, false);
    }
    if (manifestReady && this.graphics.state === "ready" && loaded) {
      if (!this.firstTerrainAt) this.firstTerrainAt = Math.round(performance.now());
      if (this.resumeAt) { this.resumeDuration = Math.round(performance.now() - this.resumeAt); this.resumeAt = 0; }
    }
    this.drawOverlay();
    const zoneIssue = this.zoneStream?.stats().serviceIssue;
    if (this.isBlocked()) this.setStatus("이 월드에 접근할 수 없습니다. 권한을 다시 확인하고 있습니다.");
    else if (!view.world) this.setStatus("현재 열 수 있는 월드가 없습니다.");
    else if (!manifestReady) this.setStatus(this.savedIssue ? mapServiceIssueLabel(this.savedIssue) : "저장된 지도 청크를 확인하고 있습니다…");
    else if (this.savedBackoff && this.savedIssue) this.setStatus(mapServiceIssueLabel(this.savedIssue));
    else if (this.graphics.state === "error") this.setStatus("마인크래프트 텍스처를 불러오지 못했습니다. 자동으로 다시 확인합니다.");
    else if (this.graphics.state !== "ready") this.setStatus("마인크래프트 블록 텍스처를 준비하고 있습니다…");
    else if (progressive && !this.coverageCurrent()) this.setStatus("전체 지도 원본과 접근 권한을 확인하고 있습니다…");
    else if (progressive && this.progressiveError) this.setStatus(this.progressiveError);
    else if (zoneIssue && (pending || errors || coveragePending)) this.setStatus(mapServiceIssueLabel(zoneIssue));
    else if (coveragePending) this.setStatus(`저장된 지도 범위 확인 ${coverage.checked}/${coverage.planned} · 블록 청크 ${loaded}/${this.wanted.size}${coverage.limited ? " · 외곽 탐색 범위 제한" : ""}`);
    else if (!this.wanted.size && this.selectionBusy) this.setStatus("표시할 청크를 확인하고 있습니다…");
    else if (coverage.limited) this.setStatus(`블록 상세 유지 · ${loaded}/${this.wanted.size} 청크 · ${coverage.membershipLimited ? "청크 수" : "탐색 범위"} 한도에 도달했습니다. 확대하거나 이동해 주세요.`);
    else if (!this.wanted.size) this.setStatus("이 위치에는 저장된 청크가 없습니다. 새 지형은 생성하지 않습니다.");
    else if (progressive && this.progressive.phase === "opaque") this.setStatus(`${tileProgress}블록 상세 유지 · 전체 지형 ${this.progressive.capturedCount}/${this.wanted.size} 청크를 순차적으로 그리고 있습니다`);
    else if (progressive && this.progressive.phase === "transparent") this.setStatus(`${tileProgress}전체 지형 표시 · 물·유리 ${this.progressive.transparentDone}/${this.progressive.transparentTotal} 청크 처리 중`);
    else if (errors) this.setStatus("일부 블록을 불러오지 못했습니다. 자동으로 다시 확인합니다.");
    else if (limited) this.setStatus(`블록 상세 유지 · ${loaded}/${this.wanted.size} 청크 · 그래픽 메모리/화면 처리 한도에 도달했습니다.`);
    else if (pending) this.setStatus(`블록 청크 ${loaded}/${Math.max(loaded + pending, this.saved?.zoneSize === 2 ? this.zoneForeground.size : this.wanted.size)} · ${chunkLoadEstimateLabel(this.loadingProgress.estimate(pending, Date.now()))} · ${((this.saved?.bytesPerSecond || MAP_DEFAULT_BYTES_PER_SECOND) / 1048576).toFixed(0)} MiB/s 이내 ${this.saved?.zoneSize === 2 ? "구역 전송" : "순차 전송"}`);
    else if (missing) this.setStatus("삭제되었거나 아직 저장되지 않은 청크를 제외하고 있습니다.");
    else if (light.fallback) this.setStatus("서버 시간 연동 대기 · 낮 조명으로 표시 중");
    else if (this.graphics.missingTextures) this.setStatus("일부 블록 텍스처가 없어 대체 텍스처로 표시합니다.");
    else this.setStatus("");
    if (!this.publishTimer) this.publishTimer = setTimeout(this.publish, 80);
    this.pump();
    if (this.pending.size || this.uploading || this.zonePending.size || this.zoneUploading) this.redraw();
  };

  private refreshSaved() {
    if (this.disposed || !this.visible || document.hidden || this.lost || this.isBlocked() || !this.camera.world || this.savedRequest) return;
    const now = Date.now();
    if (this.wideView() && !this.coverageCurrent()) return;
    let fullBounds = fullSavedChunkBounds(this.camera, this.width, this.height);
    if (this.camera.zoom <= 0 && this.coverageCurrent()) {
      const source = this.coverageBounds;
      if (source) {
        const intersection = { minX: Math.max(fullBounds.minX, source.minX), maxX: Math.min(fullBounds.maxX, source.maxX),
          minZ: Math.max(fullBounds.minZ, source.minZ), maxZ: Math.min(fullBounds.maxZ, source.maxZ) };
        fullBounds = intersection.minX <= intersection.maxX && intersection.minZ <= intersection.maxZ ? intersection :
          { minX: fullBounds.minX, maxX: fullBounds.minX, minZ: fullBounds.minZ, maxZ: fullBounds.minZ };
      } else fullBounds = { minX: fullBounds.minX, maxX: fullBounds.minX, minZ: fullBounds.minZ, maxZ: fullBounds.minZ };
    }
    const planKey = `${savedBoundsKey(fullBounds)}:${Math.floor(this.camera.x / 2048)}:${Math.floor(this.camera.z / 2048)}`;
    if (!this.savedPlan || planKey !== this.savedPlanKey) {
      this.savedPlan = planSavedPages(fullBounds, this.camera.x / 16, this.camera.z / 16); this.savedPlanKey = planKey;
    }
    const context = `${this.camera.world}:${this.catalog.cacheScope || ""}:${this.graphics.revision}`;
    if (context !== this.savedPageContext) {
      this.savedPages.reset(); this.savedPageContext = context;
      this.saved = null; this.savedExpiresAt = 0; this.savedRetryAt = 0; this.savedBackoff = false; this.savedIssue = null;
      this.clearWorld(this.camera.world);
    }
    if (now < this.savedRetryAt) {
      if (!this.savedRefreshTimer) this.savedRefreshTimer = setTimeout(() => { this.savedRefreshTimer = null; this.redraw(); }, Math.max(1, this.savedRetryAt - now));
      return;
    }
    const planChanged = this.savedPlan.key !== this.savedWantedKey;
    if (planChanged) { this.savedWantedKey = this.savedPlan.key; this.savedWantedAt = now; }
    // Keep the previous saved view during a drag; request its replacement only after the camera settles briefly.
    if (this.saved && now < this.savedWantedAt + 150) {
      if (!this.savedRefreshTimer) this.savedRefreshTimer = setTimeout(() => { this.savedRefreshTimer = null; this.redraw(); }, 150);
      return;
    }
    this.savedPages.configure(this.savedPlan, context, { world: this.camera.world, scope: this.catalog.cacheScope || "", assetsRevision: this.graphics.revision });
    if (this.coverageCurrent()) this.savedPages.setCoverageProof(this.coverageProof!);
    const pageRequest = this.savedPages.begin(now);
    if (!pageRequest) {
      if (!this.savedRefreshTimer) this.savedRefreshTimer = setTimeout(() => { this.savedRefreshTimer = null; this.redraw(); }, 1000);
      return;
    }
    const { bounds, key: queryKey } = pageRequest;
    const world = this.camera.world, controller = new AbortController(); this.savedRequest = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(MESH_REQUEST_TIMEOUT_MS)]);
    void (async () => {
      let invalidManifest = false;
      let lease: MapClientRequestLease | null = null, response: Response | undefined;
      try {
        const query = `world=${encodeURIComponent(world)}&minX=${bounds.minX}&maxX=${bounds.maxX}&minZ=${bounds.minZ}&maxZ=${bounds.maxZ}` +
          (pageRequest.coverage ? `&sourceRevision=${pageRequest.coverage.revision}` : "");
        lease = await clientMapRequests.acquire("control", signal);
        if (signal.aborted || this.disposed || this.camera.world !== world || this.savedRequest !== controller) return;
        response = await fetch(`/api/map/chunks?${query}`, { cache: "no-store", signal });
        lease.observe(response);
        if (controller.signal.aborted || this.disposed || this.camera.world !== world || this.savedRequest !== controller) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) { this.blockedWorld = world; throw new Error("Chunk access denied"); }
        if (response.status === 202 || response.status === 429 || response.status === 503) {
          // Keep the previous manifest and GPU data only for their existing 90-second access lifetime.
          this.savedBackoff = true;
          this.savedIssue = mapServiceIssue(response.status, response.headers.get(MAP_SERVICE_ERROR_HEADER));
          this.savedRetryAt = Date.now() + mapRetryDelay(response.status, response.headers.get("Retry-After"), Date.now());
          return;
        }
        if (!response.ok) throw new Error("Saved chunks unavailable");
        invalidManifest = true;
        const rawSnapshot = await readSavedPageResponse(response, bounds);
        lease.release(); lease = null;
        const snapshot = decodeSavedChunks(rawSnapshot);
        if (controller.signal.aborted || this.disposed || this.camera.world !== world || this.savedRequest !== controller) return;
        if (savedBoundsKey(snapshot.bounds) !== queryKey) throw new Error("Saved chunk coverage mismatch");
        if (!snapshot.available) {
          invalidManifest = false; this.savedBackoff = true; this.savedIssue = "unavailable"; this.savedRetryAt = Date.now() + 2000; return;
        }
        if (snapshot.available && this.catalog.cacheScope && snapshot.cacheScope !== this.catalog.cacheScope) {
          this.blockedWorld = world; throw new Error("Map viewer changed");
        }
        if (controller.signal.aborted || this.disposed || this.camera.world !== world || this.savedRequest !== controller) return;
        if (this.saved && (this.saved.bytesPerSecond !== snapshot.bytesPerSecond || this.saved.concurrency !== snapshot.concurrency)) this.loadingProgress.reset(Date.now());
        if (this.saved && this.saved.zoneSize !== snapshot.zoneSize) this.clearWorld(world);
        const accepted = this.savedPages.accept(pageRequest, snapshot, Date.now());
        invalidManifest = false;
        const merged = this.savedPages.snapshot(Date.now());
        const previousAllowed = this.savedAllowed;
        this.saved = merged?.snapshot || null; this.savedWorld = world;
        this.savedRevisions = new Map((this.saved?.metadata || []).map(([x, z, , , revision]) => [`${world}:${x}:${z}`, revision]));
        this.savedMetadata = new Map((this.saved?.metadata || []).map(entry => [`${world}:${entry[0]}:${entry[1]}`, entry]));
        this.savedAllowed = new Set((this.saved?.chunks || []).map(([x, z]) => `${world}:${x}:${z}`));
        const allowed = new Set(snapshot.chunks.map(([x, z]) => `${world}:${x}:${z}`));
        const absent = (x: number, z: number, key: string) => accepted && x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ && !allowed.has(key);
        // Retire expired/removed page membership synchronously, before extending the global guard.
        // An asynchronous visibility worker must never keep an older page drawing in that interval.
        const retired = (key: string) => previousAllowed.has(key) && !this.savedAllowed.has(key);
        let changedWanted = false;
        for (const key of this.wanted.keys()) if (retired(key)) { this.wanted.delete(key); changedWanted = true; }
        if (changedWanted) { this.wanted = new Map(this.wanted); this.frameDirty = true; }
        // Expired page membership only stops drawing. Keep bounded resident data
        // until its own fresh page confirms deletion (handled below).
        for (const [key, active] of this.active) if (retired(key)) { active.abort(); this.active.delete(key); }
        for (const key of this.pending.keys()) if (retired(key)) this.pending.delete(key);
        if (this.uploading && retired(this.uploading.key)) this.cancelUpload();
        // Only the oldest still-live page bounds the merged snapshot's access lifetime.
        this.savedExpiresAt = merged?.expiresAt || 0;
        for (const [key, chunk] of this.cache) if (chunk.world === world && absent(chunk.x, chunk.z, key)) {
          this.discard(key);
          const scope = this.catalog.cacheScope;
          if (scope) void this.browserCache.delete({ scope, world, x: chunk.x, z: chunk.z, assetsRevision: this.graphics.revision });
        }
        for (const [key, request] of this.active) {
          const [requestWorld, x, z] = key.split(":");
          if (requestWorld === world && absent(Number(x), Number(z), key)) { request.abort(); this.active.delete(key); }
        }
        for (const [key, queued] of this.pending) if (queued.chunk.world === world && absent(queued.chunk.x, queued.chunk.z, key)) this.pending.delete(key);
        // One fresh, authorized source manifest validates unchanged resident chunks together.
        if (accepted && snapshot.assetsRevision === this.graphics.revision && snapshot.cacheScope === this.catalog.cacheScope) {
          for (const [x, z, , , revision] of snapshot.metadata || []) {
            const key = `${world}:${x}:${z}`, chunk = this.cache.get(key), gpu = chunk?.gpu;
            if (this.pending.has(key) && this.pending.get(key)!.revision !== revision) this.pending.delete(key);
            if (this.uploading?.key === key && this.uploading.entry.revision !== revision) this.cancelUpload();
            if (!chunk || !gpu || gpu.owner || gpu.assetsRevision !== snapshot.assetsRevision) continue;
            chunk.retryAt = gpu.revision === revision ? Date.now() + MAP_CHUNK_REFRESH_MS + 2000 : 0;
            if (gpu.revision === revision) this.validateResidentHeight(key);
          }
        }
        this.savedBackoff = false; this.savedIssue = null;
        // Coalesce worker membership updates while letting the first page draw before discovery finishes.
        this.savedRetryAt = Date.now() + 200;
      } catch {
        if (!controller.signal.aborted && !this.disposed && this.camera.world === world && this.savedRequest === controller) {
          if (invalidManifest || this.isBlocked()) {
            this.savedPages.reset(); this.saved = null; this.savedExpiresAt = 0; this.clearWorld(world);
            if (this.isBlocked() && this.catalog.cacheScope) void this.browserCache.deleteWorld(this.catalog.cacheScope, world);
          }
          this.savedBackoff = true; this.savedIssue = "unavailable"; this.savedRetryAt = Date.now() + 2_000;
        }
      } finally {
        controller.abort();
        if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
        lease?.release();
        this.savedPages.finish(pageRequest); if (this.savedRequest === controller) this.savedRequest = null; this.redraw();
      }
    })();
  }

  private drawOverlay() {
    const context = this.overlay.getContext("2d");
    if (!context) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2), view = this.camera, current = this.latest();
    context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, this.width, this.height); this.hits = [];
    if (this.isBlocked()) return;
    let plotCount = 0;
    for (const plot of current.plots) {
      if (plot.world !== view.world || ++plotCount > 2000) continue;
      const midX = (plot.minX + plot.maxX) / 2, midZ = (plot.minZ + plot.maxZ) / 2;
      const center = this.cache.get(`${view.world}:${Math.floor(midX / 16)}:${Math.floor(midZ / 16)}`)?.gpu;
      const ground = center ? surfaceHeightAt(center.heights, midX, midZ, center.groundY) : this.groundY;
      const polygon = [[plot.minX, plot.minZ], [plot.maxX, plot.minZ], [plot.maxX, plot.maxZ], [plot.minX, plot.maxZ]].map(([x, z]) => projectPoint(view, this.width, this.height, x, ground + .08, z));
      if (polygon.every((point) => point.x < 0) || polygon.every((point) => point.x > this.width) || polygon.every((point) => point.y < 0) || polygon.every((point) => point.y > this.height)) continue;
      const color = plot.status === "empty" ? "#38b568" : plot.status === "auction" ? "#fb923c" : "#60a5fa";
      context.beginPath(); polygon.forEach((point, index) => { if (index) context.lineTo(point.x, point.y); else context.moveTo(point.x, point.y); }); context.closePath();
      context.strokeStyle = color; context.lineWidth = 2; context.stroke();
      if (this.hits.length < 600) this.hits.push({ plot, polygon });
    }
    if (view.players) for (const player of current.snapshot.players.slice(0, 500)) {
      if (player.world !== view.world) continue;
      const point = projectPoint(view, this.width, this.height, player.x, player.y + 2, player.z);
      if (point.x < -20 || point.x > this.width + 20 || point.y < -20 || point.y > this.height + 20) continue;
      context.beginPath(); context.arc(point.x, point.y, 6, 0, Math.PI * 2);
      context.fillStyle = "#fffbeb"; context.fill(); context.strokeStyle = "#14291d"; context.lineWidth = 2; context.stroke();
      context.font = "600 11px sans-serif";
      const label = player.name.slice(0, 32), width = context.measureText(label).width;
      context.fillStyle = "#172d25df"; context.fillRect(point.x - width / 2 - 4, point.y - 26, width + 8, 16);
      context.fillStyle = "#fff"; context.fillText(label, point.x - width / 2, point.y - 14);
      this.hits.push({ player, x: point.x, y: point.y });
    }
  }

  private pump() {
    if (this.disposed || !this.visible || document.hidden || this.lost || this.isBlocked() || this.pending.size >= 2 || this.graphics.state !== "ready" || !this.saved?.available || Date.now() >= this.savedExpiresAt) return;
    // A replaced manifest must finish selection before its predecessor can enqueue more work.
    // Existing transfers and useful requests during camera-only movement continue normally.
    if (this.selectionCommittedSource !== this.saved) return;
    if (this.saved.zoneSize === 2) { this.pumpZones(); return; }
    if (Date.now() < this.nextRequestAt) {
      if (!this.pumpTimer) this.pumpTimer = setTimeout(() => { this.pumpTimer = null; this.redraw(); }, this.nextRequestAt - Date.now());
      return;
    }
    if (this.saved.batchSize && this.saved.batchSize > 1) { this.pumpBatch(); return; }
    if (this.active.size >= this.saved.concurrency) return;
    const awaitingValidation = !!this.savedRequest && !!this.saved.metadata && this.saved.assetsRevision === this.graphics.revision && this.saved.cacheScope === this.catalog.cacheScope;
    let fresh: [string, { world: string; x: number; z: number }] | undefined;
    let refresh: typeof fresh, oldestRetryAt = Infinity;
    for (const entry of this.wanted) {
      const [key] = entry;
      const cached = this.cache.get(key);
      if (this.active.has(key) || this.pending.has(key) || this.uploading?.key === key || (cached?.retryAt || 0) > Date.now()) continue;
      if (!cached?.gpu) {
        fresh ??= entry;
        if (this.preferNewChunk) break;
      } else if (!awaitingValidation && cached.retryAt < oldestRetryAt) {
        // Oldest validation goes first, so near chunks cannot repeatedly overtake far cached chunks.
        // wanted is distance ordered: equal deadlines retain near-first ordering.
        refresh = entry; oldestRetryAt = cached.retryAt;
      }
    }
    const selected = this.preferNewChunk ? fresh ?? refresh : refresh ?? fresh;
    if (!selected) { this.nextRequestAt = Date.now() + 500; return; }
    const [key, target] = selected;
    this.preferNewChunk = !!this.cache.get(key)?.gpu;
    const controller = new AbortController(); this.active.set(key, controller);
    this.nextRequestAt = Date.now() + 100;
    void this.fetchChunk(key, target, controller);
    if (!this.pumpTimer) this.pumpTimer = setTimeout(() => { this.pumpTimer = null; this.redraw(); }, 100);
  }

  private pumpBatch() {
    if (this.batchActive || this.active.size || !this.saved) return;
    const awaitingValidation = !!this.savedRequest && !!this.saved.metadata && this.saved.assetsRevision === this.graphics.revision && this.saved.cacheScope === this.catalog.cacheScope;
    const fresh: [string, { world: string; x: number; z: number }][] = [], refresh: typeof fresh = [];
    const limit = Math.min(8, this.saved.batchSize || 1), now = Date.now();
    for (const entry of this.wanted) {
      const [key] = entry, cached = this.cache.get(key);
      if (this.pending.has(key) || this.uploading?.key === key || (cached?.retryAt || 0) > now) continue;
      if (!cached?.gpu) { if (fresh.length < limit) fresh.push(entry); }
      else if (!awaitingValidation) {
        refresh.push(entry);
        refresh.sort((a, b) => this.cache.get(a[0])!.retryAt - this.cache.get(b[0])!.retryAt);
        if (refresh.length > limit) refresh.pop();
      }
      if (fresh.length >= limit && (this.preferNewChunk || awaitingValidation)) break;
    }
    // New visible data and oldest changed/expired chunks both make progress.
    const selected: typeof fresh = [];
    let chooseFresh = this.preferNewChunk;
    while (selected.length < limit && (fresh.length || refresh.length)) {
      const list = chooseFresh ? (fresh.length ? fresh : refresh) : (refresh.length ? refresh : fresh);
      selected.push(list.shift()!); chooseFresh = !chooseFresh;
    }
    if (!selected.length) { this.nextRequestAt = now + 500; return; }
    this.preferNewChunk = !this.preferNewChunk;
    const controller = new AbortController(); this.batchActive = controller;
    for (const [key] of selected) this.active.set(key, controller);
    this.nextRequestAt = now + 100;
    void this.fetchBatch(selected, controller);
  }

  private async fetchBatch(targets: [string, { world: string; x: number; z: number }][], controller: AbortController) {
    const assetsRevision = this.graphics.revision, scope = this.catalog.cacheScope, source = this.saved, world = this.camera.world;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(MESH_REQUEST_TIMEOUT_MS)]);
    let lease: MapClientRequestLease | null = null, response: Response | undefined;
    const valid = () => !controller.signal.aborted && !this.disposed && !this.lost && this.visible && this.camera.world === world &&
      this.catalog.cacheScope === scope && this.latest().snapshot.cacheScope === scope && this.graphics.revision === assetsRevision &&
      this.latest().snapshot.worlds.some(value => value.name === world) && !this.isBlocked() && Date.now() < this.savedExpiresAt;
    const base = (key: string, target: { world: string; x: number; z: number }): Chunk => this.cache.get(key) || { ...target, gpu: null, state: "pending", retryAt: 0 };
    const cacheKey = (target: { world: string; x: number; z: number }): MeshCacheKey | null => scope ? { scope, ...target, assetsRevision } : null;
    // A just-authorized manifest validates exact local revisions without another HTTP round trip.
    // Backoff and the longer access lifetime must not make old metadata eligible for this path.
    const locallyValidated = (key: string, revision: string) => {
      const [, x, z] = key.split(":");
      return this.saved?.metadata && this.saved.assetsRevision === assetsRevision && this.saved.cacheScope === scope && this.savedWorld === world &&
        !this.savedBackoff && this.savedPages.recent(Number(x), Number(z), Date.now()) &&
        this.savedRevisions.get(key) === revision && this.revisionCurrent(source, key, revision);
    };
    const finished = new Set<string>();
    try {
      const requests: { x: number; z: number; revision?: string; assetsRevision?: string }[] = [];
      const networkTargets: typeof targets = [];
      const storageKeys = targets.map(([, target]) => cacheKey(target));
      const storedRevisions = scope ? await this.browserCache.getRevisions(storageKeys as MeshCacheKey[]) : targets.map(() => null);
      if (!valid()) return;
      for (let index = 0; index < targets.length; index++) {
        const [key, target] = targets[index];
        const gpu = this.cache.get(key)?.gpu, storageKey = cacheKey(target);
        let revision = gpu?.assetsRevision === assetsRevision ? gpu.revision : storedRevisions[index];
        if (!this.wanted.has(key)) { finished.add(key); continue; }
        if (storageKey && revision && locallyValidated(key, revision) && !gpu) {
          // Read/decode bodies only as the uploader can consume them, including warm-cache visits.
          while (valid() && this.pending.size >= 2) await new Promise<void>(resolve => setTimeout(resolve, 16));
          if (!valid()) return;
          if (!this.wanted.has(key)) { finished.add(key); continue; }
          if (locallyValidated(key, revision)) {
            try {
              const stored = await this.browserCache.get(storageKey);
              if (!valid()) return;
              if (!stored || stored.revision !== revision) throw new Error("Cached batch body unavailable");
              if (locallyValidated(key, revision)) {
                const decoded = await this.processor.decode(stored.buffer);
                if (decoded.mesh.stride !== 16 || decoded.mesh.chunkX !== target.x || decoded.mesh.chunkZ !== target.z) throw new Error("Cached batch mesh location mismatch");
                if (!valid()) return;
                if (!this.wanted.has(key)) { finished.add(key); continue; }
                if (locallyValidated(key, revision)) {
                  this.pending.set(key, { chunk: base(key, target), ...decoded, revision, assetsRevision, scope, source });
                  finished.add(key); this.redraw(); continue;
                }
              }
            } catch {
              // Browser eviction/corruption is repaired by a full body in this same network batch.
              await this.browserCache.delete(storageKey);
              revision = null;
            }
          }
        }
        if (!valid()) return;
        networkTargets.push([key, target]);
        requests.push({ x: target.x, z: target.z, ...(revision ? { revision, assetsRevision } : {}) });
      }
      if (!requests.length) return;
      lease = await clientMapRequests.acquire("data", signal);
      if (!valid() || signal.aborted) return;
      response = await fetch("/api/map/mesh-batch", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ world, chunks: requests, encoding: typeof DecompressionStream === "function" ? "gzip" : "identity" }), cache: "no-store",
        signal });
      lease.observe(response);
      if (!valid()) return;
      if ([401, 403, 404].includes(response.status)) {
        this.blockedWorld = world; this.clearWorld(world);
        if (scope) void this.browserCache.deleteWorld(scope, world);
        return;
      }
      if ([429, 503].includes(response.status)) {
        const retryAt = Date.now() + mapRetryDelay(response.status, response.headers.get("Retry-After"), Date.now());
        for (const [key, target] of networkTargets) this.cache.set(key, { ...base(key, target), state: "pending", retryAt });
        return;
      }
      if (!response.ok) throw new Error("Map batch failed");
      const batch = await readMeshBatchResponse(response);
      lease.release(); lease = null;
      if (!valid()) return;
      if (batch.header.world !== world || batch.header.cacheScope !== scope || response.headers.get("X-Map-Cache-Scope") !== scope) {
        this.blockedWorld = world; this.clearWorld(world);
        if (scope) void this.browserCache.deleteWorld(scope, world);
        return;
      }
      if (batch.header.assetsRevision && batch.header.assetsRevision !== assetsRevision) {
        this.clearWorld(world); this.loadingProgress.reset(Date.now()); this.graphics.invalidateAssets(); return;
      }
      if (batch.entries.length !== networkTargets.length || batch.entries.some((entry, index) => entry.x !== networkTargets[index][1].x || entry.z !== networkTargets[index][1].z)) throw new Error("Map batch coordinates mismatch");
      for (let index = 0; index < batch.entries.length; index++) {
        const entry = batch.entries[index], [key, target] = networkTargets[index], storageKey = cacheKey(target);
        if (!valid()) return;
        if (!this.wanted.has(key)) { finished.add(key); continue; }
        if (entry.status === "missing") {
          if (!this.revisionCurrent(source, key, "")) { finished.add(key); continue; }
          this.destroyGPU(this.cache.get(key)?.gpu || null);
          if (storageKey) void this.browserCache.delete(storageKey);
          this.cache.set(key, { ...base(key, target), gpu: null, state: "missing", retryAt: Date.now() + 30_000 });
          finished.add(key); this.frameDirty = true; continue;
        }
        if (entry.status !== "ready" && entry.status !== "not-modified") {
          const status = entry.status === "queued" ? 202 : 503;
          this.cache.set(key, { ...base(key, target), state: "pending", retryAt: Date.now() + mapRetryDelay(status, String(entry.retryAfter || 1), Date.now()) });
          finished.add(key); continue;
        }
        const revision = entry.revision!;
        if (!this.revisionCurrent(source, key, revision)) { finished.add(key); continue; }
        if (entry.status === "not-modified" && revision !== requests[index].revision) throw new Error("Unrequested map batch revision");
        // Keep at most two decoded meshes waiting for the frame-budgeted GPU uploader.
        while (valid() && this.pending.size >= 2) await new Promise<void>(resolve => setTimeout(resolve, 16));
        if (!valid()) return;
        if (!this.wanted.has(key) || !this.revisionCurrent(source, key, revision)) { finished.add(key); continue; }
        const retained = this.cache.get(key);
        if (retained?.gpu?.revision === revision && retained.gpu.assetsRevision === assetsRevision) {
          this.cache.set(key, { ...retained, state: "ready", retryAt: Date.now() + MAP_CHUNK_REFRESH_MS });
          this.validateResidentHeight(key); finished.add(key); continue;
        }
        let buffer: ArrayBuffer;
        if (entry.status === "not-modified") {
          const stored = storageKey ? await this.browserCache.get(storageKey) : null;
          if (!valid()) return;
          if (!stored || stored.revision !== revision) {
            if (storageKey) await this.browserCache.delete(storageKey);
            if (valid()) this.cache.set(key, { ...base(key, target), state: "pending", retryAt: 0 });
            finished.add(key); continue;
          }
          buffer = stored.buffer;
        } else {
          buffer = await decodeMeshBatchEntry(entry, controller.signal);
          if (!valid()) return;
          if (storageKey) await this.browserCache.put(storageKey, { revision, buffer });
        }
        if (!valid()) return;
        if (!this.wanted.has(key) || !this.revisionCurrent(source, key, revision)) { finished.add(key); continue; }
        try {
          const decoded = await this.processor.decode(buffer);
          if (decoded.mesh.stride !== 16 || decoded.mesh.chunkX !== target.x || decoded.mesh.chunkZ !== target.z) throw new Error("Batch mesh location mismatch");
          if (valid() && this.wanted.has(key) && this.revisionCurrent(source, key, revision)) {
            this.pending.set(key, { chunk: base(key, target), ...decoded, revision, assetsRevision, scope, source }); this.redraw();
          }
        } catch (error) { if (storageKey) await this.browserCache.delete(storageKey); throw error; }
        finished.add(key);
      }
    } catch {
      if (valid()) for (const [key, target] of targets) if (!finished.has(key)) this.cache.set(key, { ...base(key, target), state: "error", retryAt: Date.now() + 10_000 });
    } finally {
      // Also release an unread response on scope changes, malformed headers or rate limits.
      controller.abort();
      if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
      lease?.release();
      for (const [key] of targets) if (this.active.get(key) === controller) this.active.delete(key);
      if (this.batchActive === controller) this.batchActive = null;
      if (this.cache.size > MAX_VISIBLE_CHUNKS + 32) for (const [key] of this.cache) {
        if (this.cache.size <= MAX_VISIBLE_CHUNKS + 32) break;
        if (!this.wanted.has(key)) this.discard(key);
      }
      this.frameDirty = true; this.redraw();
    }
  }

  private async fetchChunk(key: string, target: { world: string; x: number; z: number }, controller: AbortController) {
    // Look up cached GPU objects only after awaiting: eviction or permission changes can dispose them mid-request.
    const base = (): Chunk => this.cache.get(key) || { ...target, gpu: null, state: "pending", retryAt: 0 };
    const assetsRevision = this.graphics.revision, scope = this.catalog.cacheScope, source = this.saved;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(MESH_REQUEST_TIMEOUT_MS)]);
    let lease: MapClientRequestLease | null = null, response: Response | undefined;
    const cacheKey: MeshCacheKey | null = scope ? { scope, ...target, assetsRevision } : null;
    const valid = () => !controller.signal.aborted && !this.disposed && !this.lost && this.visible &&
      this.camera.world === target.world && this.catalog.cacheScope === scope && this.latest().snapshot.cacheScope === scope &&
      this.graphics.revision === assetsRevision && this.latest().snapshot.worlds.some(world => world.name === target.world);
    try {
      const retained = this.cache.get(key)?.gpu;
      const stored = !retained && cacheKey ? await this.browserCache.get(cacheKey) : null;
      if (!valid()) return;
      const revisionBefore = retained?.assetsRevision === assetsRevision ? retained.revision : stored?.revision;
      const conditionalTag = revisionBefore ? meshETag(assetsRevision, revisionBefore) : null;
      lease = await clientMapRequests.acquire("data", signal);
      if (!valid() || signal.aborted) return;
      response = await fetch(`/api/map/mesh/${encodeURIComponent(target.world)}/${target.x}/${target.z}`, {
        headers: conditionalTag ? { "If-None-Match": conditionalTag } : undefined,
        cache: "no-store", signal,
      });
      lease.observe(response);
      if (controller.signal.aborted || this.disposed) return;
      if (response.status === 401 || response.status === 403) {
        this.blockedWorld = target.world; this.clearWorld(target.world);
        if (scope) void this.browserCache.deleteWorld(scope, target.world);
        return;
      }
      if (!valid()) return;
      if ((response.status === 200 || response.status === 304) && scope && response.headers.get("X-Map-Cache-Scope") !== scope) {
        // A login change between catalog and mesh requests must not revive another viewer's cache.
        this.blockedWorld = target.world; this.clearWorld(target.world); return;
      }
      if (response.status === 304) {
        await response.body?.cancel().catch(() => {});
        lease.release(); lease = null;
        if (!this.wanted.has(key) || !this.revisionCurrent(source, key, revisionBefore || "")) return;
        const current = this.cache.get(key), gpu = current?.gpu;
        const stillRetained = conditionalTag && gpu && gpu.assetsRevision === this.graphics.revision &&
          gpu.revision === revisionBefore && matchesMeshETag(response.headers.get("ETag"), assetsRevision, revisionBefore);
        if (stillRetained) {
          this.cache.set(key, { ...current!, state: "ready", retryAt: Date.now() + MAP_CHUNK_REFRESH_MS });
          this.validateResidentHeight(key);
        }
        else if (stored && conditionalTag && matchesMeshETag(response.headers.get("ETag"), assetsRevision, stored.revision)) {
          try {
            const decoded = await this.processor.decode(stored.buffer);
            if (decoded.mesh.stride !== 16 || decoded.mesh.chunkX !== target.x || decoded.mesh.chunkZ !== target.z) throw new Error("Cached mesh mismatch");
            if (valid() && this.wanted.has(key) && this.revisionCurrent(source, key, stored.revision)) this.pending.set(key, { chunk: base(), ...decoded, revision: stored.revision, assetsRevision, scope, source });
          } catch (error) { if (cacheKey) await this.browserCache.delete(cacheKey); throw error; }
        } else this.cache.set(key, { ...base(), state: "pending", retryAt: 0 });
        return;
      }
      if (response.status === 202 || response.status === 429 || response.status === 503) {
        this.cache.set(key, { ...base(), state: "pending", retryAt: Date.now() + mapRetryDelay(response.status, response.headers.get("Retry-After"), Date.now()) }); return;
      }
      if (response.status === 404) {
        this.destroyGPU(this.cache.get(key)?.gpu || null);
        if (cacheKey) void this.browserCache.delete(cacheKey);
        this.cache.set(key, { ...base(), gpu: null, state: "missing", retryAt: Date.now() + 30_000 }); return;
      }
      if (!response.ok) throw new Error("Mesh request failed");
      const declaredSize = Number(response.headers.get("Content-Length"));
      const encoding = response.headers.get("Content-Encoding"), wireLimit = MAX_RESPONSE_BYTES + (encoding && encoding !== "identity" ? 100_000 : 0);
      if (!Number.isSafeInteger(declaredSize) || declaredSize < 0 || declaredSize > wireLimit) throw new Error("Mesh response too large");
      const decodedHeader = response.headers.get("X-Map-Decoded-Length"), decodedSize = decodedHeader === null ? null : Number(decodedHeader);
      if (decodedSize !== null && (!Number.isSafeInteger(decodedSize) || decodedSize < 64 || decodedSize > MAX_RESPONSE_BYTES)) throw new Error("Invalid decoded mesh size");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Mesh stream unavailable");
      const chunks: Uint8Array[] = []; let length = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > MAX_RESPONSE_BYTES) throw new Error("Mesh response limit exceeded");
          chunks.push(value);
        }
      } catch (error) { await reader.cancel().catch(() => {}); throw error; }
      finally { reader.releaseLock(); }
      lease.release(); lease = null;
      if (decodedSize !== null && decodedSize !== length) throw new Error("Decoded mesh size mismatch");
      if (!valid()) return;
      const buffer = new Uint8Array(length); let offset = 0;
      for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
      const assetRevision = response.headers.get("X-Map-Assets-Revision");
      if (assetRevision && assetRevision !== this.graphics.revision) {
        this.clearWorld(target.world); this.loadingProgress.reset(Date.now()); this.graphics.invalidateAssets(); return;
      }
      const revision = response.headers.get("X-Map-Revision") || "";
      if (!this.revisionCurrent(source, key, revision)) return;
      // IDB owns a structured clone before the worker takes ownership of this ArrayBuffer.
      if (cacheKey && assetRevision === assetsRevision) await this.browserCache.put(cacheKey, { buffer: buffer.buffer, revision });
      if (!valid() || !this.wanted.has(key) || !this.revisionCurrent(source, key, revision)) return;
      const current = this.cache.get(key);
      if (revision && current?.gpu?.revision === revision) {
        this.cache.set(key, { ...current, retryAt: Date.now() + MAP_CHUNK_REFRESH_MS, state: "ready" });
        this.validateResidentHeight(key);
      }
      else {
        try {
          const decoded = await this.processor.decode(buffer.buffer);
          if (decoded.mesh.stride !== 16 || decoded.mesh.chunkX !== target.x || decoded.mesh.chunkZ !== target.z) throw new Error("Mesh location mismatch");
          if (valid() && this.wanted.has(key) && this.revisionCurrent(source, key, revision)) this.pending.set(key, { chunk: base(), ...decoded, revision, assetsRevision, scope, source });
        } catch (error) { if (cacheKey) await this.browserCache.delete(cacheKey); throw error; }
      }
    } catch {
      if (valid()) this.cache.set(key, { ...base(), state: "error", retryAt: Date.now() + 10_000 });
    } finally {
      controller.abort();
      if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
      lease?.release();
      if (this.active.get(key) === controller) this.active.delete(key);
      // Non-geometry failure entries must not grow without bound during long pans.
      if (this.cache.size > MAX_VISIBLE_CHUNKS + 32) for (const [oldKey] of this.cache) {
        if (this.cache.size <= MAX_VISIBLE_CHUNKS + 32) break;
        if (!this.wanted.has(oldKey)) this.discard(oldKey);
      }
      this.frameDirty = true; this.redraw();
    }
  }

  private selectAt(clientX: number, clientY: number) {
    const bounds = this.canvas.getBoundingClientRect(), point = { x: clientX - bounds.left, y: clientY - bounds.top }, latest = this.latest();
    for (let index = this.hits.length - 1; index >= 0; index--) {
      const hit = this.hits[index];
      if ("player" in hit && Math.hypot(hit.x - point.x, hit.y - point.y) <= 16 && latest.onPlayerSelect) { latest.onPlayerSelect({ player: hit.player, clientX, clientY }); return; }
      if ("plot" in hit && insidePolygon(point, hit.polygon) && latest.onPlotSelect) { latest.onPlotSelect({ plot: hit.plot, clientX, clientY }); return; }
    }
  }

  private onWheel = (event: WheelEvent) => {
    event.preventDefault(); const bounds = this.canvas.getBoundingClientRect();
    this.zoomAt(this.camera.zoom + wheelZoomDelta(event.deltaY, event.deltaMode, this.height), event.clientX - bounds.left, event.clientY - bounds.top);
  };
  private onMiddleMouse = suppressMiddleMouseDefault;
  private onPointerDown = (event: PointerEvent) => {
    this.momentum.stop(); this.orbitGesture = false;
    const mode = mapDragMode(event.button, event.altKey, this.camera.map);
    if (!mode) { if (event.button === 1) event.preventDefault(); return; }
    event.preventDefault(); this.canvas.focus({ preventScroll: true }); this.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 1) {
      this.press = { x: event.clientX, y: event.clientY, moved: false, mode };
      if (mode === "orbit") this.startOrbit();
    }
    else if (this.press) this.press.moved = true;
  };
  private onPointerMove = (event: PointerEvent) => {
    const old = this.pointers.get(event.pointerId); if (!old) return;
    if (this.press && Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y) > 5) this.press.moved = true;
    const before = [...this.pointers.values()]; this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 1) {
      if (this.camera.map === "isometric" && (this.press?.mode === "orbit" || event.altKey)) {
        if (!this.orbitGesture) this.startOrbit();
        if (this.press) this.press.mode = "orbit";
        const before = this.camera;
        this.change(orbitAngles(before, event.clientX - old.x, event.clientY - old.y));
        this.momentum.record(before, this.camera, performance.now());
      }
      else {
        this.momentum.stop();
        this.autoGround = false; this.hasGround = true;
        this.change(panInScreenPlane(this.camera, event.clientX - old.x, event.clientY - old.y));
      }
    } else {
      const after = [...this.pointers.values()], bounds = this.canvas.getBoundingClientRect();
      const oldDistance = Math.hypot(before[0].x - before[1].x, before[0].y - before[1].y), distance = Math.hypot(after[0].x - after[1].x, after[0].y - after[1].y);
      const oldAngle = Math.atan2(before[1].y - before[0].y, before[1].x - before[0].x), angle = Math.atan2(after[1].y - after[0].y, after[1].x - after[0].x);
      let delta = (angle - oldAngle) * 180 / Math.PI; if (delta > 180) delta -= 360; if (delta < -180) delta += 360;
      this.autoGround = false; this.hasGround = true;
      this.change(panInScreenPlane(this.camera, (after[0].x + after[1].x - before[0].x - before[1].x) / 2, (after[0].y + after[1].y - before[0].y - before[1].y) / 2));
      if (this.camera.map === "isometric" && delta) { this.lockOrbitPivot(); this.change({ yaw: this.camera.yaw - delta }); }
      if (oldDistance > 0 && distance > 0) this.zoomAt(this.camera.zoom + Math.log2(distance / oldDistance), (after[0].x + after[1].x) / 2 - bounds.left, (after[0].y + after[1].y) / 2 - bounds.top);
    }
  };
  private onPointerUp = (event: PointerEvent) => {
    const releaseOrbit = this.orbitGesture && this.pointers.has(event.pointerId) && this.pointers.size === 1;
    if (this.pointers.has(event.pointerId) && this.press && selectAfterMapDrag(this.press.mode, this.press.moved, this.pointers.size)) this.selectAt(event.clientX, event.clientY);
    this.pointers.delete(event.pointerId); if (!this.pointers.size) this.press = null;
    this.frameDirty = true; this.redraw();
    if (releaseOrbit) {
      this.orbitGesture = false;
      if (this.momentum.release(performance.now(), window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)) this.redraw();
    }
  };
  private onPointerCancel = (event: PointerEvent) => {
    if (!this.pointers.has(event.pointerId)) return;
    this.momentum.stop(); this.orbitGesture = false; this.pointers.delete(event.pointerId); this.press = null;
    this.frameDirty = true; this.redraw();
  };
  private onContextMenu = (event: MouseEvent) => { event.preventDefault(); this.selectAt(event.clientX, event.clientY); };
  private onDoubleClick = (event: MouseEvent) => { const bounds = this.canvas.getBoundingClientRect(); this.zoomAt(this.camera.zoom + 1, event.clientX - bounds.left, event.clientY - bounds.top); };
  private onKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "Enter", "q", "Q", "e", "E", "[", "]"].includes(event.key)) return;
    event.preventDefault(); this.momentum.stop();
    if (this.camera.map === "surface" && ["q", "e", "[", "]"].includes(event.key.toLowerCase())) return;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      this.autoGround = false; this.hasGround = true;
      const dx = event.key === "ArrowLeft" ? -80 : event.key === "ArrowRight" ? 80 : 0, dy = event.key === "ArrowUp" ? -80 : event.key === "ArrowDown" ? 80 : 0;
      this.change(panInScreenPlane(this.camera, -dx, -dy));
    }
    if (event.key === "+" || event.key === "=") this.zoomAt(this.camera.zoom + .5, this.width / 2, this.height / 2);
    if (event.key === "-") this.zoomAt(this.camera.zoom - .5, this.width / 2, this.height / 2);
    if (["q", "e", "[", "]"].includes(event.key.toLowerCase())) this.lockOrbitPivot();
    if (event.key.toLowerCase() === "q") this.change({ yaw: this.camera.yaw - 15 });
    if (event.key.toLowerCase() === "e") this.change({ yaw: this.camera.yaw + 15 });
    if (event.key === "[") this.change({ pitch: this.camera.pitch - 5 });
    if (event.key === "]") this.change({ pitch: this.camera.pitch + 5 });
    if (event.key === "Enter") { const bounds = this.canvas.getBoundingClientRect(); this.selectAt(bounds.left + this.width / 2, bounds.top + this.height / 2); }
  };
  private onContextLost = (event: Event) => {
    event.preventDefault(); this.lost = true; this.cancelGesture();
    this.resetProgressive(); this.coverageRequest?.abort(); this.coverageRequest = null;
    for (const request of this.active.values()) request.abort(); this.active.clear(); this.pending.clear();
    this.cancelUpload();
    this.cancelZoneUpload(); this.zoneStream?.reset(); this.zonePending.clear(); this.zoneOwners.clear(); this.zoneRejected.clear(); this.zoneRetryOnViewChange.clear(); this.zoneBudgetNeeded.clear();
    this.cache.clear(); this.gpuBytes = 0; this.hits = []; this.frameDirty = true;
    this.frameData = { drawing: [], loaded: 0, missing: 0, errors: 0, pending: 0, limited: false };
    this.savedRequest?.abort(); this.savedRequest = null;
    this.overlay.getContext("2d")?.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.setStatus("3D 그래픽 연결이 끊겼습니다. 브라우저의 그래픽 복구를 기다리고 있습니다."); this.publish();
  };
  private onContextRestored = () => {
    if (this.disposed) return;
    try { this.graphics.dispose(); this.graphics = new MapGraphics(this.gl, () => this.redraw()); this.loadingProgress.reset(Date.now()); this.lost = false; this.frameDirty = true; this.animation = 0; this.groundKey = ""; this.redraw(); }
    catch { this.setStatus("3D 그래픽을 복구하지 못했습니다. 페이지를 새로고침해 주세요."); }
  };

  dispose() {
    if (this.motionTimer) clearTimeout(this.motionTimer);
    this.coverageRequest?.abort(); this.coverageRequest = null;
    this.cancelUpload();
    this.cancelZoneUpload(); this.zoneStream?.reset(); this.zonePending.clear();
    this.disposed = true; this.cancelGesture(); residentScenes.delete(this); this.resizeObserver.disconnect(); clearInterval(this.timer);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("blur", this.onBlur);
    cancelAnimationFrame(this.animation); if (this.publishTimer) clearTimeout(this.publishTimer);
    for (const controller of this.active.values()) controller.abort(); this.active.clear(); this.pending.clear();
    for (const chunk of this.cache.values()) this.destroyGPU(chunk.gpu); this.cache.clear(); this.graphics.dispose();
    this.savedRequest?.abort(); this.savedRequest = null; if (this.pumpTimer) clearTimeout(this.pumpTimer);
    if (this.savedRefreshTimer) clearTimeout(this.savedRefreshTimer);
    if (this.selectionTimer) clearTimeout(this.selectionTimer);
    if (this.zoneTargetTimer) clearTimeout(this.zoneTargetTimer);
    this.processor.dispose(); this.browserCache.close();
    this.canvas.removeEventListener("wheel", this.onWheel); this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("mousedown", this.onMiddleMouse); this.canvas.removeEventListener("auxclick", this.onMiddleMouse);
    this.canvas.removeEventListener("pointermove", this.onPointerMove); this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerCancel); this.canvas.removeEventListener("lostpointercapture", this.onPointerCancel);
    this.canvas.removeEventListener("contextmenu", this.onContextMenu); this.canvas.removeEventListener("dblclick", this.onDoubleClick);
    this.canvas.removeEventListener("keydown", this.onKeyDown); this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
  }
}

const NativeMap3D = forwardRef<NativeMapHandle, Props>(function NativeMap3D({ snapshot, initial, onState, plots = NO_PLOTS, onPlotSelect, onPlayerSelect }, forwardedRef) {
  const holder = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), overlay = useRef<HTMLCanvasElement>(null);
  const latest = useRef<Latest>({ snapshot, onState, plots, onPlotSelect, onPlayerSelect });
  latest.current = { snapshot, onState, plots, onPlotSelect, onPlayerSelect };
  const initialRef = useRef(initial), scene = useRef<NativeScene | null>(null);
  const [status, setStatus] = useState("3D 지도를 준비하고 있습니다…");
  useImperativeHandle(forwardedRef, () => ({ command: (command) => scene.current?.command(command) }), []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!canvas.current || !overlay.current || !holder.current) return;
      try { scene.current = new NativeScene(canvas.current, overlay.current, holder.current, () => latest.current, initialRef.current, setStatus); }
      catch {
        setStatus("이 브라우저에서 WebGL2 3D 지도를 시작할 수 없습니다. 하드웨어 가속을 켜거나 다른 브라우저에서 열어 주세요.");
        const current = latest.current, view = initialCamera(current.snapshot, initialRef.current);
        current.onState({ world: view.world, map: view.map, worlds: current.snapshot.worlds, players: current.snapshot.players, center: { x: view.x, y: view.y, z: view.z }, zoom: view.zoom, minZoom: MIN_MAP_ZOOM, maxZoom: MAX_3D_ZOOM, updateFailed: true });
      }
    });
    return () => { cancelAnimationFrame(frame); scene.current?.dispose(); scene.current = null; };
  }, []);

  useEffect(() => { scene.current?.updateSnapshot(); }, [snapshot, plots]);

  return <div ref={holder} className={styles.nativeCanvas}>
    <canvas ref={canvas} tabIndex={0} style={{ imageRendering: "pixelated" }} aria-label="월드 지도. 왼쪽 드래그로 이동합니다. 2D 시점은 북쪽이 위로 고정됩니다. 3D 시점에서만 휠 버튼 드래그 또는 Alt와 왼쪽 드래그로 회전합니다. 휠을 위로 굴리면 마우스 위치로 확대하고 아래로 굴리면 축소합니다. 두 손가락으로 확대와 이동, 3D에서는 회전도 가능합니다. 방향키로 이동, 3D에서 Q와 E로 회전, 대괄호로 수직 회전, Enter로 중심의 플레이어나 플롯을 선택합니다." />
    <canvas ref={overlay} aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />
    {status && <div className={styles.tileStatus} role="status">{status}</div>}
  </div>;
});

export default NativeMap3D;
