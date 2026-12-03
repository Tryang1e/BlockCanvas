import { createHash } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";
import { sourceIdentity, type MapSourceStamp } from "./source-stamp";

export class MapSourceError extends Error {
  constructor(public readonly code: string) { super(code); }
}
function same(a: Stats, b: Stats) { return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs; }
export async function validateMapSource(sourceRoot: string, file: string, x: number, z: number) {
  const [root, resolved] = await Promise.all([realpath(sourceRoot), realpath(file)]);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative) ||
    path.relative(path.resolve(file), resolved) !== "" || path.basename(resolved) !== `r.${Math.floor(x / 32)}.${Math.floor(z / 32)}.mca` ||
    ![x, z].every(n => Number.isInteger(n) && Math.abs(n) <= 1_875_000)) throw new MapSourceError("INVALID_REGION");
}

/** Hash this chunk's compressed bytes: saving another chunk in the MCA does not invalidate it. */
export async function chunkRevision(file: string, chunkX: number, chunkZ: number, maxPayloadBytes = 16 * 1024 * 1024): Promise<{ revision: string; modifiedAt: number; sourceStamp: MapSourceStamp }> {
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1 || maxPayloadBytes > 16 * 1024 * 1024) throw new MapSourceError("INVALID_CHECK_LIMIT");
  if (![chunkX, chunkZ].every(n => Number.isInteger(n) && Math.abs(n) <= 1_875_000) ||
    path.basename(file) !== `r.${Math.floor(chunkX / 32)}.${Math.floor(chunkZ / 32)}.mca`) throw new MapSourceError("INVALID_REGION");
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 8192 || before.size > 512 * 1024 * 1024) throw new MapSourceError("INVALID_REGION");
  const handle = await open(file, "r");
  try {
    if (!same(before, await handle.stat())) throw new MapSourceError("SOURCE_CHANGED");
    const slot = ((chunkZ % 32 + 32) % 32) * 32 + ((chunkX % 32 + 32) % 32);
    const location = Buffer.alloc(4);
    if ((await handle.read(location, 0, 4, slot * 4)).bytesRead !== 4) throw new MapSourceError("INVALID_REGION");
    const sector = location.readUIntBE(0, 3), count = location[3];
    if (!sector && !count) throw new MapSourceError("CHUNK_MISSING");
    if (sector < 2 || !count || (sector + count) * 4096 > before.size) throw new MapSourceError("INVALID_CHUNK");
    const head = Buffer.alloc(5);
    if ((await handle.read(head, 0, 5, sector * 4096)).bytesRead !== 5) throw new MapSourceError("INVALID_CHUNK");
    const length = head.readUInt32BE(0), external = (head[4] & 128) !== 0;
    if (length < (external ? 1 : 2) || length > 16 * 1024 * 1024 + 1 || length + 4 > count * 4096 || (external && length !== 1)) throw new MapSourceError("INVALID_CHUNK");
    if (![1, 2, 3].includes(head[4] & 127)) throw new MapSourceError("UNSUPPORTED_COMPRESSION");
    const digest = createHash("sha256").update(Buffer.from([head[4] & 127]));
    let modifiedAt = before.mtimeMs;
    const sourceStamp: MapSourceStamp = { region: sourceIdentity(before) };
    if (external) {
      const externalFile = path.join(path.dirname(file), `c.${chunkX}.${chunkZ}.mcc`);
      const info = await lstat(externalFile);
      if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 16 * 1024 * 1024) throw new MapSourceError("INVALID_CHUNK");
      if (info.size > maxPayloadBytes) throw new MapSourceError("SOURCE_CHECK_LIMIT");
      const ext = await open(externalFile, "r");
      try {
        if (!same(info, await ext.stat())) throw new MapSourceError("SOURCE_CHANGED");
        const body = Buffer.alloc(info.size);
        if ((await ext.read(body, 0, body.length, 0)).bytesRead !== body.length) throw new MapSourceError("SOURCE_CHANGED");
        digest.update(body);
        if (!same(info, await ext.stat()) || !same(info, await lstat(externalFile))) throw new MapSourceError("SOURCE_CHANGED");
      } finally { await ext.close(); }
      modifiedAt = Math.max(modifiedAt, info.mtimeMs);
      sourceStamp.external = sourceIdentity(info);
    } else {
      if (length - 1 > maxPayloadBytes) throw new MapSourceError("SOURCE_CHECK_LIMIT");
      const body = Buffer.alloc(length - 1);
      if ((await handle.read(body, 0, body.length, sector * 4096 + 5)).bytesRead !== body.length) throw new MapSourceError("SOURCE_CHANGED");
      digest.update(body);
    }
    if (!same(before, await handle.stat()) || !same(before, await lstat(file))) throw new MapSourceError("SOURCE_CHANGED");
    return { revision: digest.digest("hex"), modifiedAt, sourceStamp };
  } finally { await handle.close(); }
}
