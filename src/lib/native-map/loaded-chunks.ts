/** Signed snapshots of already loaded server chunks. Never loads or generates a Minecraft chunk. */
export const LOADED_CHUNKS_TTL_MS = 10_000;
export const MAX_LOADED_CHUNKS = 131_072;
export type LoadedChunkSnapshot = { startedAt: number; sequence: number; worlds: { name: string; chunks: [number, number][] }[] };
type State = { startedAt: number; sequence: number; at: number; worlds: Map<string, { chunks: [number, number][]; keys: Set<string> }> };

export function parseLoadedChunkSnapshot(input: unknown): LoadedChunkSnapshot | null {
  if (!input || typeof input !== "object") return null;
  const value = input as Record<string, unknown>;
  if (!Number.isSafeInteger(value.startedAt) || (value.startedAt as number) <= 0 ||
    !Number.isSafeInteger(value.sequence) || (value.sequence as number) < 0 ||
    !Array.isArray(value.worlds) || value.worlds.length > 512) return null;
  let total = 0;
  const names = new Set<string>(), worlds: LoadedChunkSnapshot["worlds"] = [];
  for (const raw of value.worlds) {
    if (!raw || typeof raw !== "object" || typeof raw.name !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(raw.name) ||
      names.has(raw.name) || !Array.isArray(raw.chunks) || (total += raw.chunks.length) > MAX_LOADED_CHUNKS) return null;
    names.add(raw.name);
    const keys = new Set<string>(), chunks: [number, number][] = [];
    for (const pair of raw.chunks) {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(v => Number.isInteger(v) && Math.abs(v) <= 1_875_000)) return null;
      const key = `${pair[0]},${pair[1]}`;
      if (!keys.has(key)) { keys.add(key); chunks.push([pair[0], pair[1]]); }
    }
    worlds.push({ name: raw.name, chunks });
  }
  return { startedAt: value.startedAt as number, sequence: value.sequence as number, worlds };
}

export class LoadedChunkRegistry {
  private state: State | null = null;
  private now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  update(snapshot: LoadedChunkSnapshot): boolean {
    const old = this.state;
    if (snapshot.startedAt > this.now() + 30_000 || (old && (snapshot.startedAt < old.startedAt ||
      (snapshot.startedAt === old.startedAt && snapshot.sequence <= old.sequence)))) return false;
    this.state = { startedAt: snapshot.startedAt, sequence: snapshot.sequence, at: this.now(),
      worlds: new Map(snapshot.worlds.map(world => [world.name, { chunks: world.chunks, keys: new Set(world.chunks.map(([x, z]) => `${x},${z}`)) }])) };
    return true;
  }
  get(world: string) {
    const s = this.state, available = !!s && this.now() - s.at <= LOADED_CHUNKS_TTL_MS;
    return { available, updatedAt: s?.at ?? null, chunks: available ? s!.worlds.get(world)?.chunks ?? [] : [] };
  }
  has(world: string, x: number, z: number) {
    return !!this.state && this.now() - this.state.at <= LOADED_CHUNKS_TTL_MS && this.state.worlds.get(world)?.keys.has(`${x},${z}`) === true;
  }
}
const shared = globalThis as typeof globalThis & { __bcMapLoadedChunksV1?: LoadedChunkRegistry };
export const loadedChunks = shared.__bcMapLoadedChunksV1 ??= new LoadedChunkRegistry();
