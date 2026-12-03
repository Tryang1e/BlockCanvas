import { mapRetryDelay, MAX_VISIBLE_CHUNKS } from "./client-3d";
import type { BrowserMeshCache, MeshCacheKey } from "./browser-mesh-cache";
import { ZONE_MAX_BYTES, validZoneCoordinate, zoneCoordinates, type DecodedZonePage } from "./zone-mesh";
import { CoverageLease, type CoverageBinding, type CoverageProof } from "./coverage-proof";
import { clientMapRequests, type MapClientRequestLease, type MapClientRequestQueue } from "./client-request-queue";
import { mapServiceIssue, type MapServiceIssue } from "./service-status";

const HASH = /^[a-f0-9]{64}$/;
export type ZonePageInfo = { revision: string; bytes: number; slots: number[] };
export type ZoneMemberInfo = { x: number; z: number; slot: number; revision: string; minY: number; maxY: number; groundY: number };
export type ZoneInfo = { x: number; z: number; status: "ready" | "queued" | "busy" | "missing" | "error"; revision?: string; pages?: ZonePageInfo[]; members?: ZoneMemberInfo[] };
export type ZoneTarget = { x: number; z: number; foreground: boolean };
/** Keep the nearest target first, then cover the whole region before filling it in. */
export function spreadZoneTargets(targets: ZoneTarget[]): ZoneTarget[] {
  if (targets.length < 16) return targets;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const target of targets) {
    minX = Math.min(minX, target.x); maxX = Math.max(maxX, target.x);
    minZ = Math.min(minZ, target.z); maxZ = Math.max(maxZ, target.z);
  }
  const buckets: ZoneTarget[][] = Array.from({ length: 16 }, () => []);
  for (const target of targets.slice(1)) {
    const x = Math.min(3, Math.floor((target.x - minX) * 4 / (maxX - minX + 1)));
    const z = Math.min(3, Math.floor((target.z - minZ) * 4 / (maxZ - minZ + 1)));
    buckets[z * 4 + x].push(target);
  }
  const result = [targets[0]];
  for (let offset = 0; result.length < targets.length; offset++)
    for (const bucket of buckets) if (bucket[offset]) result.push(bucket[offset]);
  return result;
}
export type ZoneContext = { world: string; scope: string; assetsRevision: string; targets: readonly ZoneTarget[] };
type RecordState = { info: ZoneInfo; validatedAt: number; retryAt: number; coverage?: CoverageBinding };
const MAX_CATALOG_RECORDS = MAX_VISIBLE_CHUNKS / 4;
type Hooks = {
  valid(): boolean;
  depth(): number;
  retained(revision: string): boolean;
  decode(buffer: ArrayBuffer): Promise<DecodedZonePage>;
  stage(page: DecodedZonePage, context: ZoneContext): void;
  metadata(info: ZoneInfo): void;
  denied(): void;
  assetsChanged(): void;
  redraw(): void;
};
const zoneKey = (x: number, z: number) => `${x}:${z}`;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The manifest is the current authorization/revision proof for immutable cached pages. */
export function validateZoneCatalog(value: unknown, context: ZoneContext, requested: readonly ZoneTarget[]): ZoneInfo[] {
  if (!object(value) || value.version !== 1 || value.world !== context.world || value.cacheScope !== context.scope ||
    (value.assetsRevision !== "" && value.assetsRevision !== context.assetsRevision) || !Array.isArray(value.zones) || value.zones.length !== requested.length) throw new Error("Invalid zone catalog");
  const wanted = new Set(requested.map(target => zoneKey(target.x, target.z))), seen = new Set<string>();
  const results: ZoneInfo[] = [];
  for (const input of value.zones) {
    if (!object(input) || typeof input.x !== "number" || typeof input.z !== "number" || !validZoneCoordinate(input.x) || !validZoneCoordinate(input.z) ||
      !wanted.has(zoneKey(input.x, input.z)) || seen.has(zoneKey(input.x, input.z)) || !["ready", "queued", "busy", "missing", "error"].includes(String(input.status))) throw new Error("Invalid zone result");
    seen.add(zoneKey(input.x, input.z));
    const info: ZoneInfo = { x: input.x, z: input.z, status: input.status as ZoneInfo["status"] };
    if (info.status === "ready") {
      if (value.assetsRevision !== context.assetsRevision || typeof input.revision !== "string" || !HASH.test(input.revision) || !Array.isArray(input.members) || !input.members.length || input.members.length > 4 ||
        !Array.isArray(input.pages) || !input.pages.length || input.pages.length > input.members.length) throw new Error("Invalid prepared zone");
      const slots = new Set<number>();
      info.revision = input.revision;
      info.members = input.members.map(member => {
        if (!object(member) || typeof member.x !== "number" || typeof member.z !== "number" || typeof member.slot !== "number" ||
          typeof member.revision !== "string" || !HASH.test(member.revision) ||
          ![member.minY, member.maxY, member.groundY].every(v => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 4096) ||
          (member.minY as number) > (member.maxY as number) || (member.groundY as number) < (member.minY as number) || (member.groundY as number) > (member.maxY as number)) throw new Error("Invalid zone member");
        const location = zoneCoordinates(member.x, member.z);
        if (location.zoneX !== info.x || location.zoneZ !== info.z || location.slot !== member.slot || slots.has(member.slot)) throw new Error("Invalid zone slot");
        slots.add(member.slot);
        return { x: member.x, z: member.z, slot: member.slot, revision: member.revision, minY: member.minY as number, maxY: member.maxY as number, groundY: member.groundY as number };
      });
      const covered = new Set<number>(), pages = new Set<string>();
      info.pages = input.pages.map(page => {
        if (!object(page) || typeof page.revision !== "string" || !HASH.test(page.revision) || pages.has(page.revision) ||
          typeof page.bytes !== "number" || !Number.isSafeInteger(page.bytes) || page.bytes < 256 || page.bytes > ZONE_MAX_BYTES ||
          !Array.isArray(page.slots) || !page.slots.length || page.slots.length > 4) throw new Error("Invalid zone page");
        pages.add(page.revision);
        for (const slot of page.slots) {
          if (typeof slot !== "number" || !slots.has(slot) || covered.has(slot)) throw new Error("Invalid zone page coverage");
          covered.add(slot);
        }
        return { revision: page.revision, bytes: page.bytes, slots: page.slots as number[] };
      });
      if (covered.size !== slots.size) throw new Error("Incomplete prepared zone");
    }
    results.push(info);
  }
  return results;
}

async function boundedBody(response: Response, maximum: number, signal: AbortSignal) {
  const length = response.headers.get("Content-Length"), declared = length === null ? null : Number(length);
  if (!response.body || (declared !== null && (!Number.isSafeInteger(declared) || declared < 0 || declared > maximum + 1024 * 1024))) { await response.body?.cancel(); throw new Error("Invalid zone response size"); }
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let size = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new Error("Zone cancelled");
      const { value, done } = await reader.read();
      if (signal.aborted) throw new Error("Zone cancelled");
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new Error("Zone response too large");
      parts.push(value);
    }
    const result = new Uint8Array(size); let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.byteLength; }
    return result.buffer;
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
}

/** One catalog; at most two pages across transfers, decoding and scene GPU staging. */
export class ZoneStream {
  private context: ZoneContext | null = null;
  private records = new Map<string, RecordState>();
  private control: AbortController | null = null;
  private payloads = new Map<string, AbortController>();
  private generation = 0;
  private paused = false;
  private preservingPause = false;
  private counters = { cacheHits: 0, networkPages: 0, decodedPages: 0 };
  private requestOrder = 0;
  private serviceIssues = {
    control: { order: 0, issue: null as MapServiceIssue | null },
    data: { order: 0, issue: null as MapServiceIssue | null },
  };
  private nextCatalogAt = 0;
  private nextDiscoveryAt = 0;
  private pageRetries = new Map<string, number>();
  private targetSource: readonly ZoneTarget[] | null = null;
  private targetKeys = new Set<string>();
  // Insertion order is the last catalog attempt order, including failed/queued requests.
  private catalogAttempts = new Map<string, true>();
  private readonly coverage = new CoverageLease();
  constructor(private cache: BrowserMeshCache, private hooks: Hooks, private requests: MapClientRequestQueue = clientMapRequests) {}

  stats() {
    const { control, data } = this.serviceIssues;
    const serviceIssue = !control.issue ? data.issue : !data.issue ? control.issue : control.order > data.order ? control.issue : data.issue;
    return { ...this.counters, serviceIssue };
  }

  private serviceIssue(kind: "control" | "data", order: number, issue: MapServiceIssue | null) {
    if (order >= this.serviceIssues[kind].order) this.serviceIssues[kind] = { order, issue };
  }

  setCoverageProof(proof: CoverageProof, now = Date.now()) { return this.coverage.set(proof, now, this.context ?? undefined); }

  private covered(record: RecordState, context: ZoneContext, now: number) {
    return (record.info.status === "ready" || record.info.status === "missing") && this.coverage.expires(record.coverage, context, now) > now;
  }

  /** Suspend requests while retaining scope-bound proofs and bounded cache metadata. */
  pause() {
    this.paused = true; this.preservingPause = true; this.generation++; this.control?.abort();
    for (const controller of this.payloads.values()) controller.abort();
    // Reservations remain until their non-cancellable decode/cache work settles.
    this.nextCatalogAt = this.nextDiscoveryAt = 0;
  }

  reset() {
    this.pause();
    this.preservingPause = false;
    // Keep reservations until cancelled readers/decoders finish: reset must not allow
    // two new pages to overlap non-cancellable work from the previous generation.
    for (const controller of this.payloads.values()) controller.abort();
    this.context = null; this.records.clear(); this.pageRetries.clear(); this.catalogAttempts.clear(); this.nextCatalogAt = this.nextDiscoveryAt = 0;
    this.serviceIssue("control", ++this.requestOrder, null); this.serviceIssue("data", ++this.requestOrder, null);
    this.targetSource = null; this.targetKeys.clear();
    this.coverage.reset();
  }

  current(page: DecodedZonePage, context: Pick<ZoneContext, "world" | "scope" | "assetsRevision">) {
    const active = this.context, record = this.records.get(zoneKey(page.zoneX, page.zoneZ));
    if (!active || active.world !== context.world || active.scope !== context.scope || active.assetsRevision !== context.assetsRevision ||
      page.assetsRevision !== active.assetsRevision || !record || record.info.status !== "ready" ||
      Date.now() - record.validatedAt >= 90_000 && !this.covered(record, active, Date.now()) || this.paused || !this.hooks.valid()) return false;
    const descriptor = record.info.pages?.find(item => item.revision === page.revision);
    return !!descriptor && descriptor.bytes === page.bytes && descriptor.slots.length === page.members.length && page.members.every(member =>
      descriptor.slots.includes(member.slot) && record.info.members?.some(value => value.slot === member.slot && value.revision === member.revision && value.x === member.x && value.z === member.z && value.minY === member.minY && value.maxY === member.maxY && value.groundY === member.groundY));
  }

  /** Long-lived accumulated pixels require the server's explicit source-epoch echo. */
  sourceCurrent(page: DecodedZonePage, context: Pick<ZoneContext, "world" | "scope" | "assetsRevision">) {
    const record = this.records.get(zoneKey(page.zoneX, page.zoneZ));
    return this.current(page, context) && !!record && !!this.context && this.covered(record, this.context, Date.now());
  }

  /** Revalidate an already decoded immutable GPU owner without retaining its CPU buffers. */
  sourcePageCurrent(x: number, z: number, revision: string) {
    const record = this.records.get(zoneKey(x, z));
    return !!this.context && !this.paused && this.hooks.valid() && record?.info.status === "ready" &&
      this.covered(record, this.context, Date.now()) && !!record.info.pages?.some(page => page.revision === revision);
  }

  sourceZoneCurrent(x: number, z: number) {
    const record = this.records.get(zoneKey(x, z));
    return !!this.context && !this.paused && this.hooks.valid() && !!record && this.covered(record, this.context, Date.now());
  }

  sourceMissing(x: number, z: number) {
    const location = zoneCoordinates(x, z), record = this.records.get(zoneKey(location.zoneX, location.zoneZ));
    return this.sourceZoneCurrent(location.zoneX, location.zoneZ) && !!record &&
      (record.info.status === "missing" || record.info.status === "ready" && !record.info.members?.some(member => member.slot === location.slot));
  }

  member(x: number, z: number) {
    if (!this.context || this.paused || !this.hooks.valid()) return undefined;
    const location = zoneCoordinates(x, z), record = this.records.get(zoneKey(location.zoneX, location.zoneZ));
    return record?.info.status === "ready" && (Date.now() - record.validatedAt < 30_000 || this.covered(record, this.context, Date.now())) ? record.info.members?.find(member => member.slot === location.slot) : undefined;
  }

  private catalogTargets(due: readonly ZoneTarget[]) {
    const fresh: ZoneTarget[] = [], repeated = new Map<string, ZoneTarget>();
    for (const target of due) {
      const key = zoneKey(target.x, target.z);
      if (this.catalogAttempts.has(key)) repeated.set(key, target);
      else if (fresh.length < 16) fresh.push(target);
    }
    const refresh: ZoneTarget[] = [];
    for (const key of this.catalogAttempts.keys()) {
      const target = repeated.get(key);
      if (target) refresh.push(target);
      if (refresh.length === 16) break;
    }
    // Discover new terrain first, but reserve four places for the oldest due retries or
    // freshness checks. Either class can use all sixteen places when the other is empty.
    const count = Math.min(fresh.length, 16 - Math.min(4, refresh.length));
    return [...fresh.slice(0, count), ...refresh.slice(0, 16 - count)];
  }

  tick(context: ZoneContext) {
    if (this.context && (context.world !== this.context.world || context.scope !== this.context.scope || context.assetsRevision !== this.context.assetsRevision)) this.reset();
    this.context = context;
    if (!this.hooks.valid()) return;
    this.paused = false;
    // Camera frames reuse the immutable target array until selection changes.
    // Do not allocate and hash the entire wide viewport on every animation frame.
    if (this.targetSource !== context.targets) {
      this.targetSource = context.targets;
      this.targetKeys = new Set(context.targets.map(target => zoneKey(target.x, target.z)));
    }
    const now = Date.now(), targets = this.targetKeys;
    if (this.records.size > 2048) for (const key of this.records.keys()) { if (!targets.has(key)) this.records.delete(key); if (this.records.size <= 2048) break; }
    if (this.catalogAttempts.size > 2048) for (const key of this.catalogAttempts.keys()) { if (!targets.has(key)) this.catalogAttempts.delete(key); if (this.catalogAttempts.size <= 2048) break; }
    if (!this.control && now >= this.nextCatalogAt) {
      const due = context.targets.filter(target => {
        const record = this.records.get(zoneKey(target.x, target.z));
        return (!record || !this.covered(record, context, now)) && (record?.retryAt || 0) <= now;
      });
      const foreground = this.catalogTargets(due.filter(target => target.foreground));
      const unknown = now >= this.nextDiscoveryAt ? this.catalogTargets(due.filter(target => !target.foreground)) : [];
      const selected = [...foreground, ...unknown];
      if (selected.length) {
        for (const target of selected) { const key = zoneKey(target.x, target.z); this.catalogAttempts.delete(key); this.catalogAttempts.set(key, true); }
        if (unknown.length) this.nextDiscoveryAt = now + 1000;
        this.nextCatalogAt = now + 150; void this.fetchCatalog(selected);
      }
    }
    for (const target of context.targets) {
      if (this.payloads.size + this.hooks.depth() >= 2) break;
      const record = this.records.get(zoneKey(target.x, target.z));
      if (!record || record.info.status !== "ready" || now - record.validatedAt >= 10_000 && !this.covered(record, context, now)) continue;
      for (const page of record.info.pages || []) {
        if (this.payloads.size + this.hooks.depth() >= 2) break;
        if (this.payloads.has(page.revision) || this.hooks.retained(page.revision) || (this.pageRetries.get(page.revision) || 0) > now) continue;
        void this.fetchPage(record.info, page);
      }
    }
  }

  private async fetchCatalog(targets: ZoneTarget[]) {
    const context = this.context!, generation = this.generation, controller = new AbortController(); this.control = controller;
    const order = ++this.requestOrder;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(615_000)]);
    let lease: MapClientRequestLease | undefined;
    const binding = this.coverage.capture(context, Date.now());
    const valid = () => this.generation === generation && !signal.aborted && this.hooks.valid();
    try {
      lease = await this.requests.acquire("control", signal);
      if (!valid()) return;
      const response = await fetch("/api/map/zones", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ world: context.world, zones: targets.map(({ x, z }) => ({ x, z })), format: 2,
        ...(binding ? { sourceRevision: binding.revision } : {}) }), cache: "no-store", signal });
      lease.observe(response);
      if (!valid()) return;
      if ([401, 403, 404].includes(response.status)) { this.hooks.denied(); return; }
      if (response.status === 202 || !response.ok) {
        this.serviceIssue("control", order, mapServiceIssue(response.status, response.headers.get("X-Map-Service-Error")));
        this.nextCatalogAt = Date.now() + mapRetryDelay(response.status, response.headers.get("Retry-After"), Date.now()); return;
      }
      const value: unknown = JSON.parse(new TextDecoder().decode(await boundedBody(response, 128 * 1024, signal)));
      lease.release(); lease = undefined;
      if (!valid()) return;
      if (!object(value) || value.cacheScope !== context.scope || response.headers.get("X-Map-Cache-Scope") !== context.scope) { this.hooks.denied(); return; }
      if (value.assetsRevision && value.assetsRevision !== context.assetsRevision) { this.hooks.assetsChanged(); return; }
      const coverage = value.assetsRevision === context.assetsRevision && value.sourceRevision === binding?.revision && this.coverage.expires(binding, context, Date.now()) ? binding : undefined;
      const infos = validateZoneCatalog(value, context, targets);
      this.serviceIssue("control", order, null);
      for (const info of infos) {
        const key = zoneKey(info.x, info.z); this.records.delete(key);
        this.records.set(key, { info, validatedAt: Date.now(), retryAt: Date.now() + (info.status === "ready" ? 10_000 : info.status === "missing" ? 10_000 : 1000), coverage });
        while (this.records.size > MAX_CATALOG_RECORDS) this.records.delete(this.records.keys().next().value!);
        this.hooks.metadata(info);
      }
    } catch { if (valid()) { this.serviceIssue("control", order, "unavailable"); this.nextCatalogAt = Date.now() + 2000; } }
    finally { controller.abort(); lease?.release(); if (this.control === controller) this.control = null; this.hooks.redraw(); }
  }

  private async fetchPage(info: ZoneInfo, expected: ZonePageInfo) {
    const context = this.context!, generation = this.generation, controller = new AbortController(); this.payloads.set(expected.revision, controller);
    const order = ++this.requestOrder;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(615_000)]);
    let lease: MapClientRequestLease | undefined;
    // A pan does not revoke an immutable page: finish the bounded download and
    // retain it on disk, but avoid decoding/uploading pages outside the viewport.
    const valid = () => this.generation === generation && !signal.aborted && this.hooks.valid();
    const visible = () => this.targetKeys.has(zoneKey(info.x, info.z));
    const key: MeshCacheKey = { scope: context.scope, world: context.world, x: info.x, z: info.z, assetsRevision: context.assetsRevision, pageRevision: expected.revision };
    try {
      let stored = await this.cache.get(key);
      if (!valid()) return;
      if (stored?.revision !== expected.revision) stored = null;
      let buffer = stored?.buffer;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!buffer) {
          lease = await this.requests.acquire("data", signal);
          if (!valid()) return;
          const response = await fetch(`/api/map/zones/${encodeURIComponent(context.world)}/${info.x}/${info.z}/${expected.revision}`, { cache: "no-store", signal });
          lease.observe(response);
          if (!valid()) return;
          if ([401, 403, 404].includes(response.status)) { this.hooks.denied(); return; }
          // 202 is normal preparation progress, not a binary page. Treating it
          // as success mistakes absent atlas headers for a changed atlas and
          // resets the whole scene/catalog, creating a GET/POST retry cycle.
          if (response.status === 202 || !response.ok) {
            this.serviceIssue("data", order, mapServiceIssue(response.status, response.status === 409 ? "source_changed" : response.headers.get("X-Map-Service-Error")));
            this.pageRetries.set(expected.revision, Date.now() + mapRetryDelay(response.status, response.headers.get("Retry-After"), Date.now()));
            // Busy/rate-limited/pending transport does not revoke the catalog.
            // Only a stale revision requires discovering replacement metadata.
            if (response.status === 409) {
              const record = this.records.get(zoneKey(info.x, info.z));
              if (record) { record.retryAt = 0; record.validatedAt = -Infinity; record.coverage = undefined; }
            }
            return;
          }
          if (response.headers.get("X-Map-Cache-Scope") !== context.scope) { this.hooks.denied(); return; }
          const assets = response.headers.get("X-Map-Assets-Revision"), revision = response.headers.get("X-Map-Revision");
          if (assets !== context.assetsRevision) { this.hooks.assetsChanged(); return; }
          if (revision !== expected.revision) throw new Error("Unexpected zone page revision");
          const decodedLength = response.headers.get("X-Map-Decoded-Length");
          if (decodedLength !== null && Number(decodedLength) !== expected.bytes) throw new Error("Unexpected zone decoded length");
          buffer = await boundedBody(response, ZONE_MAX_BYTES, signal);
          lease.release(); lease = undefined;
          if (!valid()) return;
          if (buffer.byteLength !== expected.bytes) throw new Error("Zone page length mismatch");
          this.serviceIssue("data", order, null);
          this.counters.networkPages++;
          await this.cache.put(key, { revision: expected.revision, buffer });
          if (!valid()) {
            if (!this.paused || !this.preservingPause || this.context?.world !== context.world || this.context.scope !== context.scope || this.context.assetsRevision !== context.assetsRevision) await this.cache.delete(key);
            return;
          }
        }
        if (!valid() || !visible()) return;
        let page: DecodedZonePage;
        try {
          page = await this.hooks.decode(buffer);
          if (!valid() || !visible()) return;
          if (page.revision !== expected.revision || page.zoneX !== info.x || page.zoneZ !== info.z || !this.current(page, context)) throw new Error("Zone page superseded or corrupted");
          this.counters.decodedPages++;
          if (stored) this.counters.cacheHits++;
        } catch (error) {
          await this.cache.delete(key);
          if (!stored || attempt) throw error;
          stored = null; buffer = undefined; continue;
        }
        // Transfer ownership synchronously from the request reservation to scene staging.
        // Keeping both counters during stage() would count this same page twice.
        if (this.payloads.get(expected.revision) === controller) this.payloads.delete(expected.revision);
        this.hooks.stage(page, context); this.pageRetries.delete(expected.revision); break;
      }
    } catch { if (valid()) { this.serviceIssue("data", order, "unavailable"); this.pageRetries.set(expected.revision, Date.now() + 2000); } }
    finally { controller.abort(); lease?.release(); if (this.payloads.get(expected.revision) === controller) this.payloads.delete(expected.revision); this.hooks.redraw(); }
  }
}
