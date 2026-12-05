import { lstat, mkdir, opendir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { Dir } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { SavedChunkIndex } from "./saved-chunks";
import type { NativeMapStore, PreparedMesh } from "./store";

export type PrebuildSource = { name: string; directory: string };
type Cursor = { region: string; slot: number };
type State = { source: PrebuildSource; cursor: Cursor; directory: Dir | null; seeking: boolean; chunks: [number, number][] | null; resumeAt: number; lastUsed: number; status: PrebuildWorldStatus };
export type PrebuildWorldStatus = { state: "building" | "waiting" | "capacity" | "idle" | "error"; checked: number; ready: number; lastProgressAt: number | null };
type Store = Pick<NativeMapStore, "prepare" | "nextChangedPreparation">;
type Options = { cacheDir: string; store: Store; sources: () => Promise<PrebuildSource[]>; intervalMs?: number; sweepMs?: number; refreshSourcesMs?: number; now?: () => number; index?: SavedChunkIndex;
  prepared?: (directory: string, chunkX: number, chunkZ: number) => void };
const REGION = /^r\.(-?\d{1,6})\.(-?\d{1,6})\.mca$/;
const WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const slotOf = ([x, z]: [number, number]) => ((z % 32 + 32) % 32) * 32 + ((x % 32 + 32) % 32);
const blank = (): PrebuildWorldStatus => ({ state: "waiting", checked: 0, ready: 0, lastProgressAt: null });

/** Round-robin saved-slot scanner. Every tick does bounded work and persists its place independently of viewers. */
export class NativeMapPrebuilder {
  private readonly states = new Map<string, State>();
  private readonly index: SavedChunkIndex;
  private readonly now: () => number;
  private checkpoint: Record<string, Cursor> = Object.create(null) as Record<string, Cursor>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private operation: Promise<void> | null = null;
  private initialized = false;
  private stopped = false;
  private nextSourceCheck = 0;
  private nextCheckpoint = 0;
  private position = 0;
  private maintenance = false;
  private seekingWorld: string | null = null;
  private changedTarget: { regionFile: string; chunkX: number; chunkZ: number } | null = null;
  constructor(private readonly options: Options) { this.index = options.index ?? new SavedChunkIndex(); this.now = options.now ?? Date.now; }

  start() { if (!this.stopped && !this.timer && !this.operation) this.schedule(0); }
  private schedule(ms = this.options.intervalMs ?? 200) {
    if (this.stopped) return;
    this.timer = setTimeout(() => { this.timer = null; void this.tick().finally(() => this.schedule()); }, ms);
    this.timer.unref?.();
  }
  status(world: string): PrebuildWorldStatus | null { const state = this.states.get(world); return state ? { ...state.status } : null; }
  /** Resume bounded discovery after a plugin overflow/save hint without an eager world scan. */
  requestSweep() { this.nextSourceCheck = 0; for (const state of this.states.values()) state.resumeAt = 0; }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.operation) return this.operation;
    this.operation = this.step().catch(() => {
      for (const state of this.states.values()) state.status.state = "error";
    }).finally(() => { this.operation = null; });
    return this.operation;
  }

  private async initialize() {
    await mkdir(this.options.cacheDir, { recursive: true, mode: 0o700 });
    const file = path.join(this.options.cacheDir, "prebuild-state.json");
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error("Invalid prebuild checkpoint");
      const saved = JSON.parse(await readFile(file, "utf8"));
      if (saved.version !== 1 || !saved.worlds || typeof saved.worlds !== "object" || Array.isArray(saved.worlds)) throw new Error("Invalid prebuild checkpoint");
      for (const [name, raw] of Object.entries(saved.worlds).slice(0, 4096)) {
        const cursor = raw as Cursor;
        if (WORLD.test(name) && cursor && typeof cursor.region === "string" && (!cursor.region || REGION.test(cursor.region)) && Number.isInteger(cursor.slot) && cursor.slot >= 0 && cursor.slot <= 1024) this.checkpoint[name] = { region: cursor.region, slot: cursor.slot };
      }
    } catch { /* Missing/corrupt state restarts the read-only scan; completed meshes remain reusable. */ }
    this.initialized = true;
  }

  private async refreshSources() {
    const sources = await this.options.sources(), next = new Set(sources.map(source => source.name));
    for (const [name, state] of this.states) if (!next.has(name)) { await this.closeDirectory(state); this.states.delete(name); delete this.checkpoint[name]; }
    for (const source of sources) {
      if (!WORLD.test(source.name)) continue;
      const previous = this.states.get(source.name);
      if (previous?.source.directory === source.directory) continue;
      if (previous) await this.closeDirectory(previous);
      const cursor = this.checkpoint[source.name] ?? { region: "", slot: 0 };
      this.states.set(source.name, { source, cursor, directory: null, seeking: !!cursor.region, chunks: null, resumeAt: 0, lastUsed: 0, status: blank() });
    }
    this.nextSourceCheck = this.now() + (this.options.refreshSourcesMs ?? 60_000);
  }

  private async step() {
    if (!this.initialized) await this.initialize();
    if (this.now() >= this.nextSourceCheck) { this.nextSourceCheck = this.now() + 30_000; await this.refreshSources(); }
    if (this.stopped || !this.states.size) return;
    this.maintenance = !this.maintenance;
    if (this.maintenance) {
      const directories = new Set([...this.states.values()].map(state => state.source.directory));
      if (this.changedTarget && !directories.has(path.dirname(this.changedTarget.regionFile))) this.changedTarget = null;
      const changed = this.changedTarget ?? await this.options.store.nextChangedPreparation(directories);
      if (changed) {
        const state = [...this.states.values()].find(item => item.source.directory === path.dirname(changed.regionFile));
        const result = await this.options.store.prepare(changed.regionFile, changed.chunkX, changed.chunkZ);
        if (result.status === "ready" || result.status === "missing") this.options.prepared?.(path.dirname(changed.regionFile), changed.chunkX, changed.chunkZ);
        this.changedTarget = result.status === "busy" || result.status === "queued" ? changed : null;
        if (state) this.record(state, result);
        await this.persist(); return;
      }
    }
    const states = [...this.states.values()];
    const state = (this.seekingWorld && this.states.get(this.seekingWorld)) || states[this.position++ % states.length];
    if (this.now() < state.resumeAt) return;
    state.lastUsed = this.now();
    try { await this.processState(state); }
    catch { state.status.state = "error"; state.resumeAt = this.now() + 5000; state.chunks = null; await this.closeDirectory(state); state.seeking = !!state.cursor.region; this.seekingWorld = null; }
  }

  private async processState(state: State) {
    if (!state.chunks) {
      if (!state.directory) {
        if (!state.cursor.region) state.status.state = "building";
        const opened = [...this.states.values()].filter(item => item.directory);
        if (opened.length >= 32) {
          const oldest = opened.sort((a, b) => a.lastUsed - b.lastUsed)[0];
          await this.closeDirectory(oldest); oldest.seeking = !!oldest.cursor.region;
        }
        state.directory = await opendir(state.source.directory);
        if (state.seeking) this.seekingWorld = state.source.name;
      }
      // Re-seeking after restart and discovering new region files is spread across ticks.
      for (let scanned = 0; scanned < 32; scanned++) {
        const entry = await state.directory.read();
        if (!entry) {
          const wasSeeking = state.seeking;
          await this.closeDirectory(state); state.cursor = { region: "", slot: 0 }; state.seeking = false;
          this.seekingWorld = null;
          state.resumeAt = wasSeeking ? 0 : this.now() + (this.options.sweepMs ?? 30_000);
          if (state.status.state !== "capacity") state.status.state = "idle";
          await this.persist(true); return;
        }
        const match = REGION.exec(entry.name);
        if (!entry.isFile() || !match) continue;
        const rx = Number(match[1]), rz = Number(match[2]);
        const bounds = { minX: Math.max(-1_875_000, rx * 32), maxX: Math.min(1_875_000, rx * 32 + 31), minZ: Math.max(-1_875_000, rz * 32), maxZ: Math.min(1_875_000, rz * 32 + 31) };
        if (bounds.minX > bounds.maxX || bounds.minZ > bounds.maxZ) continue;
        if (state.seeking && entry.name !== state.cursor.region) continue;
        if (!state.seeking) state.cursor = { region: entry.name, slot: 0 };
        state.seeking = false;
        this.seekingWorld = null;
        state.chunks = await this.index.get(state.source.directory, bounds);
        break;
      }
      if (!state.chunks) return;
    }
    const chunk = state.chunks.find(value => slotOf(value) >= state.cursor.slot);
    if (!chunk) { state.chunks = null; state.cursor.slot = 1024; await this.persist(); return; }
    const result = await this.options.store.prepare(path.join(state.source.directory, state.cursor.region), chunk[0], chunk[1]);
    if (result.status === "ready") this.options.prepared?.(state.source.directory, chunk[0], chunk[1]);
    this.record(state, result);
    // Capacity skips new work while later cached/changed chunks still receive maintenance.
    if (result.status !== "busy" && result.status !== "queued") state.cursor.slot = slotOf(chunk) + 1;
    await this.persist();
  }

  private record(state: State, result: PreparedMesh) {
    if (result.status === "ready") { state.status.checked++; state.status.ready++; state.status.lastProgressAt = this.now(); if (state.status.state !== "capacity") state.status.state = "building"; }
    else if (result.status === "capacity") { state.status.checked++; state.status.state = "capacity"; }
    else if (result.status === "missing" || result.status === "error") { state.status.checked++; state.status.state = "error"; }
    else if (state.status.state !== "capacity") state.status.state = result.status === "busy" ? "waiting" : "building";
  }

  private async persist(force = false) {
    if (!force && this.now() < this.nextCheckpoint) return;
    const worlds = Object.fromEntries([...this.states].map(([name, state]) => [name, state.cursor]));
    const file = path.join(this.options.cacheDir, "prebuild-state.json"), temporary = `${file}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify({ version: 1, worlds }), { mode: 0o600 }); await rename(temporary, file); }
    finally { await unlink(temporary).catch(() => {}); }
    this.nextCheckpoint = this.now() + 2000;
  }
  private async closeDirectory(state: State) { const directory = state.directory; state.directory = null; if (directory) await directory.close().catch(() => {}); }
  async close() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    await this.operation;
    if (this.initialized) await this.persist(true);
    for (const state of this.states.values()) await this.closeDirectory(state);
  }
}
