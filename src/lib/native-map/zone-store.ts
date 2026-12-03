import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, opendir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { NativeMapStore, PreparedMapArtifact, PreparedMesh, MeshMetadata } from "./store";
import { SavedChunkIndex } from "./saved-chunks";
import { currentSourceIdentity } from "./source-stamp";
import { matchesMeshETag, type MeshEncoding } from "./mesh-http";
import { validZoneCoordinate, zoneCoordinates, zonePageLayout, zoneCompactLayout, ZONE_MAX_BYTES, ZONE_HEADER_BYTES, ZONE_MEMBER_BYTES, ZONE_HEIGHT_COUNT, type ZoneMemberMetadata } from "./zone-mesh";
import { ZoneAssemblyWorker, type BuiltZonePage, type ZoneAssemblyInput, type ZoneAssembly } from "./zone-worker-runtime";
import { storedZoneBytes, storedZoneEncodings, ZoneIdentityDecoder } from "./zone-page-storage";
import { ZonePageIndex } from "./zone-page-index";
import { validSourceStamp } from "./source-stamp";
import type { FusedChunkSource, FusedZoneSummary } from "./fused-zone";
import { awaitMapTask, throwIfMapAborted } from "./request-abort";

const HASH = /^[a-f0-9]{64}$/;
const MAX_QUEUED_ZONES = 128;
const BACKGROUND_QUEUE_SHARE = MAX_QUEUED_ZONES / 4;
const MAX_VISIBLE_TURNS = 3;
const VIEW_REQUEST_STALE_MS = 30_000;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const bodyHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const suffix = (encoding: MeshEncoding) => encoding === "identity" ? "" : encoding === "gzip" ? ".gz" : ".br";
type Proof = { file: string; identity: string | null }[];
type ZoneRecord = { version: 1; format?: 2; id: string; directory: string; x: number; z: number; assetsRevision: string; revision: string;
  pages: BuiltZonePage[]; members: ZoneMemberMetadata[]; proof: Proof; metadataProof: string; lastAccess: number; dirty?: boolean; invalidBody?: boolean; sources?: FusedChunkSource[] };
type ViewRequest = { directory: string; visible: boolean; requestedAt: number; attempted?: boolean; error?: boolean };
type Job = ViewRequest & { id: string; x: number; z: number; format?: 2; generation: number; retryAt: number; changed?: boolean; continuation?: boolean };
type Restore = { promise: Promise<ZoneRecord | null>; dirty: boolean; invalidated: boolean };
export type ZoneDescriptor = { x: number; z: number; status: "ready" | "queued" | "busy" | "missing" | "error"; revision?: string;
  pages?: { revision: string; bytes: number; slots: number[] }[]; members?: ZoneMemberMetadata[] };
export type ZonePageResult = { status: "ready"; bytes: Buffer; rawBytes: number; assetsRevision: string; revision: string; encoding: MeshEncoding }
  | { status: "not-modified"; assetsRevision: string; revision: string } | { status: "queued" } | { status: "busy" } | { status: "stale" };
type Options = { cacheDir: string; sourceRoot: string; store: NativeMapStore; maxBytes?: number; maxPages?: number; autoStart?: boolean; compressedStorage?: boolean;
  index?: SavedChunkIndex; assemble?: (input: ZoneAssemblyInput) => Promise<ZoneAssembly>; fusedPreparation?: boolean; quadStorage?: boolean;
  fusedWorker?: Pick<ZoneAssemblyWorker, "prepareFused" | "assembleFused" | "discardFused"> };

/** Private immutable GPU pages. Requests never read MCA payloads, merge geometry or compress data. */
export class NativeMapZoneStore {
  private readonly records = new Map<string, ZoneRecord>();
  private readonly pages = new ZonePageIndex();
  // The compiler admits at most two data calls. Share identical in-flight I/O,
  // without retaining body buffers after those calls or adding another queue.
  private readonly representationReads = new Map<string, Promise<Buffer>>();
  private readonly queue = new Map<string, Job>();
  private readonly earlyJobs = new Map<string, ViewRequest & { x: number; z: number; format: 1 | 2; changed: boolean }>();
  private readonly worldTurns = new Map<string, number>();
  private readonly backgroundWorldTurns = new Map<string, number>();
  private nextWorldTurn = 0;
  private visibleTurns = 0;
  private readonly identities = new Map<string, { at: number; value: Promise<string | null> }>();
  private readonly restoring = new Map<string, Restore>();
  private readonly evicting = new Set<string>();
  private readonly pendingCleanup = new Map<string, "file" | "directory">();
  private cleanupRetryAt = 0;
  private quotaCleanupPending = false;
  private orphanCleanupPending = false;
  private readonly invalidatedRecords = new Set<string>();
  private readonly worker = new ZoneAssemblyWorker();
  private readonly identityDecoder = new ZoneIdentityDecoder();
  private readonly index: SavedChunkIndex;
  private readonly ready: Promise<void>;
  private readonly unsubscribe: () => void;
  private readonly directory: string;
  private readonly maxBytes: number;
  private readonly maxPages: number;
  private assetsRevision = "";
  private initialized = false;
  private inventory: Promise<void> = Promise.resolve();
  private inventoryComplete = false;
  private pruning = false;
  private invalidateDiskRecords = false;
  private maintenanceTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeMaintenance: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private operation: Promise<void> | null = null;
  private activeJob: Job | null = null;
  private changedRecordCursor: IterableIterator<ZoneRecord> | null = null;
  private fusedTotals = { runs: 0, rendered: 0, reusedPrepared: 0, reusedZone: 0 };
  private closed = false;
  constructor(private readonly options: Options) {
    this.directory = path.resolve(options.cacheDir, "zones");
    this.maxBytes = Number.isSafeInteger(options.maxBytes) ? Math.max(1, Math.min(2 * 1024 ** 3, options.maxBytes!)) : 512 * 1024 ** 2;
    this.maxPages = Number.isSafeInteger(options.maxPages) ? Math.max(1, Math.min(32768, options.maxPages!)) : 8192;
    this.index = options.index ?? new SavedChunkIndex();
    this.unsubscribe = options.store.onPreparedChange(change => {
      const zone = zoneCoordinates(change.chunkX, change.chunkZ), directory = path.dirname(change.regionFile);
      this.identities.delete(change.regionFile);
      void this.ready.then(() => {
        if (!this.enqueue(directory, zone.zoneX, zone.zoneZ, false, true) || change.missing) return;
        const job = this.queue.get(this.key(directory, zone.zoneX, zone.zoneZ));
        if (job) job.continuation = true;
      }).catch(() => {});
    });
    this.ready = this.initialize().then(() => {
      this.initialized = true;
      for (const job of this.earlyJobs.values()) {
        this.enqueue(job.directory, job.x, job.z, job.visible, job.changed, job.format);
        const queued = this.queue.get(this.key(job.directory, job.x, job.z, job.format));
        if (queued) queued.requestedAt = job.requestedAt;
      }
      this.earlyJobs.clear();
      this.inventory = this.restoreInventory(); void this.inventory.catch(() => {});
    }); void this.ready.catch(() => {});
  }
  private get preferredFormat(): 1 | 2 { return this.options.quadStorage ? 2 : 1; }
  private key(directory: string, x: number, z: number, format: 1 | 2 = this.preferredFormat) { return digest([format === 2 ? "BCZ2" : "BCZ1", this.assetsRevision, path.resolve(directory), x, z]); }
  private pageFile(revision: string, encoding: MeshEncoding) {
    if (!HASH.test(revision)) throw new Error("Invalid zone page revision");
    return path.join(this.directory, "pages", `${revision}.bcz${suffix(encoding)}`);
  }
  private async initialize() {
    this.assetsRevision = await this.options.store.artifactAssetsRevision();
    await Promise.all(["pages", "manifests", "temporary"].map(name => mkdir(path.join(this.directory, name), { recursive: true, mode: 0o700 })));
  }
  private pauseMaintenance(ms: number) {
    if (this.closed) return Promise.resolve();
    return new Promise<void>(resolve => {
      this.wakeMaintenance = resolve;
      this.maintenanceTimer = setTimeout(() => { this.maintenanceTimer = null; this.wakeMaintenance = null; resolve(); }, ms);
    });
  }
  private async readRecord(id: string): Promise<ZoneRecord | null> {
    const file = path.join(this.directory, "manifests", `${id}.json`);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 16384) return null;
      const handle = await open(file, "r");
      try {
        const same = (value: typeof info) => value.isFile() && !value.isSymbolicLink() && value.dev === info.dev && value.ino === info.ino &&
          value.size === info.size && value.mtimeMs === info.mtimeMs && value.ctimeMs === info.ctimeMs;
        if (!same(await handle.stat())) return null;
        const bytes = Buffer.alloc(info.size); let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) return null;
          offset += bytesRead;
        }
        if (!same(await handle.stat()) || !same(await lstat(file))) return null;
        const record = JSON.parse(bytes.toString("utf8")) as ZoneRecord;
        if (!this.validRecord(record) || record.id !== id) return null;
        await this.authorizedDirectory(record.directory);
        if (!same(await lstat(file))) return null;
        return record;
      } finally { await handle.close(); }
    } catch { return null; /* A partial publication is rebuilt from the bounded source queue. */ }
  }
  private restoreRecord(id: string): Promise<ZoneRecord | null> | undefined {
    if (this.evicting.has(id)) return Promise.resolve(null);
    const current = this.records.get(id); if (current) return Promise.resolve(current);
    const previous = this.restoring.get(id); if (previous) return previous.promise;
    if (this.pruning) return Promise.resolve(null);
    if (this.closed || this.restoring.size >= 2) return undefined;
    const restore: Restore = { promise: Promise.resolve(null), dirty: false, invalidated: false };
    restore.promise = this.readRecord(id).then(record => {
      const replacement = this.records.get(id); if (replacement) return replacement;
      if (!record || this.closed || restore.invalidated) return null;
      if (this.records.size >= 32768) throw new Error("Zone inventory capacity exceeded");
      // Never resurrect a clean disk snapshot after an in-process prepared-chunk change.
      record.dirty = restore.dirty || this.invalidateDiskRecords || this.invalidatedRecords.has(id) || !!this.queue.get(id)?.changed;
      this.setRecord(record); return record;
    }).finally(() => { if (this.restoring.get(id) === restore) this.restoring.delete(id); });
    this.restoring.set(id, restore); return restore.promise;
  }
  private async restoreInventory() {
    const entries = await opendir(path.join(this.directory, "manifests"));
    let processed = 0, started = Date.now();
    for await (const entry of entries) {
      if (this.closed) return;
      if (/^[a-f0-9]{64}\.json$/.test(entry.name)) {
        let restore = this.restoreRecord(entry.name.slice(0, -5));
        while (!restore && !this.closed) { await this.pauseMaintenance(100); restore = this.restoreRecord(entry.name.slice(0, -5)); }
        await restore;
      }
      if (++processed % 32 === 0) { await this.pauseMaintenance(Math.max(100, (Date.now() - started) * 4)); started = Date.now(); }
    }
    if (this.closed) return;
    this.inventoryComplete = true;
    await this.prune(true);
    if (this.pendingCleanup.size || this.orphanCleanupPending) this.schedule();
  }
  private metadataProof(record: Omit<ZoneRecord, "metadataProof">) {
    return digest([record.id, record.directory, record.x, record.z, record.assetsRevision, record.revision, record.pages, record.members, record.proof,
      ...(record.sources ? [record.sources] : []), ...(record.format ? [record.format] : [])]);
  }
  private validRecord(record: ZoneRecord) {
    if (record?.sources !== undefined && (!Array.isArray(record.sources) || record.sources.length !== record.members?.length || record.sources.length > 4 ||
      new Set(record.sources.map(source => `${source?.chunkX}:${source?.chunkZ}`)).size !== record.sources.length ||
      record.sources.some(source => !source || !HASH.test(source.revision) || !Number.isFinite(source.modifiedAt) || source.modifiedAt < 0 || !validSourceStamp(source.sourceStamp) ||
        !record.members.some(member => member.x === source.chunkX && member.z === source.chunkZ) || source.sourceStamp.region !== record.proof?.[0]?.identity ||
        source.sourceStamp.external !== undefined && !record.proof.some(proof => proof.file === path.join(record.directory, `c.${source.chunkX}.${source.chunkZ}.mcc`) && proof.identity === source.sourceStamp.external)))) return false;
    if (!(record?.version === 1 && (record.format === undefined || record.format === 2) && typeof record.directory === "string" && path.isAbsolute(record.directory) && path.resolve(record.directory) === record.directory && validZoneCoordinate(record.x) && validZoneCoordinate(record.z) &&
      record.assetsRevision === this.assetsRevision && record.id === this.key(record.directory, record.x, record.z, record.format ?? 1) && HASH.test(record.revision) &&
      Array.isArray(record.pages) && record.pages.length <= 4 && record.pages.every(page => page && HASH.test(page.revision) && Array.isArray(page.slots) && page.slots.length > 0 && page.slots.length <= 4 && page.slots.every((slot, index) => Number.isInteger(slot) && slot >= 0 && slot < 4 && (index === 0 || slot > page.slots[index - 1])) &&
        (page.format === undefined || page.format === 2 && record.format === 2) && (page.storage === undefined || page.storage === "compressed") && [page.identity, page.gzip, page.br].every(representation => representation && Number.isSafeInteger(representation.bytes) && representation.bytes > 0 && representation.bytes <= ZONE_MAX_BYTES + 100_000 && HASH.test(representation.hash)) && page.identity.bytes <= ZONE_MAX_BYTES) &&
      Array.isArray(record.members) && record.members.length <= 4 && record.members.every((member, index) => member && HASH.test(member.revision) && Number.isInteger(member.slot) && member.slot >= 0 && member.slot < 4 && (index === 0 || member.slot > record.members[index - 1].slot) &&
        member.x === record.x * 2 + member.slot % 2 && member.z === record.z * 2 + Math.floor(member.slot / 2) &&
        Math.abs(member.x) <= 1_875_000 && Math.abs(member.z) <= 1_875_000 && Number.isSafeInteger(member.vertexCount) && member.vertexCount >= 0 && Number.isSafeInteger(member.indexCount) && member.indexCount >= 0 && member.indexCount % 3 === 0 &&
        [member.minY, member.maxY, member.groundY].every(Number.isFinite) && member.minY >= -4096 && member.maxY <= 4096 && member.minY <= member.groundY && member.groundY <= member.maxY) &&
      new Set(record.members.map(member => member.slot)).size === record.members.length &&
      record.pages.flatMap(page => page.slots).sort().join() === record.members.map(member => member.slot).sort().join() &&
      Array.isArray(record.proof) && record.proof.length >= 1 && record.proof.length <= 5 && record.proof.every(proof => proof && typeof proof.file === "string" && path.dirname(proof.file) === record.directory &&
        (proof.identity === null || typeof proof.identity === "string" && proof.identity.length > 0 && proof.identity.length <= 256)) && Number.isFinite(record.lastAccess))) return false;
    const region = path.join(record.directory, `r.${Math.floor(record.x * 2 / 32)}.${Math.floor(record.z * 2 / 32)}.mca`);
    const external = new Set(record.members.map(member => path.join(record.directory, `c.${member.x}.${member.z}.mcc`)));
    if (record.proof[0].file !== region || (record.members.length > 0 && record.proof[0].identity === null) || new Set(record.proof.map(proof => proof.file)).size !== record.proof.length ||
      record.proof.slice(1).some(proof => !external.has(proof.file) || proof.identity === null)) return false;
    const membership = Array.from({ length: 4 }, (_, slot) => record.members.find(member => member.slot === slot)?.revision ?? null);
    if (record.revision !== digest([record.format === 2 ? "BCZ2-zone" : "BCZ1-zone", this.assetsRevision, record.x, record.z, membership]) || record.metadataProof !== this.metadataProof(record)) return false;
    try {
      return record.pages.every(page => {
        const members = page.slots.map(slot => record.members.find(member => member.slot === slot)!);
        return page.revision === digest([page.format === 2 ? "BCZ2-page" : "BCZ1-page", this.assetsRevision, record.x, record.z, members.map(member => [member.slot, member.revision])]) &&
          page.identity.bytes === (page.format === 2 ? zoneCompactLayout : zonePageLayout)(members.length, members.reduce((sum, member) => sum + member.vertexCount, 0), members.reduce((sum, member) => sum + member.indexCount, 0)).bytes;
      });
    } catch { return false; }
  }
  private async authorizedDirectory(directory: string) {
    const [root, canonical] = await Promise.all([realpath(this.options.sourceRoot), realpath(directory)]);
    const relative = path.relative(root, canonical), info = await lstat(directory);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || path.resolve(directory) !== canonical || !info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid zone source directory");
    return canonical;
  }
  private identity(file: string, fresh = false) {
    const previous = this.identities.get(file), now = Date.now();
    if (!fresh && previous && now - previous.at < 1000) return previous.value;
    const value = currentSourceIdentity(file); this.identities.delete(file); this.identities.set(file, { at: now, value });
    if (this.identities.size > 512) this.identities.delete(this.identities.keys().next().value!);
    return value;
  }
  private async proofCurrent(proof: Proof, fresh = false) {
    for (const item of proof) if (await this.identity(item.file, fresh) !== item.identity) return false;
    if (fresh && proof.length > 1 && await this.identity(proof[0].file, true) !== proof[0].identity) return false;
    return true;
  }
  private requestProofChecker(fresh: boolean) {
    if (!fresh) return (proof: Proof) => this.proofCurrent(proof);
    // These promises belong only to this catalog request. None predates its coverage fence.
    const identities = new Map<string, Promise<string | null | undefined>>();
    return async (proof: Proof) => {
      for (const item of proof) {
        let identity = identities.get(item.file);
        if (!identity) {
          identity = currentSourceIdentity(item.file).then(async value => {
            if (value !== null) return value;
            // A missing-region record may be renewed only for a real ENOENT,
            // never for an unreadable, linked or transiently changing existing file.
            try { await lstat(item.file); }
            catch (error) { if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null; }
            return undefined;
          });
          identities.set(item.file, identity);
        }
        if (await identity !== item.identity) return false;
      }
      return true;
    };
  }
  private async regionIdentity(file: string) {
    const identity = await this.identity(file, true);
    if (identity !== null) return identity;
    // null from a changing, linked or unreadable file is not proof of an empty region.
    try { await lstat(file); } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
    throw new Error("Region source identity is unstable");
  }
  private makeQueueRoom<T extends ViewRequest>(queue: Map<string, T>, directory: string, visible: boolean, now: number, active?: T | null) {
    if (queue.size < MAX_QUEUED_ZONES) return true;
    const candidates = [...queue.entries()].filter(([, job]) => job !== active);
    const backgroundCount = [...queue.values()].filter(job => !job.visible).length;
    // Either lane may borrow every idle slot. Under pressure, reserve enough sweep
    // work to reach the shared CPU scheduler instead of evicting it before admission.
    let replacement = visible
      ? backgroundCount > BACKGROUND_QUEUE_SHARE ? candidates.find(([, job]) => !job.visible) : undefined
      : backgroundCount < BACKGROUND_QUEUE_SHARE ? candidates.filter(([, job]) => job.visible)
        .sort(([, a], [, b]) => Number(!!a.attempted) - Number(!!b.attempted) || a.requestedAt - b.requestedAt)[0] : undefined;
    if (!replacement) {
      const sameLane = candidates.filter(([, job]) => job.visible === visible);
      const counts = new Map<string, number>();
      for (const job of queue.values()) if (job.visible === visible) counts.set(job.directory, (counts.get(job.directory) ?? 0) + 1);
      const requestedCount = counts.get(directory) ?? 0;
      // A large view cannot permanently reserve every slot against another world.
      // Equal shares remain stable even if clients repeatedly request new coordinates.
      replacement = sameLane.filter(([, job]) => job.directory !== directory && (counts.get(job.directory) ?? 0) > requestedCount + 1)
        .sort(([, a], [, b]) => (counts.get(b.directory) ?? 0) - (counts.get(a.directory) ?? 0) || a.requestedAt - b.requestedAt)[0];
      if (!replacement && visible) {
        // Age is only a pressure-time replacement hint, not a work expiry timer.
        // Keep non-error attempts across raw-preparation passes: a large view may
        // revisit later than this, and the raw worker can still be preparing it.
        replacement = sameLane.filter(([, job]) => (!job.attempted || job.error) && now - job.requestedAt >= VIEW_REQUEST_STALE_MS)
          .sort(([, a], [, b]) => Number(b.directory === directory) - Number(a.directory === directory) || a.requestedAt - b.requestedAt)[0];
      }
    }
    if (!replacement) return false;
    queue.delete(replacement[0]); return true;
  }
  enqueue(directory: string, x: number, z: number, visible = false, changed = false, requestedFormat: 1 | 2 = this.preferredFormat) {
    if (this.closed || !validZoneCoordinate(x) || !validZoneCoordinate(z)) return false;
    const format = requestedFormat === 2 && this.options.quadStorage ? 2 : 1;
    directory = path.resolve(directory);
    const now = Date.now();
    if (!this.initialized) {
      const id = digest([directory, x, z, format]), previous = this.earlyJobs.get(id);
      if (previous) { previous.visible ||= visible; if (visible) previous.requestedAt = now; previous.changed ||= changed; return true; }
      if (!this.makeQueueRoom(this.earlyJobs, directory, visible, now)) return false;
      this.earlyJobs.set(id, { directory, x, z, format, visible, requestedAt: visible ? now : 0, changed }); return true;
    }
    const id = this.key(directory, x, z, format), previous = this.queue.get(id);
    if (changed) {
      const record = this.records.get(id); if (record) record.dirty = true;
      const restore = this.restoring.get(id); if (restore) restore.dirty = true;
      if (this.invalidatedRecords.size < 32768) this.invalidatedRecords.add(id); else this.invalidateDiskRecords = true;
    }
    if (previous) {
      previous.visible ||= visible; if (visible) previous.requestedAt = now;
      if (changed) { previous.generation++; previous.retryAt = 0; previous.changed = true; }
      this.schedule(); return true;
    }
    if (!this.makeQueueRoom(this.queue, directory, visible, now, this.activeJob)) return false;
    this.queue.set(id, { id, directory, x, z, ...(format === 2 ? { format: 2 as const } : {}), generation: 0, retryAt: 0, visible, requestedAt: visible ? now : 0, changed }); this.schedule(); return true;
  }
  private schedule() {
    if (this.closed || this.timer || this.operation || this.options.autoStart === false) return;
    this.timer = setTimeout(() => { this.timer = null; void this.tick().finally(() => {
      if (this.queue.size || this.pendingCleanup.size || this.quotaCleanupPending || this.orphanCleanupPending) this.schedule();
    }); }, 200);
    this.timer.unref?.();
  }
  /** Prebuild uses the same four-chunk queue as viewers, without creating an intermediate raw cache. */
  async prepareChunk(directory: string, chunkX: number, chunkZ: number): Promise<PreparedMesh> {
    await this.ready;
    if (this.closed) return { status: "busy" };
    const { zoneX, zoneZ } = zoneCoordinates(chunkX, chunkZ);
    directory = await this.authorizedDirectory(directory);
    const id = this.key(directory, zoneX, zoneZ), restoring = this.restoreRecord(id);
    if (!restoring) return { status: "busy" };
    const record = await restoring;
    if (record && !record.dirty && !record.invalidBody && await this.proofCurrent(record.proof) && this.records.get(id) === record)
      return { status: record.members.some(member => member.x === chunkX && member.z === chunkZ) ? "ready" : "missing" };
    if (!this.enqueue(directory, zoneX, zoneZ)) return { status: "busy" };
    return { status: this.queue.get(id)?.error ? "error" : "queued" };
  }

  /** Bounded source-stamp maintenance also covers canonical zones with no legacy raw-cache entry. */
  async nextChangedPreparation(directories: ReadonlySet<string>) {
    await this.ready;
    if (this.closed) return null;
    const started = performance.now();
    this.changedRecordCursor ??= this.records.values();
    for (let count = 0; count < 32 && performance.now() - started < 25; count++) {
      const next = this.changedRecordCursor.next();
      if (next.done) { this.changedRecordCursor = null; break; }
      const record = next.value;
      if ((record.format ?? 1) !== this.preferredFormat || !directories.has(record.directory) || this.records.get(record.id) !== record || this.queue.has(record.id)) continue;
      if (!record.dirty && !record.invalidBody && await this.proofCurrent(record.proof)) continue;
      const x = record.members[0]?.x ?? record.x * 2, z = record.members[0]?.z ?? record.z * 2;
      return { regionFile: path.join(record.directory, `r.${Math.floor(x / 32)}.${Math.floor(z / 32)}.mca`), chunkX: x, chunkZ: z };
    }
    return null;
  }

  async getMetadata(directory: string, chunks: readonly [number, number][], signal?: AbortSignal, freshSources = false): Promise<MeshMetadata> {
    await awaitMapTask(this.ready, signal); throwIfMapAborted(signal);
    if (this.closed || chunks.length > 131_072) return { assetsRevision: this.assetsRevision, metadata: [] };
    directory = await awaitMapTask(this.authorizedDirectory(directory), signal);
    const wanted = new Set<string>(), coordinates = new Set<string>(), zones = new Set<string>();
    for (const [x, z] of chunks) {
      const location = zoneCoordinates(x, z); wanted.add(`${x}:${z}`);
      const coordinate = `${location.zoneX}:${location.zoneZ}`;
      if (!coordinates.has(coordinate)) {
        coordinates.add(coordinate); zones.add(this.key(directory, location.zoneX, location.zoneZ, 1));
        if (this.options.quadStorage) zones.add(this.key(directory, location.zoneX, location.zoneZ, 2));
      }
    }
    // Before inventory completes, restore only a bounded prefix; later calls and background inventory fill the rest.
    let restored = 0;
    for (const id of zones) {
      if (this.records.has(id)) continue;
      if (++restored > 32) break;
      const pending = this.restoreRecord(id); if (!pending) break;
      await awaitMapTask(pending, signal);
    }
    const metadata = new Map<string, MeshMetadata["metadata"][number]>(), proofCurrent = this.requestProofChecker(freshSources);
    for (const id of zones) {
      throwIfMapAborted(signal);
      const record = this.records.get(id);
      if (!record || record.dirty || !record.sources || !await awaitMapTask(proofCurrent(record.proof), signal)) continue;
      if (this.records.get(id) !== record || record.dirty || this.closed) continue;
      for (const member of record.members) {
        const key = `${member.x}:${member.z}`, source = record.sources.find(value => value.chunkX === member.x && value.chunkZ === member.z);
        if (wanted.has(key) && source) metadata.set(key, [member.x, member.z, member.minY, member.maxY, source.revision]);
      }
    }
    if (metadata.size < wanted.size) {
      const legacy = await this.options.store.getMetadata(directory, chunks.filter(([x, z]) => !metadata.has(`${x}:${z}`)), signal, freshSources);
      for (const entry of legacy.metadata) metadata.set(`${entry[0]}:${entry[1]}`, entry);
    }
    return { assetsRevision: this.assetsRevision, metadata: [...metadata.values()] };
  }

  preparationStats() { return { ...this.fusedTotals }; }

  async manifest(directory: string, zones: readonly { x: number; z: number }[], signal?: AbortSignal, requestedFormat: 1 | 2 = 1, freshSources = false) {
    await this.ready;
    signal?.throwIfAborted();
    if (this.closed || zones.length > 32 || zones.some(zone => !validZoneCoordinate(zone.x) || !validZoneCoordinate(zone.z))) throw new Error("Invalid zone manifest request");
    directory = await this.authorizedDirectory(directory);
    const format = requestedFormat === 2 && this.options.quadStorage ? 2 : 1;
    const result: ZoneDescriptor[] = [], proofCurrent = this.requestProofChecker(freshSources);
    for (const { x, z } of zones) {
      signal?.throwIfAborted();
      const id = this.key(directory, x, z, format), restore = this.restoreRecord(id);
      if (!restore) { result.push({ x, z, status: "busy" }); continue; }
      let record = await restore;
      // New readers can display an authorized old page immediately during bounded migration.
      if (!record && format === 2) {
        const legacy = this.restoreRecord(this.key(directory, x, z, 1));
        if (legacy) record = await legacy;
        this.enqueue(directory, x, z, true, false, 2);
      }
      signal?.throwIfAborted();
      if (record && !record.dirty && await proofCurrent(record.proof) && this.records.get(record.id) === record && !record.dirty && !this.closed) {
        signal?.throwIfAborted();
        record.lastAccess = Date.now();
        result.push({ x, z, status: record.members.length ? "ready" : "missing", revision: record.revision,
          pages: record.pages.map(page => ({ revision: page.revision, bytes: page.identity.bytes, slots: page.slots })), members: record.members });
      } else {
        signal?.throwIfAborted();
        const queued = this.enqueue(directory, x, z, true, false, format);
        result.push({ x, z, status: !queued ? "busy" : this.queue.get(id)?.error ? "error" : "queued" });
      }
    }
    return { assetsRevision: this.assetsRevision, zones: result };
  }
  async page(directory: string, x: number, z: number, revision: string, encoding: MeshEncoding, ifNoneMatch?: string | null): Promise<ZonePageResult> {
    await this.ready;
    if (this.closed) return { status: "busy" };
    if (!validZoneCoordinate(x) || !validZoneCoordinate(z) || !HASH.test(revision)) return { status: "stale" };
    directory = await this.authorizedDirectory(directory);
    let record: ZoneRecord | null = null, known = false;
    // Prefer the format we publish. Compact requests must not probe a missing
    // legacy manifest on disk before every already resident compact page.
    for (const format of this.preferredFormat === 2 ? [2, 1] as const : [1, 2] as const) {
      const restore = this.restoreRecord(this.key(directory, x, z, format)); if (!restore) return { status: "busy" };
      const candidate = await restore;
      known ||= !!candidate;
      if (candidate?.pages.some(page => page.revision === revision)) { record = candidate; break; }
    }
    if (!record && known) return { status: "stale" };
    if (!record || record.dirty || !await this.proofCurrent(record.proof) || this.records.get(record.id) !== record || record.dirty || this.closed) {
      return { status: this.enqueue(directory, x, z, true, false, record?.format ?? this.preferredFormat) ? "queued" : "busy" };
    }
    const page = record.pages.find(page => page.revision === revision);
    if (!page) return { status: "stale" };
    record.lastAccess = Date.now();
    if (matchesMeshETag(ifNoneMatch, this.assetsRevision, revision)) return { status: "not-modified", assetsRevision: this.assetsRevision, revision };
    try {
      let bytes: Buffer = await this.readRepresentation(page, encoding === "identity" && page.storage === "compressed" ? "br" : encoding);
      if (encoding === "identity" && page.storage === "compressed") {
        const decoding = this.identityDecoder.decode(bytes, page.identity.bytes, page.identity.hash);
        if (!decoding) return { status: "busy" };
        bytes = await decoding;
      }
      if (!await this.proofCurrent(record.proof) || this.closed || this.records.get(record.id) !== record || record.dirty) return { status: "stale" };
      return { status: "ready", bytes, rawBytes: page.identity.bytes, encoding, assetsRevision: this.assetsRevision, revision };
    } catch {
      if (this.closed || this.records.get(record.id) !== record) return { status: "stale" };
      record.dirty = true; record.invalidBody = true; this.enqueue(directory, x, z, true, true, record.format ?? 1); return { status: "queued" };
    }
  }
  private readRepresentation(page: BuiltZonePage, encoding: MeshEncoding): Promise<Buffer> {
    const descriptor = page[encoding], file = this.pageFile(page.revision, encoding);
    const key = JSON.stringify([file, descriptor.bytes, descriptor.hash]);
    const pending = this.representationReads.get(key); if (pending) return pending;
    const reading = this.readRepresentationFile(file, descriptor);
    if (this.representationReads.size >= 2) return reading;
    const tracked = reading.finally(() => { if (this.representationReads.get(key) === tracked) this.representationReads.delete(key); });
    this.representationReads.set(key, tracked); return tracked;
  }
  private async readRepresentationFile(file: string, descriptor: BuiltZonePage[MeshEncoding]) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== descriptor.bytes) throw new Error("Invalid zone page file");
    const bytes = await readFile(file);
    if (bytes.length !== descriptor.bytes || bodyHash(bytes) !== descriptor.hash) throw new Error("Corrupt zone page");
    return bytes;
  }
  tick(): Promise<void> {
    if (this.operation) return this.operation;
    this.operation = (async () => {
      await this.ready;
      // Inventory owns the disk quota until every saved manifest has been counted.
      await this.inventory.catch(() => {});
      if (this.closed || !this.inventoryComplete) return;
      if (!await this.retryCleanup()) return;
      if (this.quotaCleanupPending || this.orphanCleanupPending) await this.prune(this.orphanCleanupPending);
      if (this.pendingCleanup.size || this.quotaCleanupPending || this.orphanCleanupPending) return;
      const worlds = new Set([...this.queue.values()].map(job => job.directory));
      for (const directory of this.worldTurns.keys()) if (!worlds.has(directory)) this.worldTurns.delete(directory);
      for (const directory of this.backgroundWorldTurns.keys()) if (!worlds.has(directory)) this.backgroundWorldTurns.delete(directory);
      const due = [...this.queue.values()].filter(job => job.retryAt <= Date.now());
      const backgroundTurn = this.visibleTurns >= MAX_VISIBLE_TURNS && due.some(job => !job.visible);
      // Viewer activity in a world must not continually push that world's own
      // sweep behind other worlds: each lane keeps its independent round robin.
      const turn = (job: Job) => (job.visible ? this.worldTurns : this.backgroundWorldTurns).get(job.directory) ?? 0;
      const jobs = due.sort((a, b) => (backgroundTurn ? Number(a.visible) - Number(b.visible) : Number(b.visible) - Number(a.visible)) ||
        turn(a) - turn(b) || Number(!!b.continuation) - Number(!!a.continuation));
      const job = jobs[0]; if (!job) return;
      this.visibleTurns = job.visible ? Math.min(MAX_VISIBLE_TURNS, this.visibleTurns + 1) : 0;
      (job.visible ? this.worldTurns : this.backgroundWorldTurns).set(job.directory, ++this.nextWorldTurn);
      const generation = job.generation; this.activeJob = job;
      job.attempted = true; job.error = false;
      try {
        const completed = await this.build(job);
        if (completed && job.generation === generation) this.queue.delete(job.id);
        else job.retryAt = job.continuation ? 0 : Date.now() + (job.error ? 5000 : 500);
      } catch { job.error = true; job.continuation = false; job.retryAt = Date.now() + 5000; }
      finally {
        this.activeJob = null;
        // Retry delays alone can repeatedly pick a few blocked prefix jobs forever.
        if (this.queue.get(job.id) === job) { this.queue.delete(job.id); this.queue.set(job.id, job); }
      }
    })().finally(() => { this.operation = null; });
    return this.operation;
  }
  private async build(job: Job) {
    const continuing = !!job.continuation; job.continuation = false;
    const generation = job.generation, directory = await this.authorizedDirectory(job.directory);
    const previous = this.records.get(job.id);
    // Prebuild repeatedly revisits prepared chunks. A current artifact needs no four-chunk
    // payload validation or manifest rewrite on those maintenance notifications.
    if (previous && !previous.dirty && !previous.invalidBody && await this.proofCurrent(previous.proof, true) && job.generation === generation) return true;
    if (this.options.fusedPreparation) {
      const alternate = this.restoreRecord(this.key(directory, job.x, job.z, job.format === 2 ? 1 : 2));
      const reused = alternate ? await alternate : null;
      return this.buildFused(job, directory, reused?.sources && !reused.invalidBody && await this.proofCurrent(reused.proof) ? reused : previous, generation);
    }
    const x = job.x * 2, z = job.z * 2, regionFile = path.join(directory, `r.${Math.floor(x / 32)}.${Math.floor(z / 32)}.mca`);
    const indexedIdentity = await this.regionIdentity(regionFile);
    const chunks = await this.index.get(directory, { minX: x, maxX: Math.min(1_875_000, x + 1), minZ: z, maxZ: Math.min(1_875_000, z + 1) });
    if (await this.regionIdentity(regionFile) !== indexedIdentity) return false;
    const inputs: PreparedMapArtifact[] = [];
    for (const [chunkX, chunkZ] of chunks) {
      const existing = await this.options.store.currentPreparedArtifact(regionFile, chunkX, chunkZ, indexedIdentity, job.visible);
      if (existing) { inputs.push(existing); continue; }
      const result = job.visible
        ? await this.options.store.prepareVisible(regionFile, chunkX, chunkZ)
        : await this.options.store.prepare(regionFile, chunkX, chunkZ);
      if (result.status !== "ready") {
        if (result.status === "busy") job.continuation ||= continuing;
        else if (result.status !== "queued") { job.error = true; job.continuation = false; }
        return false;
      }
      const input = await this.options.store.preparedArtifact(regionFile, chunkX, chunkZ);
      if (!input) return false;
      inputs.push(input);
    }
    if (await this.regionIdentity(regionFile) !== indexedIdentity) return false;
    const proof: Proof = [{ file: regionFile, identity: indexedIdentity }];
    for (const input of inputs) {
      if (input.sourceStamp.region !== proof[0].identity || input.assetsRevision !== this.assetsRevision) return false;
      if (input.sourceStamp.external !== undefined) proof.push({ file: path.join(directory, `c.${input.chunkX}.${input.chunkZ}.mcc`), identity: input.sourceStamp.external });
    }
    if (!await this.proofCurrent(proof, true)) return false;
    if (previous && !previous.invalidBody && previous.members.length === inputs.length && inputs.every(input => input.geometryRevision &&
      previous.members.some(member => member.x === input.chunkX && member.z === input.chunkZ && member.revision === input.geometryRevision))) {
      if (job.generation !== generation || inputs.some(input => !this.options.store.preparedArtifactCurrent(input))) return false;
      previous.proof = proof; previous.metadataProof = this.metadataProof(previous); previous.dirty = false;
      const saved = await this.save(previous, () => job.generation === generation && !this.closed && !previous.dirty && this.records.get(job.id) === previous);
      if (!saved || job.generation !== generation || this.closed) {
        previous.dirty = true; await this.removeCacheFile(path.join(this.directory, "manifests", `${job.id}.json`)); return false;
      }
      this.invalidatedRecords.delete(job.id); return true;
    }
    // One assembly can temporarily hold every output representation. Reserve that
    // space before the worker writes; post-publication pruning alone exceeds quota
    // throughout assembly/cleanup. The worker independently enforces this allowance.
    const reservation = Math.min(this.maxBytes, inputs.reduce((bytes, input) => {
      if (!Number.isSafeInteger(input.rawBytes) || input.rawBytes < 64 || input.rawBytes > 28_000_064) throw new Error("Invalid prepared mesh size");
      const raw = input.rawBytes - 64 + Math.floor((input.rawBytes - 64) / 64) + ZONE_HEADER_BYTES + ZONE_MEMBER_BYTES + ZONE_HEIGHT_COUNT * 4 + 3;
      return bytes + raw * (this.options.compressedStorage === false ? 3 : 2) + 2 * (Math.ceil(raw / 128) + 1024);
    }, 0));
    await this.prune(false, reservation);
    if (this.closed || this.pendingCleanup.size || this.quotaCleanupPending || this.orphanCleanupPending) return false;
    const temporary = path.join(this.directory, "temporary", randomUUID());
    let quotaChanged = false, admitted: { value: boolean } | null;
    try {
      admitted = await this.options.store.runArtifactPreparation(async () => {
      await mkdir(temporary, { recursive: true, mode: 0o700 });
      const published: { revision: string; file: string }[] = [];
      try {
        let built: ZoneAssembly;
        try {
          built = await (this.options.assemble ?? (input => this.worker.assemble(input)))({ zoneX: job.x, zoneZ: job.z, assetsRevision: this.assetsRevision,
          inputs, inputRoot: path.resolve(this.options.cacheDir), outputDirectory: temporary, maxOutputBytes: reservation, compressedStorage: this.options.compressedStorage !== false, compact: job.format === 2 });
        } catch (error) {
          if (error && typeof error === "object" && "code" in error && error.code === "PREPARED_INPUT_CORRUPT" && "inputId" in error) {
            const input = inputs.find(input => input.id === error.inputId);
            if (input) await this.options.store.invalidatePreparedArtifact(input);
          }
          throw error;
        }
        if (!await this.proofCurrent(proof, true) || this.closed || job.generation !== generation || inputs.some(input => !this.options.store.preparedArtifactCurrent(input))) return false;
        const record: ZoneRecord = { version: 1, id: job.id, directory, x: job.x, z: job.z, assetsRevision: this.assetsRevision,
          revision: built.revision, pages: built.pages, members: built.members, proof, metadataProof: "", lastAccess: Date.now(), ...(built.format ? { format: built.format } : {}) };
        record.metadataProof = this.metadataProof(record);
        if (!this.validRecord(record)) throw new Error("Invalid assembled zone metadata");
        if (built.pages.reduce((bytes, page) => bytes + storedZoneBytes(page), 0) > reservation) throw new Error("Zone assembly exceeded its disk reservation");
        for (const page of built.pages) for (const encoding of storedZoneEncodings(page)) {
          const name = `${page.revision}.bcz${suffix(encoding)}`, file = path.join(temporary, name), info = await lstat(file);
          if (!info.isFile() || info.isSymbolicLink() || info.size !== page[encoding].bytes) throw new Error("Incomplete zone artifact");
          const destination = this.pageFile(page.revision, encoding);
          await rename(file, destination); published.push({ revision: page.revision, file: destination });
        }
        if (!await this.proofCurrent(proof, true) || this.closed || job.generation !== generation || inputs.some(input => !this.options.store.preparedArtifactCurrent(input))) return false;
        for (const input of inputs) {
          const geometry = built.geometry.find(geometry => geometry.id === input.id);
          if (geometry) this.options.store.rememberGeometryRevision(input, geometry.revision);
        }
        this.setRecord(record); quotaChanged = true;
        const saved = await this.save(record, () => job.generation === generation && !this.closed && !record.dirty && this.records.get(job.id) === record);
        if (!saved || job.generation !== generation || this.closed) {
          record.dirty = true; await this.removeCacheFile(path.join(this.directory, "manifests", `${job.id}.json`)); return false;
        }
        this.invalidatedRecords.delete(job.id);
        for (const page of built.pages) if (page.storage === "compressed" && !this.needsIdentityFile(page.revision)) await this.removeCacheFile(this.pageFile(page.revision, "identity"));
        return true;
      } finally {
        // A source change after rename must not leave unbounded orphan immutable pages.
        const discarded = new Set(published.filter(page => !this.pages.has(page.revision)).map(page => page.file));
        // Replacing a manifest can retire pages even when no quota eviction is needed.
        for (const page of previous?.pages ?? []) if (!this.pages.has(page.revision)) {
          for (const encoding of ["identity", "gzip", "br"] as const) discarded.add(this.pageFile(page.revision, encoding));
        }
        for (const file of discarded) await this.removeCacheFile(file);
        const relative = path.relative(path.join(this.directory, "temporary"), path.resolve(temporary));
        if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) await this.removeCacheFile(temporary, "directory");
      }
      }, job.visible);
    } finally {
      // Quota cleanup is I/O maintenance, including its own pacing. The zone job stays
      // serialized, but these deliberate sleeps must not add another CPU cooldown.
      if (quotaChanged) await this.prune();
    }
    // All inputs are ready. A CPU cooldown must not send this almost-finished page
    // behind another complete pass over the world's queued terrain.
    if (!admitted) { job.continuation = true; return false; }
    return admitted.value && this.records.has(job.id);
  }
  private async buildFused(job: Job, directory: string, previous: ZoneRecord | undefined, generation: number) {
    const retired = this.records.get(job.id);
    const x = job.x * 2, z = job.z * 2, regionFile = path.join(directory, `r.${Math.floor(x / 32)}.${Math.floor(z / 32)}.mca`);
    const indexedIdentity = await this.regionIdentity(regionFile);
    const chunks = await this.index.get(directory, { minX: x, maxX: Math.min(1_875_000, x + 1), minZ: z, maxZ: Math.min(1_875_000, z + 1) });
    if (await this.regionIdentity(regionFile) !== indexedIdentity) return false;
    const preparedInputs: PreparedMapArtifact[] = [];
    for (const [chunkX, chunkZ] of chunks) {
      const prepared = await this.options.store.preparedArtifact(regionFile, chunkX, chunkZ);
      if (prepared) preparedInputs.push(prepared);
    }
    const temporary = path.join(this.directory, "temporary", randomUUID()), worker = this.options.fusedWorker ?? this.worker;
    let quotaChanged = false, admitted: { value: boolean } | null;
    try {
      admitted = await this.options.store.runArtifactPreparation(async () => {
        let prepared: (FusedZoneSummary & { token: string }) | null = null;
        const published: { revision: string; file: string }[] = [];
        try {
          prepared = await worker.prepareFused({ zoneX: job.x, zoneZ: job.z, assetsRevision: this.assetsRevision, sourceRoot: path.resolve(this.options.sourceRoot),
            inputRoot: path.resolve(this.options.cacheDir), regionFile, chunks, preparedInputs,
            ...(previous?.sources && !previous.invalidBody ? { previous: { sources: previous.sources, pages: previous.pages.map(page => ({ revision: page.revision,
              bytes: page.br.bytes, hash: page.br.hash, identityBytes: page.identity.bytes, identityHash: page.identity.hash })) } } : {}) });
          if (!prepared || typeof prepared.token !== "string" || !Array.isArray(prepared.sources) || prepared.sources.length !== chunks.length ||
            !Array.isArray(prepared.rawBytes) || prepared.rawBytes.length !== chunks.length || !Array.isArray(prepared.corruptInputs) || prepared.corruptInputs.length > 4)
            throw new Error("Invalid fused preparation summary");
          const proof: Proof = [{ file: regionFile, identity: indexedIdentity }];
          for (const source of prepared.sources) {
            if (!chunks.some(([cx, cz]) => source.chunkX === cx && source.chunkZ === cz) || !validSourceStamp(source.sourceStamp) ||
              source.sourceStamp.region !== indexedIdentity || !HASH.test(source.revision) || !Number.isFinite(source.modifiedAt) || source.modifiedAt < 0) return false;
            if (source.sourceStamp.external !== undefined) proof.push({ file: path.join(directory, `c.${source.chunkX}.${source.chunkZ}.mcc`), identity: source.sourceStamp.external });
          }
          if (this.closed || job.generation !== generation || !await this.proofCurrent(proof, true)) return false;
          for (const id of prepared.corruptInputs) {
            const input = preparedInputs.find(input => input.id === id);
            // This job already rendered the replacement. Avoid invalidating its own zone generation.
            if (input) await this.options.store.invalidatePreparedArtifact(input, false);
          }
          // Reserve from actual prepared geometry, not four worst-case chunks. No raw intermediate is published.
          const reservation = Math.min(this.maxBytes, prepared.rawBytes.reduce((bytes, rawBytes) => {
            if (!Number.isSafeInteger(rawBytes) || rawBytes < 64 || rawBytes > 28_000_064) throw new Error("Invalid fused mesh size");
            const raw = rawBytes - 64 + Math.floor((rawBytes - 64) / 64) + ZONE_HEADER_BYTES + ZONE_MEMBER_BYTES + ZONE_HEIGHT_COUNT * 4 + 3;
            return bytes + raw * (this.options.compressedStorage === false ? 3 : 2) + 2 * (Math.ceil(raw / 128) + 1024);
          }, 0));
          await this.prune(false, reservation);
          if (this.closed || this.pendingCleanup.size || this.quotaCleanupPending || this.orphanCleanupPending || job.generation !== generation || !await this.proofCurrent(proof, true)) return false;
          await mkdir(temporary, { recursive: true, mode: 0o700 });
          const built = await worker.assembleFused(prepared.token, { outputDirectory: temporary, maxOutputBytes: reservation, compressedStorage: this.options.compressedStorage !== false, compact: job.format === 2 });
          if (this.closed || job.generation !== generation || !await this.proofCurrent(proof, true)) return false;
          const record: ZoneRecord = { version: 1, id: job.id, directory, x: job.x, z: job.z, assetsRevision: this.assetsRevision,
            revision: built.revision, pages: built.pages, members: built.members, proof, metadataProof: "", lastAccess: Date.now(), sources: prepared.sources, ...(built.format ? { format: built.format } : {}) };
          record.metadataProof = this.metadataProof(record);
          if (!this.validRecord(record) || built.pages.reduce((bytes, page) => bytes + storedZoneBytes(page), 0) > reservation) throw new Error("Invalid fused zone artifact");
          for (const page of built.pages) for (const encoding of storedZoneEncodings(page)) {
            const file = path.join(temporary, `${page.revision}.bcz${suffix(encoding)}`), info = await lstat(file);
            if (!info.isFile() || info.isSymbolicLink() || info.size !== page[encoding].bytes) throw new Error("Incomplete fused artifact");
            const destination = this.pageFile(page.revision, encoding);
            await rename(file, destination); published.push({ revision: page.revision, file: destination });
          }
          if (this.closed || job.generation !== generation || !await this.proofCurrent(proof, true)) return false;
          this.setRecord(record); quotaChanged = true;
          const saved = await this.save(record, () => job.generation === generation && !this.closed && !record.dirty && this.records.get(job.id) === record);
          if (!saved || job.generation !== generation || this.closed) {
            record.dirty = true; await this.removeCacheFile(path.join(this.directory, "manifests", `${job.id}.json`)); return false;
          }
          this.fusedTotals.runs++; this.fusedTotals.rendered += prepared.rendered;
          this.fusedTotals.reusedPrepared += prepared.reusedPrepared; this.fusedTotals.reusedZone += prepared.reusedZone;
          this.invalidatedRecords.delete(job.id);
          for (const page of built.pages) if (page.storage === "compressed" && !this.needsIdentityFile(page.revision)) await this.removeCacheFile(this.pageFile(page.revision, "identity"));
          return true;
        } finally {
          if (prepared) await worker.discardFused(prepared.token).catch(() => {});
          const discarded = new Set(published.filter(page => !this.pages.has(page.revision)).map(page => page.file));
          for (const page of retired?.pages ?? []) if (!this.pages.has(page.revision)) for (const encoding of ["identity", "gzip", "br"] as const) discarded.add(this.pageFile(page.revision, encoding));
          for (const file of discarded) await this.removeCacheFile(file);
          await this.removeCacheFile(temporary, "directory");
        }
      }, job.visible);
    } finally { if (quotaChanged) await this.prune(); }
    if (!admitted) { job.continuation = true; return false; }
    return admitted.value && this.records.has(job.id);
  }

  private async save(record: ZoneRecord, current: () => boolean) {
    const file = path.join(this.directory, "manifests", `${record.id}.json`), temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ ...record, dirty: undefined }), { mode: 0o600 });
      if (!current()) return false;
      await rename(temporary, file);
    }
    finally { await this.removeCacheFile(temporary); }
    return current();
  }
  /** One bounded publication/victim may fail cleanup; further writes wait for its retry. */
  private async removeCacheFile(file: string, kind: "file" | "directory" = "file") {
    try {
      if (kind === "directory") await rm(file, { recursive: true, force: true });
      else await unlink(file);
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
        this.pendingCleanup.set(file, kind); return false;
      }
    }
    this.pendingCleanup.delete(file);
    if (path.dirname(file) === path.join(this.directory, "manifests") && /^[a-f0-9]{64}\.json$/.test(path.basename(file))) {
      this.evicting.delete(path.basename(file, ".json"));
    }
    return true;
  }
  private async retryCleanup() {
    if (!this.pendingCleanup.size) return true;
    if (Date.now() < this.cleanupRetryAt) return false;
    const started = performance.now(); let attempted = 0;
    for (const [file, kind] of this.pendingCleanup) {
      if (this.closed || attempted >= 32 || performance.now() - started >= 25) break;
      attempted++; await this.removeCacheFile(file, kind);
    }
    this.cleanupRetryAt = this.pendingCleanup.size ? Date.now() + 1000 : 0;
    return !this.pendingCleanup.size;
  }
  private async compactLegacyRecords() {
    for (const record of [...this.records.values()]) {
      if (this.closed || this.pendingCleanup.size) return;
      if (record.dirty || record.invalidBody || !record.pages.some(page => page.storage !== "compressed")) continue;
      try {
        let verified: { value: "ready" | "stale" | "busy" } | null = null;
        while (!this.closed) {
          verified = await this.options.store.runArtifactPreparation(async () => {
            if (!await this.proofCurrent(record.proof, true)) return "stale" as const;
            for (const page of record.pages) {
              if (page.storage === "compressed") continue;
              // Both wire formats must be intact before the raw disk copy is retired.
              const encoded = await this.readRepresentation(page, "br");
              await this.readRepresentation(page, "gzip");
              const decoding = this.identityDecoder.decode(encoded, page.identity.bytes, page.identity.hash);
              if (!decoding) return "busy" as const;
              await decoding;
            }
            return "ready" as const;
          }, false);
          if (verified && verified.value !== "busy") break;
          await this.pauseMaintenance(100);
        }
        if (!verified || verified.value !== "ready") continue;
        if (this.closed || this.records.get(record.id) !== record || record.dirty || !await this.proofCurrent(record.proof, true)) continue;
        const replacement: ZoneRecord = { ...record, pages: record.pages.map(page => ({ ...page, storage: "compressed" })), metadataProof: "" };
        replacement.metadataProof = this.metadataProof(replacement);
        const current = () => !this.closed && this.records.get(record.id) === record && !record.dirty;
        // Publish the storage contract first. A crash before cleanup leaves only a
        // recognizable redundant identity file, never a manifest needing lost data.
        if (!await this.save(replacement, current) || !current()) continue;
        this.setRecord(replacement);
        for (const page of record.pages) if (page.storage !== "compressed" && !this.needsIdentityFile(page.revision)) await this.removeCacheFile(this.pageFile(page.revision, "identity"));
      } catch {
        // Keep the original identity copy on a bad compressed payload. Serving
        // the failed representation must wait for a verified, bounded rebuild.
        if (this.records.get(record.id) === record) {
          record.dirty = true; record.invalidBody = true;
          this.enqueue(record.directory, record.x, record.z, false, true);
        }
      } finally {
        // CPU verification used the shared preparation lane. This separate I/O
        // yield cannot extend that lane's measured work/cooldown a second time.
        await this.pauseMaintenance(100);
      }
    }
  }
  private needsIdentityFile(revision: string) {
    return (this.pages.get(revision)?.identityReferences ?? 0) > 0;
  }
  private setRecord(record: ZoneRecord) {
    const previous = this.records.get(record.id);
    if (previous === record) return;
    if (previous) this.pages.remove(previous.pages);
    this.pages.add(record.pages); this.records.set(record.id, record);
  }
  private removeRecord(record: ZoneRecord) {
    if (this.records.get(record.id) !== record) return;
    this.pages.remove(record.pages); this.records.delete(record.id);
  }
  private async prune(scanOrphans = false, reservedBytes = 0) {
    if (!this.inventoryComplete || this.closed) return;
    this.quotaCleanupPending = true;
    this.orphanCleanupPending ||= scanOrphans;
    if (this.pendingCleanup.size) return;
    this.pruning = true;
    try {
      await Promise.allSettled([...this.restoring.values()].map(restore => restore.promise));
      if (this.closed) return;
      // Recover capacity from already verified compressed copies before evicting
      // useful legacy zones. This path runs only during startup inventory.
      if (scanOrphans && this.options.compressedStorage !== false) await this.compactLegacyRecords();
      if (this.closed || this.pendingCleanup.size) return;
      let processed = 0, started = Date.now();
      const yieldMaintenance = async () => {
        if (++processed % 32 !== 0) return;
        await this.pauseMaintenance(Math.max(100, (Date.now() - started) * 4)); started = Date.now();
      };
      const pages = this.pages;
      const overQuota = () => pages.size > this.maxPages || pages.bytes + reservedBytes > this.maxBytes || this.records.size > this.maxPages;
      // Almost every publication is below quota. Its work is proportional to
      // its own <= 4 chunks, instead of sorting the entire world twice per zone.
      const victims = overQuota() ? [...this.records.values()].sort((a, b) => a.lastAccess - b.lastAccess) : [];
      for (const record of victims) {
        if (this.closed) return;
        if (!overQuota()) break;
        const restore = this.restoring.get(record.id); if (restore) restore.invalidated = true;
        this.evicting.add(record.id); this.removeRecord(record);
        await this.removeCacheFile(path.join(this.directory, "manifests", `${record.id}.json`));
        for (const page of record.pages) {
          const usage = pages.get(page.revision);
          if (page.storage !== "compressed" && !usage?.identityReferences) {
            await this.removeCacheFile(this.pageFile(page.revision, "identity")); await yieldMaintenance();
          }
          if (!usage) {
            for (const encoding of ["gzip", "br"] as const) {
              await this.removeCacheFile(this.pageFile(page.revision, encoding));
              await yieldMaintenance();
            }
          }
        }
        await yieldMaintenance();
        if (this.pendingCleanup.size) return;
      }
      this.quotaCleanupPending = false;
      // Startup owns the one full orphan scan. Publications know which revisions they
      // replaced/evicted, so they must not rescan and sleep over every retained file.
      if (scanOrphans) for await (const entry of await opendir(path.join(this.directory, "pages"))) {
        if (this.closed) return;
        const match = /^([a-f0-9]{64})\.bcz(\.br|\.gz)?$/.exec(entry.name);
        if (match) {
          const file = path.join(this.directory, "pages", entry.name), retained = pages.get(match[1]);
          if (!retained) await this.removeCacheFile(file);
          else {
            const info = await lstat(file).catch(() => null), encoding = match[2] === ".br" ? "br" : match[2] === ".gz" ? "gzip" : "identity";
            if (encoding === "identity" && retained.identityReferences === 0) await this.removeCacheFile(file);
            else if (!info || !info.isFile() || info.isSymbolicLink() || info.size !== retained.page[encoding].bytes) {
              for (const record of this.records.values()) if (record.pages.some(page => page.revision === match[1])) { record.dirty = true; record.invalidBody = true; }
              await this.removeCacheFile(file);
            }
          }
        }
        await yieldMaintenance();
        if (this.pendingCleanup.size) return;
      }
      // Interrupted workers and manifest renames have no live owner before the
      // first inventory completes. Remove only this cache's recognized temp names.
      if (scanOrphans) for await (const entry of await opendir(path.join(this.directory, "temporary"))) {
        if (this.closed) return;
        if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.name)) await this.removeCacheFile(path.join(this.directory, "temporary", entry.name), "directory");
        await yieldMaintenance();
        if (this.pendingCleanup.size) return;
      }
      if (scanOrphans) for await (const entry of await opendir(path.join(this.directory, "manifests"))) {
        if (this.closed) return;
        if (/^[a-f0-9]{64}\.json\.[a-f0-9-]{36}\.tmp$/.test(entry.name)) await this.removeCacheFile(path.join(this.directory, "manifests", entry.name));
        await yieldMaintenance();
        if (this.pendingCleanup.size) return;
      }
      this.orphanCleanupPending = false;
    } finally { this.pruning = false; }
  }
  async close() {
    this.closed = true; this.unsubscribe(); if (this.timer) clearTimeout(this.timer); this.timer = null;
    if (this.maintenanceTimer) clearTimeout(this.maintenanceTimer); this.maintenanceTimer = null;
    this.wakeMaintenance?.(); this.wakeMaintenance = null;
    await this.ready.catch(() => {}); await this.inventory.catch(() => {});
    await Promise.allSettled([...this.restoring.values()].map(restore => restore.promise));
    await this.operation?.catch(() => {}); await this.worker.close();
    this.earlyJobs.clear(); this.queue.clear(); this.worldTurns.clear(); this.restoring.clear(); this.evicting.clear(); this.invalidatedRecords.clear(); this.identities.clear(); this.records.clear(); this.pages.clear(); this.representationReads.clear();
  }
}
