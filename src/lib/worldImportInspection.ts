/** Public inspection data contains archive-relative paths only. */
export type WorldImportCandidate = {
  id: string;
  label: string;
  path: string;
  dimension: string;
  selectable: boolean;
  error?: string;
  version?: string;
  height?: { min_y: number; max_y_exclusive: number };
  sizeBytes: number;
};

export type WorldImportInspection = {
  archiveSha256: string;
  candidates: WorldImportCandidate[];
  warnings?: string[];
};

export type WorldImportSelection = { sourceId: string; archiveSha256: string };

export const WORLD_UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validImportSelection(value: unknown): value is WorldImportSelection {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.sourceId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v.sourceId)
    && typeof v.archiveSha256 === "string" && /^[a-f0-9]{64}$/.test(v.archiveSha256);
}

export function isWorldImportInspection(value: unknown): value is WorldImportInspection {
  if (!value || typeof value !== "object") return false;
  const v = value as WorldImportInspection;
  if (typeof v.archiveSha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.archiveSha256)
    || !Array.isArray(v.candidates) || v.candidates.length > 256) return false;
  const ids = new Set<string>();
  return v.candidates.every(c => {
    if (!c || !validImportSelection({ sourceId: c.id, archiveSha256: v.archiveSha256 }) || ids.has(c.id)
      || typeof c.label !== "string" || typeof c.path !== "string" || typeof c.dimension !== "string"
      || typeof c.selectable !== "boolean" || !Number.isSafeInteger(c.sizeBytes) || c.sizeBytes < 0
      || (c.error !== undefined && typeof c.error !== "string")
      || (c.version !== undefined && typeof c.version !== "string")) return false;
    if (c.path.startsWith("/") || c.path.startsWith("\\") || /^[a-z]:/i.test(c.path) || c.path.split(/[\\/]/).includes("..")) return false;
    if (c.height && (!Number.isInteger(c.height.min_y) || !Number.isInteger(c.height.max_y_exclusive)
      || c.height.min_y >= c.height.max_y_exclusive)) return false;
    ids.add(c.id);
    return true;
  }) && (v.warnings === undefined || (Array.isArray(v.warnings) && v.warnings.every(w => typeof w === "string")));
}
