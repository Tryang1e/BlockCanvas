/** Minecraft UUID 비교용 정규화 — 대시/대소문자 차이를 무시한다. */
export function normalizeMinecraftUuid(value: string | null | undefined): string {
  return (value || "").trim().replace(/-/g, "").toLowerCase();
}

export function sameMinecraftUuid(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  const a = normalizeMinecraftUuid(left);
  const b = normalizeMinecraftUuid(right);
  return !!a && a === b;
}

/** 유효한 Java UUID를 대시 포함 소문자 표기로 고정한다. */
export function canonicalMinecraftUuid(value: string | null | undefined): string | null {
  const compact = normalizeMinecraftUuid(value);
  if (!/^[0-9a-f]{32}$/.test(compact)) return null;
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

/** Prisma 문자열 대조용 UUID 후보(대시형/비대시형). */
export function minecraftUuidVariants(value: string): string[] {
  const raw = value.trim();
  const compact = normalizeMinecraftUuid(raw);
  const dashed = canonicalMinecraftUuid(raw);
  if (!dashed) return raw ? [raw] : [];
  return [...new Set([raw, raw.toLowerCase(), dashed, compact, dashed.toUpperCase(), compact.toUpperCase()])];
}
