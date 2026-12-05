import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { parseMapDirtySnapshot, type MapDirtySnapshot } from "./dirty-chunks";

type Pending = { world: string; x: number; z: number; nextAt: number; expiresAt: number; attempts: number };
type State = { version: 1; startedAt: number; epoch: string; sequence: number; hash: string; overflow: boolean; pending: Pending[] };
const empty = (): State => ({ version: 1, startedAt: 0, epoch: "", sequence: 0, hash: "", overflow: false, pending: [] });
const key = (item: { world: string; x: number; z: number }) => `${item.world}:${item.x}:${item.z}`;

/** Durable hints only. All geometry publication still verifies the current saved MCA source. */
export class MapDirtyJournal {
  private state = empty();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly ready: Promise<void>;
  constructor(private readonly file: string, private readonly now = Date.now) { this.ready = this.restore(); }
  get pending() { return this.state.pending.length; }
  get plugin() { return { startedAt: this.state.startedAt, sequence: this.state.sequence }; }
  private async restore() {
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) return;
      const value = JSON.parse(await readFile(this.file, "utf8")) as State;
      if (value.version !== 1 || !Number.isSafeInteger(value.startedAt) || value.startedAt < 0 || typeof value.epoch !== "string" ||
        !Number.isSafeInteger(value.sequence) || value.sequence < 0 || typeof value.hash !== "string" || !/^(?:[a-f0-9]{64})?$/.test(value.hash) || typeof value.overflow !== "boolean" ||
        !Array.isArray(value.pending) || value.pending.length > 4096) return;
      const seen = new Set<string>();
      for (const item of value.pending) {
        if (!item || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(item.world) ||
          ![item.x, item.z].every(n => Number.isSafeInteger(n) && Math.abs(n) <= 1_875_000) ||
          ![item.nextAt, item.expiresAt, item.attempts].every(n => Number.isSafeInteger(n) && n >= 0) || item.attempts > 3 || seen.has(key(item))) return;
        seen.add(key(item));
      }
      this.state = value;
    } catch { /* Missing journal starts empty; the persisted prebuilder still performs a full bounded sweep. */ }
  }
  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.chain.catch(() => {}).then(() => this.ready).then(operation);
    this.chain = work; return work;
  }
  private async save(state: State) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(state), { mode: 0o600 }); await rename(temporary, this.file); this.state = state; }
    finally { await unlink(temporary).catch(() => {}); }
  }
  accept(input: MapDirtySnapshot) {
    return this.serialized(async () => {
      const snapshot = parseMapDirtySnapshot(input, this.now());
      if (!snapshot) throw new Error("Invalid dirty snapshot");
      const hash = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"), old = this.state;
      if (snapshot.startedAt < old.startedAt || (snapshot.startedAt === old.startedAt && old.epoch && old.epoch !== snapshot.epoch) ||
        (snapshot.epoch === old.epoch && snapshot.sequence < old.sequence)) throw Object.assign(new Error("Stale dirty snapshot"), { code: "DIRTY_CONFLICT" });
      if (snapshot.epoch === old.epoch && snapshot.sequence === old.sequence) {
        if (hash !== old.hash) throw Object.assign(new Error("Conflicting dirty snapshot"), { code: "DIRTY_CONFLICT" });
        return { accepted: true as const, duplicate: true };
      }
      const now = this.now(), pending = new Map(old.pending.filter(item => item.expiresAt > now).map(item => [key(item), item]));
      let overflow = old.overflow || snapshot.overflow;
      for (const item of snapshot.changes) {
        if (!pending.has(key(item)) && pending.size >= 4096) { overflow = true; continue; }
        pending.set(key(item), { world: item.world, x: item.x, z: item.z, nextAt: now + 2000, expiresAt: now + 10 * 60_000, attempts: 0 });
      }
      await this.save({ version: 1, startedAt: snapshot.startedAt, epoch: snapshot.epoch, sequence: snapshot.sequence, hash, overflow, pending: [...pending.values()] });
      return { accepted: true as const, duplicate: false };
    });
  }
  /** Called at most twice/second. One hint admission; no synchronous chunk reads. */
  tick(enqueue: (item: Pending) => boolean, overflow: () => void) {
    return this.serialized(async () => {
      const now = this.now(), state = { ...this.state, pending: this.state.pending.filter(item => item.expiresAt > now) };
      let changed = state.pending.length !== this.state.pending.length;
      if (state.overflow) { overflow(); state.overflow = false; changed = true; }
      const index = state.pending.findIndex(item => item.nextAt <= now);
      if (index >= 0) {
        const item = state.pending[index];
        if (enqueue(item)) {
          if (item.attempts >= 2) state.pending.splice(index, 1);
          else state.pending[index] = { ...item, attempts: item.attempts + 1, nextAt: now + (item.attempts ? 120_000 : 30_000) };
        } else state.pending[index] = { ...item, nextAt: now + 5000 };
        changed = true;
      }
      if (changed) await this.save(state);
    });
  }
  async close() { await this.ready; await this.chain.catch(() => {}); }
}
