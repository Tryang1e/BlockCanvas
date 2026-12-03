/**
 * Read-only access to tile packs written by scripts/map-extract.mjs (format: native/map-extract/README.md).
 *
 * Layout: <root>/<world>/manifest.json and <root>/<world>/r.<rx>.<rz>.bctp (one pack per 512x512-block
 * region, up to 64 tiles of 64x64 blocks). Packs are replaced atomically by rename. On Windows a rename
 * over a file that another process holds open fails (EPERM), so no handle is kept between requests:
 * each tile read opens the pack, validates the cached index against fstat of that same handle, reads
 * and closes. Index and bytes therefore always come from one file version. Region responses read the
 * pack slice by slice, reopening it for each slice and checking it is still the same file.
 * Baked far-view packs (scripts/map-lod.mjs; format: client/lod.ts) live below <root>/<world>/lod/:
 * manifest.json and <rotation>.<level>.<px>.<pz>.bclp, read the same way.
 * Only packs of regions the extraction manifest lists with tiles are served (index queries, region and
 * tile reads): a pack left behind by a region that is gone, or written before its manifest, is not part
 * of the map. A damaged pack (INVALID_PACK) is left out of index queries so the rest of the rectangle
 * still answers; the next incremental extraction rewrites it.
 * This module never authorizes anything: callers must check world access first.
 * Only node: imports (and the pure LOD format module), so it stays unit-testable without the Next.js runtime.
 */
import { createHash } from "node:crypto";
import { open, readFile, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { LOD_ENTRY, LOD_HEADER, LOD_MAX_LEVEL, LOD_PACK_UNITS, lodIndexBytes, parseLodPack } from "./client/lod";

export const TILE_BLOCKS = 64;
export const REGION_TILES = 8;
export const MAX_QUERY_SPAN = 64; // tiles per axis per index query
const PACK_HEADER = 32;
const PACK_ENTRY = 32;
const WORLD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const COORD_LIMIT = 500_000; // tiles; ±32M blocks
/** A region response carries the whole pack; larger packs (none observed above ~2.3 MiB) are refused so clients fetch single tiles. */
export const MAX_PACK_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Tile payload codec stored in pack header byte 5. */
export type TileEncoding = "br" | "gzip";
const ENCODINGS: Record<number, TileEncoding> = { 1: "br", 2: "gzip" };

/** `top`: the Y just above the tile's highest block (index entry bytes 2-3, biased by TOP_BIAS); null in packs written before it was recorded. */
export type PackEntry = { tx: number; tz: number; top: number | null; offset: number; length: number; rawLength: number; hash: string; encoding: TileEncoding };
const TOP_BIAS = 32768;
export type TileBounds = { minTx: number; maxTx: number; minTz: number; maxTz: number };
/** A pack found by an index query: `version` names its content for /region/{rx}/{rz}?v= URLs. */
export type RegionSummary = { rx: number; rz: number; version: string; tiles: number; bytes: number };
/**
 * A region pack opened for one response: its index (read and checked once), content version and size.
 * `read` returns body slices; each reopens the file (see the module comment), so a slow paced transfer
 * never holds the pack open, and fails with READ_FAILED if the file is no longer the one indexed.
 */
export type RegionPack = { version: string; encoding: TileEncoding; size: number; entries: Map<number, PackEntry>; read(offset: number, length: number): Promise<Buffer> };
export type WorldTiles = {
  world: string;
  registryHash: string;
  minY: number;
  height: number;
  /** The Y just above the highest block of any tile; null when some region does not record it (older extractions). */
  top: number | null;
  generatedAt: string | null;
  tiles: number;
  bounds: TileBounds | null;
};

/** A baked LOD pack listed by the LOD manifest: `units` images, `bytes` file size; `version` names its content. */
export type LodPackSummary = { px: number; pz: number; version: string; units: number; bytes: number };
/**
 * LOD packs of one rotation and level inside a pack rectangle. `fresh`: the bake was made from the
 * extraction the tiles come from now (otherwise its merged images may disagree with the tiles).
 */
export type LodQuery = { registryHash: string; atlasHash: string; fresh: boolean; generatedAt: string | null; packs: LodPackSummary[] };
/** A LOD pack opened for one response: header and index checked, body read in slices like RegionPack. */
export type LodPackData = { version: string; units: number; size: number; read(offset: number, length: number): Promise<Buffer> };

export class TileStoreError extends Error {
  constructor(message: string, readonly code: "INVALID_PACK" | "INVALID_MANIFEST" | "READ_FAILED" | "TOO_LARGE") { super(message); }
}

export function isValidWorldName(name: string): boolean {
  return WORLD_NAME.test(name);
}

export function isValidTileCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && Math.abs(value) <= COORD_LIMIT;
}

/** Parses "-12" style path/query integers strictly (no exponents, spaces, or leading zeros). */
export function parseTileCoordinate(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !/^-?(?:0|[1-9]\d{0,6})$/.test(value)) return null;
  const number = Number(value);
  return isValidTileCoordinate(number) ? number : null;
}

/** Region coordinates use the tile syntax; the region's tiles must stay within the tile coordinate limit. */
export function parseRegionCoordinate(value: string | null | undefined): number | null {
  const number = parseTileCoordinate(value);
  return number !== null && isValidTileCoordinate(number * REGION_TILES) ? number : null;
}

export function isValidTileHash(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

/** Quarter-turn rotation 0..3 of a LOD path/query, strictly one digit. */
export function parseLodRotation(value: string | null | undefined): number | null {
  return typeof value === "string" && /^[0-3]$/.test(value) ? Number(value) : null;
}

/** LOD level 0..LOD_MAX_LEVEL, strictly one digit. */
export function parseLodLevel(value: string | null | undefined): number | null {
  return typeof value === "string" && /^\d$/.test(value) && Number(value) <= LOD_MAX_LEVEL ? Number(value) : null;
}

/**
 * Stamp of an extraction (its manifest.json): every region's stamp and tile count plus the settings
 * that shape every tile. scripts/map-lod.mjs records the stamp it baked from; a LOD whose stamp differs
 * from the current manifest's is stale until the next bake. Manifests written by the current extractor
 * carry their own `stamp` (which also covers the extractor code and each pack's content); this
 * computation stands in for manifests written before it did.
 */
export function manifestStampOf(manifest: Record<string, unknown>): string {
  return typeof manifest.stamp === "string" && /^[0-9a-f]{24}$/.test(manifest.stamp) ? manifest.stamp : extractionStamp(manifest);
}

/** The stamp older manifests (without their own `stamp`) are known by; see manifestStampOf. */
export function extractionStamp(manifest: Record<string, unknown>): string {
  const regions = manifest.regions && typeof manifest.regions === "object" ? manifest.regions as Record<string, { stamp?: unknown; tiles?: unknown } | null> : {};
  const hash = createHash("sha256").update(`${String(manifest.registryHash)}|${String(manifest.sections)}|${String(manifest.minSection)}`);
  for (const key of Object.keys(regions).sort()) hash.update(`;${key}=${String(regions[key]?.stamp)}/${String(regions[key]?.tiles)}`);
  return hash.digest("hex").slice(0, 24);
}

function isMissing(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** Parses and validates a pack header + index (bytes may contain more than the index). */
export function parsePackIndex(buf: Buffer, fileSize: number, rx: number, rz: number): Map<number, PackEntry> {
  if (buf.length < PACK_HEADER || buf.toString("ascii", 0, 4) !== "BCTP" || buf[4] !== 1 || !ENCODINGS[buf[5]]) throw new TileStoreError("Not a BCTP v1 pack", "INVALID_PACK");
  const encoding = ENCODINGS[buf[5]];
  const count = buf.readUInt16LE(6), entrySize = buf.readUInt16LE(16);
  if (count > REGION_TILES * REGION_TILES || entrySize !== PACK_ENTRY || buf.readInt32LE(8) !== rx || buf.readInt32LE(12) !== rz) throw new TileStoreError("Pack header mismatch", "INVALID_PACK");
  const indexEnd = PACK_HEADER + count * PACK_ENTRY;
  if (buf.length < indexEnd || fileSize < indexEnd) throw new TileStoreError("Truncated pack index", "INVALID_PACK");
  const entries = new Map<number, PackEntry>();
  for (let i = 0; i < count; i++) {
    const e = PACK_HEADER + i * PACK_ENTRY, lx = buf[e], lz = buf[e + 1];
    const offset = buf.readUInt32LE(e + 4), length = buf.readUInt32LE(e + 8), rawLength = buf.readUInt32LE(e + 12);
    if (lx >= REGION_TILES || lz >= REGION_TILES || length === 0 || offset < indexEnd || offset + length > fileSize || rawLength === 0 || rawLength > 64 * 1024 * 1024) {
      throw new TileStoreError("Invalid pack entry", "INVALID_PACK");
    }
    const local = lz * REGION_TILES + lx;
    if (entries.has(local)) throw new TileStoreError("Duplicate pack entry", "INVALID_PACK");
    const top = buf.readUInt16LE(e + 2);
    entries.set(local, { tx: rx * REGION_TILES + lx, tz: rz * REGION_TILES + lz, top: top ? top - TOP_BIAS : null, offset, length, rawLength, hash: buf.toString("hex", e + 16, e + 32), encoding });
  }
  return entries;
}

/**
 * Content version of a pack: a hash of its header and index (codec, registry, and each entry's place,
 * sizes and tile hash). Region URLs carry it the way tile URLs carry the tile hash.
 */
export function packVersion(index: Buffer): string {
  return createHash("sha256").update(index).digest("hex").slice(0, 32);
}

type IndexCacheEntry = { size: number; mtimeMs: number; checkedAt: number; entries: Map<number, PackEntry> | null; version: string | null };
type RegionIndex = { entries: Map<number, PackEntry>; version: string; size: number };
/** `regions`: "rx,rz" of every region the manifest lists with tiles; index queries look at those only. */
type ManifestEntry = { mtimeMs: number; size: number; checkedAt: number; value: WorldTiles | null; stamp: string | null; regions: Set<string> };
type FileIdentity = { size: number; mtimeMs: number; ino: number };
/** A parsed LOD manifest: packs grouped by rotation * 8 + level. */
type LodManifest = { registryHash: string; atlasHash: string; source: string | null; generatedAt: string | null; groups: Map<number, LodPackSummary[]> };
type LodManifestEntry = { mtimeMs: number; size: number; checkedAt: number; value: LodManifest | null };

export type TilePackStoreOptions = { maxIndexes?: number; statIntervalMs?: number; maxPackBytes?: number; now?: () => number };

async function readIndex(handle: FileHandle, size: number, rx: number, rz: number): Promise<{ entries: Map<number, PackEntry>; version: string; encoding: TileEncoding }> {
  const head = Buffer.alloc(PACK_HEADER);
  if ((await handle.read(head, 0, PACK_HEADER, 0)).bytesRead !== PACK_HEADER) throw new TileStoreError("Truncated pack", "INVALID_PACK");
  const count = head.readUInt16LE(6), buf = Buffer.alloc(PACK_HEADER + Math.min(count, REGION_TILES * REGION_TILES) * PACK_ENTRY);
  head.copy(buf);
  if (buf.length > PACK_HEADER) await handle.read(buf, PACK_HEADER, buf.length - PACK_HEADER, PACK_HEADER);
  const entries = parsePackIndex(buf, size, rx, rz); // validates the codec byte too
  return { entries, version: packVersion(buf), encoding: ENCODINGS[buf[5]] };
}

/** `length` bytes from `offset`, or READ_FAILED when the file ends first. */
async function readRange(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  for (let at = 0; at < length;) {
    const { bytesRead } = await handle.read(bytes, at, length - at, offset + at);
    if (!bytesRead) throw new TileStoreError("Short pack read", "READ_FAILED");
    at += bytesRead;
  }
  return bytes;
}

/**
 * Body slices of a pack checked earlier. Each slice opens the file afresh (no handle is held between
 * slices: see the module comment) and fails with READ_FAILED once the file is not that one any more,
 * so a response never mixes two versions of a pack.
 */
function sliceReader(file: string, identity: FileIdentity): (offset: number, length: number) => Promise<Buffer> {
  return async (offset, length) => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > identity.size) throw new RangeError("Pack slice out of range");
    let handle: FileHandle;
    try { handle = await open(file, "r"); }
    catch (error) { throw new TileStoreError(isMissing(error) ? "Pack removed during transfer" : "Pack read failed", "READ_FAILED"); }
    try {
      const now = await handle.stat();
      if (now.ino !== identity.ino || now.size !== identity.size || now.mtimeMs !== identity.mtimeMs) throw new TileStoreError("Pack replaced during transfer", "READ_FAILED");
      return await readRange(handle, offset, length);
    } finally { await handle.close(); }
  };
}

export class TilePackStore {
  readonly root: string;
  private readonly indexes = new Map<string, IndexCacheEntry>();
  private readonly manifests = new Map<string, ManifestEntry>();
  private readonly lodManifests = new Map<string, LodManifestEntry>();
  private readonly maxIndexes: number;
  private readonly statIntervalMs: number;
  private readonly maxPackBytes: number;
  private readonly now: () => number;

  constructor(root: string, options: TilePackStoreOptions = {}) {
    this.root = path.resolve(root);
    this.maxIndexes = options.maxIndexes ?? 4096;
    this.statIntervalMs = options.statIntervalMs ?? 1000;
    this.maxPackBytes = options.maxPackBytes ?? MAX_PACK_RESPONSE_BYTES;
    this.now = options.now ?? Date.now;
  }

  private worldDir(world: string): string {
    if (!isValidWorldName(world)) throw new TileStoreError("Invalid world name", "READ_FAILED");
    return path.join(this.root, world);
  }

  private packPath(world: string, rx: number, rz: number): string {
    return path.join(this.worldDir(world), `r.${rx}.${rz}.bctp`);
  }

  /** World summary from manifest.json (re-read when the file changes); null when the world has no tiles. */
  async world(world: string): Promise<WorldTiles | null> {
    return (await this.extraction(world)).value;
  }

  /** The cached extraction manifest of a world: its summary and stamp (extractionStamp). */
  private async extraction(world: string): Promise<ManifestEntry> {
    const file = path.join(this.worldDir(world), "manifest.json");
    const now = this.now(), cached = this.manifests.get(world);
    if (cached && now - cached.checkedAt < this.statIntervalMs) return cached;
    let info;
    try { info = await stat(file); } catch (error) {
      if (!isMissing(error)) throw error;
      const missing: ManifestEntry = { mtimeMs: 0, size: 0, checkedAt: now, value: null, stamp: null, regions: new Set() };
      this.manifests.set(world, missing);
      return missing;
    }
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) { cached.checkedAt = now; return cached; }
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new TileStoreError("Invalid manifest file", "INVALID_MANIFEST");
    let raw: unknown;
    try { raw = JSON.parse(await readFile(file, "utf8")); } catch { throw new TileStoreError("Unreadable manifest", "INVALID_MANIFEST"); }
    const { value, regions } = summarizeManifest(world, raw);
    const entry: ManifestEntry = { mtimeMs: info.mtimeMs, size: info.size, checkedAt: now, value, stamp: manifestStampOf(raw as Record<string, unknown>), regions };
    this.manifests.set(world, entry);
    return entry;
  }

  /** The LOD manifest of a world (re-read when the file changes); null when the world has no bake. */
  private async lodManifest(world: string): Promise<LodManifest | null> {
    const file = path.join(this.worldDir(world), "lod", "manifest.json");
    const now = this.now(), cached = this.lodManifests.get(world);
    if (cached && now - cached.checkedAt < this.statIntervalMs) return cached.value;
    let info;
    try { info = await stat(file); } catch (error) {
      if (!isMissing(error)) throw error;
      this.lodManifests.set(world, { mtimeMs: 0, size: 0, checkedAt: now, value: null });
      return null;
    }
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) { cached.checkedAt = now; return cached.value; }
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new TileStoreError("Invalid LOD manifest file", "INVALID_MANIFEST");
    let raw: unknown;
    try { raw = JSON.parse(await readFile(file, "utf8")); } catch { throw new TileStoreError("Unreadable LOD manifest", "INVALID_MANIFEST"); }
    const value = parseLodManifest(raw);
    this.lodManifests.set(world, { mtimeMs: info.mtimeMs, size: info.size, checkedAt: now, value });
    return value;
  }

  /**
   * Baked LOD packs of one rotation and level inside the inclusive pack rectangle (bounded by
   * MAX_QUERY_SPAN), with the bake's asset hashes and whether it matches the current extraction;
   * null when the world has no bake (or no tiles).
   */
  async lodQuery(world: string, rotation: number, level: number, x0: number, z0: number, x1: number, z1: number): Promise<LodQuery | null> {
    if (![x0, z0, x1, z1].every(v => isValidTileCoordinate(v * REGION_TILES)) || x1 < x0 || z1 < z0 || x1 - x0 >= MAX_QUERY_SPAN || z1 - z0 >= MAX_QUERY_SPAN ||
      !Number.isInteger(rotation) || rotation < 0 || rotation > 3 || !Number.isInteger(level) || level < 0 || level > LOD_MAX_LEVEL) {
      throw new RangeError("Invalid LOD rectangle");
    }
    const extraction = await this.extraction(world);
    if (!extraction.value) return null;
    const manifest = await this.lodManifest(world);
    if (!manifest) return null;
    const packs = (manifest.groups.get(rotation * 8 + level) ?? []).filter(p => p.px >= x0 && p.px <= x1 && p.pz >= z0 && p.pz <= z1);
    return { registryHash: manifest.registryHash, atlasHash: manifest.atlasHash, fresh: manifest.source !== null && manifest.source === extraction.stamp, generatedAt: manifest.generatedAt, packs };
  }

  /**
   * One baked LOD pack for a response; null when it does not exist. Only its header and index are read
   * here, checked against its name and the file size (the version hashes them), so stale (409),
   * not-modified (304) and HEAD answers never read the images; the body is read slice by slice as it
   * is sent, from the same file, like region packs. Larger than maxPackBytes: TOO_LARGE.
   */
  async lodPack(world: string, rotation: number, level: number, px: number, pz: number): Promise<LodPackData | null> {
    if (!isValidTileCoordinate(px * REGION_TILES) || !isValidTileCoordinate(pz * REGION_TILES) ||
      !Number.isInteger(rotation) || rotation < 0 || rotation > 3 || !Number.isInteger(level) || level < 0 || level > LOD_MAX_LEVEL) return null;
    const file = path.join(this.worldDir(world), "lod", `${rotation}.${level}.${px}.${pz}.bclp`);
    let handle: FileHandle;
    try { handle = await open(file, "r"); } catch (error) { if (isMissing(error)) return null; throw error; }
    let index: Buffer, units: number, identity: FileIdentity;
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) throw new TileStoreError("LOD pack is not a regular file", "INVALID_PACK");
      if (opened.size > this.maxPackBytes) throw new TileStoreError("LOD pack too large for one response", "TOO_LARGE");
      if (opened.size < LOD_HEADER) throw new TileStoreError("Truncated LOD pack", "INVALID_PACK");
      const count = Math.min((await readRange(handle, 0, LOD_HEADER)).readUInt16LE(16), LOD_PACK_UNITS * LOD_PACK_UNITS);
      index = await readRange(handle, 0, Math.min(opened.size, LOD_HEADER + count * LOD_ENTRY));
      try { units = parseLodPack(index, { rotation, level, px, pz }, opened.size).entries.length; }
      catch (error) { throw new TileStoreError(error instanceof Error ? error.message : "Invalid LOD pack", "INVALID_PACK"); }
      identity = { size: opened.size, mtimeMs: opened.mtimeMs, ino: opened.ino };
    } finally { await handle.close(); }
    return { version: packVersion(index.subarray(0, lodIndexBytes(index))), units, size: identity.size, read: sliceReader(file, identity) };
  }

  /** Cached index and content version of one region pack; null when the region has no pack. */
  private async region(world: string, rx: number, rz: number): Promise<RegionIndex | null> {
    if (!isValidTileCoordinate(rx * REGION_TILES) || !isValidTileCoordinate(rz * REGION_TILES)) return null;
    const file = this.packPath(world, rx, rz), now = this.now();
    const known = (entry: IndexCacheEntry): RegionIndex | null => entry.entries && entry.version ? { entries: entry.entries, version: entry.version, size: entry.size } : null;
    const cached = this.indexes.get(file);
    if (cached && now - cached.checkedAt < this.statIntervalMs) { this.touch(this.indexes, file, cached); return known(cached); }
    let info;
    try { info = await stat(file); } catch (error) {
      if (!isMissing(error)) throw error;
      this.remember(file, { size: -1, mtimeMs: -1, checkedAt: now, entries: null, version: null });
      return null;
    }
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) { cached.checkedAt = now; this.touch(this.indexes, file, cached); return known(cached); }
    if (!info.isFile()) throw new TileStoreError("Pack is not a regular file", "INVALID_PACK");
    let handle: FileHandle;
    try { handle = await open(file, "r"); } catch (error) { if (isMissing(error)) return null; throw error; }
    try {
      const opened = await handle.stat();
      const { entries, version } = await readIndex(handle, opened.size, rx, rz);
      const entry: IndexCacheEntry = { size: opened.size, mtimeMs: opened.mtimeMs, checkedAt: now, entries, version };
      this.remember(file, entry);
      return known(entry);
    } finally { await handle.close(); }
  }

  /** Pack index of one region; null when the region has no pack. */
  async regionIndex(world: string, rx: number, rz: number): Promise<Map<number, PackEntry> | null> {
    return (await this.region(world, rx, rz))?.entries ?? null;
  }

  /** True when the extraction manifest lists region (rx, rz) with tiles (see the module comment). */
  private async listed(world: string, rx: number, rz: number): Promise<boolean> {
    return (await this.extraction(world)).regions.has(`${rx},${rz}`);
  }

  /**
   * Every tile entry inside the inclusive tile rectangle (bounded by MAX_QUERY_SPAN), plus the packs
   * holding them, both from the same cached index reads. Only regions the extraction manifest lists
   * are looked at: a rectangle outside the world costs no file access and fills no cache entries.
   * A damaged pack is left out (`damaged` counts them) rather than failing the whole rectangle.
   */
  async queryRegions(world: string, x0: number, z0: number, x1: number, z1: number): Promise<{ entries: PackEntry[]; regions: RegionSummary[]; damaged: number }> {
    if (![x0, z0, x1, z1].every(isValidTileCoordinate) || x1 < x0 || z1 < z0 || x1 - x0 >= MAX_QUERY_SPAN || z1 - z0 >= MAX_QUERY_SPAN) {
      throw new RangeError("Invalid tile rectangle");
    }
    const listed = (await this.extraction(world)).regions;
    const entries: PackEntry[] = [], regions: RegionSummary[] = [];
    let damaged = 0;
    for (let rz = Math.floor(z0 / REGION_TILES); rz <= Math.floor(z1 / REGION_TILES); rz++) {
      for (let rx = Math.floor(x0 / REGION_TILES); rx <= Math.floor(x1 / REGION_TILES); rx++) {
        if (!listed.has(`${rx},${rz}`)) continue;
        let region: RegionIndex | null;
        try { region = await this.region(world, rx, rz); }
        catch (error) { if (error instanceof TileStoreError && error.code === "INVALID_PACK") { damaged++; continue; } throw error; }
        if (!region) continue;
        let inside = 0;
        for (const entry of region.entries.values()) if (entry.tx >= x0 && entry.tx <= x1 && entry.tz >= z0 && entry.tz <= z1) { entries.push(entry); inside++; }
        if (inside) regions.push({ rx, rz, version: region.version, tiles: region.entries.size, bytes: region.size });
      }
    }
    entries.sort((a, b) => a.tz - b.tz || a.tx - b.tx);
    return { entries, regions, damaged };
  }

  /** Every tile entry inside the inclusive tile rectangle (bounded by MAX_QUERY_SPAN). */
  async query(world: string, x0: number, z0: number, x1: number, z1: number): Promise<PackEntry[]> {
    return (await this.queryRegions(world, x0, z0, x1, z1)).entries;
  }

  /**
   * The whole pack of one region (header, index and every stored tile) for a region response; null
   * when there is no pack. The index is read and checked here; the body is read slice by slice as the
   * response is paced out, so a request holds one slice in memory, not the pack (up to 16 MiB).
   * Every slice comes from the file the index was read from (same inode, size and mtime): when the
   * extractor replaces the pack mid-transfer, the next slice fails (READ_FAILED) and the response is
   * cut short rather than mixing two versions; the client then asks again and learns the new version.
   * Packs above maxPackBytes (default MAX_PACK_RESPONSE_BYTES) are refused (TOO_LARGE) so clients fall back to single tiles.
   * Regions the extraction manifest does not list answer null like missing ones.
   */
  async regionPack(world: string, rx: number, rz: number): Promise<RegionPack | null> {
    if (!isValidTileCoordinate(rx * REGION_TILES) || !isValidTileCoordinate(rz * REGION_TILES)) return null;
    if (!await this.listed(world, rx, rz)) return null;
    const file = this.packPath(world, rx, rz);
    let handle: FileHandle;
    try { handle = await open(file, "r"); } catch (error) { if (isMissing(error)) return null; throw error; }
    let index: Awaited<ReturnType<typeof readIndex>>, identity: FileIdentity;
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) throw new TileStoreError("Pack is not a regular file", "INVALID_PACK");
      if (opened.size > this.maxPackBytes) throw new TileStoreError("Pack too large for one response", "TOO_LARGE");
      index = await readIndex(handle, opened.size, rx, rz);
      identity = { size: opened.size, mtimeMs: opened.mtimeMs, ino: opened.ino };
      this.remember(file, { size: opened.size, mtimeMs: opened.mtimeMs, checkedAt: this.now(), entries: index.entries, version: index.version });
    } finally { await handle.close(); }
    return { version: index.version, encoding: index.encoding, size: identity.size, entries: index.entries, read: sliceReader(file, identity) };
  }

  /**
   * Index entry and compressed bytes of one tile. The pack is opened for this read only; the cached
   * index is reused when fstat of this very handle matches it, otherwise it is re-read from the handle.
   * Tiles of regions the extraction manifest does not list answer null like missing ones.
   */
  async tile(world: string, tx: number, tz: number): Promise<{ entry: PackEntry; bytes: Buffer } | null> {
    if (!isValidTileCoordinate(tx) || !isValidTileCoordinate(tz)) return null;
    const rx = Math.floor(tx / REGION_TILES), rz = Math.floor(tz / REGION_TILES);
    if (!await this.listed(world, rx, rz)) return null;
    const local = (tz - rz * REGION_TILES) * REGION_TILES + (tx - rx * REGION_TILES);
    const file = this.packPath(world, rx, rz);
    let handle: FileHandle;
    try { handle = await open(file, "r"); } catch (error) { if (isMissing(error)) return null; throw error; }
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) throw new TileStoreError("Pack is not a regular file", "INVALID_PACK");
      const cached = this.indexes.get(file);
      let entries = cached && cached.entries && cached.size === opened.size && cached.mtimeMs === opened.mtimeMs ? cached.entries : null;
      if (!entries) {
        const index = await readIndex(handle, opened.size, rx, rz);
        entries = index.entries;
        this.remember(file, { size: opened.size, mtimeMs: opened.mtimeMs, checkedAt: this.now(), entries, version: index.version });
      }
      const entry = entries.get(local);
      if (!entry) return null;
      const bytes = Buffer.alloc(entry.length);
      const { bytesRead } = await handle.read(bytes, 0, entry.length, entry.offset);
      if (bytesRead !== entry.length) throw new TileStoreError("Short tile read", "READ_FAILED");
      return { entry, bytes };
    } finally { await handle.close(); }
  }

  private remember(file: string, entry: IndexCacheEntry) {
    this.indexes.delete(file);
    this.indexes.set(file, entry);
    while (this.indexes.size > this.maxIndexes) this.indexes.delete(this.indexes.keys().next().value as string);
  }

  private touch<T>(map: Map<string, T>, key: string, value: T) {
    map.delete(key);
    map.set(key, value);
  }

  /** Drops cached indexes (no handles are kept open between requests). */
  async close() {
    this.indexes.clear();
    this.manifests.clear();
    this.lodManifests.clear();
  }
}

/** Validates a LOD manifest (scripts/map-lod.mjs); malformed pack entries are skipped. */
function parseLodManifest(raw: unknown): LodManifest {
  if (!raw || typeof raw !== "object") throw new TileStoreError("Invalid LOD manifest", "INVALID_MANIFEST");
  const m = raw as Record<string, unknown>;
  const hash16 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{16}$/.test(value);
  if (m.format !== 1 || !hash16(m.registryHash) || !hash16(m.atlasHash) || !m.packs || typeof m.packs !== "object") {
    throw new TileStoreError("Unsupported LOD manifest", "INVALID_MANIFEST");
  }
  const groups = new Map<number, LodPackSummary[]>();
  for (const [key, value] of Object.entries(m.packs as Record<string, unknown>)) {
    const match = /^([0-3])\.(\d)\.(-?\d{1,7})\.(-?\d{1,7})$/.exec(key);
    if (!match || !value || typeof value !== "object") continue;
    const { version, units, bytes } = value as { version?: unknown; units?: unknown; bytes?: unknown };
    const level = Number(match[2]), px = parseRegionCoordinate(match[3]), pz = parseRegionCoordinate(match[4]);
    if (level > LOD_MAX_LEVEL || px === null || pz === null || !isValidTileHash(version as string) ||
      !Number.isInteger(units) || (units as number) < 1 || (units as number) > LOD_PACK_UNITS * LOD_PACK_UNITS || !Number.isSafeInteger(bytes) || (bytes as number) <= 0) continue;
    const group = Number(match[1]) * 8 + level;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ px, pz, version: version as string, units: units as number, bytes: bytes as number });
  }
  for (const list of groups.values()) list.sort((a, b) => a.pz - b.pz || a.px - b.px);
  return {
    registryHash: m.registryHash, atlasHash: m.atlasHash,
    source: typeof m.source === "string" && /^[0-9a-f]{24}$/.test(m.source) ? m.source : null,
    generatedAt: typeof m.generatedAt === "string" ? m.generatedAt : null, groups,
  };
}

/** World summary of an extraction manifest, and "rx,rz" of each region it lists with tiles. */
function summarizeManifest(world: string, raw: unknown): { value: WorldTiles | null; regions: Set<string> } {
  if (!raw || typeof raw !== "object") throw new TileStoreError("Invalid manifest", "INVALID_MANIFEST");
  const m = raw as Record<string, unknown>;
  if (m.format !== 1 || typeof m.registryHash !== "string" || !Number.isInteger(m.sections) || !Number.isInteger(m.minSection)) {
    throw new TileStoreError("Unsupported manifest", "INVALID_MANIFEST");
  }
  const regions = m.regions && typeof m.regions === "object" ? m.regions as Record<string, unknown> : {};
  const listed = new Set<string>();
  let tiles = 0, bounds: TileBounds | null = null, top: number | null = null, topKnown = true;
  for (const [key, value] of Object.entries(regions)) {
    const match = /^(-?\d+),(-?\d+)$/.exec(key);
    const count = value && typeof value === "object" && Number.isInteger((value as { tiles?: unknown }).tiles) ? (value as { tiles: number }).tiles : 0;
    if (!match || count <= 0) continue;
    tiles += count;
    const regionTop = (value as { top?: unknown }).top;
    if (Number.isSafeInteger(regionTop)) top = Math.max(top ?? -Infinity, regionTop as number); else topKnown = false;
    const rx = Number(match[1]), rz = Number(match[2]);
    listed.add(`${rx},${rz}`);
    const next = { minTx: rx * REGION_TILES, maxTx: rx * REGION_TILES + REGION_TILES - 1, minTz: rz * REGION_TILES, maxTz: rz * REGION_TILES + REGION_TILES - 1 };
    bounds = bounds ? {
      minTx: Math.min(bounds.minTx, next.minTx), maxTx: Math.max(bounds.maxTx, next.maxTx),
      minTz: Math.min(bounds.minTz, next.minTz), maxTz: Math.max(bounds.maxTz, next.maxTz),
    } : next;
  }
  if (!tiles) return { value: null, regions: listed };
  return {
    value: {
      world, registryHash: m.registryHash, minY: (m.minSection as number) * 16, height: (m.sections as number) * 16, top: topKnown ? top : null,
      generatedAt: typeof m.generatedAt === "string" ? m.generatedAt : null, tiles, bounds,
    },
    regions: listed,
  };
}
