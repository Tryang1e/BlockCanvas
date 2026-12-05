export const ATLAS_GRID_COLUMN_OPTIONS = [2, 3, 4] as const
export type AtlasGridColumns = (typeof ATLAS_GRID_COLUMN_OPTIONS)[number]
export const DEFAULT_ATLAS_GRID_COLUMNS: AtlasGridColumns = 3

/** Mutations reject invalid values instead of silently changing the owner's choice. */
export function isAtlasGridColumns(value: unknown): value is AtlasGridColumns {
  return value === 2 || value === 3 || value === 4
}

/** Read-side fallback for legacy fixtures or malformed stored settings. */
export function normalizeAtlasGridColumns(value: unknown): AtlasGridColumns {
  return isAtlasGridColumns(value) ? value : DEFAULT_ATLAS_GRID_COLUMNS
}
