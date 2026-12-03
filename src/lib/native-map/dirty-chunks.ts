export type MapDirtyChange = { world: string; x: number; z: number; revision: number; changedAt: number; reason: "block" | "save" | "unload" };
export type MapDirtySnapshot = { server_id: "main"; epoch: string; startedAt: number; sequence: number; sentAt: number; changes: MapDirtyChange[]; overflow: boolean };
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export function parseMapDirtySnapshot(input: unknown, now = Date.now()): MapDirtySnapshot | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as MapDirtySnapshot;
  if (raw.server_id !== "main" || typeof raw.epoch !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(raw.epoch) ||
    !integer(raw.startedAt) || raw.startedAt <= 0 || !integer(raw.sequence) || raw.sequence <= 0 || !integer(raw.sentAt) || raw.startedAt > raw.sentAt ||
    raw.sentAt > now + 60_000 || typeof raw.overflow !== "boolean" || !Array.isArray(raw.changes) || raw.changes.length > 256) return null;
  const seen = new Set<string>(), changes: MapDirtyChange[] = [];
  for (const item of raw.changes) {
    if (!item || typeof item.world !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(item.world) ||
      !Number.isSafeInteger(item.x) || Math.abs(item.x) > 1_875_000 || !Number.isSafeInteger(item.z) || Math.abs(item.z) > 1_875_000 ||
      !integer(item.revision) || item.revision <= 0 || !integer(item.changedAt) || item.changedAt > raw.sentAt ||
      !["block", "save", "unload"].includes(item.reason)) return null;
    const key = `${item.world}:${item.x}:${item.z}`;
    if (seen.has(key)) return null; seen.add(key);
    changes.push({ world: item.world, x: item.x, z: item.z, revision: item.revision, changedAt: item.changedAt, reason: item.reason });
  }
  return { server_id: "main", epoch: raw.epoch.toLowerCase(), startedAt: raw.startedAt, sequence: raw.sequence, sentAt: raw.sentAt, changes, overflow: raw.overflow };
}
