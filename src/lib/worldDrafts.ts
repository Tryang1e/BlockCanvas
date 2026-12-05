export type WorldDraft = { name?: string; border?: string; centerX?: string; centerZ?: string };
export type WorldDrafts = Record<string, WorldDraft>;
const MAX_AGE = 24 * 60 * 60 * 1000;
const fields = ["name", "border", "centerX", "centerZ"] as const;

export function readWorldDrafts(raw: string | null, now = Date.now()): WorldDrafts {
  try {
    if (!raw) return {};
    const saved = JSON.parse(raw);
    if (saved.version !== 1 || !Number.isFinite(saved.savedAt) || now - saved.savedAt > MAX_AGE || saved.savedAt > now + 60_000) return {};
    if (!saved.drafts || typeof saved.drafts !== "object" || Array.isArray(saved.drafts)) return {};
    const drafts: WorldDrafts = {};
    for (const [id, value] of Object.entries(saved.drafts)) {
      if (!/^[a-zA-Z0-9-]{1,80}$/.test(id) || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const draft: WorldDraft = {};
      for (const field of fields) {
        const text = (value as Record<string, unknown>)[field];
        if (typeof text === "string" && text.length <= 200) draft[field] = text;
      }
      if (Object.keys(draft).length) Object.defineProperty(drafts, id, { value: draft, enumerable: true, configurable: true, writable: true });
    }
    return drafts;
  } catch { return {}; }
}

export function writeWorldDrafts(drafts: WorldDrafts, now = Date.now()): string {
  return JSON.stringify({ version: 1, savedAt: now, drafts });
}
