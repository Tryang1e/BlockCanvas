/**
 * Admission control for map tile requests (per web process). Tiles are small and served from disk,
 * so the limits are much higher than the old mesh API's (12 req/s per viewer would make a full
 * zoomed-out view take over a minute); bytes are still paced by the shared download budget.
 * Rejected requests never queue: callers answer 429 with Retry-After.
 */
export type TileLimiterOptions = {
  viewerRate: number; viewerBurst: number; viewerConcurrency: number;
  globalRate: number; globalBurst: number; globalConcurrency: number;
  maxViewers: number; now: () => number;
};

export const DEFAULT_TILE_LIMITS: Omit<TileLimiterOptions, "now"> = {
  viewerRate: 96, viewerBurst: 192, viewerConcurrency: 16,
  globalRate: 600, globalBurst: 600, globalConcurrency: 96,
  maxViewers: 4096,
};

type Lane = { active: number; tokens: number; refilledAt: number; touchedAt: number };
export type TileTicket = { identify(key: string): boolean; release(): void };

export class TileRequestLimiter {
  private readonly lanes = new Map<string, Lane>();
  /**
   * Newcomers share this lane while the table is full of lanes in use: a flood of fresh identities
   * (many IPv6 networks, many accounts) then throttles newcomers together instead of refusing them all.
   */
  private readonly overflow: Lane;
  private readonly options: TileLimiterOptions;
  private active = 0;
  private tokens: number;
  private refilledAt: number;

  constructor(options: Partial<TileLimiterOptions> = {}) {
    this.options = { ...DEFAULT_TILE_LIMITS, now: Date.now, ...options };
    this.tokens = this.options.globalBurst;
    this.refilledAt = this.options.now();
    this.overflow = { active: 0, tokens: this.options.viewerBurst, refilledAt: this.refilledAt, touchedAt: this.refilledAt };
  }

  /**
   * Global gate first (before any session or disk work), then `identify` applies the viewer's lane.
   * A request its lane refuses gives the global token back: one client over its own lane's rate must
   * not use up the rate every other viewer shares.
   */
  admit(): TileTicket | null {
    const o = this.options, now = o.now();
    this.tokens = Math.min(o.globalBurst, this.tokens + Math.max(0, now - this.refilledAt) * o.globalRate / 1000);
    this.refilledAt = now;
    if (this.active >= o.globalConcurrency || this.tokens < 1) return null;
    this.tokens--; this.active++;
    let released = false, lane: Lane | undefined;
    return {
      identify: key => {
        if (released || lane) return false;
        const at = o.now();
        let candidate = this.lanes.get(key);
        if (!candidate) {
          if (this.lanes.size >= o.maxViewers) this.evictIdle(at);
          if (this.lanes.size >= o.maxViewers) candidate = this.overflow;
          else {
            candidate = { active: 0, tokens: o.viewerBurst, refilledAt: at, touchedAt: at };
            this.lanes.set(key, candidate);
          }
        }
        candidate.tokens = Math.min(o.viewerBurst, candidate.tokens + Math.max(0, at - candidate.refilledAt) * o.viewerRate / 1000);
        candidate.refilledAt = at;
        candidate.touchedAt = at;
        if (candidate.active >= o.viewerConcurrency || candidate.tokens < 1) {
          this.tokens = Math.min(o.globalBurst, this.tokens + 1);
          return false;
        }
        candidate.tokens--; candidate.active++;
        lane = candidate;
        return true;
      },
      release: () => {
        if (released) return;
        released = true; this.active--;
        if (lane) { lane.active--; lane.touchedAt = o.now(); }
      },
    };
  }

  private evictIdle(now: number) {
    for (const [key, lane] of this.lanes) if (lane.active === 0 && now - lane.touchedAt > 60_000) this.lanes.delete(key);
  }

  get inFlight() { return this.active; }
}
