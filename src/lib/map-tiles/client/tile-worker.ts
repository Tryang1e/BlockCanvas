/**
 * Tile worker: gunzips a fetched tile (the API sends stored bytes; see src/lib/map-tiles/server.ts),
 * decodes BCT1, and either builds the visible-face mesh (GPU bake, close views), rasterizes the tile
 * image directly (far views; see rasterizeTile) or builds the free-camera mesh (world-mesh.ts). It also
 * unpacks baked LOD packs (lod.ts) into texture-ready images. Results are transferred, never copied.
 * Biome tints blend with the neighbours' rims sent along; the tile's own rim goes back once.
 */
import type { NeighbourRims, TileRim } from "./biome-colors";
import { cellMeanTexels, type CellMeans } from "./cell-means";
import { parseLodPack } from "./lod";
import { MeshContext, buildTileMesh, computeCellColors, computeTileRim, decodeTile, rasterizeTile, type ClientRegistry, type TileImage, type TileMesh } from "./mesher";
import { readPng, unfilterPng } from "./png";
import type { Rotation } from "./projection";
import { fetchWithRetry } from "./retry";
import { buildWorldMesh, type WorldMesh } from "./world-mesh";

/** `rims`: the neighbours' rims to blend with (by neighbourSlot); `rim`: also send back this tile's own. */
type TileJob = { id: number; bytes: ArrayBuffer; encoding: string; rotation: Rotation; rims: NeighbourRims; rim: boolean };
/** One image of a baked LOD pack: premultiplied RGBA rows bottom-up (texture order), (ox, oy) in texels of the pack's band. */
export type LodWorkerImage = { lx: number; lz: number; ox: number; oy: number; w: number; h: number; sourceHash: string; pixels: ArrayBuffer };
export type TileWorkerRequest =
  | { type: "init"; registryUrl: string; atlasUrl: string }
  | ({ type: "mesh" } & TileJob)
  | ({ type: "image"; band: number } & TileJob)
  | ({ type: "world" } & Omit<TileJob, "rotation">)
  | { type: "lod"; id: number; bytes: ArrayBuffer; rotation: Rotation; level: number; px: number; pz: number };
export type TileWorkerResponse =
  /**
   * `images`: the atlas could be averaged here, so "image" requests are supported; `means`: those averages as
   * texels; `cells`: the atlas's cell stride and size in texels (free meshes name cells by column and row).
   */
  | { type: "ready"; images: boolean; means: CellMeans | null; cells: { stride: number; size: number } }
  | { type: "init-error"; message: string }
  | { type: "mesh"; id: number; mesh: TileMesh; rim: TileRim | null; decodeMs: number; meshMs: number }
  | { type: "image"; id: number; image: TileImage; rim: TileRim | null; decodeMs: number; meshMs: number }
  | { type: "world"; id: number; mesh: WorldMesh; rim: TileRim | null; decodeMs: number; meshMs: number }
  | { type: "lod"; id: number; images: LodWorkerImage[]; decodeMs: number }
  | { type: "mesh-error"; id: number; message: string };

// Local interface so the application's DOM typings and the worker globals do not conflict.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<TileWorkerRequest>) => void) | null;
  postMessage(message: TileWorkerResponse, transfer?: ArrayBuffer[]): void;
};

let context: MeshContext | null = null;
let cellColors: Float32Array | null = null;
let means: CellMeans | null = null;
let ready: Promise<void> | null = null;

async function inflate(bytes: ArrayBuffer, encoding: string): Promise<ArrayBuffer> {
  if (encoding === "identity") return bytes;
  if (encoding !== "gzip") throw new Error(`Unsupported tile encoding ${encoding}`);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** zlib (PNG image data) inflate through the browser's native codec. */
async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decodes a PNG exactly (png.ts): no colour management, no premultiplication round trip. */
async function decodePng(bytes: Uint8Array, bottomUp = false) {
  const info = readPng(bytes);
  return { info, pixels: unfilterPng(info, await inflateZlib(info.data), bottomUp) };
}

/**
 * Per-cell average colours of the atlas, or null where workers cannot decode images (then only meshes).
 * The atlas is decoded exactly, like scripts/map-lod.mjs does, so tile images drawn here equal the
 * baked ones bit for bit (a canvas round trip rounds semi-transparent texels when it premultiplies).
 */
async function loadCellColors(url: string, registry: ClientRegistry): Promise<Float32Array | null> {
  let bytes: ArrayBuffer;
  try {
    const response = await fetchWithRetry(url);
    if (!response.ok) return null;
    bytes = await response.arrayBuffer();
  } catch { return null; }
  try {
    const { info, pixels } = await decodePng(new Uint8Array(bytes));
    if (info.width === registry.atlasSize && info.height === registry.atlasSize) return computeCellColors(pixels, registry);
  } catch { /* an atlas this decoder does not read: the canvas below */ }
  try {
    if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") return null;
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context2d = canvas.getContext("2d", { willReadFrequently: true });
    if (!context2d) return null;
    context2d.drawImage(bitmap, 0, 0);
    bitmap.close();
    return computeCellColors(context2d.getImageData(0, 0, canvas.width, canvas.height).data, registry);
  } catch {
    return null;
  }
}

scope.onmessage = event => {
  const message = event.data;
  if (message.type === "init") {
    ready = (async () => {
      // Retried while the server refuses (429/503): a worker without the registry is useless.
      const response = await fetchWithRetry(message.registryUrl);
      if (!response.ok) throw new Error(`Registry request failed (${response.status})`);
      // Sent gzip-compressed as an opaque body like tiles (X-Tile-Encoding); a plain JSON answer still reads.
      const bytes = await inflate(await response.arrayBuffer(), response.headers.get("x-tile-encoding") || "identity");
      const registry = JSON.parse(new TextDecoder().decode(bytes)) as ClientRegistry;
      context = new MeshContext(registry);
      cellColors = await loadCellColors(message.atlasUrl, registry);
      means = cellColors ? cellMeanTexels(cellColors, registry) : null;
    })();
    ready.then(
      () => scope.postMessage({
        type: "ready", images: !!cellColors, means, cells: { stride: context!.registry.cellStride, size: context!.registry.cellSize },
      }, means ? [means.pixels] : []),
      error => scope.postMessage({ type: "init-error", message: String(error) }),
    );
    return;
  }
  if (message.type === "lod") {
    void (async () => {
      try {
        const t0 = performance.now(), bytes = new Uint8Array(message.bytes);
        const { entries } = parseLodPack(bytes, { rotation: message.rotation, level: message.level, px: message.px, pz: message.pz });
        const images = await Promise.all(entries.map(async (entry): Promise<LodWorkerImage> => {
          const { info, pixels } = await decodePng(bytes.subarray(entry.offset, entry.offset + entry.length), true);
          if (info.width !== entry.w || info.height !== entry.h) throw new Error("LOD image size does not match its entry");
          return { lx: entry.lx, lz: entry.lz, ox: entry.ox, oy: entry.oy, w: entry.w, h: entry.h, sourceHash: entry.sourceHash, pixels: pixels.buffer as ArrayBuffer };
        }));
        scope.postMessage({ type: "lod", id: message.id, images, decodeMs: performance.now() - t0 }, images.map(image => image.pixels));
      } catch (error) {
        scope.postMessage({ type: "mesh-error", id: message.id, message: error instanceof Error ? error.message : String(error) });
      }
    })();
    return;
  }
  void (async () => {
    try {
      await ready;
      if (!context) throw new Error("Registry not loaded");
      const t0 = performance.now();
      const tile = decodeTile(await inflate(message.bytes, message.encoding));
      const t1 = performance.now();
      const rim = message.rim ? computeTileRim(tile, context) : null;
      if (message.type === "image") {
        if (!cellColors) throw new Error("Tile images are not supported in this browser");
        const image = rasterizeTile(tile, context, cellColors, message.rotation, message.band, message.rims);
        scope.postMessage({ type: "image", id: message.id, image, rim, decodeMs: t1 - t0, meshMs: performance.now() - t1 }, [image.pixels]);
      } else if (message.type === "world") {
        const mesh = buildWorldMesh(tile, context, message.rims);
        scope.postMessage({ type: "world", id: message.id, mesh, rim, decodeMs: t1 - t0, meshMs: performance.now() - t1 }, [mesh.vertices]);
      } else {
        const mesh = buildTileMesh(tile, context, message.rotation, message.rims);
        scope.postMessage({ type: "mesh", id: message.id, mesh, rim, decodeMs: t1 - t0, meshMs: performance.now() - t1 }, [mesh.vertices, mesh.indices.buffer as ArrayBuffer]);
      }
    } catch (error) {
      scope.postMessage({ type: "mesh-error", id: message.id, message: error instanceof Error ? error.message : String(error) });
    }
  })();
};
