import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  ExtractorCore, FLAG, PaletteMapper, UNKNOWN_BASE, WINDOW, decodeTile, encodePack, encodeTile, readPack, referenceTile, tileHash,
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
