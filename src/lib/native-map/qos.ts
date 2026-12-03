/** Per-viewer, shared-across-requests paced byte delivery. All limits are per web process. */
export function mapBandwidthLimits(env: Record<string, string | undefined>) {
  const mib = (value: string | undefined, fallback: number, maximum: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= maximum ? parsed * 1024 * 1024 : fallback * 1024 * 1024;
  };
  return { viewer: mib(env.BLOCKCANVAS_MAP_MIB_PER_SECOND, 4, 16) };
}
const bandwidth = mapBandwidthLimits(process.env);
export const MAP_BYTES_PER_SECOND = bandwidth.viewer;
export const MAP_CONCURRENCY = 2;
export const MAP_GLOBAL_CONCURRENCY = 8;
export const MAP_CONTROL_CONCURRENCY = 4;
export const MAP_REQUESTS_PER_SECOND = 12;
export const MAP_GLOBAL_REQUESTS_PER_SECOND = 32;
export const MAP_TRANSFER_IDLE_MS = 90_000;
export const MAP_TRANSFER_MAX_MS = 10 * 60_000;
const SLICE_BYTES = 64 * 1024;
type Lane = { active: number; control: number; nextAt: number; touchedAt: number };
export class MapTransferScheduler {
  private lanes = new Map<string, Lane>();
  private active = 0;
  private control = 0;
  private now: () => number;
  readonly bytesPerSecond: number;
  constructor(now: () => number = Date.now, bytesPerSecond = MAP_BYTES_PER_SECOND) {
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) throw new Error("Invalid map bandwidth");
    this.now = now; this.bytesPerSecond = bytesPerSecond;
  }
  acquire(key: string, kind: "data" | "control" = "data"): { reserve(bytes: number): number; release(): void } | null {
    const now = this.now();
    for (const [id, lane] of this.lanes) if (lane.active === 0 && lane.control === 0 && now - lane.touchedAt > 60_000) this.lanes.delete(id);
    let lane = this.lanes.get(key);
    // Reserved metadata slots prevent mesh streams from starving viewport/player refreshes.
    if ((kind === "data" ? this.active >= MAP_GLOBAL_CONCURRENCY || (lane?.active ?? 0) >= MAP_CONCURRENCY
      : this.control >= MAP_CONTROL_CONCURRENCY || (lane?.control ?? 0) >= 1) || (!lane && this.lanes.size >= 1024)) return null;
    if (!lane) { lane = { active: 0, control: 0, nextAt: now, touchedAt: now }; this.lanes.set(key, lane); }
    const current = lane;
    if (kind === "data") { current.active++; this.active++; } else { current.control++; this.control++; }
    let released = false;
    return {
      reserve: bytes => {
        if (released || !Number.isInteger(bytes) || bytes < 0 || bytes > SLICE_BYTES) throw new Error("Invalid map transfer reservation");
        const at = this.now();
        current.nextAt = Math.max(at, current.nextAt) + bytes / this.bytesPerSecond * 1000;
        current.touchedAt = at;
        // One viewer cannot multiply its ceiling with parallel geometry/metadata requests.
        return current.nextAt - at;
      },
      release: () => {
        if (released) return;
        released = true;
        if (kind === "data") { current.active--; this.active--; } else { current.control--; this.control--; }
        current.touchedAt = this.now();
      },
    };
  }
}
type RequestLane = { active: number; tokens: number; refilledAt: number; touchedAt: number };
/** Admit before authentication, directory scans or render queue work; rejected requests never queue. */
export class MapRequestScheduler {
  private lanes = new Map<string, RequestLane>();
  private active = 0;
  private tokens = MAP_GLOBAL_REQUESTS_PER_SECOND;
  private touchedAt: number;
  constructor(private now: () => number = Date.now) { this.touchedAt = now(); }
  acquire(): { identify(key: string): boolean; release(): void } | null {
    const at = this.now();
    this.tokens = Math.min(MAP_GLOBAL_REQUESTS_PER_SECOND, this.tokens + Math.max(0, at - this.touchedAt) * MAP_GLOBAL_REQUESTS_PER_SECOND / 1000);
    this.touchedAt = at;
    if (this.active >= MAP_GLOBAL_CONCURRENCY || this.tokens < 1) return null;
    this.tokens--; this.active++;
    let released = false, identified = false, lane: RequestLane | undefined;
    return {
      identify: key => {
        if (released || identified) return false;
        identified = true;
        const now = this.now();
        for (const [id, candidate] of this.lanes) if (candidate.active === 0 && now - candidate.touchedAt > 60_000) this.lanes.delete(id);
        let candidate = this.lanes.get(key);
        if (!candidate) {
          if (this.lanes.size >= 1024) return false;
          candidate = { active: 0, tokens: MAP_REQUESTS_PER_SECOND * 2, refilledAt: now, touchedAt: now };
          this.lanes.set(key, candidate);
        }
        // Request execution time replenishes the bucket too. Completion updates
        // idle eviction bookkeeping, but must not discard uncredited refill time.
        candidate.tokens = Math.min(MAP_REQUESTS_PER_SECOND * 2, candidate.tokens + Math.max(0, now - candidate.refilledAt) * MAP_REQUESTS_PER_SECOND / 1000);
        candidate.refilledAt = Math.max(candidate.refilledAt, now);
        candidate.touchedAt = now;
        if (candidate.active >= MAP_CONCURRENCY || candidate.tokens < 1) return false;
        candidate.tokens--; candidate.active++; lane = candidate;
        return true;
      },
      release: () => { if (!released) { released = true; this.active--; if (lane) { lane.active--; lane.touchedAt = this.now(); } } },
    };
  }
}
// Versioned and configuration-aware: HMR must not retain the old 2MiB/s singleton.
const globals = globalThis as typeof globalThis & { __bcMapQosV3?: MapTransferScheduler; __bcMapRequestsV2?: MapRequestScheduler };
if (!globals.__bcMapQosV3 || globals.__bcMapQosV3.bytesPerSecond !== MAP_BYTES_PER_SECOND) globals.__bcMapQosV3 = new MapTransferScheduler();
export const mapTransfers = globals.__bcMapQosV3;
// Do not retain the old completion-time token accounting across development HMR.
export const mapRequests = globals.__bcMapRequestsV2 ??= new MapRequestScheduler();

export function pacedMapBody(bytes: Uint8Array, lease: NonNullable<ReturnType<MapTransferScheduler["acquire"]>> & { gate?: (bytes: number) => Promise<void> }, signal: AbortSignal, allowed: () => boolean = () => true) {
  let offset = 0, finished = false, timer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined, terminalError: Error | undefined;
  const finish = (error?: Error) => {
    if (finished) return;
    finished = true; terminalError = error; bytes = new Uint8Array(0);
    clearTimeout(timer); clearTimeout(idleTimer); wake?.(); lease.release(); signal.removeEventListener("abort", aborted); clearTimeout(expiry);
    if (error) streamController?.error(error);
  };
  const aborted = () => finish(new Error("Map transfer expired"));
  const watchConsumer = () => {
    clearTimeout(idleTimer);
    if (!finished) idleTimer = setTimeout(() => finish(new Error("Map transfer expired while idle")), MAP_TRANSFER_IDLE_MS);
  };
  // Progress can extend the consumer's idle window, but never retain a lease indefinitely.
  const expiry = setTimeout(() => finish(new Error("Map transfer expired at maximum duration")), MAP_TRANSFER_MAX_MS);
  watchConsumer();
  signal.addEventListener("abort", aborted, { once: true });
  if (signal.aborted) aborted();
  return new ReadableStream<Uint8Array>({
    start(controller) { streamController = controller; if (terminalError) controller.error(terminalError); },
    async pull(controller) {
      if (finished) return;
      try {
        if (!allowed()) { aborted(); return; }
        if (offset === bytes.length) { finish(); controller.close(); return; }
        // This consumer is requesting bytes. A wait imposed by our own pacing/fair-share gate
        // is not consumer inactivity; the overall deadline still bounds a stalled gate.
        clearTimeout(idleTimer); idleTimer = undefined;
        const end = Math.min(offset + SLICE_BYTES, bytes.length);
        await new Promise<void>(resolve => { wake = resolve; timer = setTimeout(resolve, lease.reserve(end - offset)); });
        wake = undefined;
        if (finished) return;
        // Shared with world/schematic/gallery downloads: one outbound budget, user-level WFQ.
        if (lease.gate) await lease.gate(end - offset);
        if (finished) return;
        if (signal.aborted || !allowed()) { aborted(); return; }
        controller.enqueue(bytes.subarray(offset, end)); offset = end;
        if (offset === bytes.length) { finish(); controller.close(); }
        else watchConsumer();
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Map transfer failed"));
      }
    },
    cancel: () => finish(),
  }, { highWaterMark: 0 });
}
