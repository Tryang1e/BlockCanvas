export type MapRequestKind = "control" | "data";
export type MapClientRequestLease = {
  /** Observe before consuming a response so other routes also respect server backoff. */
  observe(response: Pick<Response, "status" | "headers">): void;
  release(): void;
};
type QueueOptions = {
  now?: () => number;
  random?: () => number;
  schedule?: (callback: () => void, delay: number) => () => void;
};
type WaitingRequest = {
  kind: MapRequestKind;
  signal: AbortSignal;
  resolve(lease: MapClientRequestLease): void;
  reject(error: unknown): void;
  abort(): void;
};

const MAX_PENDING_REQUESTS = 64;
const MAX_ACTIVE_REQUESTS = 2;

function aborted(signal: AbortSignal) {
  return signal.reason ?? new DOMException("Map request cancelled", "AbortError");
}

/** Bound every map caller together, including streamed bodies, rather than each feature separately.
 * Reserve one slot for control and one for data: a large/slow body must not prevent renewing
 * the 90-second authorization proof. One data stream still uses the same aggregate viewer quota;
 * decoding/persistence runs outside this reservation, so it overlaps the next network response.
 */
export class MapClientRequestQueue {
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly schedule: NonNullable<QueueOptions["schedule"]>;
  private pending: WaitingRequest[] = [];
  private active = 0;
  private controls = 0;
  private cancelWake: (() => void) | null = null;
  private cooldownUntil = 0;
  private lastLimitedAt = -Infinity;
  private consecutiveLimits = 0;
  private limitedResponses = 0;
  private unavailableResponses = 0;
  private unavailable = {
    control: { until: 0, lastAt: -Infinity, consecutive: 0 },
    data: { until: 0, lastAt: -Infinity, consecutive: 0 },
  };

  constructor(options: QueueOptions = {}) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.schedule = options.schedule ?? ((callback, delay) => {
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    });
  }

  stats() {
    return { active: this.active, control: this.controls, pending: this.pending.length,
      pendingControl: this.pending.filter(request => request.kind === "control").length,
      cooldownMs: Math.max(0, this.cooldownUntil - this.now(), this.unavailable.control.until - this.now(), this.unavailable.data.until - this.now()),
      limitedResponses: this.limitedResponses, unavailableResponses: this.unavailableResponses };
  }

  acquire(kind: MapRequestKind, signal: AbortSignal): Promise<MapClientRequestLease> {
    if (signal.aborted) return Promise.reject(aborted(signal));
    if (this.pending.length >= MAX_PENDING_REQUESTS) return Promise.reject(new Error("Map request queue is full"));
    return new Promise((resolve, reject) => {
      const request: WaitingRequest = { kind, signal, resolve, reject, abort: () => {
        const index = this.pending.indexOf(request);
        if (index < 0) return;
        this.pending.splice(index, 1);
        signal.removeEventListener("abort", request.abort);
        reject(aborted(signal));
        this.drain();
      } };
      this.pending.push(request);
      signal.addEventListener("abort", request.abort, { once: true });
      // Check again after registration: a custom signal or intervening caller may have aborted.
      if (signal.aborted) request.abort(); else this.drain();
    });
  }

  async run<T>(kind: MapRequestKind, signal: AbortSignal, action: (lease: MapClientRequestLease) => Promise<T>): Promise<T> {
    const lease = await this.acquire(kind, signal);
    try {
      if (signal.aborted) throw aborted(signal);
      return await action(lease);
    } finally { lease.release(); }
  }

  private observe(kind: MapRequestKind, response: Pick<Response, "status" | "headers">) {
    const unavailable = this.unavailable[kind];
    if (response.status >= 200 && response.status < 300 && response.status !== 202) unavailable.consecutive = 0;
    if (response.status !== 429 && response.status !== 503) return;
    const now = this.now(), header = response.headers.get("Retry-After")?.trim();
    const seconds = header ? Number(header) : NaN;
    const deadline = header && !Number.isFinite(seconds) ? Date.parse(header) : NaN;
    const requested = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Number.isFinite(deadline) ? Math.max(0, deadline - now) : 0;
    // An unrelated successful response must not reset a burst of concurrent rejections.
    let consecutive: number;
    if (response.status === 429) {
      consecutive = this.consecutiveLimits = now - this.lastLimitedAt > 30_000 ? 1 : Math.min(4, this.consecutiveLimits + 1);
      this.lastLimitedAt = now; this.limitedResponses++;
    } else {
      // A busy page service applies to every queued page, not only the failed
      // revision. Keep metadata runnable so authorization can still refresh.
      consecutive = unavailable.consecutive = now - unavailable.lastAt > 30_000 ? 1 : Math.min(4, unavailable.consecutive + 1);
      unavailable.lastAt = now; this.unavailableResponses++;
    }
    const base = Math.max(requested, 1000 * 2 ** (consecutive - 1));
    const random = this.random();
    const jitter = Math.floor(Math.max(0, Math.min(1, Number.isFinite(random) ? random : 0)) * Math.min(1000, base / 4));
    if (response.status === 429) this.cooldownUntil = Math.max(this.cooldownUntil, now + base + jitter);
    else unavailable.until = Math.max(unavailable.until, now + base + jitter);
    this.drain();
  }

  private drain() {
    this.cancelWake?.(); this.cancelWake = null;
    if (!this.pending.length || this.active >= MAX_ACTIVE_REQUESTS) return;
    while (this.active < MAX_ACTIVE_REQUESTS && this.pending.length) {
      const now = this.now();
      const controlAt = Math.max(this.cooldownUntil, this.unavailable.control.until), dataAt = Math.max(this.cooldownUntil, this.unavailable.data.until);
      const waitingControl = this.controls === 0 ? this.pending.findIndex(request => request.kind === "control") : -1;
      const waitingData = this.active - this.controls === 0 ? this.pending.findIndex(request => request.kind === "data") : -1;
      const control = controlAt <= now ? waitingControl : -1, data = dataAt <= now ? waitingData : -1;
      const index = control >= 0 ? control : data;
      if (index < 0) {
        const nextAt = Math.min(waitingControl < 0 ? Infinity : controlAt, waitingData < 0 ? Infinity : dataAt);
        if (Number.isFinite(nextAt) && nextAt > now) {
          // Long Retry-After dates remain lower bounds without timer overflow.
          this.cancelWake = this.schedule(() => { this.cancelWake = null; this.drain(); }, Math.min(nextAt - now, 2_147_483_647));
        }
        return;
      }
      const request = this.pending.splice(index, 1)[0];
      request.signal.removeEventListener("abort", request.abort);
      if (request.signal.aborted) { request.reject(aborted(request.signal)); continue; }
      this.active++; if (request.kind === "control") this.controls++;
      let released = false;
      request.resolve({ observe: response => { if (!released) this.observe(request.kind, response); }, release: () => {
        if (released) return;
        released = true; this.active--; if (request.kind === "control") this.controls--;
        this.drain();
      } });
    }
  }
}

// Full-page and embedded maps share a single budget in this browser document, including HMR.
// Other tabs are still bounded by server admission; no worker/tab can raise those server caps.
const shared = globalThis as typeof globalThis & { __bcMapClientRequestsV2?: MapClientRequestQueue };
export const clientMapRequests = shared.__bcMapClientRequestsV2 ??= new MapClientRequestQueue();
