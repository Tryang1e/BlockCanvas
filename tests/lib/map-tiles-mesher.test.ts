import test from "node:test";
import assert from "node:assert/strict";
import { CELL_COLOR_STRIDE, MeshContext, buildTileMesh, computeCellColors, computeEdgeWater, computeTileRim, decodeTile, rasterizeTile, VERTEX_BYTES, type ClientRegistry, type TileImage } from "../../src/lib/map-tiles/client/mesher.ts";
import {
  EDGE_FILLED, EDGE_NEEDS_CORNERS, EDGE_NEEDS_SIDE, EDGE_NEEDS_SURFACE, EDGE_NEEDS_WALL, EDGE_SURFACE, EDGE_UNIFORM, EDGE_WET, edgeBits, edgeLevel, edgeWaterChanges,
} from "../../src/lib/map-tiles/client/edge-water.ts";
import {
  RIM_CELLS, RIM_EMPTY, neighbourSlot, rimCell, rimIndex, rimRegionMixed, rimsChangeTints, type TileRim,
} from "../../src/lib/map-tiles/client/biome-colors.ts";
import {
  BANDS, TILE_BLOCKS, V, bandLevel, chooseBand, groundAt, rotateLocal, rotateTile, rotateTileX, rotateTileZ, rotateXZ, tileOrigin, tileRangeForScreen,
  unrotateTile, unrotateTileX, unrotateTileZ, unrotateXZ, type Rotation,
} from "../../src/lib/map-tiles/client/projection.ts";
// @ts-expect-error -- plain ESM helper shared with the extractor (no type declarations)
import { encodeTile } from "../../scripts/map-extract-lib.mjs";

// Unit cube faces with outward winding: corners (block units) then uv, cull = direction index.
const DIRS = ["up", "down", "north", "south", "west", "east"];
const FACES: Record<string, number[][]> = {
  up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  down: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  north: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
  south: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  west: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  east: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
};
const cubeGeometry = DIRS.flatMap((dir, cull) => [...FACES[dir].flat().map(v => v * 256), 0, 0, 256, 0, 256, 256, 0, 256, cull]);
const mat = (cell: number, tint = 0, alpha = 0) => cell | (tint << 12) | (alpha << 15);
const registry: ClientRegistry = {
  format: 2, atlasSize: 1024, cellStride: 18, cellSize: 16, cellColumns: 56, directions: DIRS,
  unknownModel: 2,
  geometries: [cubeGeometry],
  models: [
    [0, ...DIRS.map(d => mat(1, d === "up" ? 1 : 0))],     // grass-like: tinted top
    [0, ...DIRS.map(() => mat(2, 4, 2))],                    // water-like: blended, water tint
    [0, ...DIRS.map(() => mat(3))],                          // unknown placeholder
    [0, ...DIRS.map(() => mat(3, 0, 1))],                    // leaves-like: cut-out on a mostly clear cell
  ],
  states: { "minecraft:grass_block[snowy=false]": 0, "minecraft:water[level=0]": 1, "minecraft:oak_leaves": 3 },
  biomes: { "minecraft:plains": [0x91bd59, 0x77ab2f, 0xa0a69c, 0x3f76e4] },
};

type TestRecord = { x: number; z: number; y: number; state: number; faces: number; light?: number; biome?: number; flags?: number };
function tile(records: TestRecord[], states: string[], biomeNames = ["minecraft:plains"], faceLights?: { entries: number; bytes: Buffer }) {
  const columns: Buffer[] = [];
  for (let c = 0; c < 4096; c++) {
    const list = records.filter(r => r.z * 64 + r.x === c).sort((a, b) => b.y - a.y);
    const column = Buffer.alloc(1 + list.length * 8);
    column[0] = list.length;
    list.forEach((r, i) => { const o = 1 + i * 8; column.writeInt16LE(r.y, o); column.writeUInt16LE(r.state, o + 2); column[o + 4] = r.faces; column[o + 5] = r.light ?? 0xf0; column[o + 6] = r.biome ?? 0; column[o + 7] = r.flags ?? 0; });
    columns.push(column);
  }
  const raw: Buffer = encodeTile({ tx: 3, tz: -2, minY: -64, height: 384, stateNames: states, biomeNames, body: Buffer.concat(columns), faceLights });
  return decodeTile(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length) as ArrayBuffer);
}

const UP = 1, SOUTH = 8, EAST = 32, ALL = 63;

test("decodeTile reads header, palettes and per-column records", () => {
  const t = tile([{ x: 0, z: 0, y: 64, state: 0, faces: UP }, { x: 5, z: 1, y: 70, state: 1, faces: ALL }, { x: 5, z: 1, y: 69, state: 0, faces: UP }], ["minecraft:grass_block[snowy=false]", "minecraft:water[level=0]"]);
  assert.deepEqual([t.tx, t.tz, t.minY, t.height], [3, -2, -64, 384]);
  assert.deepEqual(t.states, ["minecraft:grass_block[snowy=false]", "minecraft:water[level=0]"]);
  assert.equal(t.recordStart[4096], 3);
  const c = 1 * 64 + 5;
  assert.equal(t.recordStart[c + 1] - t.recordStart[c], 2);
  assert.equal(t.records.getInt16(t.recordStart[c] * 8, true), 70, "records keep top-down order");
});

test("only masked faces that can face the fixed camera become quads", () => {
  const context = new MeshContext(registry);
  const states = ["minecraft:grass_block[snowy=false]"];
  const faces = (mask: number) => buildTileMesh(tile([{ x: 0, z: 0, y: 64, state: 0, faces: mask }], states), context).faces;
  assert.equal(faces(UP), 1);
  assert.equal(faces(UP | SOUTH | EAST), 3);
  assert.equal(faces(ALL), 3, "down/north/west never face the camera");
  assert.equal(faces(2 | 4 | 16), 0, "a block visible only from below/behind yields nothing");
});

test("vertex colours carry shade, biome tint and light; blended faces come last", () => {
  const context = new MeshContext(registry);
  const mesh = buildTileMesh(tile([
    { x: 0, z: 0, y: 64, state: 0, faces: UP, light: 0xf0 },
    { x: 1, z: 0, y: 64, state: 0, faces: UP, light: 0x00 },
    { x: 2, z: 0, y: 62, state: 1, faces: UP },
  ], ["minecraft:grass_block[snowy=false]", "minecraft:water[level=0]"]), context);
  assert.equal(mesh.faces, 3);
  assert.equal(mesh.opaqueCount, 12);
  assert.equal(mesh.blendCount, 6);
  const bytes = new Uint8Array(mesh.vertices);
  const color = (vertex: number) => Array.from(bytes.subarray(vertex * VERTEX_BYTES + 16, vertex * VERTEX_BYTES + 20));
  assert.deepEqual(color(0), [0x91, 0xbd, 0x59, 255], "full sky light, top shade 1, plains grass tint");
  const dark = color(4);
  assert.ok(dark[0] < 0x91 * 0.4 && dark[1] < 0xbd * 0.4, "no light darkens to the ambient floor");
  const water = mesh.indices[mesh.opaqueCount];
  assert.deepEqual(color(water).slice(0, 3), [0x3f, 0x76, 0xe4], "water tint on the blended pass");
});

test("a face's shade mode (material bits 21-23) replaces shading by its direction", () => {
  // A crossed plant's diagonal plane (normal toward south-east, facing the camera) with a grass tint.
  const plane = [[0, 0, 1], [1, 0, 0], [1, 1, 0], [0, 1, 1]].flat().map(v => v * 256);
  const geometry = [...plane, 0, 0, 256, 0, 256, 256, 0, 256, -1];
  const shaded = (mode: number) => ({
    ...registry, geometries: [geometry], models: [[0, mat(1, 1) | (mode << 21)]], unknownModel: 0, states: { "minecraft:short_grass": 0 },
  });
  const colour = (mode: number) => {
    const mesh = buildTileMesh(tile([{ x: 0, z: 0, y: 64, state: 0, faces: UP }], ["minecraft:short_grass"]), new MeshContext(shaded(mode)));
    const bytes = new Uint8Array(mesh.vertices);
    return Array.from(bytes.subarray(16, 19));
  };
  const grass = [0x91, 0xbd, 0x59];
  assert.deepEqual(colour(2), grass, "shade like an up face: full brightness, like the game's crossed plants");
  assert.deepEqual(colour(1), grass, "no directional shading (model shade:false)");
  assert.ok(colour(0)[1] < 0xbd * 0.75, "without a mode the diagonal normal shades it like a side");
  assert.deepEqual(colour(4), grass.map(v => Math.round(v * 0.8)), "shade like a north face");
});

test("unknown states draw the placeholder model and bounds follow the projection", () => {
  const context = new MeshContext(registry);
  const mesh = buildTileMesh(tile([{ x: 0, z: 0, y: 0, state: 0, faces: UP }], ["mymod:mystery"]), context);
  assert.equal(mesh.faces, 1);
  const f = new Float32Array(mesh.vertices);
  assert.deepEqual(Array.from(f.subarray(0, 3)), [0, 1, 0], "top face of the block at (0,0,0)");
  assert.deepEqual([mesh.bounds.sx0, mesh.bounds.sx1], [-1, 1]);
  assert.ok(Math.abs(mesh.bounds.sy0 - (0 - V)) < 1e-6 && Math.abs(mesh.bounds.sy1 - (1 - V)) < 1e-6);
  assert.equal(new Uint16Array(mesh.vertices)[6], Math.round((3 * 18 + 1) / 1024 * 65535), "atlas u of cell 3");
});

test("projection helpers: integer tile origins, inverse mapping, band hysteresis", () => {
  assert.deepEqual(tileOrigin(3, -2), [320, 32]);
  const [x, z] = groundAt(10 - 4, (10 + 4) / 2 - 70 * V, 70);
  assert.ok(Math.abs(x - 10) < 1e-9 && Math.abs(z - 4) < 1e-9);
  const range = tileRangeForScreen(-10, -10, 10, 10, 0, 0);
  assert.ok(range.tx0 <= 0 && range.tx1 >= 0 && range.tz0 <= -1 && range.tz1 >= 0);
  assert.equal(chooseBand(3), 2);
  assert.equal(chooseBand(1.8, 2), 2, "stays within hysteresis");
  assert.equal(chooseBand(1.6, 2), 1);
  assert.equal(chooseBand(100), BANDS[BANDS.length - 1]);
});

const ROTATIONS: Rotation[] = [0, 1, 2, 3];

test("rotation helpers agree: world point = rotated tile origin + rotated local position", () => {
  for (const r of ROTATIONS) {
    for (const [tx, tz, lx, lz] of [[0, 0, 10.5, 20.25], [3, -2, 0.75, 63.5], [-5, 7, 31, 1.5]]) {
      const [X, Z] = [tx * TILE_BLOCKS + lx, tz * TILE_BLOCKS + lz];
      const [rx, rz] = rotateXZ(X, Z, r), [rtx, rtz] = rotateTile(tx, tz, r), [rlx, rlz] = rotateLocal(lx, lz, r);
      assert.ok(Math.abs(rx - (rtx * TILE_BLOCKS + rlx)) < 1e-9 && Math.abs(rz - (rtz * TILE_BLOCKS + rlz)) < 1e-9, `r=${r} ${tx},${tz}`);
      assert.deepEqual(unrotateXZ(rx, rz, r).map(v => +v.toFixed(9)), [X, Z]);
      assert.deepEqual(unrotateTile(rtx, rtz, r), [tx, tz]);
    }
  }
});

test("allocation-free rotation halves match rotateTile / unrotateTile", () => {
  for (const r of ROTATIONS) {
    for (let tx = -3; tx <= 3; tx++) for (let tz = -3; tz <= 3; tz++) {
      assert.deepEqual([rotateTileX(tx, tz, r), rotateTileZ(tx, tz, r)], rotateTile(tx, tz, r), `rotate r=${r} ${tx},${tz}`);
      assert.deepEqual([unrotateTileX(tx, tz, r), unrotateTileZ(tx, tz, r)], unrotateTile(tx, tz, r), `unrotate r=${r} ${tx},${tz}`);
    }
  }
});

test("band levels: tiles from 0.5 up, merged units below", () => {
  assert.deepEqual([8, 1, 0.5, 0.25, 1 / 8, 1 / 64].map(bandLevel), [0, 0, 0, 1, 2, 5]);
  assert.equal(chooseBand(0.1), 1 / 16);
  assert.equal(chooseBand(0.001), BANDS[0], "never below the coarsest band");
  assert.equal(chooseBand(0.001, BANDS[0]), BANDS[0]);
});

test("each rotation keeps only faces that face its camera, with rotated positions", () => {
  const context = new MeshContext(registry);
  const states = ["minecraft:grass_block[snowy=false]"];
  const faces = (mask: number, r: Rotation) => buildTileMesh(tile([{ x: 0, z: 0, y: 0, state: 0, faces: mask }], states), context, r).faces;
  for (const r of ROTATIONS) assert.equal(faces(ALL, r), 3, `rotation ${r} sees top + two sides`);
  // Neighbour mask open only on up + south: south faces the camera in rotations 0 and 3 only.
  assert.deepEqual(ROTATIONS.map(r => faces(UP | SOUTH, r)), [2, 1, 1, 2]);
  const mesh = buildTileMesh(tile([{ x: 0, z: 0, y: 0, state: 0, faces: UP }], states), context, 1);
  assert.deepEqual([mesh.bounds.sx0, mesh.bounds.sx1], [62, 64], "block (0,0) lands at x' = 64 - z in rotation 1");
});

// ------------------------------------------------------------------ far-view rasterizer
/** Atlas with cell 1 opaque white, cell 2 half-transparent blue (water), cell 3 a 25%-covered red cut-out. */
function testAtlas() {
  const size = registry.atlasSize, pixels = new Uint8Array(size * size * 4);
  const paint = (cell: number, fill: (x: number, y: number) => number[]) => {
    const cx = (cell % registry.cellColumns) * registry.cellStride + 1, cy = Math.floor(cell / registry.cellColumns) * registry.cellStride + 1;
    for (let y = 0; y < registry.cellSize; y++) for (let x = 0; x < registry.cellSize; x++) pixels.set(fill(x, y), ((cy + y) * size + cx + x) * 4);
  };
  paint(1, () => [255, 255, 255, 255]);
  paint(2, () => [64, 128, 255, 128]);
  paint(3, (x, y) => (x < 8 && y < 8 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  return computeCellColors(pixels, registry);
}
const cellColors = testAtlas();

/** RGBA of the texel under a screen-unit point (relative to the tile origin); rows are stored bottom-up. */
function pixelAt(image: TileImage, sx: number, sy: number) {
  const col = Math.floor(sx * image.band - image.ox * image.band), row = Math.floor(sy * image.band - image.oy * image.band);
  const i = ((image.h - 1 - row) * image.w + col) * 4;
  return Array.from(new Uint8Array(image.pixels).subarray(i, i + 4));
}
const near = (actual: number[], expected: number[], tolerance = 2) =>
  assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${actual} ≈ ${expected}`);

test("cell colours: alpha-weighted mean colour, mean alpha and cut-out coverage", () => {
  const cell = (c: number) => Array.from(cellColors.subarray(c * CELL_COLOR_STRIDE, (c + 1) * CELL_COLOR_STRIDE)).map(v => +v.toFixed(3));
  assert.deepEqual(cell(1), [1, 1, 1, 1, 1]);
  assert.deepEqual(cell(2), [+(64 / 255).toFixed(3), +(128 / 255).toFixed(3), 1, +(128 / 255).toFixed(3), 1]);
  assert.deepEqual(cell(3), [1, 0, 0, 0.25, 0.25]);
});

test("rasterized tiles shade like the mesh and share its bounds in every rotation", () => {
  const context = new MeshContext(registry);
  const t = tile([{ x: 0, z: 0, y: 0, state: 0, faces: ALL }], ["minecraft:grass_block[snowy=false]"]);
  for (const r of ROTATIONS) {
    const image = rasterizeTile(t, context, cellColors, r, 2), mesh = buildTileMesh(t, context, r);
    assert.equal(image.faces, mesh.faces);
    assert.deepEqual(image.bounds, mesh.bounds, `rotation ${r}`);
    // The image box sits on the shared texel grid (integer texel offsets from the tile origin).
    assert.ok(Number.isInteger(image.ox * image.band) && Number.isInteger(image.oy * image.band));
  }
  const image = rasterizeTile(t, context, cellColors, 0, 2);
  near(pixelAt(image, 0, 0.5 - V), [0x91, 0xbd, 0x59, 255]);       // top: white x plains grass tint
  near(pixelAt(image, -0.5, 0.75 - V / 2), [204, 204, 204, 255]);  // south side: shade 0.8, untinted
  near(pixelAt(image, 0.5, 0.75 - V / 2), [153, 153, 153, 255]);   // east side: shade 0.6
  near(pixelAt(image, 0, -2), [0, 0, 0, 0]);                       // above the block: empty
});

test("blended faces composite over what is behind them; mostly clear cut-outs vanish", () => {
  const context = new MeshContext(registry);
  // Water block in front of (closer than) a grass block; at this point the water top covers the grass east face.
  const t = tile([{ x: 0, z: 0, y: 0, state: 0, faces: ALL }, { x: 1, z: 1, y: 0, state: 1, faces: UP }], ["minecraft:grass_block[snowy=false]", "minecraft:water[level=0]"]);
  const image = rasterizeTile(t, context, cellColors, 0, 2);
  const a = 128 / 255, water = [64 / 255 * 0x3f / 255, 128 / 255 * 0x76 / 255, 0xe4 / 255].map(v => v * a);
  near(pixelAt(image, 0.25, 1.5 - V), [...water.map(v => Math.round((v + 0.6 * (1 - a)) * 255)), 255]);
  // Water alone: premultiplied colour, alpha clamped like the bake shader.
  const alone = rasterizeTile(tile([{ x: 0, z: 0, y: 0, state: 0, faces: UP }], ["minecraft:water[level=0]"]), context, cellColors, 0, 2);
  near(pixelAt(alone, 0, 0.5 - V), [...water.map(v => Math.round(v * 255)), Math.round(a * 255)]);
  const leaves = rasterizeTile(tile([{ x: 0, z: 0, y: 0, state: 0, faces: ALL }], ["minecraft:oak_leaves"]), context, cellColors, 0, 2);
  assert.equal(leaves.faces, 3, "faces still count (bounds, emptiness)");
  assert.ok(new Uint8Array(leaves.pixels).every(v => v === 0), "25% coverage is below the alpha test");
});

test("rasterizer covers each texel centre once: no holes, no double blending on shared edges", () => {
  const context = new MeshContext(registry);
  // Two water blocks whose south faces share the vertical edge x' - z' = 1, which falls exactly on a
  // texel centre at band 0.5: exactly one face may claim it.
  const water = rasterizeTile(tile([{ x: 1, z: 0, y: 0, state: 0, faces: UP | SOUTH }, { x: 2, z: 0, y: 0, state: 0, faces: UP | SOUTH }], ["minecraft:water[level=0]"]), context, cellColors, 0, 0.5);
  const alphas = Array.from(new Uint8Array(water.pixels)).filter((_, i) => i % 4 === 3);
  assert.equal(Math.max(...alphas), 128, "single layer everywhere");
  assert.equal(pixelAt(water, 1, 1)[3], 128, "the texel centre on the shared edge is covered exactly once");
  // An 8x8 grass patch: top surface area is 64 screen units², i.e. ~64 texel centres at band 1.
  const patch: { x: number; z: number; y: number; state: number; faces: number }[] = [];
  for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) patch.push({ x, z, y: 0, state: 0, faces: UP });
  const field = rasterizeTile(tile(patch, ["minecraft:grass_block[snowy=false]"]), context, cellColors, 0, 1);
  const opaque = Array.from(new Uint8Array(field.pixels)).filter((v, i) => i % 4 === 3 && v === 255).length;
  assert.ok(opaque >= 60 && opaque <= 68, `${opaque} texels`);
});

// ------------------------------------------------------------------ water and biome tints
// A fluid source is 14/16 high, like the registry's synthesized water model.
const fluidGeometry = DIRS.flatMap((dir, cull) => [...FACES[dir].flat().map((v, i) => (i % 3 === 1 && v === 1 ? 224 : v * 256)), 0, 0, 256, 0, 256, 256, 0, 256, cull]);
const waterRegistry: ClientRegistry = {
  ...registry,
  geometries: [cubeGeometry, fluidGeometry],
  models: [...registry.models, [1, ...DIRS.map(() => mat(2, 4, 2))]],
  states: { ...registry.states, "minecraft:water[level=0]": 4, "minecraft:oak_slab[type=bottom,waterlogged=true]": 0, "minecraft:seagrass": 3 },
};
const TOP = 1, WATERLOGGED = 2;
const SLAB = "minecraft:oak_slab[type=bottom,waterlogged=true]", WATER = "minecraft:water[level=0]";

/** Corner positions (rotation 0 = tile-local x, world y, z) of every blended quad. */
function blendedQuads(mesh: ReturnType<typeof buildTileMesh>) {
  const f32 = new Float32Array(mesh.vertices), quads: number[][][] = [];
  for (let i = mesh.opaqueCount; i < mesh.opaqueCount + mesh.blendCount; i += 6) {
    const base = mesh.indices[i];
    quads.push([0, 1, 2, 3].map(k => [0, 1, 2].map(a => Math.round(f32[(base + k) * 5 + a] * 1000) / 1000)));
  }
  return quads;
}
const isTop = (q: number[][], x: number, z: number, y: number) => q.every(([cx, cy, cz]) => cy === y && cx >= x && cx <= x + 1 && cz >= z && cz <= z + 1);
const isEastSide = (q: number[][], x: number) => q.every(([cx]) => cx === x + 1);
const yRange = (q: number[][]) => [Math.min(...q.map(c => c[1])), Math.max(...q.map(c => c[1]))];

test("waterlogged blocks draw their water, and water facing them is dropped", () => {
  const context = new MeshContext(waterRegistry);
  const quads = blendedQuads(buildTileMesh(tile([
    { x: 5, z: 5, y: 62, state: 0, faces: UP | 4 | SOUTH | 16 | EAST, flags: TOP | WATERLOGGED }, // slab at the surface
    { x: 4, z: 5, y: 62, state: 1, faces: UP | EAST },  // water west of it: its east face meets the slab
    { x: 6, z: 5, y: 62, state: 1, faces: UP | 16 },    // water east of it
  ], [SLAB, WATER]), context));
  for (const x of [4, 5, 6]) assert.equal(quads.filter(q => isTop(q, x, 5, 62.875)).length, 1, `water surface over x=${x}`);
  assert.equal(quads.filter(q => isEastSide(q, 4)).length, 0, "no water wall between the water and the waterlogged slab");
  const south = quads.filter(q => q.every(([, , cz]) => cz === 6));
  assert.equal(south.length, 1, "the slab's water shows toward the dry cell south of it");
  assert.deepEqual(yRange(south[0]), [62, 62.875]);
  assert.equal(quads.length, 4);
});

test("covered fluid fills its block; only the surface cell stops at 14/16", () => {
  const context = new MeshContext(waterRegistry);
  const quads = blendedQuads(buildTileMesh(tile([
    { x: 0, z: 0, y: 63, state: 0, faces: UP | EAST, flags: TOP },
    { x: 0, z: 0, y: 62, state: 0, faces: EAST },
  ], [WATER]), context));
  const east = quads.filter(q => isEastSide(q, 0)).map(yRange).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(east, [[62, 63], [63, 63.875]], "stacked sides meet without a gap");
});

test("water under a waterlogged block has no surface of its own", () => {
  const context = new MeshContext(waterRegistry);
  const quads = blendedQuads(buildTileMesh(tile([
    { x: 2, z: 2, y: 62, state: 0, faces: UP | SOUTH | EAST, flags: TOP | WATERLOGGED },
    { x: 2, z: 2, y: 61, state: 1, faces: UP | EAST },
  ], [SLAB, WATER]), context));
  assert.equal(quads.filter(q => isTop(q, 2, 2, 61.875)).length, 0);
  assert.equal(quads.filter(q => isTop(q, 2, 2, 62.875)).length, 1, "the slab's water is the surface");
  assert.deepEqual(quads.filter(q => isEastSide(q, 2)).map(yRange).sort((a, b) => a[0] - b[0]), [[61, 62], [62, 62.875]]);
});

test("seagrass holds water: a surface at the top of the water, none under more water", () => {
  const context = new MeshContext(waterRegistry);
  const quads = blendedQuads(buildTileMesh(tile([
    { x: 8, z: 8, y: 60, state: 0, faces: UP | SOUTH | EAST, flags: TOP },
    { x: 8, z: 8, y: 59, state: 0, faces: SOUTH | EAST },
  ], ["minecraft:seagrass"]), context));
  assert.equal(quads.filter(q => isTop(q, 8, 8, 60.875)).length, 1);
  assert.equal(quads.filter(q => isTop(q, 8, 8, 59.875)).length, 0);
  assert.deepEqual(quads.filter(q => isEastSide(q, 8)).map(yRange).sort((a, b) => a[0] - b[0]), [[59, 60], [60, 60.875]]);
});

test("biome tints blend over 5x5 columns like the game's biome blend", () => {
  const plains = [0x91bd59, 0x77ab2f, 0xa0a69c, 0x3f76e4], desert = [0xbfb755, 0xaea42a, 0xa0a69c, 0x3f76e4];
  const context = new MeshContext({ ...registry, biomes: { "minecraft:plains": plains, "minecraft:desert": desert } });
  const records: TestRecord[] = [];
  for (let x = 0; x < 64; x++) records.push({ x, z: 10, y: 64, state: 0, faces: UP, biome: x < 32 ? 0 : 1 });
  const mesh = buildTileMesh(tile(records, ["minecraft:grass_block[snowy=false]"], ["minecraft:plains", "minecraft:desert"]), context);
  const f32 = new Float32Array(mesh.vertices), u8 = new Uint8Array(mesh.vertices), red = new Map<number, number>();
  for (let v = 0; v < mesh.vertices.byteLength / VERTEX_BYTES; v += 4) red.set(Math.floor(Math.min(...[0, 1, 2, 3].map(k => f32[(v + k) * 5]))), u8[v * VERTEX_BYTES + 16]);
  // Grass red: plains 0x91 = 145, desert 0xbf = 191; only row z = 10 has columns, so the window is 1x5.
  assert.deepEqual([27, 29, 30, 31, 32, 33, 34, 36].map(x => red.get(x)), [145, 145, 154, 163, 172, 181, 191, 191]);
});

test("swamp grass uses the game's two noise colours and blends between them", async () => {
  const { SWAMP_GRASS_DARK, SWAMP_GRASS_LIGHT, biomeInfoNoise, swampGrassColor } = await import("../../src/lib/map-tiles/client/biome-colors.ts");
  const seen = new Set<number>();
  for (let x = -512; x < 512; x += 8) for (let z = -512; z < 512; z += 8) seen.add(swampGrassColor(x, z));
  assert.deepEqual([...seen].sort(), [SWAMP_GRASS_DARK, SWAMP_GRASS_LIGHT].sort());
  for (let i = 0; i < 2000; i++) { const v = biomeInfoNoise(i * 0.37 - 100, i * 0.71 + 3); assert.ok(v >= -1 && v <= 1, String(v)); }
  // Reference values printed by the 26.3 server jar: Biome.BIOME_INFO_NOISE.get(x * 0.0225, z * 0.0225).
  const game: [number, number, number][] = [[-300, 11, 0.009965311], [-189, 170, -0.39558956], [33, 488, 0.732462], [218, 753, -0.11419822], [329, 912, -0.81573474], [514, 1177, 0.047931686]];
  for (const [x, z, value] of game) assert.ok(Math.abs(Math.fround(biomeInfoNoise(x * 0.0225, z * 0.0225)) - value) < 1e-7, `noise at ${x}, ${z}`);
  assert.equal(swampGrassColor(218, 753), SWAMP_GRASS_DARK); // -0.114: just under the -0.1 threshold
  assert.equal(swampGrassColor(-300, 11), SWAMP_GRASS_LIGHT);
  // A swamp tile: grass is one of the two colours, or a blend of them near patch edges.
  const context = new MeshContext({ ...registry, biomes: { "minecraft:swamp": [0x6a7039, 0x6a7039, 0xa0a69c, 0x617b64, 1] } });
  const records: TestRecord[] = [];
  for (let z = 0; z < 64; z++) for (let x = 0; x < 64; x++) records.push({ x, z, y: 64, state: 0, faces: UP });
  const u8 = new Uint8Array(buildTileMesh(tile(records, ["minecraft:grass_block[snowy=false]"], ["minecraft:swamp"]), context).vertices);
  for (let o = 16; o < u8.length; o += VERTEX_BYTES) {
    const g = u8[o + 1];
    assert.ok(g >= 0x70 && g <= 0x76, `grass green ${g} lies between the two swamp colours`);
  }
});

// ------------------------------------------------------------------ biome blend across tiles
const PLAINS = [0x91bd59, 0x77ab2f, 0xa0a69c, 0x3f76e4], DESERT = [0xbfb755, 0xaea42a, 0xa0a69c, 0x3f76e4];
const uniformRim = (name: string, swamp = 0): TileRim => ({ names: [name], swamp: [swamp], cells: null });
const around = (entries: [number, number, TileRim][]) => {
  const rims: (TileRim | null)[] = new Array(9).fill(null);
  for (const [dx, dz, rim] of entries) rims[neighbourSlot(dx, dz)] = rim;
  return rims;
};
/** Red of each top quad's vertex colour by "x,z" of its column (rotation 0). */
function topReds(mesh: ReturnType<typeof buildTileMesh>) {
  const f32 = new Float32Array(mesh.vertices), u8 = new Uint8Array(mesh.vertices), out = new Map<string, number>();
  for (let v = 0; v < mesh.vertices.byteLength / VERTEX_BYTES; v += 4) {
    const corners = [0, 1, 2, 3].map(k => [f32[(v + k) * 5], f32[(v + k) * 5 + 2]]);
    out.set(`${Math.min(...corners.map(c => c[0]))},${Math.min(...corners.map(c => c[1]))}`, u8[v * VERTEX_BYTES + 16]);
  }
  return out;
}

test("tile rims hold the biomes of the outer four rows and columns", () => {
  const context = new MeshContext({ ...registry, biomes: { "minecraft:plains": PLAINS, "minecraft:swamp": [...PLAINS, 1] } });
  // Grass along the east edge (x 56..63, z 24..63), one swamp column at (63, 40); everything else empty.
  const records: TestRecord[] = [];
  for (let z = 24; z < 64; z++) for (let x = 56; x < 64; x++) records.push({ x, z, y: 64, state: 0, faces: UP, biome: x === 63 && z === 40 ? 1 : 0 });
  const rim = computeTileRim(tile(records, ["minecraft:grass_block[snowy=false]"], ["minecraft:plains", "minecraft:swamp"]), context);
  assert.deepEqual([rim.names, rim.swamp], [["minecraft:plains", "minecraft:swamp"], [0, 1]]);
  assert.equal(rimCell(rim, 63, 40), 1);
  assert.equal(rimCell(rim, 60, 30), 0, "four deep");
  assert.equal(rimCell(rim, 0, 0), RIM_EMPTY);
  assert.equal(rimIndex(30, 30), -1, "the inside is not part of the rim");
  // A rim that is all one biome collapses to its name; a tile without blocks has none.
  const ring: TestRecord[] = [];
  for (let z = 0; z < 64; z++) for (let x = 0; x < 64; x++) if (rimIndex(x, z) >= 0) ring.push({ x, z, y: 64, state: 0, faces: UP });
  assert.deepEqual(computeTileRim(tile(ring, ["minecraft:grass_block[snowy=false]"]), context), { ...uniformRim("minecraft:plains"), water: null });
  const empty = computeTileRim(tile([], ["minecraft:grass_block[snowy=false]"]), context);
  assert.deepEqual(empty, { names: [], swamp: [], cells: null, water: null });
  assert.equal(rimCell(empty, 5, 0), RIM_EMPTY);
});

test("the biome blend reaches into neighbouring tiles through their rims", () => {
  const context = new MeshContext({ ...registry, biomes: { "minecraft:plains": PLAINS, "minecraft:desert": DESERT } });
  const records: TestRecord[] = [];
  for (let z = 24; z < 64; z++) for (let x = 56; x < 64; x++) records.push({ x, z, y: 64, state: 0, faces: UP });
  const t = tile(records, ["minecraft:grass_block[snowy=false]"]);
  const reds = (rims: (TileRim | null)[] | null, cells: string[]) => { const red = topReds(buildTileMesh(t, context, 0, rims)); return cells.map(c => red.get(c)); };
  const desert = uniformRim("minecraft:desert");
  // Grass red: plains 145, desert 191. Column 63's 5x5 window takes 10 desert columns of the east
  // neighbour: (15 * 145 + 10 * 191) / 25 = 163; column 62's takes 5: 154; column 61 stays.
  assert.deepEqual(reds(null, ["63,30", "62,30", "61,30"]), [145, 145, 145], "no rims: windows stop at the tile edge");
  assert.deepEqual(reds(around([[1, 0, desert]]), ["63,30", "62,30", "61,30"]), [163, 154, 145]);
  assert.deepEqual(reds(around([[1, 0, uniformRim("minecraft:plains")]]), ["63,30", "62,30"]), [145, 145]);
  // Corner neighbour only: column (63, 63) averages 9 own columns with 4 desert ones: 2069 / 13 = 159.
  assert.deepEqual(reds(around([[1, 1, desert]]), ["63,63", "63,30"]), [159, 145]);
  // Rim columns without blocks stay out: only the neighbour's first column counts, (15 * 145 + 5 * 191) / 20 = 156.
  const cells = new Uint8Array(RIM_CELLS).fill(RIM_EMPTY);
  for (let z = 0; z < 64; z++) cells[rimIndex(0, z)] = 0;
  assert.deepEqual(reds(around([[1, 0, { names: ["minecraft:desert"], swamp: [0], cells }]]), ["63,30", "62,30"]), [156, 154]);
  // Far-view images blend the same way.
  const image = rasterizeTile(t, context, cellColors, 0, 2, around([[1, 0, desert]]));
  near(pixelAt(image, 33, 47 - 65 * V), [163, 186, 87, 255]);
});

test("a neighbour's rim makes built tints stale only where it can change them", () => {
  const plains = uniformRim("minecraft:plains"), desert = uniformRim("minecraft:desert");
  assert.equal(rimRegionMixed(around([[0, 0, plains], [1, 0, plains]]), 1, 0), false);
  assert.equal(rimRegionMixed(around([[0, 0, plains], [1, 0, desert]]), 1, 0), true);
  assert.equal(rimRegionMixed(around([[0, 0, plains], [1, 0, uniformRim("minecraft:swamp", 1)]]), 1, 0), true, "swamp grass varies by position");
  assert.equal(rimRegionMixed(around([[0, 0, plains], [1, 0, { names: [], swamp: [], cells: null }]]), 1, 0), false, "no blocks, nothing to average");
  // The east neighbour's columns share windows with the north-east corner's near the centre's corner...
  assert.equal(rimRegionMixed(around([[0, 0, plains], [1, 0, plains], [1, -1, desert]]), 1, 0), true);
  // ...but nothing on the west side reaches that corner.
  assert.equal(rimRegionMixed(around([[0, 0, plains], [-1, 0, plains], [1, -1, desert]]), -1, 0), false);
  // The centre's own other biome counts within four columns of that side only.
  const cells = new Uint8Array(RIM_CELLS);
  cells[rimIndex(61, 10)] = 1;
  const centre: TileRim = { names: ["minecraft:plains", "minecraft:desert"], swamp: [0, 0], cells };
  assert.equal(rimRegionMixed(around([[0, 0, centre], [1, 0, plains]]), 1, 0), true);
  assert.equal(rimRegionMixed(around([[0, 0, centre], [-1, 0, plains]]), -1, 0), false);

  // Built with the desert east neighbour (rim id 7); now a plains west neighbour (id 8) is known too.
  const rims = around([[0, 0, plains], [1, 0, desert], [-1, 0, plains]]);
  const ids = new Int32Array(9), east = neighbourSlot(1, 0), west = neighbourSlot(-1, 0);
  ids[east] = 7; ids[west] = 8;
  const built = (entries: [number, number][]) => { const b = new Int32Array(9); for (const [slot, id] of entries) b[slot] = id; return b; };
  assert.equal(rimsChangeTints(built([[east, 7]]), ids, rims), false, "the plains neighbour changes nothing");
  assert.equal(rimsChangeTints(built([]), ids, rims), true, "built before the desert neighbour was known");
  assert.equal(rimsChangeTints(built([[east, 3], [west, 8]]), ids, rims), true, "a rim it used was replaced");
  assert.equal(rimsChangeTints(built([[east, 7], [west, 8], [neighbourSlot(0, 1), 5]]), ids, rims), true, "a rim it used went away");
});

// ------------------------------------------------------------------ water across tile edges
const NORTH_SIDE = 0, WEST_SIDE = 2, EAST_SIDE = 3;
/** Edge cells of the centre tile used below: each one's water depends on the east neighbour. */
const edgeWaterCentre = () => tile([
  { x: 63, z: 10, y: 64, state: 0, faces: UP | EAST, flags: TOP | WATERLOGGED }, // slab open to the east
  { x: 63, z: 30, y: 62, state: 1, faces: UP | EAST, flags: TOP },               // water open to the east
  { x: 63, z: 40, y: 60, state: 0, faces: UP | EAST, flags: WATERLOGGED },       // slab with nothing stored above
  { x: 0, z: 20, y: 62, state: 1, faces: UP, flags: TOP },                       // a surface on the west edge
  { x: 10, z: 10, y: 64, state: 1, faces: UP, flags: TOP },                      // inside: not part of the edge
], [SLAB, WATER]);
/** A rim whose only content is the edge water of an east neighbour with these records on its x = 0 column. */
const eastNeighbourRim = (context: MeshContext, records: TestRecord[]): TileRim =>
  ({ ...uniformRim("minecraft:plains"), water: computeEdgeWater(tile(records, [SLAB, WATER]), context) });

test("edge water lists what each edge cell offers and which faces wait on the neighbour", () => {
  const context = new MeshContext(waterRegistry);
  const water = computeEdgeWater(edgeWaterCentre(), context)!;
  // Surfaces open on top also wait on the neighbour's water for their corners (alone in the tile: uniform).
  const CORNERS = EDGE_NEEDS_CORNERS | EDGE_UNIFORM;
  assert.equal(edgeBits(water, EAST_SIDE, 10, 64), EDGE_WET | EDGE_FILLED | EDGE_NEEDS_SIDE | CORNERS);
  assert.equal(edgeBits(water, EAST_SIDE, 30, 62), EDGE_WET | EDGE_SURFACE | EDGE_NEEDS_WALL | CORNERS);
  assert.equal(edgeBits(water, EAST_SIDE, 40, 60), EDGE_WET | EDGE_FILLED | EDGE_NEEDS_SIDE | EDGE_NEEDS_SURFACE, "no surface of its own unless one is beside it");
  assert.equal(edgeBits(water, WEST_SIDE, 20, 62), EDGE_WET | EDGE_SURFACE | CORNERS);
  assert.equal(edgeBits(water, EAST_SIDE, 10, 63), 0, "nothing wet stored there");
  // Inner cells are not listed; the water the two water cells closed below stand on is (stored nowhere, see cellCode).
  assert.equal(water.y.length, 4 + 2);
  assert.equal(edgeBits(water, EAST_SIDE, 30, 61), EDGE_WET);
  assert.equal(edgeBits(undefined, EAST_SIDE, 10, 64), -1, "unknown edge water");
  // A corner cell belongs to two sides.
  const corner = computeEdgeWater(tile([{ x: 0, z: 0, y: 62, state: 1, faces: UP | 4 | 16, flags: TOP }], [SLAB, WATER]), context)!;
  assert.equal(edgeBits(corner, NORTH_SIDE, 0, 62), EDGE_WET | EDGE_SURFACE | EDGE_NEEDS_WALL | CORNERS);
  assert.equal(edgeBits(corner, WEST_SIDE, 0, 62), EDGE_WET | EDGE_SURFACE | EDGE_NEEDS_WALL | CORNERS);
  assert.equal(computeEdgeWater(tile([{ x: 0, z: 0, y: 64, state: 0, faces: UP, flags: TOP }], ["minecraft:grass_block[snowy=false]"]), context), null, "a dry edge has none");
});

test("water on a tile edge follows the neighbour's edge water", () => {
  const context = new MeshContext(waterRegistry), centre = edgeWaterCentre();
  const quads = (east: TileRim | null) => blendedQuads(buildTileMesh(centre, context, 0, east ? around([[1, 0, east]]) : null));
  const eastSides = (q: number[][][], z: number) => q.filter(f => isEastSide(f, 63) && f.every(([, , cz]) => cz >= z && cz <= z + 1)).map(yRange);
  // Unknown neighbour: assume more water there, as before.
  const unknown = quads(null);
  assert.deepEqual(eastSides(unknown, 10), []);
  assert.deepEqual(eastSides(unknown, 30), [[62, 62.875]], "the water's own side stays");
  assert.equal(unknown.filter(q => isTop(q, 63, 40, 60.875)).length, 0);
  // A dry neighbour (nothing wet on its west column): the slabs' water shows toward it.
  const dry = quads(eastNeighbourRim(context, [{ x: 0, z: 10, y: 64, state: 0, faces: UP, flags: TOP }]));
  assert.deepEqual(eastSides(dry, 10), [[64, 64.875]]);
  assert.deepEqual(eastSides(dry, 40), [[60, 61]], "covered water fills its block");
  // A wet neighbour: water beside the first slab, a waterlogged slab beside the open water (no wall
  // between them), and a surface beside the second slab (its water is a surface too).
  const wet = quads(eastNeighbourRim(context, [
    { x: 0, z: 10, y: 64, state: 1, faces: UP | 16, flags: TOP },
    { x: 0, z: 30, y: 62, state: 0, faces: UP | 16, flags: TOP | WATERLOGGED },
    { x: 0, z: 40, y: 60, state: 1, faces: UP | 16, flags: TOP },
  ]));
  assert.deepEqual(eastSides(wet, 10), []);
  assert.deepEqual(eastSides(wet, 30), [], "no water wall against the neighbour's waterlogged slab");
  assert.equal(wet.filter(q => isTop(q, 63, 40, 60.875)).length, 1, "lined up with the neighbouring surface");
  assert.deepEqual(eastSides(wet, 40), [], "the neighbour's water is beside it");
  // Far-view images take the same faces.
  const image = (east: TileRim | null) => rasterizeTile(centre, context, cellColors, 0, 2, east ? around([[1, 0, east]]) : null);
  const dryRim = eastNeighbourRim(context, []);
  assert.notDeepEqual(new Uint8Array(image(dryRim).pixels), new Uint8Array(image(null).pixels));
});

test("a neighbour's edge water makes a mesh stale only where it changes a face", () => {
  const context = new MeshContext(waterRegistry);
  const centre: TileRim = { ...uniformRim("minecraft:plains"), water: computeEdgeWater(edgeWaterCentre(), context) };
  const east = neighbourSlot(1, 0), west = neighbourSlot(-1, 0), none = new Int32Array(9);
  const changes = (slot: number, rim: TileRim) => {
    const rims: (TileRim | null)[] = new Array(9).fill(null), ids = new Int32Array(9);
    rims[neighbourSlot(0, 0)] = centre; ids[neighbourSlot(0, 0)] = 1;
    rims[slot] = rim; ids[slot] = 2;
    return edgeWaterChanges(none, ids, rims);
  };
  // East: the slabs' sides wait on it.
  assert.equal(changes(east, eastNeighbourRim(context, [])), true, "a dry east neighbour opens the slabs' water sides");
  assert.equal(changes(east, eastNeighbourRim(context, [
    { x: 0, z: 10, y: 64, state: 1, faces: UP, flags: TOP }, { x: 0, z: 40, y: 60, state: 1, faces: 16 },
  ])), false, "water beside both slabs: the same faces as assumed");
  assert.equal(changes(east, eastNeighbourRim(context, [
    { x: 0, z: 10, y: 64, state: 1, faces: UP, flags: TOP }, { x: 0, z: 40, y: 60, state: 1, faces: 16 },
    { x: 0, z: 30, y: 62, state: 0, faces: UP, flags: TOP | WATERLOGGED },
  ])), true, "a waterlogged slab beside the open water drops its wall");
  assert.equal(changes(east, { ...uniformRim("minecraft:plains") }), false, "a rim without edge water says nothing");
  // West: nothing on the centre's west edge waits on a neighbour.
  assert.equal(changes(west, eastNeighbourRim(context, [])), false);
  // A neighbour already known when the mesh was built changes nothing.
  const rims: (TileRim | null)[] = new Array(9).fill(null), ids = new Int32Array(9), built = new Int32Array(9);
  rims[neighbourSlot(0, 0)] = centre; rims[east] = eastNeighbourRim(context, []); ids[east] = built[east] = 2;
  assert.equal(edgeWaterChanges(built, ids, rims), false);
});

// ------------------------------------------------------------------ per-face light and sloped water
test("tile version 2 lights each face from its own side; version 1 lights every face like its record", () => {
  const context = new MeshContext(registry);
  const record = { x: 0, z: 0, y: 64, state: 0, faces: UP | SOUTH | EAST, light: 0xf0 }, states = ["minecraft:grass_block[snowy=false]"];
  // Red of the visible faces in model order (up, south, east): the first vertex of each.
  const reds = (t: ReturnType<typeof tile>) => { const bytes = new Uint8Array(buildTileMesh(t, context).vertices); return [0, 1, 2].map(f => bytes[f * 4 * VERTEX_BYTES + 16]); };
  const v1 = reds(tile([record], states));
  // Record 0 listed (gap 0) with the lights of its open faces: up, south, east.
  const v2 = reds(tile([record], states, undefined, { entries: 1, bytes: Buffer.from([0, 0xf0, 0x00, 0xf0]) }));
  assert.equal(v2[0], v1[0], "the top keeps the sky light");
  assert.ok(v2[1] < v1[1] * 0.5, "the south face looks into a dark cell");
  assert.equal(v2[2], v1[2], "the east face keeps the sky light");
  assert.equal(tile([record], states, undefined, { entries: 0, bytes: Buffer.alloc(0) }).faceLights, null, "an empty list");
});

const LEVEL3 = "minecraft:water[level=3]";
const slopeRegistry: ClientRegistry = { ...waterRegistry, states: { ...waterRegistry.states, [LEVEL3]: 4 } };
/** Top quads (every corner above the cell's floor) over column (x, z) at height y. */
const topsOver = (quads: number[][][], x: number, z: number, y: number) =>
  quads.filter(q => q.every(([cx, cy, cz]) => cy > y + 0.1 && cy <= y + 1 && cx >= x && cx <= x + 1 && cz >= z && cz <= z + 1));
const yAt = (q: number[][], x: number, z: number) => q.find(([cx, , cz]) => cx === x && cz === z)![1];
const SHARED_SOURCE_LEVEL3 = 62 + Math.round((8 / 9 * 10 + 5 / 9) / 11 * (63 / 64) * 4096) / 4096;

test("water of different levels meets in a slope, like the game, instead of a step that leaves a gap", () => {
  const context = new MeshContext(slopeRegistry);
  const quads = blendedQuads(buildTileMesh(tile([
    { x: 4, z: 4, y: 62, state: 0, faces: UP | 4 | SOUTH | 16, flags: TOP },   // a source
    { x: 5, z: 4, y: 62, state: 1, faces: UP | 4 | SOUTH | EAST, flags: TOP }, // flowing water (level 3) east of it
  ], [WATER, LEVEL3]), context));
  const [source] = topsOver(quads, 4, 4, 62), [flowing] = topsOver(quads, 5, 4, 62);
  assert.ok(source && flowing);
  for (const z of [4, 5]) {
    assert.equal(yAt(source, 4, z), 62.875, "the source's far side stays at its height");
    assert.ok(Math.abs(yAt(source, 5, z) - yAt(flowing, 5, z)) < 1e-3, "both cells share the corners of their common edge");
    assert.ok(Math.abs(yAt(flowing, 5, z) - SHARED_SOURCE_LEVEL3) < 2e-3);
    assert.ok(Math.abs(yAt(flowing, 6, z) - (62 + 5 / 9 * 63 / 64)) < 2e-3, "the flowing water's far side is at its own height");
  }
  const south = quads.filter(q => q.every(([cx, , cz]) => cz === 5 && cx >= 5 && cx <= 6));
  assert.equal(south.length, 1, "the flowing water's south side");
  assert.deepEqual(south[0].filter(c => c[1] > 62).map(c => c[0]).sort(), [5, 6]);
  assert.ok(Math.abs(yAt(south[0].filter(c => c[1] > 62), 5, 5) - yAt(flowing, 5, 5)) < 1e-3, "sides rise to the corner heights");
});

test("on a tile edge water slopes toward the neighbour's water, and both tiles agree on the shared corners", () => {
  const context = new MeshContext(slopeRegistry);
  const centre = tile([{ x: 63, z: 30, y: 62, state: 0, faces: UP | 4 | SOUTH, flags: TOP }], [WATER]); // its east face meets water
  const neighbour = tile([{ x: 0, z: 30, y: 62, state: 1, faces: UP | 4 | SOUTH | EAST, flags: TOP }], [WATER, LEVEL3]);
  const rimOf = (t: ReturnType<typeof tile>) => ({ ...uniformRim("minecraft:plains"), water: computeEdgeWater(t, context) });
  const edgeYs = (t: ReturnType<typeof tile>, x: number, rims: (TileRim | null)[] | null) =>
    topsOver(blendedQuads(buildTileMesh(t, context, 0, rims)), x === 64 ? 63 : 0, 30, 62)[0].filter(([cx]) => cx === x).map(c => c[1]);
  assert.deepEqual(edgeYs(centre, 64, null), [62.875, 62.875], "an unknown neighbour leaves the cell at its own height");
  const fromCentre = edgeYs(centre, 64, around([[1, 0, rimOf(neighbour)]]));
  assert.ok(fromCentre.every(y => Math.abs(y - SHARED_SOURCE_LEVEL3) < 2e-3), "the level-3 water beyond the edge pulls the east corners down");
  assert.deepEqual(edgeYs(neighbour, 0, around([[-1, 0, rimOf(centre)]])), fromCentre);
  assert.equal(edgeLevel(computeEdgeWater(neighbour, context), WEST_SIDE, 30, 62), 5, "a rim carries each edge cell's fluid level");
});

test("a waterlogged block on a tile edge that shows its surface only beside the neighbour's water slopes with it", () => {
  const context = new MeshContext(slopeRegistry);
  // Nothing stored above the slab, so its water shows a surface only beside one; here the neighbour's level-3 water.
  const centre = tile([{ x: 63, z: 30, y: 62, state: 0, faces: UP | 4 | SOUTH | EAST, flags: WATERLOGGED }], [SLAB]);
  const neighbour = tile([{ x: 0, z: 30, y: 62, state: 1, faces: UP | 4 | SOUTH | EAST, flags: TOP }], [WATER, LEVEL3]);
  const rimOf = (t: ReturnType<typeof tile>) => ({ ...uniformRim("minecraft:plains"), water: computeEdgeWater(t, context) });
  const edge = (t: ReturnType<typeof tile>, x: number, rims: (TileRim | null)[]) => {
    const [top] = topsOver(blendedQuads(buildTileMesh(t, context, 0, rims)), x === 64 ? 63 : 0, 30, 62);
    assert.ok(top, "a surface");
    return top.filter(([cx]) => cx === x).sort((a, b) => a[2] - b[2]).map(c => c[1]);
  };
  const fromCentre = edge(centre, 64, around([[1, 0, rimOf(neighbour)]]));
  assert.ok(fromCentre.every(y => Math.abs(y - SHARED_SOURCE_LEVEL3) < 2e-3), "the slab's water is a source beside the level-3 water");
  assert.deepEqual(edge(neighbour, 0, around([[-1, 0, rimOf(centre)]])), fromCentre, "the neighbour sees the slab's surface too");
});

test("water under a step that the extractor left out still lifts the lower surface to the step, like the game", () => {
  const context = new MeshContext(slopeRegistry);
  // A source on a one-block step, closed below (more water there, stored nowhere: closed all round), beside a lower
  // source: in game the same water above the cell next to it lifts their shared corners to the full block.
  const step = (x: number, faces = UP | 4 | SOUTH | 16 | EAST) => ({ x, z: 10, y: 63, state: 0, faces, flags: TOP });
  const low = (x: number, faces: number) => ({ x, z: 10, y: 62, state: 0, faces, flags: TOP });
  const [top] = topsOver(blendedQuads(buildTileMesh(tile([step(10), low(11, UP | 4 | SOUTH | EAST)], [WATER]), context)), 11, 10, 62);
  assert.deepEqual([yAt(top, 11, 10), yAt(top, 11, 11)], [63, 63], "the corners at the step reach its water: no gap");
  assert.deepEqual([yAt(top, 12, 10), yAt(top, 12, 11)], [62.875, 62.875]);
  // Open below: air under the step's water, nothing to lift the corners.
  const [open] = topsOver(blendedQuads(buildTileMesh(tile([step(10, UP | 2 | 4 | SOUTH | 16 | EAST), low(11, UP | 4 | SOUTH | 16 | EAST)], [WATER]), context)), 11, 10, 62);
  assert.equal(yAt(open, 11, 10), 62.875);
  // Across a tile edge: the step's tile lists the water under it, so the neighbour's surface rises to it too.
  const water = computeEdgeWater(tile([step(63)], [WATER]), context);
  assert.equal(edgeLevel(water, EAST_SIDE, 10, 62), 9, "full: the same water continues above it");
  const rims = around([[-1, 0, { ...uniformRim("minecraft:plains"), water }]]);
  const [beyond] = topsOver(blendedQuads(buildTileMesh(tile([low(0, UP | 4 | SOUTH | EAST)], [WATER]), context, 0, rims)), 0, 10, 62);
  assert.deepEqual([yAt(beyond, 0, 10), yAt(beyond, 0, 11)], [63, 63]);
});

test("edge surfaces wait on the neighbour's water only where it can move their corners", () => {
  const context = new MeshContext(slopeRegistry);
  const centre = tile([
    { x: 63, z: 30, y: 62, state: 0, faces: UP | 4 | SOUTH, flags: TOP }, // a lone source on the east edge
    { x: 63, z: 40, y: 62, state: 0, faces: UP | 4, flags: TOP }, { x: 63, z: 41, y: 62, state: 1, faces: UP | SOUTH, flags: TOP }, // mixed levels
  ], [WATER, LEVEL3]);
  const water = computeEdgeWater(centre, context)!;
  assert.equal(edgeBits(water, EAST_SIDE, 30, 62) & (EDGE_NEEDS_CORNERS | EDGE_UNIFORM), EDGE_NEEDS_CORNERS | EDGE_UNIFORM);
  assert.equal(edgeBits(water, EAST_SIDE, 40, 62) & (EDGE_NEEDS_CORNERS | EDGE_UNIFORM), EDGE_NEEDS_CORNERS, "a different level beside it");
  const changes = (records: TestRecord[]) => {
    const rims: (TileRim | null)[] = new Array(9).fill(null), ids = new Int32Array(9);
    rims[neighbourSlot(0, 0)] = { ...uniformRim("minecraft:plains"), water }; ids[neighbourSlot(0, 0)] = 1;
    rims[neighbourSlot(1, 0)] = { ...uniformRim("minecraft:plains"), water: computeEdgeWater(tile(records, [WATER, LEVEL3]), context) }; ids[neighbourSlot(1, 0)] = 2;
    return edgeWaterChanges(new Int32Array(9), ids, rims);
  };
  assert.equal(changes([{ x: 0, z: 30, y: 62, state: 0, faces: UP | 4 | SOUTH | EAST, flags: TOP }]), false, "more of the same level: corners stay");
  assert.equal(changes([{ x: 0, z: 31, y: 62, state: 1, faces: UP | 4 | SOUTH | EAST, flags: TOP }]), true, "another level diagonally beyond");
  assert.equal(changes([{ x: 0, z: 40, y: 62, state: 0, faces: UP | 4 | EAST, flags: TOP }]), true, "beside a cell whose corners already slope");
  assert.equal(changes([{ x: 0, z: 30, y: 64, state: 1, faces: UP | 4 | SOUTH | EAST, flags: TOP }]), false, "water at another height");
});
