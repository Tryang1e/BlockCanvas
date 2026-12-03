export type PreparationLane = "visible" | "background";

const LEASE_MS = 1500;
const HANDOFF_MS = 600;
const MAX_REQUESTS = 64;

/** Arbitration only: the store still owns its single worker, cooldown and duty limit. */
export class PreparationScheduler {
  private readonly requests = new Map<string, { lane: PreparationLane; at: number }>();
  private visibleStarts = 0;
  private waiting: { lane: PreparationLane; since: number } | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  request(key: string, lane: PreparationLane) {
    this.expire();
    const previous = this.requests.get(key);
    this.requests.delete(key);
    this.requests.set(key, { lane: previous?.lane === "visible" ? "visible" : lane, at: this.now() });
    if (this.requests.size > MAX_REQUESTS) this.requests.delete(this.requests.keys().next().value!);
  }

  forget(key: string) { this.requests.delete(key); }

  allowed(lane: PreparationLane) {
    this.expire();
    const other = lane === "visible" ? "background" : "visible";
    if (![...this.requests.values()].some(request => request.lane === other)) return true;
    const preferred = this.visibleStarts < 3 ? "visible" : "background";
    if (lane === preferred) return true;
    // A requested job can turn out to be cached, missing or unable to proceed.
    // Repeated polling must not hold the idle CPU lane indefinitely in that case.
    if (this.waiting?.lane !== preferred) this.waiting = { lane: preferred, since: this.now() };
    return this.now() - this.waiting.since >= HANDOFF_MS;
  }

  started(key: string, lane: PreparationLane) {
    this.forget(key);
    this.visibleStarts = lane === "visible" ? Math.min(3, this.visibleStarts + 1) : 0;
    this.waiting = null;
  }

  clear() { this.requests.clear(); this.waiting = null; }

  private expire() {
    const cutoff = this.now() - LEASE_MS;
    for (const [key, request] of this.requests) if (request.at <= cutoff) this.requests.delete(key);
  }
}
