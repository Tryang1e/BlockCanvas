/**
 * Map files of a world deleted for good. deleteMinecraftWorld (src/lib/minecraft.ts) calls this once the
 * game server has removed the world's folder, unless the world was only archived (preserveSettings): an
 * archived world can be restored, and its map stays for it.
 *
 * The world's folder under the tiles root goes now, unless an extraction or bake holds its lock at this
 * moment (scripts/map-lock.mjs: a holder touches it every 15 s). Either way a tombstone,
 * <root>/.removed/<world>, asks the next refresh pass (scripts/map-refresh.mjs) to remove the folder again
 * under the world lock, so an extraction that was writing it meanwhile cannot leave a map behind.
 */
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { mapTilesRoot } from "./root";

/** The tile server's world names (pack-store.ts; SERVABLE in scripts/map-refresh.mjs): one path segment, never ".removed". */
const WORLD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
/** Folders beside the worlds that are not maps: the renderer's assets (scripts/map-client-assets.mjs). */
const NOT_WORLDS = new Set(["client"]);
/** A world lock untouched this long has no live holder (STALE_MS in scripts/map-lock.mjs). */
const LOCK_STALE_MS = 120_000;
/** The tombstones' folder under the tiles root (read by scripts/map-refresh.mjs). */
export const MAP_TOMBSTONES = ".removed";

export type MapRemoval = "removed" | "deferred" | "invalid";

/** "removed": the folder is gone now; "deferred": the next refresh pass removes it; "invalid": not a world name, nothing touched. */
export async function removeWorldMapFiles(world: string, root: string = mapTilesRoot()): Promise<MapRemoval> {
  if (!WORLD_NAME.test(world) || NOT_WORLDS.has(world)) return "invalid";
  const tombstones = path.join(root, MAP_TOMBSTONES);
  await mkdir(tombstones, { recursive: true });
  await writeFile(path.join(tombstones, world), JSON.stringify({ at: new Date().toISOString() }));
  const folder = path.join(root, world);
  try {
    const lock = await stat(path.join(folder, ".map-world.lock"));
    if (Date.now() - lock.mtimeMs < LOCK_STALE_MS) return "deferred";
  } catch { /* no lock: nothing is writing this map */ }
  try {
    await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    return "deferred"; // a file held open (Windows): the refresh pass tries again
  }
  return "removed";
}
