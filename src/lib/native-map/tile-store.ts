import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, opendir, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Worker } from "node:worker_threads";
import { createNativeMapWorker } from "./worker-runtime";

const ENGINE = "overview-1", ID = /^[a-f0-9]{64}$/, MAX_PNG_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
type RenderedTile = { png: Buffer; modifiedAt: number; groundY: number };
export type StoredTile = ({ status: "ready" } & RenderedTile) | { status: "queued" | "busy" | "missing" | "error" };
type RecordEntry = {
  version: 1; id: string; regionFile: string; revision: string; modifiedAt: number; groundY: number;
  bytes: number; payloadHash?: string; updatedAt: number; lastAccess: number;
  state: "ready" | "queued" | "error"; retryAt?: number;
};
type Render = (entry: Pick<RecordEntry, "id" | "regionFile">) => Promise<RenderedTile>;
export type SurfaceStoreFormat = {
  engine: string; extension: ".png" | ".bct"; kind: "tile" | "terrain"; maxPayloadBytes: number;
  validate: (bytes: Buffer, regionFile: string) => boolean;
  setModifiedAt?: (bytes: Buffer, modifiedAt: number) => void;
};
type Options = { sourceRoot: string; cacheDir: string; render?: Render; maxEntries?: number; maxBytes?: number; maxQueue?: number; format?: SurfaceStoreFormat };
const codeOf = (error: unknown) => error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "RENDER_FAILED";
const failure = (code: string) => Object.assign(new Error(code), { code });
const stamp = (info: Stats) => [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

async function sourceFile(sourceRoot: string, file: string) {
  const name = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(path.basename(file));
  if (!name || !name.slice(1).every(n => Number.isSafeInteger(Number(n)) && Math.abs(Number(n)) <= 60_000) ||
    path.basename(file) !== `r.${Number(name[1])}.${Number(name[2])}.mca`) throw failure("INVALID_REGION");
  const [root, resolved] = await Promise.all([realpath(sourceRoot), realpath(file)]);
  const relative = path.relative(root, resolved);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
    path.relative(path.resolve(file), resolved) !== "") throw failure("INVALID_REGION");
  const info = await lstat(resolved);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 8192 || info.size > 512 * 1024 * 1024) throw failure("INVALID_REGION");
  return { file: resolved, info, x: Number(name[1]), z: Number(name[2]) };
}

/** Only metadata is read in Next. Include every MCC in this region, including creations/deletions. */
async function regionRevision(sourceRoot: string, file: string, engine: string) {
  const source = await sourceFile(sourceRoot, file), external: string[] = [];
  let modifiedAt = source.info.mtimeMs;
  const directory = await opendir(path.dirname(source.file));
  for await (const entry of directory) {
    const match = /^c\.(-?\d+)\.(-?\d+)\.mcc$/.exec(entry.name);
    if (!match) continue;
    const x = Number(match[1]), z = Number(match[2]);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(z) || Math.floor(x / 32) !== source.x || Math.floor(z / 32) !== source.z) continue;
    if (entry.name !== `c.${x}.${z}.mcc` || external.length >= 1024) throw failure("INVALID_CHUNK");
    const info = await lstat(path.join(path.dirname(source.file), entry.name));
    if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 16 * 1024 * 1024) throw failure("INVALID_CHUNK");
    external.push(`${entry.name}:${stamp(info)}`); modifiedAt = Math.max(modifiedAt, info.mtimeMs);
  }
  const after = await sourceFile(sourceRoot, file);
  if (stamp(source.info) !== stamp(after.info)) throw failure("SOURCE_CHANGED");
  return { revision: hash(`${engine}\0${stamp(source.info)}\0${external.sort().join("\0")}`), modifiedAt };
}

function validPNG(png: Buffer) {
  return png.length >= 45 && png.length <= MAX_PNG_BYTES && png.subarray(0, 8).equals(PNG_SIGNATURE) &&
    png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR" &&
    png.readUInt32BE(16) === 512 && png.readUInt32BE(20) === 512 && png.toString("ascii", png.length - 8, png.length - 4) === "IEND";
}

class TileWorker {
  private worker: Worker | null = null;
  constructor(private readonly kind: "tile" | "terrain") {}
  async render(entry: Parameters<Render>[0]): Promise<RenderedTile> {
    if (!this.worker) {
      const created = createNativeMapWorker();
      this.worker = created;
      const invalidate = () => { if (this.worker === created) this.worker = null; };
      created.on("error", invalidate); created.on("exit", invalidate);
    }
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timeout); worker.off("message", onMessage); worker.off("error", onError); worker.off("exit", onExit); };
      const fail = (code: string) => { cleanup(); if (this.worker === worker) this.worker = null; void worker.terminate(); reject(failure(code)); };
      const onError = () => fail("WORKER_FAILED"), onExit = () => fail("WORKER_EXITED");
      const onMessage = (message: { id: string; ok: boolean; png?: Uint8Array; bytes?: Uint8Array; modifiedAt?: number; groundY?: number; code?: string }) => {
        if (message.id !== entry.id) return;
        cleanup();
        const payload = this.kind === "terrain" ? message.bytes : message.png;
        if (message.ok && payload && Number.isFinite(message.modifiedAt) && Number.isFinite(message.groundY)) {
          resolve({ png: Buffer.from(payload), modifiedAt: message.modifiedAt!, groundY: message.groundY! });
        } else reject(failure(message.code || "RENDER_FAILED"));
      };
      const timeout = setTimeout(() => fail("WORKER_TIMEOUT"), 30_000);
      worker.once("error", onError); worker.once("exit", onExit); worker.on("message", onMessage);
      worker.postMessage({ ...entry, kind: this.kind }); worker.unref();
    });
  }
  async close() { const worker = this.worker; this.worker = null; if (worker) await worker.terminate(); }
}

/** Single-process private surface cache. The terrain adapter shares its queue and revision checks.
 * The historical png payload field remains unchanged for existing tile API callers. */
export class NativeTileStore {
  private readonly entries = new Map<string, RecordEntry>();
  private readonly checks = new Map<string, Promise<StoredTile>>();
  private readonly pending = new Set<string>();
  private readonly evicting = new Set<string>();
  private readonly queue: RecordEntry[] = [];
  private readonly worker: TileWorker;
  private readonly format: SurfaceStoreFormat;
  private readonly ready: Promise<void>;
  private active: Promise<void> | null = null;
  private pruning: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly limit: number;
  private readonly byteLimit: number;
  private readonly queueLimit: number;
  private readonly render: Render;
  constructor(private readonly options: Options) {
    this.format = options.format ?? { engine: ENGINE, extension: ".png", kind: "tile", maxPayloadBytes: MAX_PNG_BYTES, validate: validPNG };
    this.worker = new TileWorker(this.format.kind);
    this.limit = Math.max(1, Math.min(64, options.maxEntries ?? 64));
    this.byteLimit = Math.max(1, Math.min(32 * 1024 * 1024, options.maxBytes ?? 32 * 1024 * 1024));
    this.queueLimit = Math.max(1, Math.min(16, options.maxQueue ?? 16));
    this.render = options.render ?? (entry => this.worker.render(entry));
    this.ready = this.restore();
  }
  private key(file: string) { return hash(`${this.format.engine}\0${path.resolve(file)}`); }
  private file(id: string, suffix: string) { if (!ID.test(id)) throw failure("INVALID_KEY"); return path.join(this.options.cacheDir, `${id}${suffix}`); }
  private async atomic(file: string, data: Buffer | string) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, data, { mode: 0o600 }); await rename(temporary, file); }
    finally { await unlink(temporary).catch(() => {}); }
  }
  private save(entry: RecordEntry) { return this.atomic(this.file(entry.id, ".json"), JSON.stringify(entry)); }
  private async removeFiles(id: string) { await Promise.all([".json", this.format.extension].map(suffix => unlink(this.file(id, suffix)).catch(() => {}))); }
  private async restore() {
    await mkdir(this.options.cacheDir, { recursive: true, mode: 0o700 });
    const files = await readdir(this.options.cacheDir);
    for (const file of files) {
      if (/^[a-f0-9]{64}\.(?:json|png|bct)\.[a-f0-9-]{36}\.tmp$/.test(file)) { await unlink(path.join(this.options.cacheDir, file)).catch(() => {}); continue; }
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const id = file.slice(0, 64);
      try {
        const info = await lstat(this.file(id, ".json"));
        if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw failure("INVALID_METADATA");
        const raw = await readFile(this.file(id, ".json")); if (raw.length > 4096) throw failure("INVALID_METADATA");
        const entry: RecordEntry = JSON.parse(raw.toString("utf8"));
        if (entry.version !== 1 || entry.id !== id || typeof entry.regionFile !== "string" || !ID.test(entry.revision) ||
          !["ready", "queued", "error"].includes(entry.state) || this.key(entry.regionFile) !== id ||
          ![entry.bytes, entry.modifiedAt, entry.lastAccess, entry.updatedAt].every(n => Number.isFinite(n) && n >= 0) ||
          entry.bytes > this.format.maxPayloadBytes || !Number.isFinite(entry.groundY) || Math.abs(entry.groundY) > 4096 ||
          (entry.state === "ready" && (!entry.payloadHash || !ID.test(entry.payloadHash)))) throw failure("INVALID_METADATA");
        await sourceFile(this.options.sourceRoot, entry.regionFile);
        if (this.entries.size >= this.limit || (entry.state === "queued" && this.pending.size >= this.queueLimit)) { await this.removeFiles(id); continue; }
        this.entries.set(id, entry);
        if (entry.state === "queued") { this.pending.add(id); this.queue.push(entry); }
      } catch { await this.removeFiles(id); }
    }
    for (const file of files) if (file.length === 64 + this.format.extension.length && file.endsWith(this.format.extension) && ID.test(file.slice(0, 64)) && !this.entries.has(file.slice(0, 64))) await unlink(path.join(this.options.cacheDir, file)).catch(() => {});
    await this.prune(); this.pump();
  }
  private prune() {
    const operation = this.pruning.catch(() => {}).then(async () => {
      let bytes = [...this.entries.values()].reduce((sum, entry) => sum + entry.bytes, 0);
      for (const entry of [...this.entries.values()].sort((a, b) => a.lastAccess - b.lastAccess)) {
        if (this.entries.size <= this.limit && bytes <= this.byteLimit) break;
        if (this.pending.has(entry.id) || this.entries.get(entry.id) !== entry) continue;
        this.evicting.add(entry.id); this.entries.delete(entry.id); bytes -= entry.bytes;
        try { await this.removeFiles(entry.id); } finally { this.evicting.delete(entry.id); }
      }
    });
    this.pruning = operation; return operation;
  }
  private pump() {
    if (this.closed || this.active) return;
    const entry = this.queue.shift(); if (!entry) return;
    this.active = this.process(entry).finally(() => { this.pending.delete(entry.id); this.active = null; this.pump(); });
  }
  private async process(entry: RecordEntry) {
    try {
      const before = await regionRevision(this.options.sourceRoot, entry.regionFile, this.format.engine);
      const tile = await this.render(entry);
      const after = await regionRevision(this.options.sourceRoot, entry.regionFile, this.format.engine);
      if (before.revision !== after.revision) throw failure("SOURCE_CHANGED");
      if (!this.format.validate(tile.png, entry.regionFile) || tile.png.length > this.byteLimit || !Number.isFinite(tile.groundY) || Math.abs(tile.groundY) > 4096) throw failure("INVALID_TILE");
      this.format.setModifiedAt?.(tile.png, after.modifiedAt);
      await this.atomic(this.file(entry.id, this.format.extension), tile.png);
      Object.assign(entry, { state: "ready", ...after, groundY: tile.groundY, bytes: tile.png.length, payloadHash: hash(tile.png), updatedAt: Date.now(), retryAt: undefined });
      await this.save(entry);
    } catch (error) {
      entry.state = "error"; entry.retryAt = Date.now() + (codeOf(error) === "SOURCE_CHANGED" ? 1000 : 30_000);
      await this.save(entry).catch(() => {});
    } finally { this.pending.delete(entry.id); await this.prune().catch(() => {}); }
  }
  async get(regionFile: string): Promise<StoredTile> {
    try { await this.ready; } catch { return { status: "error" }; }
    if (this.closed) return { status: "busy" };
    const id = this.key(regionFile), existing = this.checks.get(id);
    if (existing) return existing;
    if (this.checks.size >= Math.min(this.queueLimit, 2)) return { status: "busy" };
    const check = this.inspect(id, regionFile).finally(() => this.checks.delete(id));
    this.checks.set(id, check); return check;
  }
  private async inspect(id: string, regionFile: string): Promise<StoredTile> {
    try {
      await sourceFile(this.options.sourceRoot, regionFile);
      if (this.evicting.has(id)) return { status: "busy" };
      if (this.pending.has(id)) return { status: "queued" };
      const source = await regionRevision(this.options.sourceRoot, regionFile, this.format.engine), cached = this.entries.get(id);
      if (cached) cached.lastAccess = Date.now();
      if (cached?.state === "ready" && cached.revision === source.revision) {
        try {
          const info = await lstat(this.file(id, this.format.extension));
          if (!info.isFile() || info.isSymbolicLink() || info.size !== cached.bytes || info.size > this.format.maxPayloadBytes) throw failure("INVALID_TILE");
          const png = await readFile(this.file(id, this.format.extension));
          if (this.format.validate(png, regionFile) && png.length === cached.bytes && hash(png) === cached.payloadHash) return { status: "ready", png, modifiedAt: cached.modifiedAt, groundY: cached.groundY };
        } catch { /* Regenerate an evicted or corrupt cache pair. */ }
      }
      if (cached?.state === "error" && cached.revision === source.revision && (cached.retryAt ?? 0) > Date.now()) return { status: "error" };
      if (this.pending.size >= this.queueLimit || this.evicting.has(id)) return { status: "busy" };
      const entry: RecordEntry = { version: 1, id, regionFile: path.resolve(regionFile), ...source, groundY: 64,
        bytes: cached?.bytes ?? 0, updatedAt: Date.now(), lastAccess: Date.now(), state: "queued" };
      this.entries.set(id, entry); this.pending.add(id);
      await this.prune();
      if (this.entries.size > this.limit) { this.entries.delete(id); this.pending.delete(id); return { status: "busy" }; }
      try { await this.save(entry); } catch (error) { this.entries.delete(id); this.pending.delete(id); throw error; }
      this.queue.push(entry); this.pump(); return { status: "queued" };
    } catch (error) { return { status: ["ENOENT", "ENOTDIR"].includes(codeOf(error)) ? "missing" : "error" }; }
  }
  async close() {
    this.closed = true; await this.ready.catch(() => {});
    await Promise.allSettled([...this.checks.values()]);
    if (this.active) await this.active;
    await this.pruning.catch(() => {}); await this.worker.close();
  }
}

const globals = globalThis as typeof globalThis & { __bcNativeTileStoreV1?: { root: string; store: NativeTileStore } };
export function getNativeTileStore(sourceRoot: string): NativeTileStore {
  const root = path.resolve(sourceRoot);
  if (globals.__bcNativeTileStoreV1 && globals.__bcNativeTileStoreV1.root !== root) throw failure("SOURCE_ROOT_CHANGED");
  return (globals.__bcNativeTileStoreV1 ??= { root, store: new NativeTileStore({ sourceRoot: root,
    cacheDir: path.join(path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache"), "overview"),
  }) }).store;
}
