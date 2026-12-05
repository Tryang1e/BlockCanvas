import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  ExtractorCore, FLAG, PaletteMapper, RegionReader, UNKNOWN_BASE, WINDOW, compressTile, decodeTile, encodePack, encodeTile, isPublishTemp,
  manifestStamp, packIntact, parseChunkNbt, publishFile, readPack, referenceTile, tileHash, tileTop,
} from "../../scripts/map-extract-lib.mjs";

const WASM = "native/map-extract/target/map-extract.wasm";

// Small synthetic registry: ids are arbitrary but flags/groups mirror the real registry rules.
const STATES = ["minecraft:air", "minecraft:stone", "minecraft:grass_block[snowy=false]", "minecraft:glass", "minecraft:water[level=0]",
  "minecraft:short_grass", "minecraft:oak_leaves[distance=7,persistent=false,waterlogged=false]", "minecraft:barrier[waterlogged=false]",
  "minecraft:oak_slab[type=bottom,waterlogged=false]", "minecraft:oak_slab[type=top,waterlogged=true]"];
const [AIR, STONE, GRASS, GLASS, WATER, SHORT_GRASS, LEAVES, BARRIER] = [0, 1, 2, 3, 4, 5, 6, 7];
function registry() {
  const flags = new Uint8Array(65536), groups = new Uint16Array(65536);
  flags[AIR] = FLAG.EMPTY; flags[STONE] = FLAG.OCCLUDING; flags[GRASS] = FLAG.OCCLUDING; flags[BARRIER] = FLAG.EMPTY;
  flags[WATER] = FLAG.FLUID; flags[LEAVES] = FLAG.LEAVES; flags[9] = FLAG.WATERLOGGED;
  groups[GLASS] = 14; groups[WATER] = 1; groups[LEAVES] = 25;
  for (let id = UNKNOWN_BASE; id < 65536; id++) flags[id] = FLAG.OCCLUDING | FLAG.UNKNOWN;
  return {
    states: STATES, flags, groups, idOf: new Map(STATES.map((s, i) => [s, i])),
    defaults: { "minecraft:grass_block": { snowy: "false" }, "minecraft:oak_slab": { type: "bottom", waterlogged: "false" }, "minecraft:water": { level: "0" } },
  };
}

test("palette entries in all 26.3 shapes resolve to canonical global ids", () => {
  const mapper = new PaletteMapper(registry());
  assert.equal(mapper.map("minecraft:stone"), STONE);
  assert.equal(mapper.map({ "": "minecraft:grass_block" }), GRASS, "wrapped default state uses registry defaults");
  assert.equal(mapper.map({ Name: "minecraft:oak_slab", Properties: { waterlogged: "true", type: "top" } }), 9);
  assert.equal(mapper.map({ Name: "minecraft:oak_slab" }), 8, "missing properties mean defaults");
  assert.equal(mapper.map("minecraft:oak_slab[waterlogged=true,type=top]"), 9, "property order is irrelevant");
  assert.equal(mapper.map({ id: "minecraft:oak_slab", properties: { type: "top", waterlogged: "true" } }), 9, "26.3 non-default states use lowercase id/properties");
  const partial = mapper.map({ id: "minecraft:oak_slab", properties: { type: "top" } });
  assert.equal(mapper.stateName(partial), "minecraft:oak_slab[type=top,waterlogged=false]", "partial properties merge with registry defaults");
  const unknown = mapper.map({ Name: "mymod:thing", Properties: { a: "1" } });
  assert.ok(unknown >= UNKNOWN_BASE);
  assert.equal(mapper.stateName(unknown), "mymod:thing[a=1]");
  assert.equal(mapper.map({ Name: "mymod:thing", Properties: { a: "1" } }), unknown, "unknown states are stable");
});

test("tile and pack encodings round-trip with content hashes", () => {
  const body = Buffer.alloc(4096 + 8);
  body[0] = 1; // first column has one record, the rest are empty
  body.writeInt16LE(70, 1); body.writeUInt16LE(1, 3); body[5] = 0b000001; body[6] = 0xf0; body[7] = 0; body[8] = 1;
  const raw = encodeTile({ tx: -3, tz: 5, minY: -64, height: 384, stateNames: ["minecraft:air", "minecraft:stone"], biomeNames: ["minecraft:plains"], body });
  const tile = decodeTile(raw);
  assert.deepEqual([tile.tx, tile.tz, tile.minY, tile.height], [-3, 5, -64, 384]);
  assert.deepEqual(tile.states, ["minecraft:air", "minecraft:stone"]);
  assert.deepEqual(tile.columns[0], [{ y: 70, state: 1, faces: 1, light: 0xf0, biome: 0, flags: 1 }]);
  assert.equal(tile.columns.filter(c => c.length).length, 1);
  const compressed = Buffer.from(raw); // compression is opaque to the pack format
  const pack = encodePack({ rx: -1, rz: 0, registryHash: "0123456789abcdef", tiles: [{ tx: -3, tz: 5, compressed, rawLength: raw.length, hash: tileHash(raw) }] });
  const index = readPack(pack);
  assert.equal(index.registryHash, "0123456789abcdef");
  assert.deepEqual(index.tiles.map(t => [t.tx, t.tz, t.rawLength, t.hash]), [[-3, 5, raw.length, tileHash(raw)]]);
  const slice = pack.subarray(index.tiles[0].offset, index.tiles[0].offset + index.tiles[0].length);
  assert.equal(tileHash(slice), index.tiles[0].hash);
});

/** 6x6-chunk window, 2 sections (y 0..31): stone y0-7, grass y8, plus features in the tile. */
function syntheticWindow() {
  const sections = 2, H = sections * 16, W = WINDOW * 16;
  const vol = new Uint16Array(W * W * H);
  const set = (x, y, z, s) => { vol[x + z * W + y * W * W] = s; };
  for (let z = 0; z < W; z++) for (let x = 0; x < W; x++) { for (let y = 0; y < 8; y++) set(x, y, z, STONE); set(x, 8, z, GRASS); }
  for (let z = 30; z < 33; z++) for (let x = 30; x < 33; x++) for (let y = 3; y < 5; y++) set(x, y, z, AIR);      // sealed cave: invisible
  for (let z = 40; z < 43; z++) for (let x = 20; x < 23; x++) for (let y = 5; y < 9; y++) set(x, y, z, AIR);      // open pit: walls visible
  for (let z = 50; z < 55; z++) for (let x = 30; x < 35; x++) { set(x, 14, z, STONE); set(x, 15, z, STONE); }    // floating slab: underside dropped
  for (let z = 25; z < 30; z++) for (let x = 60; x < 65; x++) for (let y = 9; y < 14; y++)                        // hollow glass box
    if (x === 60 || x === 64 || z === 25 || z === 29 || y === 9 || y === 13) set(x, y, z, GLASS);
  for (let z = 60; z < 64; z++) for (let x = 40; x < 46; x++) set(x, 8, z, WATER);                                // pond over stone
  for (let z = 70; z < 73; z++) for (let x = 70; x < 73; x++) for (let y = 9; y < 12; y++) set(x, y, z, LEAVES); // leaf blob
  set(18, 9, 18, BARRIER); set(19, 9, 18, SHORT_GRASS);
  for (let z = 0; z < 16; z++) for (let x = 0; x < W; x++) for (let y = 0; y < 9; y++) if (x >= 32 && x < 48) set(x, y, z, AIR); // missing-looking hole in apron
  const chunks = [];
  for (let slot = 0; slot < WINDOW * WINDOW; slot++) {
    const ox = (slot % WINDOW) * 16, oz = Math.floor(slot / WINDOW) * 16, secs = [];
    for (let s = 0; s < sections; s++) {
      const states = new Uint16Array(4096);
      for (let i = 0; i < 4096; i++) states[i] = vol[(ox + (i & 15)) + (oz + ((i >> 4) & 15)) * W + (s * 16 + (i >> 8)) * W * W];
      secs.push({ states, air: states.every(v => v === 0), sky: null, block: null, biomes: new Uint8Array(64) });
    }
    chunks.push(slot === 2 ? null : { sections: secs }); // one apron chunk missing entirely
  }
  return { chunks, sections };
}

test("optimized Rust core matches the straightforward reference on mixed terrain", { skip: !existsSync(WASM) && "build the WASM core first" }, () => {
  const reg = registry();
  const core = new ExtractorCore(readFileSync(WASM), reg);
  const { chunks, sections } = syntheticWindow();
  for (const [options, useGroups, keepDown] of [[0, true, false], [1, false, false], [2, true, true], [3, false, true]]) {
    core.load(chunks, sections);
    const built = core.build(sections, 0, options);
    const raw = encodeTile({ tx: 0, tz: 0, minY: 0, height: sections * 16, stateNames: Array.from(built.states, id => STATES[id]), biomeNames: ["minecraft:plains"], body: built.body });
    const tile = decodeTile(raw);
    const ours = tile.columns.map(c => c.map(r => ({ y: r.y, state: reg.idOf.get(tile.states[r.state]), faces: r.faces })));
    assert.deepEqual(ours, referenceTile(chunks, sections, 0, reg.flags, reg.groups, useGroups, keepDown), `options=${options}`);
  }
  core.load(chunks, sections);
  const built = core.build(sections, 0, 0);
  const tile = decodeTile(encodeTile({ tx: 0, tz: 0, minY: 0, height: 32, stateNames: Array.from(built.states, id => STATES[id]), biomeNames: ["x"], body: built.body }));
  const at = (x, z) => tile.columns[(z - 16) * 64 + (x - 16)];
  assert.deepEqual(at(31, 31).map(r => r.y), [8], "sealed cave contributes nothing");
  assert.ok(at(21, 41).some(r => r.y === 4 && r.faces & 1), "pit floor is visible from above");
  assert.ok(!at(32, 52).some(r => r.y === 14), "down-only underside of a floating slab is dropped");
  assert.ok(at(32, 52).some(r => r.y === 15 && r.faces & 1) && at(32, 52).some(r => r.y === 8), "slab top and the ground under it stay");
  assert.ok(!at(71, 71).some(r => r.y === 10), "leaf blob core is hidden by its own group");
  assert.ok(at(43, 61).some(r => r.y === 7), "floor under water stays visible");
  assert.ok(!at(18, 18).some(r => r.y === 9), "empty (barrier) blocks are never emitted");
});

test("the core lists the light of each open face where they differ, and tile version 2 carries the list", { skip: !existsSync(WASM) && "build the WASM core first" }, () => {
  const reg = registry(), core = new ExtractorCore(readFileSync(WASM), reg);
  assert.equal(core.abi, 2);
  const { chunks, sections } = syntheticWindow();
  // Full sky light everywhere except inside the open pit (x 20-22, z 40-42, y 5-8): sky 7 there.
  for (const chunk of chunks) if (chunk) for (const section of chunk.sections) section.sky = new Uint8Array(2048).fill(0xff);
  const pit = chunks[2 * WINDOW + 1].sections[0].sky;
  for (let y = 5; y <= 8; y++) for (let z = 8; z <= 10; z++) for (let x = 4; x <= 6; x++) {
    const i = x | (z << 4) | (y << 8), shift = (i & 1) * 4;
    pit[i >> 1] = (pit[i >> 1] & ~(15 << shift)) | (7 << shift);
  }
  core.load(chunks, sections);
  const built = core.build(sections, 0, 0);
  assert.equal(built.faceLights.overflow, false);
  const names = { stateNames: Array.from(built.states, id => STATES[id]), biomeNames: ["minecraft:plains"] };
  const raw = encodeTile({ tx: 0, tz: 0, minY: 0, height: sections * 16, ...names, body: built.body, faceLights: built.faceLights });
  assert.equal(raw[4], 2);
  const tile = decodeTile(raw), records = tile.columns.flat(), lit = new Map(tile.faceLights.map(e => [e.record, e.lights]));
  const indexOf = (x, y, z) => {
    const c = (z - 16) * 64 + (x - 16), before = tile.columns.slice(0, c).reduce((n, column) => n + column.length, 0);
    return before + tile.columns[c].findIndex(r => r.y === y);
  };
  // The grass on the pit's west rim: its top sees the sky, its east face the dim pit.
  const rim = indexOf(19, 8, 41);
  assert.equal(records[rim].faces, 1 | 32);
  assert.equal(records[rim].light, 0xf0, "the record keeps the light of its top");
  assert.deepEqual(lit.get(rim), [0xf0, 0x70], "up then east, in face-mask bit order");
  assert.equal(lit.has(indexOf(19, 6, 41)), false, "a wall block seen only from the pit has one light");
  assert.equal(lit.has(indexOf(21, 4, 41)), false, "the pit floor is seen only from above");
  for (const [record, lights] of lit) assert.ok(lights.some(l => l !== records[record].light), "only records whose faces differ are listed");
  // Version 1 stays exactly what it was.
  const v1 = encodeTile({ tx: 0, tz: 0, minY: 0, height: sections * 16, ...names, body: built.body });
  assert.equal(v1[4], 1); assert.equal(decodeTile(v1).faceLights, undefined);
  assert.deepEqual(raw.subarray(5, v1.length), v1.subarray(5), "version 2 only appends the list");
  assert.throws(() => decodeTile(raw.subarray(0, raw.length - 1)), /Truncated face lights|trailing/);
});

// ---- NBT, region files and pack files as the extractor meets them on disk
const nbtString = text => { const bytes = Buffer.from(text, "utf8"), head = Buffer.alloc(2); head.writeUInt16BE(bytes.length); return Buffer.concat([head, bytes]); };
const nbtInt = value => { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); return bytes; };
const named = (type, name, payload) => Buffer.concat([Buffer.from([type]), nbtString(name), payload]);
const compound = (...entries) => Buffer.concat([...entries, Buffer.from([0])]);
const chunkRoot = (...entries) => Buffer.concat([Buffer.from([10]), nbtString(""), compound(...entries)]);

test("chunk NBT: the root keys a tile needs are read, the rest skipped, and Level marks a chunk from before 1.18", () => {
  const chunk = chunkRoot(
    named(3, "xPos", nbtInt(5)), named(3, "zPos", nbtInt(-2)), named(8, "Status", nbtString("minecraft:full")), named(3, "yPos", nbtInt(-4)),
    named(9, "Heightmaps", Buffer.concat([Buffer.from([4]), nbtInt(2), Buffer.alloc(16)])), // a list of longs, skipped in one step
    named(10, "Level", compound(named(1, "x", Buffer.from([1])))),
  );
  assert.deepEqual({ ...parseChunkNbt(chunk) }, { xPos: 5, zPos: -2, Status: "minecraft:full", yPos: -4, Level: true });
});

test("crafted or truncated chunk NBT fails at once instead of reading on", () => {
  const started = performance.now();
  // Lists and arrays claiming far more than the bytes left.
  assert.throws(() => parseChunkNbt(chunkRoot(named(9, "junk", Buffer.concat([Buffer.from([1]), nbtInt(0x7fffffff)])))), /Truncated NBT/);
  assert.throws(() => parseChunkNbt(chunkRoot(named(9, "junk", Buffer.concat([Buffer.from([10]), nbtInt(1e9)])))), /Truncated NBT/);
  assert.throws(() => parseChunkNbt(chunkRoot(named(7, "sections", nbtInt(1e9)))), /Truncated NBT/);
  assert.throws(() => parseChunkNbt(chunkRoot(named(12, "junk", nbtInt(1e9)))), /Truncated NBT/);
  assert.ok(performance.now() - started < 200, "no time spent walking a list that is not there");
  // Negative lengths, unknown tags and cut-off names.
  assert.throws(() => parseChunkNbt(chunkRoot(named(9, "junk", Buffer.concat([Buffer.from([1]), nbtInt(-1)])))), /Negative NBT list length/);
  assert.throws(() => parseChunkNbt(chunkRoot(named(9, "junk", Buffer.concat([Buffer.from([13]), nbtInt(1)])))), /Invalid NBT list tag/);
  assert.throws(() => parseChunkNbt(chunkRoot(named(13, "junk", Buffer.alloc(4)))), /Invalid NBT tag/);
  assert.throws(() => parseChunkNbt(Buffer.concat([Buffer.from([10]), nbtString(""), Buffer.from([8, 0, 4, 0x61])])), /Truncated NBT/);
  assert.throws(() => parseChunkNbt(Buffer.from([8, 0, 0])), /not a compound/);
});

/** A region file holding chunk (0, 0) only, stored with `compression` (2 = zlib). */
function regionFile(compression, data) {
  const file = Buffer.alloc(8192 + 4096);
  file.writeUInt32BE((2 << 8) | 1, 0); // chunk (0, 0): sector 2, one sector
  file.writeUInt32BE(data.length + 1, 8192);
  file[8196] = compression;
  data.copy(file, 8197);
  return file;
}

test("region chunks: unreadable ones count as errors (tried again), other storage formats as unsupported", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bc-region-"));
  try {
    const chunk = chunkRoot(named(3, "xPos", nbtInt(0)), named(3, "zPos", nbtInt(0)));
    writeFileSync(path.join(dir, "r.0.0.mca"), regionFile(2, deflateSync(chunk)));
    const reader = new RegionReader(dir);
    assert.deepEqual(await reader.readChunk(0, 0), chunk);
    assert.equal(reader.lastError, null);
    await reader.close();

    writeFileSync(path.join(dir, "r.0.0.mca"), regionFile(4, Buffer.from("lz4 data, not decoded here")));
    reader.resetHeaders();
    assert.equal(await reader.readChunk(0, 0), null);
    assert.equal(reader.lastError, "unsupported");
    await reader.close();

    writeFileSync(path.join(dir, "r.0.0.mca"), regionFile(2, Buffer.from("not zlib at all")));
    reader.resetHeaders();
    assert.equal(await reader.readChunk(0, 0), null);
    assert.equal(reader.lastError, "error");
    assert.equal(await reader.readChunk(1, 0), null, "a chunk never saved");
    assert.equal(reader.lastError, null, "is not an error");
    assert.deepEqual([reader.stats.errors, reader.stats.unsupported], [1, 1]);
    await reader.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** Region (rx, rz) holding one finished chunk, its (0, 0) chunk, whose section Y 0 is all stone. */
function stoneRegion(rx, rz) {
  const listOf = (type, items) => Buffer.concat([Buffer.from([type]), nbtInt(items.length), ...items]);
  const section = compound(
    named(1, "Y", Buffer.from([0])),
    named(10, "block_states", compound(named(9, "palette", listOf(10, [compound(named(8, "Name", nbtString("minecraft:stone")))])))),
  );
  const chunk = chunkRoot(named(3, "xPos", nbtInt(rx * 32)), named(3, "zPos", nbtInt(rz * 32)), named(3, "yPos", nbtInt(0)),
    named(8, "Status", nbtString("minecraft:full")), named(9, "sections", listOf(10, [section])));
  return regionFile(2, deflateSync(chunk));
}

test("incremental extraction redoes a region only when a region file of its 3x3 neighbourhood changed, and drops removed ones", { skip: !existsSync(WASM) && "build the WASM core first" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bc-extract-"));
  try {
    const regionDir = path.join(dir, "world", "region"), out = path.join(dir, "out"), manifestPath = path.join(out, "world", "manifest.json");
    mkdirSync(regionDir, { recursive: true });
    mkdirSync(out);
    // A two-state registry (the real one comes from scripts/map-extract-registry.mts).
    writeFileSync(path.join(out, "registry.json"), JSON.stringify({
      format: 1, registryHash: "0123456789abcdef", states: ["minecraft:air", "minecraft:stone"], defaults: {},
      flags: Buffer.from([FLAG.EMPTY, FLAG.OCCLUDING]).toString("base64"), groups: Buffer.alloc(4).toString("base64"), colors: Buffer.alloc(8).toString("base64"),
    }));
    // (2, 1) touches (1, 0) and (3, 0) only at a corner; (3, 0) is two regions from (0, 0) and (1, 0).
    for (const [rx, rz] of [[0, 0], [1, 0], [3, 0], [2, 1]]) writeFileSync(path.join(regionDir, `r.${rx}.${rz}.mca`), stoneRegion(rx, rz));
    const extract = (...more) => {
      const run = spawnSync(process.execPath, ["scripts/map-extract.mjs", "--world", path.join(dir, "world"), "--out", out, "--threads", "1", "--no-lod", ...more], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
    };
    const readManifest = () => JSON.parse(readFileSync(manifestPath, "utf8"));
    const first = extract();
    assert.equal(first.regionsBuilt, 4);
    assert.equal(first.tiles, 4, "each region's stone chunk makes one tile");

    const again = extract("--incremental");
    assert.deepEqual([again.regionsBuilt, again.manifestWritten], [0, false], "nothing changed: nothing redone, the manifest kept");

    // A newer save of region (1, 0) redoes it and its neighbours, the diagonal one included; (3, 0) is two regions away.
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(regionDir, "r.1.0.mca"), later, later);
    const touched = extract("--incremental");
    assert.deepEqual([touched.regionsBuilt, touched.regionsSkipped], [3, 1], "(1, 0), (0, 0) and (2, 1) redone");

    // The stamp: `size:mtime` of the nine region files around, row by row (z outer, x inner), "-" where there is
    // none. Every manifest records it, so changing the format re-extracts every world once.
    const stampOf = (rx, rz) => {
      const parts = [];
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const file = path.join(regionDir, `r.${rx + dx}.${rz + dz}.mca`);
        if (!existsSync(file)) { parts.push("-"); continue; }
        const stat = statSync(file);
        parts.push(`${stat.size}:${Math.floor(stat.mtimeMs)}`);
      }
      return parts.join("|");
    };
    for (const [key, entry] of Object.entries(readManifest().regions)) {
      const [rx, rz] = key.split(",").map(Number);
      assert.equal(entry.stamp, stampOf(rx, rz), `region ${key}`);
    }

    // A removed region file takes its pack and manifest entry with it, and redoes its neighbour (2, 1).
    rmSync(path.join(regionDir, "r.3.0.mca"));
    const removed = extract("--incremental");
    assert.deepEqual([removed.regionsBuilt, removed.packsPruned], [1, 1]);
    assert.deepEqual(Object.keys(readManifest().regions).sort(), ["0,0", "1,0", "2,1"]);
    assert.equal(existsSync(path.join(out, "world", "r.3.0.bctp")), false);

    // Packs of an older extractor: a partial run redoes its regions only, and the manifest it writes (with this
    // extractor) must leave the others to be redone, not looking current.
    writeFileSync(manifestPath, JSON.stringify({ ...readManifest(), extractor: "an older extractor" }));
    const partial = extract("--incremental", "--regions", "0,0");
    assert.equal(partial.regionsBuilt, 1);
    const afterPartial = readManifest();
    assert.notEqual(afterPartial.extractor, "an older extractor");
    assert.deepEqual(Object.entries(afterPartial.regions).filter(([, entry]) => entry.stamp).map(([key]) => key), ["0,0"]);
    const rest = extract("--incremental");
    assert.deepEqual([rest.regionsBuilt, rest.regionsSkipped], [2, 1], "(1, 0) and (2, 1) redone with this extractor");
    assert.ok(Object.values(readManifest().regions).every(entry => entry.stamp));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("packIntact: whole packs of the right region at the recorded size only", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bc-pack-"));
  try {
    const raw = encodeTile({ tx: 8, tz: 16, minY: -64, height: 384, stateNames: ["minecraft:stone"], biomeNames: ["minecraft:plains"], body: Buffer.alloc(4096) });
    const pack = encodePack({ rx: 1, rz: 2, registryHash: "0", tiles: [{ tx: 8, tz: 16, compressed: compressTile(raw), rawLength: raw.length, hash: tileHash(raw) }] });
    const file = path.join(dir, "r.1.2.bctp");
    writeFileSync(file, pack);
    assert.equal(packIntact(file, pack.length, 1, 2), true);
    assert.equal(packIntact(file, pack.length + 1, 1, 2), false, "not the size recorded when it was written");
    assert.equal(packIntact(file, pack.length, 2, 2), false, "another region's pack");
    writeFileSync(file, pack.subarray(0, pack.length - 1));
    assert.equal(packIntact(file, pack.length - 1, 1, 2), false, "a tile running past the end");
    const zeroed = Buffer.from(pack); zeroed.fill(0, 0, 32);
    writeFileSync(file, zeroed);
    assert.equal(packIntact(file, pack.length, 1, 2), false, "zeros where the header was (power cut)");
    assert.equal(packIntact(path.join(dir, "r.9.9.bctp"), 100, 9, 9), false, "missing");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("manifestStamp follows the extractor code, the settings, and every region's stamp, tiles and pack content", () => {
  const base = { registryHash: "r", sections: 24, minSection: -4, extractor: "e1", regions: { "0,0": { stamp: "a", tiles: 3, hash: "h1" }, "1,0": { stamp: "b", tiles: 0 } } };
  const stamp = manifestStamp(base);
  assert.match(stamp, /^[0-9a-f]{24}$/);
  assert.equal(manifestStamp({ ...base, regions: { "1,0": base.regions["1,0"], "0,0": base.regions["0,0"] } }), stamp, "key order does not matter");
  const region = changes => ({ ...base, regions: { ...base.regions, "0,0": { ...base.regions["0,0"], ...changes } } });
  for (const changed of [{ ...base, extractor: "e2" }, { ...base, sections: 25 }, region({ hash: "h2" }), region({ stamp: null }), region({ tiles: 4 })]) {
    assert.notEqual(manifestStamp(changed), stamp, JSON.stringify(changed));
  }
});

test("publishFile replaces a file whole and leaves no temporary file; old temporaries are recognised", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bc-publish-"));
  try {
    const file = path.join(dir, "manifest.json");
    await publishFile(file, "one");
    await publishFile(file, Buffer.from("two"));
    assert.equal(readFileSync(file, "utf8"), "two");
    assert.deepEqual(readdirSync(dir), ["manifest.json"]);
    for (const name of ["r.0.0.bctp.1234.0a1b2c3d.tmp", "manifest.json.tmp", "0.0.1.1.bclp.tmp"]) assert.equal(isPublishTemp(name), true, name);
    for (const name of ["r.0.0.bctp", "manifest.json", "notes.tmpx", "tmp"]) assert.equal(isPublishTemp(name), false, name);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a tile's top is the Y above its highest block, recorded in its pack entry (null when there is none)", () => {
  const column = (...ys) => { const bytes = Buffer.alloc(1 + ys.length * 8); bytes[0] = ys.length; ys.forEach((y, i) => bytes.writeInt16LE(y, 1 + i * 8)); return bytes; };
  const empty = Buffer.alloc(1);
  const body = Buffer.concat([column(70, 12), ...Array(100).fill(empty), column(-61), column(201, 200, 64), ...Array(4096 - 103).fill(empty)]);
  assert.equal(tileTop(body), 202);
  assert.equal(tileTop(Buffer.alloc(4096)), null, "no records");
  assert.equal(tileTop(Buffer.concat([column(-64), Buffer.alloc(4095)])), -63);
  const tiles = [{ tx: 0, tz: 0, compressed: Buffer.from("a"), rawLength: 1, hash: "00".repeat(16), top: 202 }, { tx: 1, tz: 0, compressed: Buffer.from("b"), rawLength: 1, hash: "11".repeat(16) }];
  assert.deepEqual(readPack(encodePack({ rx: 0, rz: 0, registryHash: "0", tiles })).tiles.map(t => t.top), [202, null]);
});
