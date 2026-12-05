import { createServer, type IncomingMessage } from "node:http";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { serialize } from "node:v8";
import { lstat, mkdir, readFile, realpath, rename, writeFile, unlink, rmdir } from "node:fs/promises";
import path from "node:path";
import { NativeMapStore, nativeMapCacheLimits, nativeMapPrebuildBudget } from "./store";
import { NativeMapZoneStore } from "./zone-store";
import { NativeMapPrebuilder, type PrebuildSource } from "./prebuild";
import { SavedChunkIndex, validSavedChunkBounds } from "./saved-chunks";
import { MapDirtyJournal } from "./dirty-journal";
import { parseMapDirtySnapshot } from "./dirty-chunks";
import { zoneCoordinates, validZoneCoordinate } from "./zone-mesh";
import { WorldSourceProofCache } from "./world-source-proof";
import { COMPILER_REQUEST_BYTES, COMPILER_RESPONSE_BYTES, COMPILER_SOURCE_LEASE_MS, type CompilerCommand, type CompilerCommands, type CompilerHealth } from "./compiler-protocol";

type Options = { sourceRoot: string; cacheDir: string; token: string; port: number; env?: Record<string, string | undefined>;
  backend?: { store: Pick<NativeMapStore, "get" | "artifactAssetsRevision" | "close">;
    zones: Pick<NativeMapZoneStore, "manifest" | "page" | "getMetadata" | "prepareChunk" | "nextChangedPreparation" | "enqueue" | "close"> } };
const WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const coordinate = (value: unknown): value is number => Number.isSafeInteger(value) && Math.abs(value as number) <= 1_875_000;
const encoding = (value: unknown) => value === "identity" || value === "gzip" || value === "br";
const condition = (value: unknown) => value == null || (typeof value === "string" && value.length <= 1024);

async function boundedBody(req: IncomingMessage) {
  const declared = Number(req.headers["content-length"]);
  if (req.headers["content-type"] !== "application/json" || !Number.isSafeInteger(declared) || declared < 1 || declared > COMPILER_REQUEST_BYTES) throw new Error("Invalid compiler body");
  const parts: Buffer[] = []; let size = 0;
  for await (const part of req) { size += part.length; if (size > declared) throw new Error("Large compiler body"); parts.push(part); }
  if (size !== declared) throw new Error("Incomplete compiler body");
  return JSON.parse(Buffer.concat(parts, size).toString("utf8"));
}

/** A single process owns all mutable map caches and their existing shared preparation lane. */
export async function startMapCompiler(options: Options) {
  if (!/^[a-f0-9]{64}$/.test(options.token)) throw new Error("Invalid compiler token");
  const root = await realpath(options.sourceRoot), cacheDir = path.resolve(options.cacheDir);
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  if ((await lstat(cacheDir)).isSymbolicLink() || await realpath(cacheDir) !== cacheDir) throw new Error("Invalid compiler cache directory");
  const lock = path.join(cacheDir, "compiler-owner.lock"), ownerFile = path.join(lock, "owner.json");
  try { await mkdir(lock); }
  catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
    // Fail closed for malformed locks and PID reuse; never evict an owner that could be alive.
    const lockInfo = await lstat(lock), ownerInfo = await lstat(ownerFile);
    if (!lockInfo.isDirectory() || lockInfo.isSymbolicLink() || await realpath(lock) !== lock || !ownerInfo.isFile() || ownerInfo.isSymbolicLink() || ownerInfo.size > 4096) throw new Error("Invalid map compiler owner lock");
    const owner = JSON.parse(await readFile(ownerFile, "utf8"));
    if (!Number.isInteger(owner.pid) || owner.pid <= 0) throw new Error("Unknown map compiler owner");
    try { process.kill(owner.pid, 0); throw new Error("Map compiler cache already owned"); }
    catch (probe) { if (!(probe && typeof probe === "object" && "code" in probe && probe.code === "ESRCH")) throw probe; }
    await unlink(ownerFile); await rmdir(lock); await mkdir(lock);
  }
  const startedAt = Date.now();
  await writeFile(ownerFile, JSON.stringify({ version: 1, pid: process.pid, startedAt }), { mode: 0o600 });
  const registryFile = path.join(cacheDir, "compiler-sources.json");
  let sources: PrebuildSource[] = [], sourcesAt = 0, closed = false;
  let sourceWrite: Promise<void> = Promise.resolve();
  const validateSources = async (input: unknown): Promise<PrebuildSource[]> => {
    if (!Array.isArray(input) || input.length > 4096) throw new Error("Invalid compiler sources");
    const names = new Set<string>(), dirs = new Set<string>(), result: PrebuildSource[] = [];
    for (const item of input) {
      if (!item || typeof item.name !== "string" || !WORLD.test(item.name) || typeof item.directory !== "string" || names.has(item.name) || dirs.has(item.directory)) throw new Error("Invalid compiler source");
      const expected = [path.join(root, item.name, "region"), path.join(root, "world", "dimensions", "minecraft", item.name, "region")];
      if (!expected.includes(item.directory) || await realpath(item.directory) !== item.directory || !(await lstat(item.directory)).isDirectory() || (await lstat(item.directory)).isSymbolicLink()) throw new Error("Invalid compiler source path");
      names.add(item.name); dirs.add(item.directory); result.push({ name: item.name, directory: item.directory });
    }
    return result;
  };
  try {
    const info = await lstat(registryFile);
    if (info.isFile() && !info.isSymbolicLink() && info.size <= COMPILER_REQUEST_BYTES) {
      const saved = JSON.parse(await readFile(registryFile, "utf8"));
      if (saved.version === 1 && Number.isSafeInteger(saved.at) && saved.at <= Date.now() && Date.now() - saved.at < COMPILER_SOURCE_LEASE_MS) {
        sources = await validateSources(saved.sources); sourcesAt = saved.at;
      }
    }
  } catch { /* The web publisher renews the authoritative active-world registry. */ }
  const env = options.env ?? process.env;
  const index = new SavedChunkIndex({ checkpoint: { file: path.join(cacheDir, "compiler-saved-index.json"), sourceRoot: root } });
  const coverage = new WorldSourceProofCache({ sourceRoot: root });
  const localStore = options.backend ? null : new NativeMapStore({ cacheDir, sourceRoot: root, ...nativeMapCacheLimits(env), ...nativeMapPrebuildBudget(env) });
  const store = options.backend?.store ?? localStore!;
  const zones = options.backend?.zones ?? new NativeMapZoneStore({ cacheDir, sourceRoot: root, store: localStore!, index, fusedPreparation: env.BLOCKCANVAS_MAP_FUSED_ZONES === "1", quadStorage: env.BLOCKCANVAS_MAP_QUAD_PAGES === "1" });
  const registryActive = () => sourcesAt > 0 && Date.now() - sourcesAt < COMPILER_SOURCE_LEASE_MS;
  const currentSources = () => registryActive() ? sources : [];
  const prebuilder = new NativeMapPrebuilder({ cacheDir, index, sources: async () => currentSources(),
    store: { prepare: (file, x, z) => zones.prepareChunk(path.dirname(file), x, z),
      nextChangedPreparation: directories => zones.nextChangedPreparation(directories) } });
  const dirty = new MapDirtyJournal(path.join(cacheDir, "compiler-dirty.json"));
  const health = async (): Promise<CompilerHealth> => ({ version: 1, pid: process.pid, startedAt, sources: currentSources().length, dirty: dirty.pending, plugin: dirty.plugin,
    prebuild: Object.fromEntries(currentSources().map(source => [source.name, prebuilder.status(source.name)])), assetsRevision: await store.artifactAssetsRevision() });
  const directoryAllowed = async (directory: unknown) => {
    if (typeof directory !== "string" || !currentSources().some(source => source.directory === directory) || await realpath(directory) !== directory || (await lstat(directory)).isSymbolicLink()) throw new Error("Unknown compiler source");
    return directory;
  };
  const coverageFence = (directory: string, revision: unknown) => {
    if (revision === undefined) return false;
    if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) || !coverage.matches(directory, revision)) throw Object.assign(new Error("Map source proof changed"), { code: "SOURCE_CHANGED" });
    return true;
  };
  const execute = async (command: CompilerCommand, raw: unknown, signal: AbortSignal): Promise<unknown> => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid compiler input");
    if (command === "health") return health();
    if (command === "shutdown") return { stopping: true };
    if (command === "sources") {
      const input = raw as CompilerCommands["sources"]["input"];
      // Serialize replacement and persistence so a slower earlier renewal cannot overwrite a newer one.
      const operation = sourceWrite.catch(() => {}).then(async () => {
        const next = await validateSources(input.sources), at = Date.now(), temporary = `${registryFile}.${randomUUID()}.tmp`;
        try { await writeFile(temporary, JSON.stringify({ version: 1, at, sources: next }), { mode: 0o600 }); await rename(temporary, registryFile); sources = next; sourcesAt = at; }
        finally { await unlink(temporary).catch(() => {}); }
      });
      sourceWrite = operation; await operation; return health();
    }
    if (command === "dirty") {
      if (!registryActive()) throw new Error("Compiler sources unavailable");
      const input = parseMapDirtySnapshot(raw); if (!input) throw new Error("Invalid dirty feed");
      return dirty.accept(input);
    }
    if (command === "chunks") {
      const input = raw as CompilerCommands["chunks"]["input"];
      if (!input.bounds || !validSavedChunkBounds(input.bounds)) throw new Error("Invalid compiler bounds");
      const directory = await directoryAllowed(input.directory), bound = coverageFence(directory, input.sourceRevision);
      const chunks = await index.get(directory, input.bounds, signal, bound);
      const metadata = await zones.getMetadata(directory, chunks, signal, bound);
      coverageFence(directory, input.sourceRevision);
      return { ...metadata, chunks, ...(bound ? { sourceRevision: input.sourceRevision } : {}) };
    }
    if (command === "coverage") {
      const input = raw as CompilerCommands["coverage"]["input"];
      const directory = await directoryAllowed(input.directory);
      const proof = await coverage.get(directory);
      return { ...proof, assetsRevision: await store.artifactAssetsRevision() };
    }
    if (command === "mesh") {
      const input = raw as CompilerCommands["mesh"]["input"];
      if (!coordinate(input.x) || !coordinate(input.z) || typeof input.file !== "string" || !input.options || !encoding(input.options.encoding ?? "identity") || !condition(input.options.ifNoneMatch)) throw new Error("Invalid compiler mesh");
      const directory = await directoryAllowed(path.dirname(input.file));
      if (input.file !== path.join(directory, `r.${Math.floor(input.x / 32)}.${Math.floor(input.z / 32)}.mca`)) throw new Error("Invalid compiler region");
      return store.get(input.file, input.x, input.z, input.options);
    }
    if (command === "manifest") {
      const input = raw as CompilerCommands["manifest"]["input"];
      if (input.format !== undefined && input.format !== 2 || !Array.isArray(input.zones) || input.zones.length < 1 || input.zones.length > 32 || input.zones.some(zone => !zone || !validZoneCoordinate(zone.x) || !validZoneCoordinate(zone.z))) throw new Error("Invalid compiler manifest");
      const directory = await directoryAllowed(input.directory), bound = coverageFence(directory, input.sourceRevision);
      const result = await zones.manifest(directory, input.zones, signal, input.format ?? 1, bound);
      coverageFence(directory, input.sourceRevision);
      return { ...result, ...(bound ? { sourceRevision: input.sourceRevision } : {}) };
    }
    if (command === "page") {
      const input = raw as CompilerCommands["page"]["input"];
      if (!validZoneCoordinate(input.x) || !validZoneCoordinate(input.z) || !/^[a-f0-9]{64}$/.test(input.revision) || !encoding(input.encoding) || !condition(input.ifNoneMatch)) throw new Error("Invalid compiler page");
      return zones.page(await directoryAllowed(input.directory), input.x, input.z, input.revision, input.encoding, input.ifNoneMatch);
    }
    throw new Error("Unknown compiler operation");
  };
  let active = 0, activeData = 0, dirtyTick: Promise<void> | null = null;
  const expectedAuth = Buffer.from(`Bearer ${options.token}`);
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 5000, keepAliveTimeout: 1000 }, async (req, res) => {
    const auth = Buffer.from(req.headers.authorization || "");
    if (req.socket.remoteAddress !== "127.0.0.1" || req.method !== "POST" || req.url !== "/rpc" || auth.length !== expectedAuth.length || !timingSafeEqual(auth, expectedAuth)) {
      res.writeHead(401, { Connection: "close" }); res.end(); return;
    }
    if (closed || active >= 8) { res.writeHead(503, { Connection: "close" }); res.end(); return; }
    active++; let data = false, released = false;
    const controller = new AbortController(), deadline = setTimeout(() => { controller.abort(); res.destroy(); }, 30_000);
    const release = () => { if (released) return; released = true; clearTimeout(deadline); active--; if (data) activeData--; };
    res.once("finish", release);
    res.once("close", () => { if (!res.writableFinished) controller.abort(); release(); });
    try {
      const body = await boundedBody(req);
      if (body.command === "mesh" || body.command === "page") {
        if (activeData >= 2) { res.writeHead(503); res.end(); return; } activeData++; data = true;
      }
      const output = await execute(body.command, body.input, controller.signal);
      controller.signal.throwIfAborted();
      const bytes = serialize(output);
      if (bytes.length > COMPILER_RESPONSE_BYTES) throw new Error("Compiler response too large");
      res.writeHead(200, { "Content-Type": "application/vnd.blockcanvas.compiler", "Content-Length": bytes.length, "Cache-Control": "no-store" });
      if (body.command === "shutdown") res.once("finish", () => { setImmediate(() => { void close().catch(() => { console.error("Map compiler shutdown failed"); }); }); });
      res.end(bytes);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        const code = error && typeof error === "object" && "code" in error ? error.code : "COMPILER_UNAVAILABLE";
        if (code === "DIRTY_CONFLICT") { res.writeHead(409); res.end(); }
        else {
          const bytes = serialize({ error: code === "SOURCE_CHANGED" ? "SOURCE_CHANGED" : "COMPILER_UNAVAILABLE" });
          res.writeHead(200, { "Content-Type": "application/vnd.blockcanvas.compiler", "Content-Length": bytes.length }); res.end(bytes);
        }
      }
    } finally { if (res.destroyed || res.writableFinished) release(); }
  });
  server.maxConnections = 16;
  const interval = setInterval(() => {
    if (closed || dirtyTick) return;
    dirtyTick = dirty.tick(item => {
      if (!registryActive()) return false;
      const source = currentSources().find(source => source.name === item.world);
      if (!source) return true; // Deleted/disabled worlds cannot acquire preparation work.
      const zone = zoneCoordinates(item.x, item.z);
      return zones.enqueue(source.directory, zone.zoneX, zone.zoneZ, false, true);
    }, () => prebuilder.requestSweep()).catch(() => {}).finally(() => { dirtyTick = null; });
  }, 500);
  interval.unref();
  const close = async () => {
    if (closed) return; closed = true; clearInterval(interval);
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeIdleConnections(); });
    await dirtyTick; await sourceWrite.catch(() => {});
    const failures: unknown[] = [];
    for (const stop of [() => prebuilder.close(), () => coverage.close(), () => zones.close(), () => store.close(), () => index.close(), () => dirty.close()]) {
      try { await stop(); } catch (error) { failures.push(error); }
    }
    await unlink(ownerFile); await rmdir(lock);
    if (failures.length) throw new Error("Map compiler shutdown failed");
  };
  try {
    await store.artifactAssetsRevision();
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
    if (env.BLOCKCANVAS_MAP_PREBUILD === "1") prebuilder.start();
    return { server, close, health, execute };
  } catch (error) { await close(); throw error; }
}
