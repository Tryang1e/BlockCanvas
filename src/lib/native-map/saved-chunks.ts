import { lstat, open, realpath, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { awaitMapTask, throwIfMapAborted } from "./request-abort";

export type SavedChunkBounds = { minX: number; maxX: number; minZ: number; maxZ: number };
export const MAX_SAVED_CHUNK_COORDINATE = 1_875_000;
export const MAX_SAVED_CHUNK_AREA = 131_072;
const BOUNDS_KEYS = ["minX", "maxX", "minZ", "maxZ"] as const;

export function validSavedChunkBounds(value: SavedChunkBounds): boolean {
  if (!BOUNDS_KEYS.every(key => Number.isSafeInteger(value[key]) && Math.abs(value[key]) <= MAX_SAVED_CHUNK_COORDINATE)) return false;
  const width = value.maxX - value.minX + 1, height = value.maxZ - value.minZ + 1;
  return width > 0 && height > 0 && width <= 512 && height <= 512 && width * height <= MAX_SAVED_CHUNK_AREA;
}

/** null means no explicit viewport; false means an invalid or partial viewport. */
export function parseSavedChunkBounds(query: URLSearchParams): SavedChunkBounds | null | false {
  const values = BOUNDS_KEYS.map(key => query.get(key));
  if (values.every(value => value === null)) return null;
  if (values.some(value => value === null || !/^-?(?:0|[1-9]\d{0,6})$/.test(value))) return false;
  const bounds = Object.fromEntries(BOUNDS_KEYS.map((key, index) => [key, Number(values[index])])) as SavedChunkBounds;
  return validSavedChunkBounds(bounds) ? bounds : false;
}

export function defaultSavedChunkBounds(center: { x: number; z: number }): SavedChunkBounds {
  const low = (block: number) => Math.max(-MAX_SAVED_CHUNK_COORDINATE, Math.min(MAX_SAVED_CHUNK_COORDINATE - 127, Math.floor(block / 16) - 64));
  const minX = low(center.x), minZ = low(center.z);
  return { minX, maxX: minX + 127, minZ, maxZ: minZ + 127 };
}

type RegionEntry = { signature: string; checkedAt: number; slots: number[] };
type Options = { now?: () => number; maxEntries?: number; refreshMs?: number; checkpoint?: { file: string; sourceRoot: string } };
function missing(error: unknown) { return !!error && typeof error === "object" && "code" in error && ["ENOENT", "ENOTDIR"].includes(String(error.code)); }
function identity(info: { size: number; mtimeMs: number; ctimeMs: number; dev: number; ino: number }) {
  return `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.dev}:${info.ino}`;
}

export class SavedChunkSourceChangedError extends Error {
  readonly code = "SOURCE_CHANGED";
  constructor() { super("Saved region changed while indexing"); this.name = "SavedChunkSourceChangedError"; }
}

/** Read-only MCA location headers. Never opens Bukkit worlds, creates files, or generates terrain. */
export class SavedChunkIndex {
  private readonly cache = new Map<string, RegionEntry>();
  private readonly inflight = new Map<string, Promise<number[]>>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly refreshMs: number;
  private readonly checkpoint?: Options["checkpoint"];
  private readonly ready: Promise<void>;
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null;
  private checkpointWrite: Promise<void> = Promise.resolve();
  private checkpointDirty = false;
  private closed = false;
  constructor(options: Options = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? 512;
    this.refreshMs = options.refreshMs ?? 30_000;
    this.checkpoint = options.checkpoint;
    this.ready = this.restoreCheckpoint();
  }

  private async restoreCheckpoint() {
    if (!this.checkpoint) return;
    try {
      const info = await lstat(this.checkpoint.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) return;
      const value = JSON.parse(await readFile(this.checkpoint.file, "utf8"));
      if (value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > this.maxEntries) return;
      const entries = new Map<string, RegionEntry>();
      for (const item of value.entries) {
        if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== "string" || !path.isAbsolute(item[0])) return;
        const relative = path.relative(path.resolve(this.checkpoint.sourceRoot), item[0]), entry = item[1] as RegionEntry;
        if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
          !/^r\.-?\d+\.-?\d+\.mca$/.test(path.basename(item[0])) || !entry || typeof entry.signature !== "string" || entry.signature.length > 256 ||
          !Array.isArray(entry.slots) || entry.slots.length > 1024 || entry.slots.some((slot, index) => !Number.isInteger(slot) || slot < 0 || slot > 1023 || (index > 0 && slot <= entry.slots[index - 1]))) return;
        // Every use still stats the exact canonical MCA and compares this saved identity first.
        entries.set(item[0], { signature: entry.signature, slots: entry.slots, checkedAt: this.now() });
      }
      for (const [file, entry] of entries) this.cache.set(file, entry);
    } catch { /* A missing/partial index is rebuilt from existing MCA headers only. */ }
  }
  private changedCheckpoint() {
    if (!this.checkpoint || this.closed) return;
    this.checkpointDirty = true;
    if (!this.checkpointTimer) {
      this.checkpointTimer = setTimeout(() => { this.checkpointTimer = null; void this.flushCheckpoint(); }, 15_000);
      this.checkpointTimer.unref?.();
    }
  }
  private flushCheckpoint() {
    this.checkpointWrite = this.checkpointWrite.catch(() => {}).then(async () => {
      if (!this.checkpoint || !this.checkpointDirty) return;
      this.checkpointDirty = false;
      const bytes = JSON.stringify({ version: 1, entries: [...this.cache] });
      if (Buffer.byteLength(bytes) > 8 * 1024 * 1024) return;
      const temporary = `${this.checkpoint.file}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, bytes, { mode: 0o600 }); await rename(temporary, this.checkpoint.file); }
      catch { this.checkpointDirty = true; }
      finally { await unlink(temporary).catch(() => {}); }
    });
    return this.checkpointWrite;
  }
  async close() {
    this.closed = true;
    if (this.checkpointTimer) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = null;
    await this.ready; await Promise.allSettled([...this.inflight.values()]); await this.flushCheckpoint();
  }

  async get(directory: string, bounds: SavedChunkBounds, signal?: AbortSignal, freshSources = false): Promise<[number, number][]> {
    throwIfMapAborted(signal);
    await awaitMapTask(this.ready, signal);
    if (!validSavedChunkBounds(bounds)) throw new Error("Invalid saved chunk bounds");
    // The caller must authorize this directory first. Reject aliases even when returning cached headers.
    const canonical = await awaitMapTask(realpath(directory), signal);
    throwIfMapAborted(signal);
    if (path.relative(directory, canonical) !== "" || !(await awaitMapTask(lstat(directory), signal)).isDirectory()) throw new Error("Invalid saved chunk directory");
    throwIfMapAborted(signal);
    const regions: { x: number; z: number }[] = [];
    for (let z = Math.floor(bounds.minZ / 32); z <= Math.floor(bounds.maxZ / 32); z++) {
      for (let x = Math.floor(bounds.minX / 32); x <= Math.floor(bounds.maxX / 32); x++) regions.push({ x, z });
    }
    const chunks: [number, number][] = [];
    let next = 0;
    // Four runners avoid allocating one pending promise for every coordinate in a large view.
    await Promise.all(Array.from({ length: Math.min(4, regions.length) }, async () => {
      for (;;) {
        throwIfMapAborted(signal);
        const region = regions[next++];
        if (!region) return;
        const file = path.join(canonical, `r.${region.x}.${region.z}.mca`);
        // Coverage-bound membership must not join an I/O operation begun under an older epoch.
        const slots = await awaitMapTask(freshSources ? this.limited(() => this.read(file)) : this.region(file), signal);
        throwIfMapAborted(signal);
        for (const slot of slots) {
          const x = region.x * 32 + (slot & 31), z = region.z * 32 + (slot >>> 5);
          if (x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ) chunks.push([x, z]);
        }
      }
    }));
    return chunks.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  }

  private region(file: string): Promise<number[]> {
    const existing = this.inflight.get(file);
    if (existing) return existing;
    const operation = this.limited(() => this.read(file)).finally(() => { this.inflight.delete(file); });
    this.inflight.set(file, operation);
    return operation;
  }

  private async limited<T>(read: () => Promise<T>): Promise<T> {
    if (this.active >= 4) {
      if (this.waiting.length >= 128) throw new Error("Saved chunk index is busy");
      await new Promise<void>(resolve => this.waiting.push(resolve));
    } else this.active++;
    try { return await read(); }
    finally { const next = this.waiting.shift(); if (next) next(); else this.active--; }
  }

  private async read(file: string): Promise<number[]> {
    try {
      const before = await lstat(file);
      if (!before.isFile() || before.isSymbolicLink() || path.relative(file, await realpath(file)) !== "") {
        this.cache.delete(file); return [];
      }
      const signature = identity(before), cached = this.cache.get(file);
      if (cached && cached.signature === signature && this.now() - cached.checkedAt < this.refreshMs) {
        this.cache.delete(file); this.cache.set(file, cached); return cached.slots;
      }
      const handle = await open(file, "r");
      const slots: number[] = [];
      try {
        const start = await handle.stat();
        if (identity(start) !== signature) throw new SavedChunkSourceChangedError();
        if (start.size < 8192 || start.size > 512 * 1024 * 1024) throw new Error("Invalid saved region header");
        const header = Buffer.alloc(8192);
        if ((await handle.read(header, 0, header.length, 0)).bytesRead !== header.length) throw new Error("Truncated saved region header");
        const sectors = new Set<number>();
        for (let slot = 0; slot < 1024; slot++) {
          const offset = header.readUIntBE(slot * 4, 3), count = header[slot * 4 + 3];
          if (offset === 0 && count === 0) continue;
          if (offset < 2 || count === 0 || (offset + count) * 4096 > start.size) throw new Error("Invalid saved chunk location");
          for (let sector = offset; sector < offset + count; sector++) {
            if (sectors.has(sector)) throw new Error("Overlapping saved chunk locations");
            sectors.add(sector);
          }
          slots.push(slot);
        }
        if (identity(await handle.stat()) !== signature || identity(await lstat(file)) !== signature) throw new SavedChunkSourceChangedError();
      } catch (error) {
        this.cache.delete(file);
        if (error instanceof SavedChunkSourceChangedError) throw error;
        // A real deletion or a stable corrupt file is absent. A torn read is not evidence of
        // deletion: fail the entire listing so clients keep their last authorized manifest.
        if (missing(error)) return [];
        try {
          if (identity(await handle.stat()) !== signature || identity(await lstat(file)) !== signature) throw new SavedChunkSourceChangedError();
        } catch (changed) { if (missing(changed)) return []; throw changed; }
        return [];
      } finally { await handle.close(); }
      this.cache.delete(file);
      this.cache.set(file, { signature, slots, checkedAt: this.now() });
      while (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
      if (!cached || cached.signature !== signature) this.changedCheckpoint();
      return slots;
    } catch (error) {
      this.cache.delete(file);
      if (missing(error)) return [];
      throw error;
    }
  }
}

const shared = globalThis as typeof globalThis & { __bcMapSavedChunksV1?: SavedChunkIndex };
export const savedChunks = shared.__bcMapSavedChunksV1 ??= new SavedChunkIndex();
