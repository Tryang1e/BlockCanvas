import path from "node:path";
import { NativeTileStore, type SurfaceStoreFormat } from "./tile-store";
import { inspectRegionTerrain, TERRAIN_BYTES } from "./terrain-data";

type TerrainResult = { bytes: Buffer; modifiedAt: number; groundY: number };
export type StoredTerrain = ({ status: "ready" } & TerrainResult) | { status: "queued" | "busy" | "missing" | "error" };
type Options = {
  sourceRoot: string; cacheDir: string; maxEntries?: number; maxBytes?: number; maxQueue?: number;
  render?: (entry: { id: string; regionFile: string }) => Promise<TerrainResult>;
};
const FORMAT: SurfaceStoreFormat = {
  engine: "terrain-1", extension: ".bct", kind: "terrain", maxPayloadBytes: TERRAIN_BYTES,
  validate(bytes, regionFile) {
    try {
      const data = inspectRegionTerrain(bytes);
      return path.basename(regionFile) === `r.${data.regionX}.${data.regionZ}.mca`;
    } catch { return false; }
  },
  setModifiedAt(bytes, modifiedAt) { bytes.writeDoubleLE(modifiedAt, 32); },
};

/** Uses the same bounded durable queue, canonical source checks and MCA/MCC revision guard as PNG tiles. */
export class NativeTerrainStore {
  private readonly store: NativeTileStore;
  constructor(options: Options) {
    this.store = new NativeTileStore({ ...options, format: FORMAT, render: options.render ? async entry => {
      const result = await options.render!(entry);
      return { png: result.bytes, modifiedAt: result.modifiedAt, groundY: result.groundY };
    } : undefined });
  }
  async get(regionFile: string): Promise<StoredTerrain> {
    const result = await this.store.get(regionFile);
    return result.status === "ready" ? { status: "ready", bytes: result.png, modifiedAt: result.modifiedAt, groundY: result.groundY } : result;
  }
  close() { return this.store.close(); }
}

const globals = globalThis as typeof globalThis & { __bcNativeTerrainStoreV1?: { root: string; store: NativeTerrainStore } };
export function getNativeTerrainStore(sourceRoot: string): NativeTerrainStore {
  const root = path.resolve(sourceRoot);
  if (globals.__bcNativeTerrainStoreV1 && globals.__bcNativeTerrainStoreV1.root !== root) throw new Error("SOURCE_ROOT_CHANGED");
  return (globals.__bcNativeTerrainStoreV1 ??= { root, store: new NativeTerrainStore({ sourceRoot: root,
    cacheDir: path.join(path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache"), "terrain"),
  }) }).store;
}
