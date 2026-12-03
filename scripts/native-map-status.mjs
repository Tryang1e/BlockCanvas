import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const METADATA_NAME = /^[a-f0-9]{64}\.json$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_METADATA_BYTES = 4096;
const MAX_DIRECTORY_ENTRIES = 10_000;
const KNOWN_ERRORS = new Set([
  "SOURCE_CHANGED", "WORKER_FAILED", "WORKER_EXITED", "WORKER_TIMEOUT", "RENDER_FAILED",
  "INVALID_REQUEST", "BUSY", "INVALID_REGION", "INVALID_CHUNK", "CHUNK_MISSING",
  "UNSUPPORTED_COMPRESSION", "MESH_TOO_LARGE", "ENOENT", "ENOTDIR", "EACCES", "EPERM", "ENOSPC", "EIO",
]);
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const finiteCount = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;

function validEntry(entry, id) {
  const textured = entry?.assetsRevision !== undefined;
  if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.version !== 1 || entry.id !== id ||
    typeof entry.revision !== "string" || !HASH.test(entry.revision) || !["ready", "queued", "error"].includes(entry.state) ||
    (textured && (typeof entry.assetsRevision !== "string" || !HASH.test(entry.assetsRevision))) ||
    typeof entry.regionFile !== "string" || !path.isAbsolute(entry.regionFile) || entry.regionFile.includes("\0") ||
    ![entry.chunkX, entry.chunkZ].every(value => Number.isInteger(value) && Math.abs(value) <= 1_875_000) ||
    ![entry.bytes, entry.modifiedAt, entry.updatedAt, entry.lastAccess].every(finiteCount) ||
    !Number.isInteger(entry.bytes) || entry.bytes > (textured ? 28_000_064 : 4_800_064) ||
    (entry.retryAt !== undefined && !finiteCount(entry.retryAt)) ||
    (entry.error !== undefined && typeof entry.error !== "string")) return false;
  if (path.basename(entry.regionFile) !== `r.${Math.floor(entry.chunkX / 32)}.${Math.floor(entry.chunkZ / 32)}.mca`) return false;
  const engine = textured ? `models-2\0${entry.assetsRevision}` : "voxel-1";
  const expected = createHash("sha256").update(`${engine}\0${path.resolve(entry.regionFile)}\0${entry.chunkX}\0${entry.chunkZ}`).digest("hex");
  return id === expected;
}

async function readMetadata(file) {
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 2 || before.size > MAX_METADATA_BYTES) return null;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameFile(before, await handle.stat())) return null;
    // Fixed allocation also bounds reads if a file changes after lstat.
    const bytes = Buffer.alloc(MAX_METADATA_BYTES + 1);
    const result = await handle.read(bytes, 0, bytes.length, 0);
    if (result.bytesRead !== before.size || !sameFile(before, await handle.stat()) || !sameFile(before, await lstat(file))) return null;
    try { return JSON.parse(bytes.toString("utf8", 0, result.bytesRead)); } catch { return null; }
  } finally { await handle.close(); }
}

/** Read-only aggregate: never follows the world paths in metadata or starts a renderer. */
export async function readNativeMapStatus(cacheDir = process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache") {
  const result = {
    version: 1, available: false, complete: true, reason: "CACHE_NOT_CREATED",
    metadata: { valid: 0, invalid: 0, unreadable: 0, ignored: 0 },
    states: { ready: 0, queued: 0, error: 0 }, recordedBytes: 0, latestUpdateAt: null,
    errors: {}, limits: { entries: 2048, bytes: 256 * 1024 * 1024, queued: 128 },
  };
  const directory = path.resolve(cacheDir);
  try {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) { result.complete = false; result.reason = "UNSAFE_CACHE_DIRECTORY"; return result; }
    result.available = true; result.reason = "OK";
    let visited = 0;
    for await (const file of await opendir(directory)) {
      if (++visited > MAX_DIRECTORY_ENTRIES) { result.complete = false; result.reason = "SCAN_LIMIT"; break; }
      if (!METADATA_NAME.test(file.name)) { result.metadata.ignored++; continue; }
      if (!file.isFile() || file.isSymbolicLink()) { result.metadata.invalid++; continue; }
      try {
        const entry = await readMetadata(path.join(directory, file.name));
        if (!validEntry(entry, file.name.slice(0, 64))) { result.metadata.invalid++; continue; }
        result.metadata.valid++; result.states[entry.state]++; result.recordedBytes += entry.bytes;
        result.latestUpdateAt = Math.max(result.latestUpdateAt ?? 0, entry.updatedAt);
        if (entry.state === "error") {
          // Unknown codes can contain paths or arbitrary text. Only a fixed vocabulary is printable.
          const code = KNOWN_ERRORS.has(entry.error) ? entry.error : "OTHER";
          result.errors[code] = (result.errors[code] ?? 0) + 1;
        }
      } catch { result.metadata.unreadable++; }
    }
  } catch (error) {
    result.complete = false;
    result.reason = error?.code === "ENOENT" ? "CACHE_NOT_CREATED" : "CACHE_UNREADABLE";
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 2) {
    console.error("Usage: node scripts/native-map-status.mjs (optional environment: BLOCKCANVAS_MAP_CACHE_DIR)");
    process.exitCode = 2;
  } else {
    const status = await readNativeMapStatus();
    console.log(JSON.stringify(status, null, 2));
    if (!["OK", "CACHE_NOT_CREATED"].includes(status.reason)) process.exitCode = 1;
  }
}
