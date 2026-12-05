import { BrowserMeshCache } from "./browser-mesh-cache";

export type MapCacheAuthorizationSnapshot = { cacheScope?: string; worlds: readonly { name: string }[] };
type Cache = Pick<BrowserMeshCache, "deleteWorld" | "close">;

/** Call for an authorized catalog replacement or explicit denial, never a transient fetch failure. */
export async function purgeRemovedMapWorlds(
  previous: MapCacheAuthorizationSnapshot | null,
  next: MapCacheAuthorizationSnapshot | null,
  createCache: () => Cache = () => new BrowserMeshCache(),
): Promise<void> {
  const scope = previous?.cacheScope;
  if (!scope || !/^[a-f0-9]{64}$/.test(scope)) return;
  const retained = next?.cacheScope === scope ? new Set(next.worlds.map(world => world.name)) : new Set<string>();
  // Snapshot the deletion list before awaiting: later catalog changes cannot broaden this operation.
  const removed = [...new Set(previous.worlds.map(world => world.name))]
    .filter(world => !!world && world.length <= 128 && !retained.has(world));
  if (!removed.length) return;
  let cache: Cache | undefined;
  try {
    cache = createCache();
    // One bounded IndexedDB transaction at a time, at most one per prior authorized world.
    for (const world of removed) {
      try { await cache.deleteWorld(scope, world); } catch { /* Disabled storage must not interrupt revocation. */ }
    }
  } catch { /* Private browsing or unavailable storage: permission gates still reject reuse. */ }
  finally { try { cache?.close(); } catch { /* Best-effort connection cleanup. */ } }
}
