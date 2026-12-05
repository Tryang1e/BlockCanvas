import { isWorldDownloadVersion, type WorldDownloadVersion } from "./worldDownloadVersions";
import { parseWorldHeight, sameWorldHeight, type WorldHeight } from "./worldHeight";

export const WORLD_DOWNLOAD_RESUME_TTL = 24 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const positiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
export type WorldDownloadResume = {
  schema: 1;
  scope: string;
  requestId: string;
  jobId: string | null;
  worldId: string;
  worldName: string;
  startedAt: number;
  jobCreatedAt?: number;
  targetVersion: WorldDownloadVersion;
  sourceTs?: number;
  expectedHeight: WorldHeight;
  phase: "preparing" | "ready" | "review" | "error";
};

export function worldDownloadResumeStorageKey(scope: string) {
  return `bc-world-download:v1:${encodeURIComponent(scope)}`;
}

export function createWorldDownloadRequestId() {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === "function") return source.randomUUID();
  if (!source?.getRandomValues) throw new Error("이 브라우저에서 다운로드 요청을 준비하지 못했습니다. 브라우저를 업데이트한 뒤 다시 시도해 주세요.");
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function readWorldDownloadResume(raw: string | null, scope: string, now = Date.now()): WorldDownloadResume | null {
  if (!raw || raw.length > 8192 || !scope || scope.length > 256) return null;
  try {
    const value = JSON.parse(raw);
    const height = parseWorldHeight(value?.expectedHeight);
    if (!value || value.schema !== 1 || value.scope !== scope || !UUID.test(value.requestId)
      || value.jobId !== null && (typeof value.jobId !== "string" || !UUID.test(value.jobId))
      || typeof value.worldId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.worldId)
      || typeof value.worldName !== "string" || !value.worldName.trim() || value.worldName.length > 128
      || !positiveInteger(value.startedAt) || value.startedAt > now + 5 * 60_000 || now - value.startedAt > WORLD_DOWNLOAD_RESUME_TTL
      || value.jobCreatedAt !== undefined && (!positiveInteger(value.jobCreatedAt) || value.jobCreatedAt > now + 5 * 60_000)
      || !isWorldDownloadVersion(value.targetVersion) || !height
      || value.sourceTs !== undefined && !positiveInteger(value.sourceTs)
      || !["preparing", "ready", "review", "error"].includes(value.phase)) return null;
    return {
      schema: 1, scope, requestId: value.requestId, jobId: value.jobId, worldId: value.worldId,
      worldName: value.worldName, startedAt: value.startedAt, targetVersion: value.targetVersion,
      expectedHeight: height, phase: value.phase,
      ...(value.jobCreatedAt !== undefined ? { jobCreatedAt: value.jobCreatedAt } : {}),
      ...(value.sourceTs !== undefined ? { sourceTs: value.sourceTs } : {}),
    };
  } catch { return null; }
}

export function writeWorldDownloadResume(record: WorldDownloadResume) { return JSON.stringify(record); }

/** Identity metadata is checked by the server as well; it never selects a similar backup. */
export function worldDownloadResumeQuery(record: WorldDownloadResume) {
  const query = new URLSearchParams({ resume: "1", request: record.requestId, since: String(record.startedAt), version: record.targetVersion,
    minY: String(record.expectedHeight.min_y), maxY: String(record.expectedHeight.max_y_exclusive) });
  if (record.jobId) query.set("job", record.jobId);
  if (record.jobCreatedAt !== undefined) query.set("createdAt", String(record.jobCreatedAt));
  if (record.sourceTs !== undefined) query.set("sourceTs", String(record.sourceTs));
  return query.toString();
}

export function acknowledgeWorldDownloadResume(record: WorldDownloadResume, value: unknown): WorldDownloadResume | null {
  if (!value || typeof value !== "object") return null;
  const job = value as Record<string, unknown>;
  const height = parseWorldHeight(job.expectedHeight);
  if (typeof job.id !== "string" || !UUID.test(job.id) || record.jobId !== null && record.jobId !== job.id
    || job.worldId !== record.worldId || job.requestId !== record.requestId || job.requestedAt !== record.startedAt
    || job.targetVersion !== record.targetVersion || job.sourceTs !== record.sourceTs
    || !height || !sameWorldHeight(height, record.expectedHeight) || !positiveInteger(job.createdAt)
    || record.jobCreatedAt !== undefined && record.jobCreatedAt !== job.createdAt) return null;
  return { ...record, jobId: job.id, jobCreatedAt: job.createdAt };
}
