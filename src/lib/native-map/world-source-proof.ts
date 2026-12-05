import { createHash, randomUUID } from "node:crypto";
import { lstat, opendir, realpath } from "node:fs/promises";
import path from "node:path";

export type WorldRegionBounds = { minX: number; maxX: number; minZ: number; maxZ: number };
export type WorldSourceProof = { sourceRevision: string; checkedAt: number; expiresAt: number; serverNow: number;
  rechecking: boolean; regionBounds: WorldRegionBounds | null; fileCount: number };
export type WorldSourceProofResult = { status: "ready"; proof: WorldSourceProof } | { status: "pending" | "unavailable"; serverNow: number };
type Snapshot = { fingerprint: string; regionBounds: WorldRegionBounds | null; fileCount: number };
type Entry = { directory: string; nonce: string; generation: number; touchedAt: number; retryAt: number; queued: boolean; failed: boolean;
  snapshot: Snapshot | null; proof: Omit<WorldSourceProof, "serverNow" | "rechecking"> | null };
type Options = { sourceRoot: string; now?: () => number; refreshMs?: number; leaseMs?: number; idleMs?: number; maxFiles?: number; maxWorlds?: number };
const CHUNK_LIMIT = 1_875_000, MIN_REGION = Math.floor(-CHUNK_LIMIT / 32), MAX_REGION = Math.floor(CHUNK_LIMIT / 32);
const WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const idle = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Stat-only global source lease, separate from rendering's CPU preparation lane.
 * One scan at a time, four concurrent stats, yielding after every 32 entries.
 * No content reads, chunk loads/generation, watchers or periodic idle-world work.
 */
export class WorldSourceProofCache {
  private readonly root: string;
  private readonly epoch = randomUUID();
  private readonly entries = new Map<string, Entry>();
  private readonly queue: Entry[] = [];
  private active: Promise<void> | null = null;
  private activeEntry: Entry | null = null;
  private closed = false;
  private readonly now: () => number;
  private readonly refreshMs: number;
  private readonly leaseMs: number;
  private readonly idleMs: number;
  private readonly maxFiles: number;
  private readonly maxWorlds: number;
  constructor(options: Options) {
    this.root = path.resolve(options.sourceRoot); this.now = options.now ?? Date.now;
    this.refreshMs = Math.max(1, Math.min(15_000, options.refreshMs ?? 15_000));
    this.leaseMs = Math.max(1, Math.min(90_000, options.leaseMs ?? 90_000));
    this.idleMs = Math.max(1, Math.min(50, options.idleMs ?? 10));
    this.maxFiles = Math.max(1, Math.min(32768, options.maxFiles ?? 32768));
    this.maxWorlds = Math.max(1, Math.min(64, options.maxWorlds ?? 64));
  }
  private invalidate(entry: Entry) {
    if (entry.proof || entry.snapshot || !entry.failed) entry.generation++;
    entry.proof = null; entry.snapshot = null; entry.failed = true;
  }
  private async validateDirectory(directory: string) {
    if (typeof directory !== "string" || path.resolve(directory) !== directory) throw new Error("Invalid source directory");
    const name = path.basename(path.dirname(directory));
    if (!WORLD.test(name) || ![path.join(this.root, name, "region"), path.join(this.root, "world", "dimensions", "minecraft", name, "region")].includes(directory)) throw new Error("Invalid source directory");
    if (await realpath(this.root) !== this.root || await realpath(directory) !== directory) throw new Error("Noncanonical source directory");
    for (let current = directory; ; current = path.dirname(current)) {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Invalid source directory");
      if (current === this.root) break;
    }
  }
  /** Synchronous fence for catalog work begun after this proof was published.
   * Callers must also perform request-local source checks and fence again on completion.
   */
  matches(directory: string, revision: string) {
    const proof = this.entries.get(directory)?.proof, now = this.now();
    return !this.closed && !!proof && proof.sourceRevision === revision && proof.checkedAt <= now && proof.expiresAt > now;
  }
  async get(directory: string): Promise<WorldSourceProofResult> {
    if (this.closed) throw new Error("Source proof cache closed");
    try { await this.validateDirectory(directory); }
    catch (error) { const entry = this.entries.get(directory); if (entry) this.invalidate(entry); throw error; }
    if (this.closed) throw new Error("Source proof cache closed");
    const now = this.now(); let entry = this.entries.get(directory);
    if (!entry) {
      if (this.entries.size >= this.maxWorlds) {
        const oldest = [...this.entries.values()].filter(value => !value.queued && value !== this.activeEntry).sort((a, b) => a.touchedAt - b.touchedAt)[0];
        if (!oldest) return { status: "pending", serverNow: now };
        this.entries.delete(oldest.directory);
      }
      entry = { directory, nonce: randomUUID(), generation: 0, touchedAt: now, retryAt: 0, queued: false, failed: false, snapshot: null, proof: null };
      this.entries.set(directory, entry);
    }
    entry.touchedAt = now;
    if (entry.proof && (entry.proof.checkedAt > now || entry.proof.expiresAt <= now)) this.invalidate(entry);
    if ((!entry.proof || now - entry.proof.checkedAt >= this.refreshMs) && now >= entry.retryAt && !entry.queued && this.activeEntry !== entry) {
      // A small FIFO bounds pending demand without a request-sized filesystem fanout.
      if (this.queue.length < 8) { entry.queued = true; this.queue.push(entry); this.pump(); }
    }
    return entry.proof ? { status: "ready", proof: { ...entry.proof, serverNow: now, rechecking: entry.queued || this.activeEntry === entry } } :
      { status: entry.failed ? "unavailable" : "pending", serverNow: now };
  }
  private pump() {
    if (this.closed || this.active || !this.queue.length) return;
    const entry = this.queue.shift()!; entry.queued = false; this.activeEntry = entry;
    this.active = this.refresh(entry).catch(() => { this.invalidate(entry); entry.retryAt = this.now() + 1000; }).finally(() => {
      this.active = null; this.activeEntry = null; this.pump();
    });
  }
  private async refresh(entry: Entry) {
    const generation = entry.generation, deadline = performance.now() + 30_000;
    const first = await this.snapshot(entry.directory, deadline);
    if (entry.snapshot && entry.snapshot.fingerprint !== first.fingerprint) this.invalidate(entry);
    const acceptedGeneration = entry.generation;
    await idle(this.idleMs);
    const second = await this.snapshot(entry.directory, deadline);
    if (this.closed || first.fingerprint !== second.fingerprint || entry.generation !== acceptedGeneration ||
      (generation !== acceptedGeneration && !entry.failed)) throw new Error("Source changed during proof");
    const checkedAt = this.now();
    if (!Number.isSafeInteger(checkedAt) || checkedAt < 0) throw new Error("Invalid proof clock");
    const sourceRevision = entry.proof?.sourceRevision ?? hash([this.epoch, entry.nonce, entry.directory, entry.generation, second.fingerprint]);
    entry.snapshot = second; entry.failed = false; entry.retryAt = 0;
    entry.proof = { sourceRevision, checkedAt, expiresAt: checkedAt + this.leaseMs, regionBounds: second.regionBounds, fileCount: second.fileCount };
  }
  private async snapshot(directory: string, deadline: number): Promise<Snapshot> {
    await this.validateDirectory(directory);
    const before = await lstat(directory, { bigint: true });
    const directoryIdentity = (info: typeof before) => [String(info.dev), String(info.ino), String(info.mtimeNs), String(info.ctimeNs)];
    const files: { name: string; region?: [number, number] }[] = [];
    const handle = await opendir(directory, { bufferSize: 32 }); let seen = 0;
    try {
      for await (const entry of handle) {
        if (this.closed || performance.now() >= deadline || ++seen > 65536) throw new Error("Source inventory exceeds limit");
        if (seen % 32 === 0) await idle(this.idleMs);
        if (!entry.name.endsWith(".mca") && !entry.name.endsWith(".mcc")) continue;
        if (entry.isSymbolicLink() || !entry.isFile()) throw new Error("Invalid source file");
        const region = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(entry.name), external = /^c\.(-?\d+)\.(-?\d+)\.mcc$/.exec(entry.name);
        const match = region ?? external; if (!match || entry.name.length > 64) throw new Error("Invalid source filename");
        const x = Number(match[1]), z = Number(match[2]);
        if (![x, z].every(Number.isSafeInteger) || (region ? x < MIN_REGION || x > MAX_REGION || z < MIN_REGION || z > MAX_REGION : Math.abs(x) > CHUNK_LIMIT || Math.abs(z) > CHUNK_LIMIT)) throw new Error("Source coordinate outside world");
        files.push({ name: entry.name, ...(region ? { region: [x, z] as [number, number] } : {}) });
        if (files.length > this.maxFiles) throw new Error("Source inventory exceeds limit");
      }
    } finally { await handle.close().catch(() => {}); }
    files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const digest = createHash("sha256"); digest.update(JSON.stringify(directoryIdentity(before)));
    let regionBounds: WorldRegionBounds | null = null;
    for (let offset = 0; offset < files.length; offset += 4) {
      if (this.closed || performance.now() >= deadline) throw new Error("Source proof scan stopped");
      const batch = files.slice(offset, offset + 4);
      const identities = await Promise.all(batch.map(async file => {
        const full = path.join(directory, file.name), info = await lstat(full, { bigint: true });
        if (!info.isFile() || info.isSymbolicLink() || await realpath(full) !== full) throw new Error("Invalid source file");
        return [file.name, String(info.size), String(info.mtimeNs), String(info.ctimeNs), String(info.ino), String(info.dev)];
      }));
      for (let index = 0; index < batch.length; index++) {
        digest.update(JSON.stringify(identities[index]));
        const position = batch[index].region; if (!position) continue;
        const minX = Math.max(-CHUNK_LIMIT, position[0] * 32), maxX = Math.min(CHUNK_LIMIT, position[0] * 32 + 31);
        const minZ = Math.max(-CHUNK_LIMIT, position[1] * 32), maxZ = Math.min(CHUNK_LIMIT, position[1] * 32 + 31);
        regionBounds = regionBounds ? { minX: Math.min(regionBounds.minX, minX), maxX: Math.max(regionBounds.maxX, maxX), minZ: Math.min(regionBounds.minZ, minZ), maxZ: Math.max(regionBounds.maxZ, maxZ) } : { minX, maxX, minZ, maxZ };
      }
      if ((offset + batch.length) % 32 === 0) await idle(this.idleMs);
    }
    const after = await lstat(directory, { bigint: true });
    if (performance.now() >= deadline || after.isSymbolicLink() || !after.isDirectory() || JSON.stringify(directoryIdentity(before)) !== JSON.stringify(directoryIdentity(after)) || await realpath(directory) !== directory) throw new Error("Source changed during inventory");
    return { fingerprint: digest.digest("hex"), regionBounds, fileCount: files.length };
  }
  async close() { this.closed = true; this.queue.length = 0; await this.active; this.entries.clear(); }
}

const globalProof = globalThis as typeof globalThis & { __bcWorldSourceProof?: { root: string; cache: WorldSourceProofCache } };
export function getWorldSourceProofCache(sourceRoot: string) {
  const root = path.resolve(sourceRoot);
  if (globalProof.__bcWorldSourceProof?.root !== root) globalProof.__bcWorldSourceProof = { root, cache: new WorldSourceProofCache({ sourceRoot: root }) };
  return globalProof.__bcWorldSourceProof.cache;
}
