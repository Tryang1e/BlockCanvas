import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { MeshContext, computeCellColors, computeTileRim, decodeTile, rasterizeTile, type ClientRegistry, type DecodedTile } from "../../src/lib/map-tiles/client/mesher.ts";
import { encodePng, readPng, unfilterPng } from "../../src/lib/map-tiles/client/png.ts";
import { lodBand, mergeUnitImage, parseLodPack, type LodImage } from "../../src/lib/map-tiles/client/lod.ts";
import { neighbourSlot } from "../../src/lib/map-tiles/client/biome-colors.ts";
import { rotateTile, type Rotation } from "../../src/lib/map-tiles/client/projection.ts";
import { manifestStampOf } from "../../src/lib/map-tiles/pack-store.ts";
// @ts-expect-error -- plain ESM helper shared with the extractor (no type declarations)
import { bakeLod, compressTile, encodePack, encodeTile, tileHash } from "../../scripts/map-extract-lib.mjs";

// A small registry and atlas in the renderer's format (as in map-tiles-mesher.test.ts).
const DIRS = ["up", "down", "north", "south", "west", "east"];
const FACES: Record<string, number[][]> = {
  up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], down: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  north: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], south: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  west: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], east: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
};
const cube = DIRS.flatMap((dir, cull) => [...FACES[dir].flat().map(v => v * 256), 0, 0, 256, 0, 256, 256, 0, 256, cull]);
const mat = (cell: number, tint = 0, alpha = 0) => cell | (tint << 12) | (alpha << 15);
const registry: ClientRegistry = {
  format: 2, atlasSize: 64, cellStride: 18, cellSize: 16, cellColumns: 3, directions: DIRS, unknownModel: 2, geometries: [cube],
  models: [[0, ...DIRS.map(d => mat(1, d === "up" ? 1 : 0))], [0, ...DIRS.map(() => mat(2, 4, 2))], [0, ...DIRS.map(() => mat(3))]],
  states: { "minecraft:grass_block[snowy=false]": 0, "minecraft:water[level=0]": 1 },
  biomes: { "minecraft:plains": [0x91bd59, 0x77ab2f, 0xa0a69c, 0x3f76e4], "minecraft:desert": [0xbfb755, 0xaea42a, 0xa0a69c, 0x32a598] },
};
const atlasPixels = new Uint8Array(64 * 64 * 4);
for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
  const i = (y * 64 + x) * 4;
  atlasPixels[i] = (x * 7) & 255; atlasPixels[i + 1] = (y * 5 + 80) & 255; atlasPixels[i + 2] = ((x + y) * 3) & 255;
  atlasPixels[i + 3] = x >= 36 && x < 54 && y < 18 ? 150 : 255; // cell 2 (water) is translucent
}

const STATES = ["minecraft:grass_block[snowy=false]", "minecraft:water[level=0]"];
/** A tile of grass with height bumps, a pond, and a biome change, so rims and edge water matter. */
function tileBytes(tx: number, tz: number, seed: number) {
  const columns: Buffer[] = [];
  for (let z = 0; z < 64; z++) for (let x = 0; x < 64; x++) {
    const pond = (x - 20) ** 2 + (z - 30) ** 2 < 60 + seed, y = 64 + ((x * 3 + z * 5 + seed) % 4);
    const records = pond ? [[63, 1], [62, 0]] : [[y, 0]];
    const column = Buffer.alloc(1 + records.length * 8);
    column[0] = records.length;
    records.forEach(([ry, state], i) => {
      const o = 1 + i * 8;
      column.writeInt16LE(ry, o); column.writeUInt16LE(state, o + 2); column[o + 4] = 63; column[o + 5] = 0xf0; column[o + 6] = x > 40 + seed % 7 ? 1 : 0; column[o + 7] = 0;
    });
    columns.push(column);
  }
  const raw: Buffer = encodeTile({ tx, tz, minY: -64, height: 384, stateNames: STATES, biomeNames: ["minecraft:plains", "minecraft:desert"], body: Buffer.concat(columns) });
  return { raw, compressed: compressTile(raw) as Buffer, hash: tileHash(raw) as string };
}

type World = { root: string; dir: string; tiles: Map<string, { tx: number; tz: number; seed: number }> };

async function writeRegion(world: World, rx: number, rz: number) {
  const list = [...world.tiles.values()].filter(t => Math.floor(t.tx / 8) === rx && Math.floor(t.tz / 8) === rz);
  const file = path.join(world.dir, `r.${rx}.${rz}.bctp`);
  if (!list.length) { await rm(file, { force: true }); return; }
  const built = list.map(t => { const b = tileBytes(t.tx, t.tz, t.seed); return { tx: t.tx, tz: t.tz, compressed: b.compressed, rawLength: b.raw.length, hash: b.hash }; });
  await writeFile(file, encodePack({ rx, rz, registryHash: "00112233aabbccdd", tiles: built }));
}

async function writeExtractionManifest(world: World, stamp: string) {
  const regions: Record<string, { stamp: string; tiles: number; bytes: number }> = {};
  for (const t of world.tiles.values()) {
    const key = `${Math.floor(t.tx / 8)},${Math.floor(t.tz / 8)}`;
    regions[key] = { stamp: `${stamp}:${key}`, tiles: (regions[key]?.tiles ?? 0) + 1, bytes: 1 };
  }
  const manifest = { format: 1, world: "testworld", registryHash: "00112233aabbccdd", sections: 24, minSection: -4, generatedAt: new Date().toISOString(), regions };
  await writeFile(path.join(world.dir, "manifest.json"), JSON.stringify(manifest));
  return manifest;
}

async function setup(): Promise<World> {
  const root = await mkdtemp(path.join(os.tmpdir(), "bc-lod-bake-"));
  const client = path.join(root, "client"), dir = path.join(root, "testworld");
  await mkdir(client, { recursive: true }); await mkdir(dir, { recursive: true });
  const registryJson = JSON.stringify(registry), atlas = encodePng(atlasPixels, 64, 64, data => deflateSync(data));
  const registryHash = createHash("sha256").update(registryJson).digest("hex").slice(0, 16), atlasHash = createHash("sha256").update(atlas).digest("hex").slice(0, 16);
  await writeFile(path.join(client, `registry-${registryHash}.json`), registryJson);
  await writeFile(path.join(client, `atlas-${atlasHash}.png`), atlas);
  await writeFile(path.join(client, "client.json"), JSON.stringify({ format: 2, registry: `registry-${registryHash}.json`, atlas: `atlas-${atlasHash}.png`, registryHash, atlasHash }));
  // Tiles across three regions; (7,7)|(8,7) and (0,0)|(-1,-1) touch across region borders.
  const tiles = new Map<string, { tx: number; tz: number; seed: number }>();
  for (const [tx, tz, seed] of [[0, 0, 1], [1, 0, 2], [7, 7, 3], [8, 7, 4], [-1, -1, 5]]) tiles.set(`${tx},${tz}`, { tx, tz, seed });
  const world = { root, dir, tiles };
  for (const [rx, rz] of [[0, 0], [1, 0], [-1, -1]]) await writeRegion(world, rx, rz);
  await writeExtractionManifest(world, "v1");
  return world;
}

function bake(world: World, ...extra: string[]) {
  const run = spawnSync(process.execPath, ["scripts/map-lod.mjs", "--world", "testworld", "--root", world.root, "--threads", "2", ...extra], { encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split("\n").at(-1)!) as { regionsDrawn: number; regionsReused: number; tilesDrawn: number; images: number[]; packsWritten: number; packsReused: number; packs: number; packsRemoved: number };
}

const lodDir = (world: World) => path.join(world.dir, "lod");
const readManifest = async (world: World) => JSON.parse(await readFile(path.join(lodDir(world), "manifest.json"), "utf8")) as {
  source: string; registryHash: string; atlasHash: string; packs: Record<string, { version: string; units: number; bytes: number }>;
};

/** Decoded images of one pack by unit, as the browser gets them. */
async function packImages(world: World, rotation: number, level: number, px: number, pz: number) {
  const bytes = new Uint8Array(await readFile(path.join(lodDir(world), `${rotation}.${level}.${px}.${pz}.bclp`)));
  const out = new Map<string, LodImage & { sourceHash: string }>(), band = lodBand(level);
  for (const entry of parseLodPack(bytes, { rotation, level, px, pz }).entries) {
    const info = readPng(bytes.subarray(entry.offset, entry.offset + entry.length));
    out.set(`${px * 8 + entry.lx},${pz * 8 + entry.lz}`, { pixels: unfilterPng(info, new Uint8Array(inflateSync(info.data)), true), w: entry.w, h: entry.h, ox: entry.ox / band, oy: entry.oy / band, band, sourceHash: entry.sourceHash });
  }
  return out;
}

test("the baker draws every tile exactly like the browser, merges like the renderer and only redoes what changed", async () => {
  const world = await setup();
  try {
    const first = bake(world);
    assert.equal(first.regionsDrawn, 3);
    assert.equal(first.tilesDrawn, 5);
    assert.equal(first.images[0], 20, "five tiles in four rotations");
    assert.ok(first.images.slice(1).every(n => n > 0), "every merge level has images");
    const manifest = await readManifest(world);
    const extraction = JSON.parse(await readFile(path.join(world.dir, "manifest.json"), "utf8"));
    assert.equal(manifest.source, manifestStampOf(extraction), "records the extraction it was baked from");
    assert.equal(Object.keys(manifest.packs).length, first.packs);
    const files = (await readdir(lodDir(world))).filter(f => f.endsWith(".bclp"));
    assert.deepEqual(files.map(f => f.slice(0, -5)).sort(), Object.keys(manifest.packs).sort(), "one file per listed pack, nothing else");

    // Level 0: the browser's own rasterization with the neighbours' rims (biome blend and edge water across tiles and regions).
    const context = new MeshContext(registry), cellColors = computeCellColors(atlasPixels, registry);
    const decoded = new Map<string, DecodedTile>(), hashes = new Map<string, string>();
    for (const t of world.tiles.values()) {
      const b = tileBytes(t.tx, t.tz, t.seed);
      decoded.set(`${t.tx},${t.tz}`, decodeTile(b.raw.buffer.slice(b.raw.byteOffset, b.raw.byteOffset + b.raw.length) as ArrayBuffer));
      hashes.set(`${t.tx},${t.tz}`, b.hash);
    }
    const rims = new Map([...decoded].map(([k, tile]) => [k, computeTileRim(tile, context)]));
    for (const rotation of [0, 1, 2, 3] as Rotation[]) {
      for (const [k, tile] of decoded) {
        const around = new Array(9).fill(null);
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) around[neighbourSlot(dx, dz)] = rims.get(`${tile.tx + dx},${tile.tz + dz}`) ?? null;
        const expected = rasterizeTile(tile, context, cellColors, rotation, 0.5, around);
        const [x, z] = rotateTile(tile.tx, tile.tz, rotation);
        const image = (await packImages(world, rotation, 0, Math.floor(x / 8), Math.floor(z / 8))).get(`${x},${z}`);
        assert.ok(image, `tile ${k} rotation ${rotation}`);
        assert.equal(image.sourceHash, hashes.get(k), "level-0 images name the tile they were drawn from");
        assert.deepEqual([image.w, image.h, image.ox, image.oy], [expected.w, expected.h, expected.ox, expected.oy]);
        assert.deepEqual(image.pixels, new Uint8Array(expected.pixels), `pixels of ${k} in rotation ${rotation}`);
      }
    }
    // Level 1 from level 0 (every level is checked against its children the same way).
    for (const key of Object.keys(manifest.packs)) {
      const [rotation, level, px, pz] = key.split(".").map(Number);
      if (level === 0) continue;
      const parents = await packImages(world, rotation, level, px, pz);
      const children = new Map<string, LodImage>();
      for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
        if (!manifest.packs[`${rotation}.${level - 1}.${px * 2 + dx}.${pz * 2 + dz}`]) continue;
        for (const [k, image] of await packImages(world, rotation, level - 1, px * 2 + dx, pz * 2 + dz)) children.set(k, image);
      }
      for (const [k, image] of parents) {
        const [ux, uz] = k.split(",").map(Number);
        const expected = mergeUnitImage(level, ux, uz, (dx, dz) => children.get(`${ux * 2 + dx},${uz * 2 + dz}`) ?? null)!;
        assert.deepEqual([image.w, image.h, image.ox, image.oy], [expected.w, expected.h, expected.ox, expected.oy], key);
        assert.deepEqual(image.pixels, expected.pixels, `${key} unit ${k}`);
      }
    }

    // Unchanged: nothing is drawn or written.
    const again = bake(world);
    assert.deepEqual([again.regionsDrawn, again.packsWritten, again.packs], [0, 0, first.packs]);

    // One tile changes: its region and the region holding its neighbour are redrawn, the third is reused.
    world.tiles.set("8,7", { tx: 8, tz: 7, seed: 40 });
    await writeRegion(world, 1, 0);
    await writeExtractionManifest(world, "v2");
    const before = await readManifest(world);
    const changed = bake(world);
    assert.deepEqual([changed.regionsDrawn, changed.regionsReused], [2, 1]);
    const after = await readManifest(world);
    assert.notEqual(after.source, before.source);
    for (const r of [0, 1, 2, 3] as Rotation[]) {
      const [x, z] = rotateTile(-8, -8, r), key = `${r}.0.${Math.floor(x / 8)}.${Math.floor(z / 8)}`;
      assert.equal(after.packs[key].version, before.packs[key].version, `untouched region keeps ${key}`);
      const [cx, cz] = rotateTile(8, 0, r), changedKey = `${r}.0.${Math.floor(cx / 8)}.${Math.floor(cz / 8)}`;
      assert.notEqual(after.packs[changedKey].version, before.packs[changedKey].version, `changed region rewrites ${changedKey}`);
    }

    // A region disappears: its packs go, and the region that bordered it is redrawn without it.
    world.tiles.delete("-1,-1");
    await writeRegion(world, -1, -1);
    await writeExtractionManifest(world, "v3");
    const removed = bake(world);
    assert.equal(removed.regionsDrawn, 1, "the region that lost its neighbour");
    assert.ok(removed.packsRemoved >= 4, "the four level-0 packs of the region are deleted");
    const final = await readManifest(world);
    const remaining = (await readdir(lodDir(world))).filter(f => f.endsWith(".bclp")).map(f => f.slice(0, -5)).sort();
    assert.deepEqual(remaining, Object.keys(final.packs).sort());

    const full = bake(world, "--full");
    assert.equal(full.regionsDrawn, 2, "--full redraws everything");
    assert.deepEqual(Object.fromEntries(Object.entries((await readManifest(world)).packs).map(([k, v]) => [k, v.version])),
      Object.fromEntries(Object.entries(final.packs).map(([k, v]) => [k, v.version])), "and produces the same packs");
  } finally { await rm(world.root, { recursive: true, force: true }); }
});

test("the extractor's follow-up bake (bakeLod) records every extraction, also one without visible change, and reports what it could not do", async () => {
  const world = await setup();
  const elsewhere = await mkdtemp(path.join(os.tmpdir(), "bc-lod-bake-none-"));
  try {
    const first = await bakeLod({ world: "testworld", root: world.root, threads: 2, stderr: "ignore" });
    assert.equal(first.regionsDrawn, 3, JSON.stringify(first));
    // Region files saved again without a visible change: a new extraction stamp over the same tiles.
    const extraction = await writeExtractionManifest(world, "v2");
    const again = await bakeLod({ world: "testworld", root: world.root, threads: 2, stderr: "ignore" });
    assert.deepEqual([again.regionsDrawn, again.packsWritten], [0, 0], "nothing is redrawn");
    assert.equal((await readManifest(world)).source, manifestStampOf(extraction), "yet the bake now matches the new extraction (fresh)");

    assert.match((await bakeLod({ world: "bad.name", root: world.root, threads: 2 })).skipped ?? "", /cannot be served/);
    assert.match((await bakeLod({ world: "testworld", root: elsewhere, threads: 2 })).skipped ?? "", /no client assets/);
    await writeFile(path.join(world.root, "client", "client.json"), "{}");
    assert.match((await bakeLod({ world: "testworld", root: world.root, threads: 2, stderr: "ignore" })).error ?? "", /exited with 1/);
  } finally {
    await rm(world.root, { recursive: true, force: true });
    await rm(elsewhere, { recursive: true, force: true });
  }
});

type BakeSummary = ReturnType<typeof bake> & { badPacks?: number; badTiles?: number; damagedRegions?: string[]; fresh?: boolean };

test("damaged packs are left out, reported, and never baked as current; whole again, the bake is fresh", async () => {
  const world = await setup();
  try {
    bake(world);
    const extraction = JSON.parse(await readFile(path.join(world.dir, "manifest.json"), "utf8"));
    const file = path.join(world.dir, "r.1.0.bctp"), whole = await readFile(file);
    await writeFile(file, Buffer.from("damaged"));
    const broken = bake(world) as BakeSummary;
    assert.deepEqual([broken.badPacks, broken.badTiles, broken.damagedRegions, broken.fresh], [1, 0, ["1,0"], false]);
    assert.equal((await readManifest(world)).source, null, "never claims to match the extraction");

    // Header and index whole, one tile's stored bytes damaged: found when the region is drawn.
    const bytes = Buffer.from(whole), offset = bytes.readUInt32LE(32 + 4);
    bytes.fill(0, offset, offset + 8);
    await writeFile(file, bytes);
    const badTile = bake(world) as BakeSummary;
    assert.deepEqual([badTile.badPacks, badTile.badTiles, badTile.damagedRegions, badTile.fresh], [0, 1, ["1,0"], false]);
    const again = bake(world) as BakeSummary;
    assert.deepEqual([again.regionsDrawn, again.badTiles, again.fresh], [1, 1, false], "drawn and reported again until the pack is whole");

    await writeFile(file, whole);
    const healed = bake(world) as BakeSummary;
    assert.deepEqual([healed.regionsDrawn, healed.fresh, healed.damagedRegions], [1, undefined, undefined]);
    assert.equal((await readManifest(world)).source, manifestStampOf(extraction));
  } finally { await rm(world.root, { recursive: true, force: true }); }
});

test("one extraction or bake per world: a live holder makes the bake exit 75; a lock passed down or left by a dead run does not", async () => {
  const world = await setup();
  try {
    const lockFile = path.join(world.dir, ".map-world.lock");
    const lod = (...extra: string[]) => spawnSync(process.execPath, ["scripts/map-lod.mjs", "--world", "testworld", "--root", world.root, "--threads", "1", ...extra], { encoding: "utf8", timeout: 120_000 });
    const held = JSON.stringify({ token: "parent-token", pid: process.pid, startedAt: new Date().toISOString(), by: "map-extract" });
    await writeFile(lockFile, held);
    const busy = lod();
    assert.equal(busy.status, 75, busy.stderr);
    assert.match(busy.stderr, /being extracted or baked by another run/);
    assert.equal(lod("--held-lock", "someone-else").status, 75, "a token that is not the holder's");
    bake(world, "--held-lock", "parent-token");
    assert.equal(await readFile(lockFile, "utf8"), held, "the parent's lock is kept, not released");

    const dead = spawnSync(process.execPath, ["-e", ""]).pid; // has exited by now
    await writeFile(lockFile, JSON.stringify({ token: "dead", pid: dead, startedAt: new Date().toISOString() }));
    bake(world);
    assert.equal(existsSync(lockFile), false, "replaced, then released when the bake ended");
  } finally { await rm(world.root, { recursive: true, force: true }); }
});
