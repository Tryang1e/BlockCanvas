import { mapBrowserCacheScope } from "../../src/lib/native-map/cache-scope.ts";
const HEADERS = { "Cache-Control": "private, no-store", Vary: "Cookie" };
export function mapAdmissionMock(options: { admissionLimited?: boolean; limited?: boolean; release?: () => void } = {}) {
  return {
    mapBrowserCacheScope,
    admitMapRequest: async () => options.admissionLimited ? null : { key: "account:viewer", weight: 1, release() {} },
    acquireMapTransfer: () => options.limited ? null : { release: options.release ?? (() => {}) },
    mapRateLimited: () => Response.json({ state: "rate_limited" }, { status: 429, headers: { ...HEADERS, "Retry-After": "1" } }),
    pacedMapJson: (_request: Request, data: unknown, lease: { release(): void }, headers = HEADERS) => { lease.release(); return Response.json(data, { headers }); },
  };
}
