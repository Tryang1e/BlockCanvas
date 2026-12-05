/** Public map service states. Never forward an upstream message, path or credential. */
export type MapServiceIssue = "processor_unavailable" | "processor_configuration" | "processor_busy" | "source_changed" | "unavailable" | "pending" | "rate_limited";
export const MAP_SERVICE_ERROR_HEADER = "X-Map-Service-Error";

export function mapServiceFailureHeaders(error: unknown, defaultRetrySeconds = 5): Record<string, string> {
  const candidate = error && typeof error === "object" ? error as { code?: unknown; retryAfterSeconds?: unknown } : {};
  let issue: MapServiceIssue = "unavailable";
  switch (candidate.code) {
    case "CONFIGURATION_MISSING": case "CONFIGURATION_INVALID": case "CREDENTIAL_UNAVAILABLE": case "AUTH_FAILED":
      issue = "processor_configuration"; break;
    case "CONNECTION_FAILED": case "REQUEST_TIMEOUT": case "COMPILER_UNAVAILABLE": case "INVALID_RESPONSE":
      issue = "processor_unavailable"; break;
    case "SERVICE_BUSY": issue = "processor_busy"; break;
    case "SOURCE_CHANGED": case "DIRTY_CONFLICT": issue = "source_changed"; break;
  }
  const retry = typeof candidate.retryAfterSeconds === "number" && Number.isFinite(candidate.retryAfterSeconds)
    ? Math.max(1, Math.min(30, Math.ceil(candidate.retryAfterSeconds)))
    : issue === "source_changed" ? 1 : defaultRetrySeconds;
  return { [MAP_SERVICE_ERROR_HEADER]: issue, "Retry-After": String(retry) };
}

export function mapServiceIssue(status: number, header: string | null): MapServiceIssue {
  if (status === 429) return "rate_limited";
  if (status === 202) return "pending";
  switch (header) {
    case "processor_unavailable": case "processor_configuration": case "processor_busy": case "source_changed": return header;
    default: return "unavailable";
  }
}

export function mapServiceIssueLabel(issue: MapServiceIssue) {
  switch (issue) {
    case "processor_configuration": return "지도 서비스 연결 설정을 확인해야 합니다. 자동으로 다시 확인합니다.";
    case "processor_unavailable": return "지도 처리 서비스에 연결할 수 없습니다. 자동으로 다시 확인합니다.";
    case "processor_busy": case "rate_limited": return "지도 요청이 많아 잠시 대기 중입니다. 자동으로 다시 확인합니다.";
    case "source_changed": return "변경된 지도 데이터를 확인하고 있습니다…";
    case "pending": return "지도 데이터를 준비하고 있습니다…";
    default: return "지도 데이터를 받지 못했습니다. 자동으로 다시 확인합니다.";
  }
}
