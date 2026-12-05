// 월드 복구본과 다운로드용 파생 산출물은 수명이 다르다.
// 일반 백업은 복구 이력, converted 는 재생성 가능한 다운로드 캐시,
// conversion-recovery 는 실패한 변환의 입력 스냅샷이다.
export type BackupKind = "current" | "converted" | "legacy-original" | "conversion-recovery";

export interface BackupEntry {
  path: string;
  ts: number;
  bytes: number;
  kind: BackupKind;
  format?: string;
  sha256?: string;
  targetVersion?: string;
  sourceDataVersion?: number;
  warnings?: string[];
  logPath?: string;
}

export const MAX_CURRENT_BACKUPS = 5;
export const MAX_CONVERTED_PER_TARGET = 1;
export const MAX_CONVERTED_TARGETS = 4;
export const MAX_CONVERSION_RECOVERIES = 1;
export const MAX_LEGACY_ORIGINALS = 1;

// 일반/변환/실패 복구/삽입 원본을 모두 합친 월드당 활성 백업 상한.
export const MAX_BACKUPS = MAX_CURRENT_BACKUPS;

/** 과거 변환 코드가 current 로 기록했던 임시 원본을 읽는 순간 복구 전용으로 승격한다. */
export function normalizeBackupKind(rawKind: unknown, path: string): BackupKind {
  if (rawKind === "converted" || rawKind === "legacy-original" || rawKind === "conversion-recovery") {
    return rawKind;
  }
  if (/_\d+_26\.\d+(?:\.\d+)?-source\.zip$/i.test(path.replaceAll("\\", "/"))) {
    return "conversion-recovery";
  }
  return "current";
}

export interface BackupRetentionResult {
  keep: BackupEntry[];
  removed: BackupEntry[];
}

/**
 * 합계 최대 5개. 최신 일반 복구본/실패 복구본/삽입 원본을 우선 보호하고
 * 남은 자리는 최신순으로 채운다. 같은 경로/대상 버전의 변환 캐시는 중복 보존하지 않는다.
 */
export function applyBackupRetention(entries: BackupEntry[]): BackupRetentionResult {
  const seenPaths = new Set<string>();
  const sorted = [...entries].sort((a, b) => b.ts - a.ts).filter(entry => {
    if (seenPaths.has(entry.path)) return false;
    seenPaths.add(entry.path);
    return true;
  });
  const current = sorted.filter((backup) => backup.kind === "current").slice(0, MAX_CURRENT_BACKUPS);
  const recovery = sorted
    .filter((backup) => backup.kind === "conversion-recovery")
    .slice(0, MAX_CONVERSION_RECOVERIES);
  const legacyOriginal = sorted
    .filter((backup) => backup.kind === "legacy-original")
    .slice(0, MAX_LEGACY_ORIGINALS);

  const converted: BackupEntry[] = [];
  const convertedTargets = new Set<string>();
  for (const backup of sorted) {
    if (backup.kind !== "converted") continue;
    const target = backup.targetVersion || backup.format || "unknown";
    if (convertedTargets.has(target)) continue;
    if (convertedTargets.size >= MAX_CONVERTED_TARGETS) continue;
    convertedTargets.add(target);
    converted.push(backup);
    if (converted.length >= MAX_CONVERTED_TARGETS * MAX_CONVERTED_PER_TARGET) break;
  }

  const protectedEntries = [...current.slice(0, 1), ...recovery, ...legacyOriginal];
  const protectedPaths = new Set(protectedEntries.map(entry => entry.path));
  const remaining = [...current, ...converted].filter(entry => !protectedPaths.has(entry.path))
    .sort((a, b) => b.ts - a.ts).slice(0, MAX_BACKUPS - protectedEntries.length);
  const keep = [...protectedEntries, ...remaining].sort((a, b) => b.ts - a.ts);
  const keepPaths = new Set(keep.map((backup) => backup.path));
  return {
    keep,
    removed: sorted.filter((backup) => !keepPaths.has(backup.path)),
  };
}
