import { MAP_CHUNK_REFRESH_MS, MAX_VISIBLE_CHUNKS, savedBoundsKey, type SavedChunkBounds, type SavedChunkSnapshot } from "./client-3d";
import { CoverageLease, type CoverageBinding, type CoverageContext, type CoverageProof } from "./coverage-proof";

export const SAVED_PAGE_SIDE = 128;
export const MAX_SAVED_PAGES = 128;
export const SAVED_PAGE_LIFETIME_MS = 90_000;
export const MAX_SAVED_PAGE_BYTES = 32 * 1024 * 1024;
export type SavedPagePlan = { bounds: SavedChunkBounds; pages: SavedChunkBounds[]; total: number; limited: boolean; key: string };

/** Enumerate only a bounded center-first frontier, even for a world-border-sized viewport. */
export function planSavedPages(bounds: SavedChunkBounds, centerX: number, centerZ: number): SavedPagePlan {
  const width = bounds.maxX - bounds.minX + 1, height = bounds.maxZ - bounds.minZ + 1;
  // Preserve the established close-view single request and its cache-validation behavior.
  if (width <= 512 && height <= 512 && width * height <= MAX_VISIBLE_CHUNKS)
    return { bounds, pages: [bounds], total: 1, limited: false, key: savedBoundsKey(bounds) };
  const left = Math.floor(bounds.minX / SAVED_PAGE_SIDE), right = Math.floor(bounds.maxX / SAVED_PAGE_SIDE);
  const top = Math.floor(bounds.minZ / SAVED_PAGE_SIDE), bottom = Math.floor(bounds.maxZ / SAVED_PAGE_SIDE);
  const total = (right - left + 1) * (bottom - top + 1), pages: SavedChunkBounds[] = [];
  const frontier: { x: number; z: number; distance: number }[] = [], seen = new Set<string>();
  const add = (x: number, z: number) => {
    const key = `${x}:${z}`;
    if (x < left || x > right || z < top || z > bottom || seen.has(key)) return;
    seen.add(key);
    frontier.push({ x, z, distance: (x * SAVED_PAGE_SIDE + SAVED_PAGE_SIDE / 2 - centerX) ** 2 + (z * SAVED_PAGE_SIDE + SAVED_PAGE_SIDE / 2 - centerZ) ** 2 });
  };
  add(Math.max(left, Math.min(right, Math.floor(centerX / SAVED_PAGE_SIDE))), Math.max(top, Math.min(bottom, Math.floor(centerZ / SAVED_PAGE_SIDE))));
  while (frontier.length && pages.length < MAX_SAVED_PAGES) {
    frontier.sort((a, b) => a.distance - b.distance || a.z - b.z || a.x - b.x);
    const { x, z } = frontier.shift()!;
    // Global alignment lets an orbit reuse overlapping pages without refetching each camera rectangle.
    pages.push({ minX: Math.max(-1_875_000, x * SAVED_PAGE_SIDE), maxX: Math.min(1_875_000, (x + 1) * SAVED_PAGE_SIDE - 1),
      minZ: Math.max(-1_875_000, z * SAVED_PAGE_SIDE), maxZ: Math.min(1_875_000, (z + 1) * SAVED_PAGE_SIDE - 1) });
    add(x - 1, z); add(x + 1, z); add(x, z - 1); add(x, z + 1);
  }
  return { bounds, pages, total, limited: total > pages.length, key: pages.map(savedBoundsKey).sort().join(";") };
}

type Page = { snapshot: SavedChunkSnapshot; receivedAt: number; expiresAt: number; allowed: Set<string>; coverage?: CoverageBinding };
export type SavedPageRequest = { generation: number; key: string; bounds: SavedChunkBounds; coverage?: CoverageBinding };

/** Retains bounded membership, not geometry. A new page never renews another page's access lifetime. */
export class SavedChunkPages {
  private pages = new Map<string, Page>();
  private plan: SavedPagePlan | null = null;
  private context = "";
  private signature: string | null = null;
  private generation = 0;
  private active: SavedPageRequest | null = null;
  private membershipLimited = false;
  private count = 0;
  private readonly coverage = new CoverageLease();
  private authority: CoverageContext | null = null;

  reset() {
    this.pages.clear(); this.plan = null; this.context = ""; this.signature = null;
    this.active = null; this.membershipLimited = false; this.count = 0; this.generation++;
    this.coverage.reset(); this.authority = null;
  }

  configure(plan: SavedPagePlan, context: string, authority?: CoverageContext) {
    if (context !== this.context) { this.reset(); this.context = context; }
    if (authority && this.authority && (authority.world !== this.authority.world || authority.scope !== this.authority.scope || authority.assetsRevision !== this.authority.assetsRevision)) {
      this.reset(); this.context = context;
    }
    if (authority) this.authority = { ...authority };
    if (this.plan?.key === plan.key) { this.plan = plan; return; }
    const retained = new Set(plan.pages.map(savedBoundsKey));
    for (const [key, page] of this.pages) if (!retained.has(key)) { this.count -= page.snapshot.chunks.length; this.pages.delete(key); }
    this.plan = plan; this.membershipLimited = false; this.active = null; this.generation++;
  }

  setCoverageProof(proof: CoverageProof, now = Date.now()) {
    if (!this.authority) return "invalid" as const;
    return this.coverage.set(proof, now, this.authority);
  }

  private coverageExpires(page: Page, now: number) {
    if (!this.authority || page.snapshot.cacheScope !== this.authority.scope || page.snapshot.assetsRevision !== this.authority.assetsRevision) return 0;
    return this.coverage.expires(page.coverage, this.authority, now);
  }

  private expires(page: Page, now: number) { return Math.max(page.expiresAt, this.coverageExpires(page, now)); }

  begin(now: number): SavedPageRequest | null {
    if (this.active || !this.plan) return null;
    const oldest = [...this.pages].filter(([, page]) => !this.coverageExpires(page, now)).sort((a, b) => a[1].receivedAt - b[1].receivedAt)[0];
    // Refresh nearly expired access before extending discovery; otherwise discover incrementally first.
    const urgent = oldest && oldest[1].expiresAt <= now + 15_000 ? oldest[1].snapshot.bounds : undefined;
    const missing = !this.membershipLimited ? this.plan.pages.find(bounds => !this.pages.has(savedBoundsKey(bounds))) : undefined;
    const refresh = oldest && oldest[1].receivedAt + MAP_CHUNK_REFRESH_MS <= now ? oldest[1].snapshot.bounds : undefined;
    const bounds = urgent || missing || refresh;
    if (!bounds) return null;
    return this.active = { generation: this.generation, key: savedBoundsKey(bounds), bounds,
      coverage: this.authority ? this.coverage.capture(this.authority, now) : undefined };
  }

  finish(request: SavedPageRequest) { if (this.active === request) this.active = null; }

  accept(request: SavedPageRequest, snapshot: SavedChunkSnapshot, now: number) {
    if (this.active !== request || request.generation !== this.generation) return false;
    if (savedBoundsKey(snapshot.bounds) !== request.key) throw new Error("Saved chunk page coverage mismatch");
    if (!snapshot.available) return false;
    const signature = `${snapshot.cacheScope || ""}:${snapshot.assetsRevision || ""}:${snapshot.zoneSize || ""}`;
    if (this.signature !== null && this.signature !== signature) {
      if (this.signature.split(":")[0] !== (snapshot.cacheScope || "")) throw new Error("Saved chunk page viewer changed");
      // A new atlas/protocol starts a new membership generation, never mixed with older pages.
      this.pages.clear(); this.count = 0; this.membershipLimited = false;
    }
    const previous = this.pages.get(request.key), size = this.count - (previous?.snapshot.chunks.length || 0) + snapshot.chunks.length;
    if (size > MAX_VISIBLE_CHUNKS) {
      // Do not rotate through the remaining dense pages and churn GPU allocations indefinitely.
      this.membershipLimited = true;
      if (previous) { this.pages.delete(request.key); this.count -= previous.snapshot.chunks.length; }
      return false;
    }
    if (size < this.count) this.membershipLimited = false;
    this.signature = signature; this.count = size;
    const coverage = this.authority && snapshot.cacheScope === this.authority.scope && snapshot.assetsRevision === this.authority.assetsRevision &&
      snapshot.sourceRevision === request.coverage?.revision && this.coverage.expires(request.coverage, this.authority, now) ? request.coverage : undefined;
    this.pages.set(request.key, { snapshot, receivedAt: now, expiresAt: now + SAVED_PAGE_LIFETIME_MS,
      allowed: new Set(snapshot.chunks.map(([x, z]) => `${x}:${z}`)), coverage });
    if (this.count >= MAX_VISIBLE_CHUNKS && this.pages.size < (this.plan?.pages.length || 0)) this.membershipLimited = true;
    return true;
  }

  snapshot(now: number): { snapshot: SavedChunkSnapshot; expiresAt: number } | null {
    const live = [...this.pages.values()].filter(page => this.expires(page, now) > now);
    if (!live.length || !this.plan) return null;
    const latest = live.reduce((a, b) => a.receivedAt > b.receivedAt ? a : b).snapshot;
    const chunks = live.flatMap(page => page.snapshot.chunks), metadata = live.flatMap(page => page.snapshot.metadata || []);
    const sourceRevision = latest.sourceRevision && live.every(page => page.snapshot.sourceRevision === latest.sourceRevision && this.coverageExpires(page, now) > now)
      ? latest.sourceRevision : undefined;
    return { snapshot: { ...latest, sourceRevision, bounds: this.plan.bounds, chunks, ...(latest.metadata ? { metadata } : {}) },
      expiresAt: Math.min(...live.map(page => this.expires(page, now))) };
  }

  private pageAt(x: number, z: number) {
    const pageX = Math.floor(x / SAVED_PAGE_SIDE), pageZ = Math.floor(z / SAVED_PAGE_SIDE);
    const bounds = { minX: Math.max(-1_875_000, pageX * SAVED_PAGE_SIDE), maxX: Math.min(1_875_000, (pageX + 1) * SAVED_PAGE_SIDE - 1),
      minZ: Math.max(-1_875_000, pageZ * SAVED_PAGE_SIDE), maxZ: Math.min(1_875_000, (pageZ + 1) * SAVED_PAGE_SIDE - 1) };
    const page = this.pages.get(savedBoundsKey(bounds));
    if (page) return page;
    if (this.plan?.pages.length === 1) {
      const single = this.pages.values().next().value as Page | undefined, bounds = single?.snapshot.bounds;
      if (bounds && x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ) return single;
    }
    return undefined;
  }

  recent(x: number, z: number, now: number) {
    const page = this.pageAt(x, z);
    return !!page && (this.coverageExpires(page, now) > now || page.receivedAt + MAP_CHUNK_REFRESH_MS > now) && this.active?.key !== savedBoundsKey(page.snapshot.bounds);
  }

  confirmedMissing(x: number, z: number, now: number) {
    const page = this.pageAt(x, z);
    return !!page && this.expires(page, now) > now && !page.allowed.has(`${x}:${z}`);
  }

  progress(now: number) {
    const checked = [...this.pages.values()].filter(page => this.expires(page, now) > now).length;
    return { checked, total: this.plan?.total || 0, planned: this.plan?.pages.length || 0, pending: !!this.plan && checked < this.plan.pages.length && !this.membershipLimited,
      limited: this.membershipLimited || !!this.plan?.limited, membershipLimited: this.membershipLimited };
  }
}

/** Response.json has no decoded-size limit; stop a bad/oversized metadata response before parsing. */
export async function readSavedPageResponse(response: Response, bounds?: SavedChunkBounds): Promise<unknown> {
  if (!response.body) throw new Error("Missing saved chunk response");
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let length = 0;
  const limit = bounds && (bounds.maxX - bounds.minX + 1) * (bounds.maxZ - bounds.minZ + 1) <= SAVED_PAGE_SIDE ** 2 ? 4 * 1024 * 1024 : MAX_SAVED_PAGE_BYTES;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) throw new Error("Saved chunk response exceeds page limit");
      parts.push(next.value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
