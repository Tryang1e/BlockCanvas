// Shared host code for the tile extractor (scripts/map-extract.mjs and its workers).
// Read-only on world data. See native/map-extract/README.md for the tile and pack formats.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const FLAG = { OCCLUDING: 1, EMPTY: 2, FLUID: 4, WATERLOGGED: 8, LEAVES: 16, FALLBACK: 32, UNKNOWN: 128 };
export const TILE = 64, TILE_CHUNKS = 4, WINDOW = 6, MAX_SECTIONS = 32, SECTION_CELLS = 4096;
export const UNKNOWN_BASE = 40000;

// ---------------------------------------------------------------- registry
export function loadRegistry(file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  if (raw.format !== 1 || !Array.isArray(raw.states)) throw new Error("Unsupported tile registry");
  const count = raw.states.length;
  if (count >= UNKNOWN_BASE) throw new Error("Registry too large for the unknown-state range");
  const flags = new Uint8Array(65536), groups = new Uint16Array(65536), colors = new Uint32Array(65536).fill(0xffffffff);
  flags.set(Buffer.from(raw.flags, "base64").subarray(0, count));
  const g = Buffer.from(raw.groups, "base64"); groups.set(new Uint16Array(g.buffer.slice(g.byteOffset, g.byteOffset + count * 2)));
  const c = Buffer.from(raw.colors, "base64"); colors.set(new Uint32Array(c.buffer.slice(c.byteOffset, c.byteOffset + count * 4)));
  for (let id = UNKNOWN_BASE; id < 65536; id++) flags[id] = FLAG.OCCLUDING | FLAG.UNKNOWN;
  const idOf = new Map(raw.states.map((state, id) => [state, id]));
  return { hash: raw.registryHash, states: raw.states, flags, groups, colors, defaults: raw.defaults, idOf, assetsRevision: raw.assetsRevision };
}

/** Maps chunk palette entries (26.3 string, {"": name} or {Name, Properties}) to global state ids. */
export class PaletteMapper {
  constructor(registry) {
    this.registry = registry;
    this.cache = new Map();
    this.unknown = new Map(); // canonical -> id (>= UNKNOWN_BASE)
    this.unknownNames = [];
  }
  stateName(id) {
    return id < UNKNOWN_BASE ? this.registry.states[id] : this.unknownNames[id - UNKNOWN_BASE] ?? "minecraft:unknown";
  }
  map(entry) {
    // 26.3 palettes mix: "minecraft:stone" (default state, optionally inline "[k=v]"),
    // {"": "minecraft:stone"} (string wrapped inside a mixed list) and
    // {id: "minecraft:stone_slab", properties: {...}} for non-default states (older saves: Name/Properties).
    let name, props, key;
    if (typeof entry === "string") { key = entry; }
    else if (entry && typeof entry === "object") {
      const id = typeof entry.Name === "string" ? entry.Name : typeof entry.id === "string" ? entry.id : typeof entry[""] === "string" ? entry[""] : null;
      if (id === null) return 65535;
      const raw = entry.Properties ?? entry.properties;
      if (raw && typeof raw === "object") { name = id.includes("[") ? id.slice(0, id.indexOf("[")) : id; props = raw; key = `${id}|${JSON.stringify(raw)}`; }
      else key = id;
    }
    else return 65535;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (name === undefined) {
      const at = key.indexOf("[");
      name = at < 0 ? key : key.slice(0, at);
      props = {};
      if (at >= 0) for (const pair of key.slice(at + 1, -1).split(",")) { const eq = pair.indexOf("="); if (eq > 0) props[pair.slice(0, eq)] = pair.slice(eq + 1); }
    }
    if (!name.includes(":")) name = `minecraft:${name}`;
    const merged = { ...(this.registry.defaults[name] || {}), ...(props || {}) };
    const keys = Object.keys(merged).sort();
    const canonical = keys.length ? `${name}[${keys.map(k => `${k}=${merged[k]}`).join(",")}]` : name;
    let id = this.registry.idOf.get(canonical);
    if (id === undefined) {
      id = this.unknown.get(canonical);
      if (id === undefined) {
        id = UNKNOWN_BASE + this.unknown.size;
        if (id > 65534) id = 65535; else { this.unknown.set(canonical, id); this.unknownNames.push(canonical); }
      }
    }
    this.cache.set(key, id);
    return id;
  }
}

// ---------------------------------------------------------------- NBT (targeted)
/** Root keys read; `Level` (only its presence) marks the pre-1.18 chunk layout, which is not supported. */
const ROOT_KEYS = new Set(["Status", "sections", "yPos", "xPos", "zPos"]);
/** Payload bytes of the fixed-size tags (byte, short, int, long, float, double). */
const FIXED = [0, 1, 2, 4, 8, 4, 8];
/**
 * Reads the root keys a tile needs from chunk NBT. Every length is checked against the bytes left, and
 * lists of fixed-size values are skipped in one step: a crafted count (a list "of" 2^31 bytes) used to
 * cost seconds of CPU per chunk, and lengths past the end now throw instead of reading on.
 */
export function parseChunkNbt(buf) {
  let o = 0;
  const need = n => { if (!(n >= 0) || o + n > buf.length) throw new Error("Truncated NBT"); };
  const str = () => { need(2); const n = buf.readUInt16BE(o); o += 2; need(n); const s = buf.toString("utf8", o, o + n); o += n; return s; };
  /** A list header: element tag and count, checked so the count cannot exceed the bytes left. */
  const list = () => {
    need(5);
    const et = buf[o++], n = buf.readInt32BE(o); o += 4;
    if (n < 0) throw new Error("Negative NBT list length");
    if (n > 0) { if (et === 0 || et > 12) throw new Error(`Invalid NBT list tag ${et}`); need(n * (FIXED[et] || 1)); }
    return { et, n };
  };
  function skip(t) {
    switch (t) {
      case 1: case 2: case 3: case 4: case 5: case 6: need(FIXED[t]); o += FIXED[t]; return;
      case 7: { need(4); const n = buf.readInt32BE(o); o += 4; need(n); o += n; return; }
      case 8: { need(2); const n = buf.readUInt16BE(o); o += 2; need(n); o += n; return; }
      case 9: { const { et, n } = list(); if (FIXED[et]) { o += n * FIXED[et]; return; } for (let i = 0; i < n; i++) skip(et); return; }
      case 10: for (;;) { need(1); const tt = buf[o++]; if (tt === 0) return; str(); skip(tt); }
      case 11: { need(4); const n = buf.readInt32BE(o); o += 4; need(n * 4); o += n * 4; return; }
      case 12: { need(4); const n = buf.readInt32BE(o); o += 4; need(n * 8); o += n * 8; return; }
      default: throw new Error(`Invalid NBT tag ${t}`);
    }
  }
  function payload(t) {
    switch (t) {
      case 1: need(1); return buf.readInt8(o++);
      case 2: { need(2); const v = buf.readInt16BE(o); o += 2; return v; }
      case 3: { need(4); const v = buf.readInt32BE(o); o += 4; return v; }
      case 4: case 6: { need(8); o += 8; return 0; }
      case 5: { need(4); o += 4; return 0; }
      case 7: { need(4); const n = buf.readInt32BE(o); o += 4; need(n); const v = buf.subarray(o, o + n); o += n; return v; }
      case 8: return str();
      case 9: { const { et, n } = list(); const a = new Array(n); for (let i = 0; i < n; i++) a[i] = payload(et); return a; }
      case 10: { const obj = {}; for (;;) { need(1); const tt = buf[o++]; if (tt === 0) return obj; obj[str()] = payload(tt); } }
      case 11: { need(4); const n = buf.readInt32BE(o); o += 4; need(n * 4); o += n * 4; return null; }
      case 12: { need(4); const n = buf.readInt32BE(o); o += 4; need(n * 8); const v = buf.subarray(o, o + n * 8); o += n * 8; return v; }
      default: throw new Error(`Invalid NBT tag ${t}`);
    }
  }
  if (buf[o++] !== 10) throw new Error("NBT root is not a compound");
  str();
  const root = {};
  for (;;) {
    if (o >= buf.length) break;
    const t = buf[o++];
    if (t === 0) break;
    const name = str();
    if (ROOT_KEYS.has(name)) root[name] = payload(t);
    else { if (name === "Level") root.Level = true; skip(t); }
  }
  return root;
}

function unpack(longs, bits, count, palette, out) {
  const vpl = Math.floor(64 / bits), mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1, n = longs.length >>> 3;
  let i = 0;
  for (let li = 0; li < n && i < count; li++) {
    const hi = longs.readUInt32BE(li * 8), lo = longs.readUInt32BE(li * 8 + 4);
    for (let k = 0, off = 0; k < vpl && i < count; k++, i++, off += bits) {
      const v = off + bits <= 32 ? (lo >>> off) & mask : off >= 32 ? (hi >>> (off - 32)) & mask : ((lo >>> off) | (hi << (32 - off))) & mask;
      out[i] = v < palette.length ? palette[v] : palette[0];
    }
  }
}

/**
 * Decoded chunk: per section index s (Y = minSection + s): states (Uint16Array 4096 or a uniform id),
 * air flag, optional sky/block light (2048-byte nibble arrays) and 64 world-level biome ids.
 */
export function decodeChunk(nbt, mapper, biomeIds, minSection, sections) {
  const out = { sections: new Array(sections).fill(null), lightAny: false };
  for (const section of nbt.sections || []) {
    const s = section.Y - minSection;
    if (s < 0 || s >= sections) continue;
    const entry = { states: 0, air: true, sky: null, block: null, biomes: null };
    const bs = section.block_states;
    if (bs && Array.isArray(bs.palette) && bs.palette.length) {
      const palette = bs.palette.map(p => mapper.map(p));
      if (palette.length === 1 || !bs.data) { entry.states = palette[0]; entry.air = palette[0] === 0 || (mapper.registry.flags[palette[0]] & FLAG.EMPTY) !== 0; }
      else {
        const states = new Uint16Array(SECTION_CELLS);
        unpack(bs.data, Math.max(4, Math.ceil(Math.log2(palette.length))), SECTION_CELLS, palette, states);
        entry.states = states; entry.air = false;
      }
    }
    if (section.SkyLight?.length === 2048) { entry.sky = section.SkyLight; out.lightAny = true; }
    if (section.BlockLight?.length === 2048) { entry.block = section.BlockLight; out.lightAny = true; }
    const bio = section.biomes;
    if (bio && Array.isArray(bio.palette) && bio.palette.length) {
      const palette = bio.palette.map(p => {
        const name = typeof p === "string" ? p : typeof p?.[""] === "string" ? p[""] : "minecraft:plains";
        let id = biomeIds.get(name);
        if (id === undefined) { id = biomeIds.size < 255 ? biomeIds.size : 255; if (id < 255) biomeIds.set(name, id); }
        return id;
      });
      const biomes = new Uint8Array(64);
      if (palette.length === 1 || !bio.data) biomes.fill(palette[0]);
      else unpack(bio.data, Math.ceil(Math.log2(palette.length)), 64, palette, biomes);
      entry.biomes = biomes;
    }
    out.sections[s] = entry;
  }
  return out;
}

// ---------------------------------------------------------------- region files
/** A chunk stored in a way this reader does not decode (LZ4, or another unknown compression): retrying does not help. */
export class UnsupportedChunkError extends Error {}

export class RegionReader {
  /**
   * `stats.errors`: chunks that could not be read (I/O, a torn or damaged copy: worth reading again);
   * `stats.unsupported`: chunks in a storage format this reader does not decode. `lastError` tells the
   * caller of readChunk() which of the two the last null was ("error" | "unsupported" | null).
   */
  constructor(dir, maxHandles = 12) {
    this.dir = dir; this.headers = new Map(); this.handles = new Map(); this.maxHandles = maxHandles;
    this.stats = { reads: 0, bytes: 0, errors: 0, unsupported: 0 }; this.lastError = null;
  }
  /**
   * Forgets the region headers read so far. The game moves chunks inside a region file as it saves
   * them: an old header points at an old (or another chunk's) copy, so each region pass reads afresh.
   */
  resetHeaders() { this.headers.clear(); }
  /** Read-only handles are reused (LRU); opening a file per chunk dominated the cost on Windows. */
  async handle(rx, rz) {
    const key = `${rx},${rz}`;
    let fh = this.handles.get(key);
    if (fh) { this.handles.delete(key); this.handles.set(key, fh); return fh; }
    fh = await open(`${this.dir}/r.${rx}.${rz}.mca`, "r");
    this.handles.set(key, fh);
    if (this.handles.size > this.maxHandles) { const [oldKey, old] = this.handles.entries().next().value; this.handles.delete(oldKey); await old.close(); }
    return fh;
  }
  async close() { for (const fh of this.handles.values()) await fh.close(); this.handles.clear(); }
  async header(rx, rz) {
    const key = `${rx},${rz}`;
    if (this.headers.has(key)) return this.headers.get(key);
    let value = null;
    try {
      const fh = await open(`${this.dir}/r.${rx}.${rz}.mca`, "r");
      try { const b = Buffer.alloc(8192); const { bytesRead } = await fh.read(b, 0, 8192, 0); if (bytesRead === 8192) value = b; } finally { await fh.close(); }
    } catch { /* missing region = no chunks */ }
    this.headers.set(key, value);
    return value;
  }
  async hasChunk(cx, cz) {
    const h = await this.header(Math.floor(cx / 32), Math.floor(cz / 32));
    if (!h) return false;
    const e = h.readUInt32BE(((((cz % 32) + 32) % 32) * 32 + (((cx % 32) + 32) % 32)) * 4);
    return (e >>> 8) !== 0 && (e & 255) !== 0;
  }
  /** Returns the inflated chunk NBT, or null when the chunk is not saved / unreadable (see lastError). */
  async readChunk(cx, cz) {
    this.lastError = null;
    const rx = Math.floor(cx / 32), rz = Math.floor(cz / 32), h = await this.header(rx, rz);
    if (!h) return null;
    const e = h.readUInt32BE(((((cz % 32) + 32) % 32) * 32 + (((cx % 32) + 32) % 32)) * 4);
    const sector = e >>> 8, count = e & 255;
    if (!sector || !count) return null;
    try {
      const fh = await this.handle(rx, rz);
      const body = Buffer.alloc(count * 4096);
      const { bytesRead } = await fh.read(body, 0, body.length, sector * 4096);
      if (bytesRead < 5) throw new Error("short read");
      const length = body.readUInt32BE(0), compression = body[4];
      if (compression & 128) {
        const ext = await open(`${this.dir}/c.${cx}.${cz}.mcc`, "r");
        try { const data = await ext.readFile(); this.stats.bytes += data.length; return inflate(data, compression & 127); } finally { await ext.close(); }
      }
      if (length < 2 || length + 4 > bytesRead) throw new Error("bad length");
      this.stats.reads++; this.stats.bytes += length;
      return inflate(body.subarray(5, 4 + length), compression);
    } catch (error) {
      if (error instanceof UnsupportedChunkError) { this.stats.unsupported++; this.lastError = "unsupported"; }
      else { this.stats.errors++; this.lastError = "error"; }
      return null;
    }
  }
}

function inflate(data, compression) {
  if (compression === 2) return zlib.inflateSync(data);
  if (compression === 1) return zlib.gunzipSync(data);
  if (compression === 3) return data;
  // 4 is LZ4 (region-file-compression=lz4); custom (127) and anything else are not decoded here.
  throw new UnsupportedChunkError(`Unsupported chunk compression ${compression}`);
}

// ---------------------------------------------------------------- WASM core
export class ExtractorCore {
  constructor(wasmBytes, registry) {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes));
    const x = this.x = instance.exports;
    // ABI 1 cores write records only; ABI 2 cores also list per-face lights (encodeTile faceLights).
    this.abi = x.mx_abi();
    if ((this.abi !== 1 && this.abi !== 2) || x.mx_limits(0) !== MAX_SECTIONS || x.mx_limits(2) !== WINDOW || x.mx_limits(3) !== TILE) throw new Error("Map extractor ABI mismatch");
    const mem = x.memory.buffer, p = kind => x.mx_ptr(kind);
    this.outCap = x.mx_limits(1);
    this.states = new Uint16Array(mem, p(0), WINDOW * WINDOW * 256 * 16 * MAX_SECTIONS);
    this.present = new Uint8Array(mem, p(1), WINDOW * WINDOW);
    this.flags = new Uint8Array(mem, p(2), 65536);
    this.groups = new Uint16Array(mem, p(3), 65536);
    this.sky = new Uint8Array(mem, p(4), WINDOW * WINDOW * MAX_SECTIONS * 2048);
    this.block = new Uint8Array(mem, p(5), WINDOW * WINDOW * MAX_SECTIONS * 2048);
    this.lightPresent = new Uint8Array(mem, p(6), WINDOW * WINDOW * MAX_SECTIONS);
    this.biome = new Uint8Array(mem, p(7), WINDOW * WINDOW * MAX_SECTIONS * 64);
    this.sectionAir = new Uint8Array(mem, p(8), WINDOW * WINDOW * MAX_SECTIONS);
    this.out = new Uint8Array(mem, p(9), this.outCap);
    this.localList = new Uint16Array(mem, p(10), 65536);
    this.biomeList = new Uint8Array(mem, p(11), 256);
    this.stats = new Uint32Array(mem, p(12), 16);
    this.faceOut = this.abi >= 2 ? new Uint8Array(mem, p(13), x.mx_limits(4)) : null;
    this.flags.set(registry.flags);
    this.groups.set(registry.groups);
  }
  /** chunks: array of WINDOW*WINDOW decoded chunks (or null), slot = dz*WINDOW + dx. */
  load(chunks, sections) {
    const stride = 256 * 16 * sections;
    for (let slot = 0; slot < WINDOW * WINDOW; slot++) {
      const chunk = chunks[slot], base = slot * stride;
      this.present[slot] = chunk ? 1 : 0;
      for (let s = 0; s < sections; s++) {
        const meta = slot * MAX_SECTIONS + s, sec = chunk?.sections[s];
        const at = base + s * SECTION_CELLS;
        if (!sec) { this.states.fill(0, at, at + SECTION_CELLS); this.sectionAir[meta] = 1; this.lightPresent[meta] = 0; this.biome.fill(0, meta * 64, meta * 64 + 64); continue; }
        if (typeof sec.states === "number") this.states.fill(sec.states, at, at + SECTION_CELLS); else this.states.set(sec.states, at);
        this.sectionAir[meta] = sec.air ? 1 : 0;
        let lp = 0;
        if (sec.sky) { this.sky.set(sec.sky, meta * 2048); lp |= 1; }
        if (sec.block) { this.block.set(sec.block, meta * 2048); lp |= 2; }
        this.lightPresent[meta] = lp;
        if (sec.biomes) this.biome.set(sec.biomes, meta * 64); else this.biome.fill(0, meta * 64, meta * 64 + 64);
      }
    }
  }
  build(sections, minY, options = 0) {
    const length = this.x.mx_build(sections, minY, options);
    if (length === 0xffffffff || length > this.outCap) throw new Error("Tile output overflow or invalid input");
    const stats = Array.from(this.stats.subarray(0, 11));
    return {
      body: Buffer.from(this.out.subarray(0, length)),
      // The tile's face-light list (ABI 2): null from an ABI 1 core; a list too long for the core comes back empty.
      faceLights: this.faceOut ? { entries: stats[8], bytes: Buffer.from(this.faceOut.subarray(0, stats[9])), overflow: stats[10] === 1 } : null,
      states: this.localList.slice(0, stats[2]),
      biomes: this.biomeList.slice(0, stats[3]),
      stats: { records: stats[0], faces: stats[1], states: stats[2], biomes: stats[3], bytes: stats[4], extCells: stats[5], seeds: stats[6], columns: stats[7] },
    };
  }
}

// ---------------------------------------------------------------- tile + pack formats
/**
 * Version 1 tiles end with the columns. With `faceLights` ({ entries, bytes } from ExtractorCore.build) the tile is
 * version 2: the columns are followed by the face-light list, its entry count (varint) then the entries.
 */
export function encodeTile({ tx, tz, minY, height, stateNames, biomeNames, body, faceLights = null }) {
  const strings = list => { const parts = list.map(s => Buffer.from(s, "utf8")); return { parts, bytes: parts.reduce((n, p) => n + 2 + p.length, 2) }; };
  const st = strings(stateNames), bi = strings(biomeNames);
  const lights = faceLights ? Buffer.concat([varint(faceLights.entries), faceLights.bytes]) : null;
  const buf = Buffer.alloc(20 + st.bytes + bi.bytes + body.length + (lights?.length ?? 0));
  buf.write("BCT1", 0, "ascii"); buf[4] = lights ? 2 : 1; buf[5] = 1; buf.writeUInt16LE(0, 6);
  buf.writeInt32LE(tx, 8); buf.writeInt32LE(tz, 12); buf.writeInt16LE(minY, 16); buf.writeUInt16LE(height, 18);
  let o = 20;
  for (const { parts } of [st, bi]) { buf.writeUInt16LE(parts.length, o); o += 2; for (const p of parts) { buf.writeUInt16LE(p.length, o); o += 2; p.copy(buf, o); o += p.length; } }
  body.copy(buf, o);
  if (lights) lights.copy(buf, o + body.length);
  return buf;
}

const popcount = mask => { let n = 0; for (; mask; mask &= mask - 1) n++; return n; };

function varint(value) {
  const bytes = [];
  do { bytes.push((value & 127) | (value > 127 ? 128 : 0)); value >>>= 7; } while (value);
  return Buffer.from(bytes);
}

/** Decodes a whole tile for checks and tests; version 2 tiles also give `faceLights`: [{ record, lights }] (record = index in column order). */
export function decodeTile(buf) {
  if (buf.toString("ascii", 0, 4) !== "BCT1" || (buf[4] !== 1 && buf[4] !== 2)) throw new Error("Not a BCT1 tile");
  const tile = { tx: buf.readInt32LE(8), tz: buf.readInt32LE(12), minY: buf.readInt16LE(16), height: buf.readUInt16LE(18), states: [], biomes: [], columns: [] };
  let o = 20;
  for (const target of [tile.states, tile.biomes]) {
    const n = buf.readUInt16LE(o); o += 2;
    for (let i = 0; i < n; i++) { const len = buf.readUInt16LE(o); o += 2; target.push(buf.toString("utf8", o, o + len)); o += len; }
  }
  for (let c = 0; c < TILE * TILE; c++) {
    let count = 0, shift = 0, byte;
    do { byte = buf[o++]; count |= (byte & 127) << shift; shift += 7; } while (byte & 128);
    const records = [];
    for (let r = 0; r < count; r++, o += 8) records.push({ y: buf.readInt16LE(o), state: buf.readUInt16LE(o + 2), faces: buf[o + 4], light: buf[o + 5], biome: buf[o + 6], flags: buf[o + 7] });
    tile.columns.push(records);
  }
  if (buf[4] === 2) {
    const readVarint = () => { let value = 0, shift = 0, byte; do { if (o >= buf.length) throw new Error("Truncated face lights"); byte = buf[o++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128); return value; };
    const masks = tile.columns.flat().map(r => r.faces);
    tile.faceLights = [];
    let record = -1;
    for (let n = readVarint(); n > 0; n--) {
      record += readVarint() + 1;
      if (record >= masks.length) throw new Error("Face light of a missing record");
      const count = popcount(masks[record]);
      if (o + count > buf.length) throw new Error("Truncated face lights");
      tile.faceLights.push({ record, lights: Array.from(buf.subarray(o, o + count)) }); o += count;
    }
  }
  if (o !== buf.length) throw new Error(`Tile has ${buf.length - o} trailing bytes`);
  return tile;
}

export const PACK_HEADER = 32, PACK_ENTRY = 32;
/** Tile payload compression stored in pack byte 5. Browsers decode gzip natively (DecompressionStream). */
export const PACK_COMPRESSION = { brotli: 1, gzip: 2 };
/** Index entry bytes 2-3 hold a tile's top (tileTop) as top + TOP_BIAS; 0 = not recorded (packs written before it was). */
export const TOP_BIAS = 32768;

/**
 * Top of a tile: the Y just above its highest block (records run top-down, so the first of each column),
 * or null when it has no record. Viewers use it to tell which tiles can reach into the screen before
 * downloading them (a tower's base may be well below the screen while its top is in view).
 */
export function tileTop(body) {
  let o = 0, top = null;
  for (let c = 0; c < TILE * TILE; c++) {
    let count = 0, shift = 0, byte;
    do { byte = body[o++]; count |= (byte & 127) << shift; shift += 7; } while (byte & 128);
    if (count) { const y = body.readInt16LE(o) + 1; if (top === null || y > top) top = y; o += count * 8; }
  }
  return top;
}

export function compressTile(raw, compression = PACK_COMPRESSION.gzip, quality) {
  if (compression === PACK_COMPRESSION.gzip) return zlib.gzipSync(raw, { level: quality ?? 6 });
  if (compression === PACK_COMPRESSION.brotli) return zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality ?? 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  throw new Error(`Unsupported tile compression ${compression}`);
}

export function decompressTile(bytes, compression) {
  if (compression === PACK_COMPRESSION.gzip) return zlib.gunzipSync(bytes);
  if (compression === PACK_COMPRESSION.brotli) return zlib.brotliDecompressSync(bytes);
  throw new Error(`Unsupported tile compression ${compression}`);
}

export function encodePack({ rx, rz, registryHash, tiles, compression = PACK_COMPRESSION.gzip }) {
  if (!Object.values(PACK_COMPRESSION).includes(compression)) throw new Error(`Unsupported tile compression ${compression}`);
  const header = Buffer.alloc(PACK_HEADER + tiles.length * PACK_ENTRY);
  header.write("BCTP", 0, "ascii"); header[4] = 1; header[5] = compression; header.writeUInt16LE(tiles.length, 6);
  header.writeInt32LE(rx, 8); header.writeInt32LE(rz, 12); header.writeUInt16LE(PACK_ENTRY, 16);
  Buffer.from((registryHash || "").padEnd(16, "0").slice(0, 16), "hex").copy(header, 20);
  let offset = header.length;
  tiles.forEach((tile, i) => {
    const e = PACK_HEADER + i * PACK_ENTRY;
    header[e] = tile.tx - rx * 8; header[e + 1] = tile.tz - rz * 8;
    if (Number.isInteger(tile.top) && Math.abs(tile.top) < TOP_BIAS) header.writeUInt16LE(tile.top + TOP_BIAS, e + 2);
    header.writeUInt32LE(offset, e + 4); header.writeUInt32LE(tile.compressed.length, e + 8); header.writeUInt32LE(tile.rawLength, e + 12);
    Buffer.from(tile.hash, "hex").copy(header, e + 16);
    offset += tile.compressed.length;
  });
  return Buffer.concat([header, ...tiles.map(t => t.compressed)]);
}

export function readPack(buf) {
  if (buf.toString("ascii", 0, 4) !== "BCTP" || buf[4] !== 1) throw new Error("Not a BCTP pack");
  const count = buf.readUInt16LE(6), rx = buf.readInt32LE(8), rz = buf.readInt32LE(12), entry = buf.readUInt16LE(16);
  const tiles = [];
  for (let i = 0; i < count; i++) {
    const e = PACK_HEADER + i * entry;
    const top = buf.readUInt16LE(e + 2);
    tiles.push({ tx: rx * 8 + buf[e], tz: rz * 8 + buf[e + 1], top: top ? top - TOP_BIAS : null, offset: buf.readUInt32LE(e + 4), length: buf.readUInt32LE(e + 8), rawLength: buf.readUInt32LE(e + 12), hash: buf.toString("hex", e + 16, e + 32) });
  }
  return { rx, rz, compression: buf[5], registryHash: buf.toString("hex", 20, 28), tiles };
}

export const tileHash = raw => createHash("sha256").update(raw).digest("hex").slice(0, 32);

/** Digest of a pack's header and index (every tile's position, size and content hash): what the pack holds. */
export const packContentHash = pack => createHash("sha256").update(pack.subarray(0, PACK_HEADER + pack.readUInt16LE(6) * PACK_ENTRY)).digest("hex").slice(0, 24);

/**
 * Whether the pack file of region (rx, rz) is whole: `size` bytes (as recorded when it was written) and
 * a well-formed header and index that point inside the file. Incremental runs re-extract a region whose
 * pack fails this (damaged by a crash or disk error), instead of serving it forever.
 */
export function packIntact(file, size, rx, rz) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return false; }
  try {
    const actual = fstatSync(fd).size;
    if (!Number.isSafeInteger(size) || actual !== size || actual < PACK_HEADER) return false;
    const head = Buffer.alloc(PACK_HEADER);
    if (readSync(fd, head, 0, PACK_HEADER, 0) !== PACK_HEADER) return false;
    const count = head.readUInt16LE(6);
    if (head.toString("ascii", 0, 4) !== "BCTP" || head[4] !== 1 || !Object.values(PACK_COMPRESSION).includes(head[5]) ||
      head.readInt32LE(8) !== rx || head.readInt32LE(12) !== rz || head.readUInt16LE(16) !== PACK_ENTRY || count < 1 || count > 64) return false;
    const index = Buffer.alloc(count * PACK_ENTRY), indexEnd = PACK_HEADER + index.length;
    if (readSync(fd, index, 0, index.length, PACK_HEADER) !== index.length) return false;
    for (let i = 0; i < count; i++) {
      const e = i * PACK_ENTRY, offset = index.readUInt32LE(e + 4), length = index.readUInt32LE(e + 8);
      if (index[e] > 7 || index[e + 1] > 7 || offset < indexEnd || length === 0 || offset + length > actual) return false;
    }
    return true;
  } catch { return false; } finally { closeSync(fd); }
}

/**
 * Writes `data` to a temporary file of its own next to `file`, flushes it to the disk and renames it
 * over `file`. Without the flush, a power cut shortly after the rename can leave zeros under the new
 * name (NTFS journals the rename, not the data). The temporary name is unique, so even an unlocked
 * concurrent writer cannot interleave with this one.
 */
export async function publishFile(file, data) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = await open(tmp, "w");
  try { await handle.writeFile(data); await handle.sync(); } catch (error) { await handle.close().catch(() => {}); await rm(tmp, { force: true }); throw error; }
  await handle.close();
  try { await renameWithRetry(tmp, file); } catch (error) { await rm(tmp, { force: true }); throw error; }
}

/** A temporary file left by publishFile (or the fixed names of earlier versions) of a run that died. */
export const isPublishTemp = name => /\.(?:\d+\.[0-9a-f]{8}\.)?tmp$/.test(name);

/**
 * Atomic publish with retries: on Windows a rename over a file that a reader (the web server) has
 * open at that instant fails with EPERM/EACCES/EBUSY. Readers only hold packs for one request.
 */
export async function renameWithRetry(from, to, attempts = 40) {
  const { rename } = await import("node:fs/promises");
  for (let attempt = 1; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (attempt >= attempts || !["EPERM", "EACCES", "EBUSY"].includes(error?.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.min(250, 10 * attempt)));
    }
  }
}

// ---------------------------------------------------------------- code fingerprint
/**
 * Fingerprint of the code that shapes tiles: the WASM core, the worker, and the functions and constants
 * of this module they use. Stored in the extraction manifest: when it changes (a fix in decoding, a new
 * visibility rule), an incremental run re-extracts every region instead of keeping tiles made by older
 * code next to new ones. Only tile-shaping code counts, so edits elsewhere here cost no re-extraction.
 */
export function extractorFingerprint(wasmPath, tileFormat = 1) {
  const hash = createHash("sha256").update(readFileSync(wasmPath)).update(`tile format ${tileFormat}`);
  hash.update(readFileSync(new URL("./map-extract-worker.mjs", import.meta.url)));
  for (const part of [loadRegistry, PaletteMapper, parseChunkNbt, unpack, decodeChunk, RegionReader, inflate, ExtractorCore, encodeTile, varint, encodePack, compressTile, tileHash, tileTop]) hash.update(String(part));
  hash.update(JSON.stringify({ FLAG, TILE, TILE_CHUNKS, WINDOW, MAX_SECTIONS, SECTION_CELLS, UNKNOWN_BASE, PACK_HEADER, PACK_ENTRY, TOP_BIAS, FIXED: [...FIXED], ROOT_KEYS: [...ROOT_KEYS] }));
  return hash.digest("hex").slice(0, 16);
}

/**
 * The stamp of an extraction, written into its manifest (`stamp`) and recorded by the bake it feeds
 * (`source`): the tile-shaping settings and code, and every region's file stamp, tile count and pack
 * content. A bake is fresh only while its source equals this, so a re-extraction that changed content
 * (new code over unchanged region files) never leaves an old bake looking fresh. The tile server only
 * compares the two strings, so this definition can change without touching the server.
 */
export function manifestStamp(manifest) {
  const hash = createHash("sha256").update(`v2|${manifest.registryHash}|${manifest.sections}|${manifest.minSection}|${manifest.extractor ?? "-"}`);
  const regions = manifest.regions ?? {};
  for (const key of Object.keys(regions).sort()) {
    const region = regions[key];
    hash.update(`;${key}=${region?.stamp ?? "-"}/${region?.tiles ?? "-"}/${region?.hash ?? "-"}`);
  }
  return hash.digest("hex").slice(0, 24);
}

/** Kills a child process and everything it started (on Windows a plain kill leaves grandchildren running). */
export function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else child.kill("SIGKILL");
}

// ---------------------------------------------------------------- far-view bake after an extraction
const SERVABLE_WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/; // the tile server's rule (src/lib/map-tiles/pack-store.ts)

/**
 * Bakes the far-view images of a world the extractor just wrote (scripts/map-lod.mjs, incremental, so
 * nearly free when nothing changed) in its own process: the baker runs the renderer's TypeScript, which
 * the extractor does not load. Its progress and errors go to `stderr` ("inherit": this process's).
 * Resolves with the baker's summary, { skipped } when the world cannot be served or the tiles root has
 * no client assets yet, or { error } when baking failed or took longer than `timeoutMs` (then it is
 * killed with everything it started). The extraction stays valid either way: the server reports the
 * old bake as stale and the renderer builds far views from the tiles until a bake succeeds.
 * `lockToken`: the world lock this process holds (scripts/map-lock.mjs), passed down to the baker.
 * Asynchronous, so the caller keeps its lock alive (heartbeat) while the bake runs.
 */
export async function bakeLod({ world, root, threads, progress = false, stderr = "inherit", lockToken, timeoutMs = 2 * 3600_000 }) {
  if (!SERVABLE_WORLD.test(world)) return { skipped: `world name ${JSON.stringify(world)} cannot be served` };
  if (!existsSync(path.join(root, "client", "client.json"))) return { skipped: "no client assets in the tiles root (run scripts/map-client-assets.mjs)" };
  const script = fileURLToPath(new URL("./map-lod.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, "--world", world, "--root", root, "--threads", String(threads), ...(progress ? ["--progress"] : []), ...(lockToken ? ["--held-lock", lockToken] : [])], {
    stdio: ["ignore", "pipe", stderr], windowsHide: true,
  });
  let out = "", timedOut = false;
  child.stdout.setEncoding("utf8").on("data", chunk => { out = (out + chunk).slice(-(16 << 20)); });
  const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
  const { code, signal, error } = await new Promise(resolve => {
    child.on("error", error => resolve({ code: null, signal: null, error }));
    child.on("close", (code, signal) => resolve({ code, signal, error: null }));
  });
  clearTimeout(timer);
  if (timedOut) return { error: `map-lod took longer than ${Math.round(timeoutMs / 60_000)} minutes and was stopped` };
  if (error) return { error: error.message };
  if (code !== 0) return { error: `map-lod exited with ${code ?? signal}` };
  try { return JSON.parse(out.trim().split("\n").at(-1)); } catch { return { error: "map-lod printed no summary" }; }
}

// ---------------------------------------------------------------- reference (verification only)
/**
 * Straightforward JS implementation of the same visibility rules (full-volume flood from the top
 * layer and the window border). Used to cross-check the optimized Rust core; slow by design.
 */
export function referenceTile(chunks, sections, minY, flags, groups, useGroups = true, keepDownOnly = false) {
  const W = WINDOW * 16, H = sections * 16, WW = W * W;
  const vol = new Uint16Array(WW * H);
  for (let slot = 0; slot < WINDOW * WINDOW; slot++) {
    const chunk = chunks[slot]; if (!chunk) continue;
    const ox = (slot % WINDOW) * 16, oz = Math.floor(slot / WINDOW) * 16;
    for (let s = 0; s < sections; s++) {
      const sec = chunk.sections[s]; if (!sec) continue;
      for (let i = 0; i < SECTION_CELLS; i++) {
        const id = typeof sec.states === "number" ? sec.states : sec.states[i];
        vol[(ox + (i & 15)) + (oz + ((i >> 4) & 15)) * W + (s * 16 + (i >> 8)) * WW] = id;
      }
    }
  }
  const ext = new Uint8Array(vol.length), queue = new Int32Array(vol.length);
  let head = 0, tail = 0;
  const visit = i => { if (ext[i] || flags[vol[i]] & FLAG.OCCLUDING) return; ext[i] = 1; queue[tail++] = i; };
  for (let i = 0; i < WW; i++) visit((H - 1) * WW + i);
  for (let y = 0; y < H; y++) for (let e = 0; e < W; e++) { visit(e + y * WW); visit(e + (W - 1) * W + y * WW); visit(e * W + y * WW); visit(e * W + W - 1 + y * WW); }
  while (head < tail) {
    const i = queue[head++], x = i % W, z = Math.floor(i / W) % W, y = Math.floor(i / WW);
    if (x > 0) visit(i - 1); if (x < W - 1) visit(i + 1); if (z > 0) visit(i - W); if (z < W - 1) visit(i + W); if (y > 0) visit(i - WW); if (y < H - 1) visit(i + WW);
  }
  const columns = [];
  for (let tz = 0; tz < TILE; tz++) for (let tx = 0; tx < TILE; tx++) {
    const x = tx + 16, z = tz + 16, records = [];
    for (let y = H - 1; y >= 0; y--) {
      const i = x + z * W + y * WW, s = vol[i];
      if (s === 0 || flags[s] & FLAG.EMPTY) continue;
      const g = useGroups ? groups[s] : 0;
      const open = j => ext[j] && !(g && groups[vol[j]] === g);
      let mask = 0;
      if (y + 1 >= H || open(i + WW)) mask |= 1;
      if (y > 0 && open(i - WW)) mask |= 2;
      if (open(i - W)) mask |= 4;
      if (open(i + W)) mask |= 8;
      if (open(i - 1)) mask |= 16;
      if (open(i + 1)) mask |= 32;
      if (mask && (mask !== 2 || keepDownOnly)) records.push({ y: y + minY, state: s, faces: mask });
    }
    columns.push(records);
  }
  return columns;
}
