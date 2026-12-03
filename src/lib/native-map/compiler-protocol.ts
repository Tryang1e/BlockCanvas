import type { StoredMesh, MeshRequestOptions, MeshMetadata } from "./store";
import type { NativeMapZoneStore, ZonePageResult } from "./zone-store";
import type { SavedChunkBounds } from "./saved-chunks";
import type { PrebuildSource, PrebuildWorldStatus } from "./prebuild";
import type { MeshEncoding } from "./mesh-http";
import type { MapDirtySnapshot } from "./dirty-chunks";
import type { WorldSourceProofResult } from "./world-source-proof";

export const COMPILER_REQUEST_BYTES = 2 * 1024 * 1024;
export const COMPILER_RESPONSE_BYTES = 34 * 1024 * 1024;
export const COMPILER_SOURCE_LEASE_MS = 5 * 60_000;
export type CompilerHealth = { version: 1; pid: number; startedAt: number; sources: number; dirty: number;
  plugin: { startedAt: number; sequence: number }; prebuild: Record<string, PrebuildWorldStatus | null>; assetsRevision: string };
export type CompilerCommands = {
  health: { input: Record<string, never>; output: CompilerHealth };
  coverage: { input: { directory: string }; output: WorldSourceProofResult & { assetsRevision: string } };
  shutdown: { input: Record<string, never>; output: { stopping: true } };
  sources: { input: { sources: PrebuildSource[] }; output: CompilerHealth };
  chunks: { input: { directory: string; bounds: SavedChunkBounds; sourceRevision?: string }; output: MeshMetadata & { chunks: [number, number][]; sourceRevision?: string } };
  mesh: { input: { file: string; x: number; z: number; options: MeshRequestOptions }; output: StoredMesh };
  manifest: { input: { directory: string; zones: { x: number; z: number }[]; format?: 2; sourceRevision?: string }; output: Awaited<ReturnType<NativeMapZoneStore["manifest"]>> & { sourceRevision?: string } };
  page: { input: { directory: string; x: number; z: number; revision: string; encoding: MeshEncoding; ifNoneMatch?: string | null }; output: ZonePageResult };
  dirty: { input: MapDirtySnapshot; output: { accepted: true; duplicate: boolean } };
};
export type CompilerCommand = keyof CompilerCommands;

export function compilerConfiguration(env: Record<string, string | undefined>) {
  const port = Number(env.BLOCKCANVAS_MAP_COMPILER_PORT || 3019), token = env.BLOCKCANVAS_MAP_COMPILER_TOKEN || "";
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid map compiler configuration");
  return { port, token };
}
