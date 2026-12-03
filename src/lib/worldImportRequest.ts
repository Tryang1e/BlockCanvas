import { createHash } from "node:crypto";

/** Stable for a retry of one archive, distinct from the world's original import and later restores. */
export function restoreImportRequestId(worldId: string, archivedAt: Date | null, backupPath: string): string {
  const hash = createHash("sha256").update(JSON.stringify([worldId, archivedAt?.toISOString(), backupPath])).digest("hex");
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20,32)}`;
}
