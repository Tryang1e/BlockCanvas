import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { TilePackStore, TileStoreError, extractionStamp, isValidTileHash, parseLodLevel, parseLodRotation, parseRegionCoordinate, parseTileCoordinate } from "../../src/lib/map-tiles/pack-store.ts";
import { encodeLodPack, lodIndexBytes } from "../../src/lib/map-tiles/client/lod.ts";
import { TileRequestLimiter } from "../../src/lib/map-tiles/limiter.ts";
// @ts-expect-error -- plain ESM helper shared with the extractor (no type declarations)
import { PACK_COMPRESSION, compressTile, decodeTile, encodePack, encodeTile, tileHash } from "../../scripts/map-extract-lib.mjs";

const gz = (raw: Buffer) => compressTile(raw) as Buffer;

/** A minimal valid tile whose first column holds one record at height `y`. */
function tileBytes(tx: number, tz: number, y: number) {
  const body = Buffer.alloc(4096 + 8);
  body[0] = 1; body.writeInt16LE(y, 1); body.writeUInt16LE(0, 3); body[5] = 1; body[6] = 0xf0; body[7] = 0; body[8] = 1;
  const raw: Buffer = encodeTile({ tx, tz, minY: -64, height: 384, stateNames: ["minecraft:stone"], biomeNames: ["minecraft:plains"], body });
  return { raw, compressed: gz(raw), hash: tileHash(raw) as string };
}

async function writePack(dir: string, rx: number, rz: number, tiles: [number, number, number][]) {
  const built = tiles.map(([tx, tz, y]) => { const t = tileBytes(tx, tz, y); return { tx, tz, compressed: t.compressed, rawLength: t.raw.length, hash: t.hash }; });
  const target = path.join(dir, `r.${rx}.${rz}.bctp`);
  await writeFile(`${target}.tmp`, encodePack({ rx, rz, registryHash: "0123456789abcdef", tiles: built }));
  await rename(`${target}.tmp`, target);
  return built;
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "bc-tiles-"));
  const dir = path.join(root, "testworld");
  await mkdir(dir, { recursive: true });
  const a = await writePack(dir, 0, 0, [[0, 0, 70], [7, 7, 71], [3, 2, 72]]);
  const b = await writePack(dir, -1, 0, [[-1, 0, 80]]);
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({
    format: 1, world: "testworld", registryHash: "0123456789abcdef", sections: 24, minSection: -4, generatedAt: "2026-12-02T00:00:00.000Z",
    regions: { "0,0": { stamp: "x", tiles: 3, bytes: 1 }, "-1,0": { stamp: "y", tiles: 1, bytes: 1 }, "5,5": { stamp: "z", tiles: 0, bytes: 0 } },
  }));
  let clock = 1_000_000;
  const store = new TilePackStore(root, { now: () => clock, statIntervalMs: 1000 });
  return { root, dir, store, a, b, advance: (ms: number) => { clock += ms; } };
}

test("world summary comes from the manifest and ignores empty regions", async () => {
  const f = await fixture();
  try {
    const summary = await f.store.world("testworld");
    assert.deepEqual(summary, {
      world: "testworld", registryHash: "0123456789abcdef", minY: -64, height: 384, generatedAt: "2026-12-02T00:00:00.000Z",
      tiles: 4, bounds: { minTx: -8, maxTx: 7, minTz: 0, maxTz: 7 },
    });
    assert.equal(await f.store.world("missing_world"), null);
    await assert.rejects(f.store.world("../escape"), TileStoreError);
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("rectangle queries return sorted entries across region packs and enforce bounds", async () => {
  const f = await fixture();
  try {
    const all = await f.store.query("testworld", -8, 0, 7, 7);
    assert.deepEqual(all.map(e => [e.tx, e.tz]), [[-1, 0], [0, 0], [3, 2], [7, 7]]);
    assert.deepEqual((await f.store.query("testworld", 1, 1, 5, 5)).map(e => [e.tx, e.tz]), [[3, 2]]);
    assert.deepEqual(await f.store.query("testworld", 100, 100, 101, 101), []);
    await assert.rejects(f.store.query("testworld", 0, 0, 64, 0), RangeError);
    await assert.rejects(f.store.query("testworld", 5, 0, 4, 0), RangeError);
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("tile bytes decode to the requested tile; missing or out-of-range tiles are null", async () => {
  const f = await fixture();
  try {
    const found = await f.store.tile("testworld", 3, 2);
    assert.ok(found);
    assert.equal(found.entry.hash, f.a[2].hash);
    assert.equal(found.entry.encoding, "gzip", "default packs carry gzip payloads");
    const tile = decodeTile(zlib.gunzipSync(found.bytes));
    assert.deepEqual([tile.tx, tile.tz, tile.columns[0][0].y], [3, 2, 72]);
    assert.equal(await f.store.tile("testworld", 4, 4), null);
    assert.equal(await f.store.tile("testworld", 9_000_000, 0), null);
    assert.equal(await f.store.tile("nowhere", 0, 0), null);
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("Brotli packs are reported as such so clients pick the right decoder", async () => {
  const f = await fixture();
  try {
    const raw: Buffer = encodeTile({ tx: 16, tz: 16, minY: -64, height: 384, stateNames: ["minecraft:stone"], biomeNames: ["minecraft:plains"], body: Buffer.alloc(4096) });
    const compressed: Buffer = compressTile(raw, PACK_COMPRESSION.brotli);
    await writeFile(path.join(f.dir, "r.2.2.bctp"), encodePack({ rx: 2, rz: 2, registryHash: "0", compression: PACK_COMPRESSION.brotli, tiles: [{ tx: 16, tz: 16, compressed, rawLength: raw.length, hash: tileHash(raw) }] }));
    const found = await f.store.tile("testworld", 16, 16);
    assert.equal(found?.entry.encoding, "br");
    assert.deepEqual(zlib.brotliDecompressSync(found!.bytes), raw);
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("atomically replaced packs: no handle blocks the rename and reads never mix versions", async () => {
  const f = await fixture();
  try {
    const before = await f.store.tile("testworld", 0, 0);
    assert.equal((await f.store.query("testworld", 0, 0, 7, 7)).length, 3); // warm the index cache
    // On Windows this rename fails with EPERM if the store kept the pack open.
    await writePack(f.dir, 0, 0, [[0, 0, 99]]);
    const after = await f.store.tile("testworld", 0, 0);
    assert.notEqual(after?.entry.hash, before?.entry.hash, "tile reads validate the index against the opened file");
    assert.equal(decodeTile(zlib.gunzipSync(after!.bytes)).columns[0][0].y, 99);
    assert.equal(await f.store.tile("testworld", 7, 7), null, "tiles removed by the new pack disappear");
    f.advance(1500);
    assert.deepEqual((await f.store.query("testworld", 0, 0, 7, 7)).map(e => [e.tx, e.tz]), [[0, 0]], "index queries refresh after the stat interval");
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("region packs: the whole stored file under the version the index lists; the version follows content", async () => {
  const f = await fixture();
  try {
    const { entries, regions } = await f.store.queryRegions("testworld", -8, 0, 7, 7);
    assert.equal(entries.length, 4);
    assert.deepEqual(regions.map(r => [r.rx, r.rz, r.tiles]), [[-1, 0, 1], [0, 0, 3]]);
    const listed = regions.find(r => r.rx === 0)!;
    const pack = await f.store.regionPack("testworld", 0, 0);
    assert.ok(pack);
    assert.deepEqual(pack.bytes, await readFile(path.join(f.dir, "r.0.0.bctp")), "the stored pack, byte for byte");
    assert.equal(pack.version, listed.version);
    assert.equal(listed.bytes, pack.bytes.length);
    assert.equal(pack.encoding, "gzip");
    assert.equal(pack.entries.size, 3);
    assert.ok(isValidTileHash(pack.version), "versions use the tile hash syntax (?v=)");
    assert.equal(await f.store.regionPack("testworld", 4, 4), null);
    await writePack(f.dir, 0, 0, [[0, 0, 99]]);
    const changed = await f.store.regionPack("testworld", 0, 0);
    assert.notEqual(changed!.version, pack.version, "new content, new version");
    f.advance(1500);
    const again = await f.store.queryRegions("testworld", 0, 0, 7, 7);
    assert.deepEqual(again.regions.map(r => [r.rx, r.rz, r.version, r.tiles]), [[0, 0, changed!.version, 1]]);
    assert.deepEqual((await f.store.queryRegions("testworld", 1, 1, 2, 1)).regions, [], "packs without tiles in the rectangle are not listed");
    assert.equal(parseRegionCoordinate("62500"), 62500);
    assert.equal(parseRegionCoordinate("62501"), null, "a region's tiles must stay within the tile coordinate limit");
    assert.equal(parseRegionCoordinate("-3"), -3);
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("packs above the size cap are refused for region responses; single tiles still work", async () => {
  const f = await fixture();
  try {
    const small = new TilePackStore(f.root, { maxPackBytes: 64 });
    await assert.rejects(small.regionPack("testworld", 0, 0), (error: unknown) => error instanceof TileStoreError && error.code === "TOO_LARGE");
    assert.ok(await small.tile("testworld", 0, 0));
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("corrupted or mislabelled packs are rejected", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.dir, "r.2.2.bctp"), Buffer.from("not a pack at all, definitely not"));
    await assert.rejects(f.store.query("testworld", 16, 16, 16, 16), TileStoreError);
    // A valid pack stored under the wrong region name must not be served for that region.
    const misplaced = encodePack({ rx: 0, rz: 0, registryHash: "0", tiles: f.a.slice(0, 1) });
    await writeFile(path.join(f.dir, "r.3.3.bctp"), misplaced);
    await assert.rejects(f.store.tile("testworld", 24, 24), TileStoreError);
    await assert.rejects(f.store.regionPack("testworld", 3, 3), TileStoreError, "region responses validate the pack too");
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("coordinate and hash parsing is strict", () => {
  assert.equal(parseTileCoordinate("12"), 12);
  assert.equal(parseTileCoordinate("-7"), -7);
  for (const bad of ["", "01", "1e3", " 1", "1.5", "-0x1", "99999999", null, undefined]) assert.equal(parseTileCoordinate(bad as string | null), null, String(bad));
  assert.equal(isValidTileHash("0123456789abcdef0123456789abcdef"), true);
  for (const bad of ["0123456789ABCDEF0123456789abcdef", "abc", "", null]) assert.equal(isValidTileHash(bad as string | null), false);
});

test("tile limiter applies viewer burst, refill, concurrency and global caps", () => {
  let now = 0;
  const limiter = new TileRequestLimiter({ viewerRate: 10, viewerBurst: 2, viewerConcurrency: 2, globalRate: 1000, globalBurst: 1000, globalConcurrency: 3, now: () => now });
  const a1 = limiter.admit()!; assert.ok(a1.identify("a"));
  const a2 = limiter.admit()!; assert.ok(a2.identify("a"));
  const a3 = limiter.admit()!; assert.equal(a3.identify("a"), false, "viewer concurrency cap"); a3.release();
  a1.release(); a2.release();
  const a4 = limiter.admit()!; assert.equal(a4.identify("a"), false, "burst exhausted"); a4.release();
  now += 100; // +1 token at 10/s
  const a5 = limiter.admit()!; assert.ok(a5.identify("a")); a5.release();
  const held = [limiter.admit()!, limiter.admit()!, limiter.admit()!];
  assert.equal(limiter.admit(), null, "global concurrency cap");
  held.forEach(t => t.release());
  assert.equal(limiter.inFlight, 0);
  const b = limiter.admit()!; assert.ok(b.identify("b"), "other viewers keep their own lane"); b.release();
});

// ---------------------------------------------------------------- baked LOD packs
const LOD_ASSETS = { registryHash: "0123456789abcdef", atlasHash: "fedcba9876543210" };
const lodImage = (lx: number, lz: number) => ({ lx, lz, ox: -33, oy: -40, w: 66, h: 50, png: new Uint8Array([lx, lz, 7]), contentHash: "", sourceHash: "", inputHash: "" });
const lodVersion = (bytes: Uint8Array) => createHash("sha256").update(bytes.subarray(0, lodIndexBytes(bytes))).digest("hex").slice(0, 32);

async function bake(f: Awaited<ReturnType<typeof fixture>>) {
  const lodDir = path.join(f.dir, "lod");
  await mkdir(lodDir, { recursive: true });
  const a = encodeLodPack({ ...LOD_ASSETS, rotation: 0, level: 0, px: 0, pz: 0 }, [lodImage(3, 2), lodImage(0, 0)]);
  const b = encodeLodPack({ ...LOD_ASSETS, rotation: 1, level: 2, px: -1, pz: 0 }, [lodImage(7, 7)]);
  await writeFile(path.join(lodDir, "0.0.0.0.bclp"), a);
  await writeFile(path.join(lodDir, "1.2.-1.0.bclp"), b);
  const extraction = JSON.parse(await readFile(path.join(f.dir, "manifest.json"), "utf8"));
  const manifest = {
    format: 1, world: "testworld", ...LOD_ASSETS, source: extractionStamp(extraction), generatedAt: "2026-12-03T00:00:00.000Z", regions: {},
    packs: {
      "0.0.0.0": { version: lodVersion(a), units: 2, bytes: a.length },
      "1.2.-1.0": { version: lodVersion(b), units: 1, bytes: b.length, stamp: "kept by the baker" },
      "0.0.5.5": { version: "not-a-version", units: 1, bytes: 10 },
      "4.0.0.0": { version: lodVersion(a), units: 1, bytes: 10 },
      "0.6.0.0": { version: lodVersion(a), units: 1, bytes: 10 },
      "0.0.1.1": { version: lodVersion(a), units: 65, bytes: 10 },
      "0.0.99999999.0": { version: lodVersion(a), units: 1, bytes: 10 },
    },
  };
  await writeFile(path.join(lodDir, "manifest.json"), JSON.stringify(manifest));
  return { lodDir, a, b, extraction, manifest };
}

test("LOD queries list baked packs by rotation, level and pack rectangle; malformed entries are skipped", async () => {
  const f = await fixture();
  try {
    const { a, b } = await bake(f);
    assert.deepEqual(await f.store.lodQuery("testworld", 0, 0, -2, -2, 2, 2), {
      ...LOD_ASSETS, fresh: true, generatedAt: "2026-12-03T00:00:00.000Z", packs: [{ px: 0, pz: 0, version: lodVersion(a), units: 2, bytes: a.length }],
    });
    assert.deepEqual((await f.store.lodQuery("testworld", 1, 2, -1, 0, -1, 0))!.packs, [{ px: -1, pz: 0, version: lodVersion(b), units: 1, bytes: b.length }]);
    assert.deepEqual((await f.store.lodQuery("testworld", 0, 0, 1, 1, 3, 3))!.packs, [], "outside the rectangle (and the malformed 0.0.1.1)");
    assert.deepEqual((await f.store.lodQuery("testworld", 0, 1, -2, -2, 2, 2))!.packs, [], "another level");
    assert.deepEqual((await f.store.lodQuery("testworld", 2, 0, -2, -2, 2, 2))!.packs, [], "another rotation");
    await assert.rejects(f.store.lodQuery("testworld", 0, 0, 0, 0, 64, 0), RangeError);
    await assert.rejects(f.store.lodQuery("testworld", 4, 0, 0, 0, 0, 0), RangeError);
    await assert.rejects(f.store.lodQuery("testworld", 0, 6, 0, 0, 0, 0), RangeError);
    assert.equal(await f.store.lodQuery("missing_world", 0, 0, 0, 0, 0, 0), null, "no tiles, no LOD");
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("LOD packs: the stored file under its version, validated against its name and size cap", async () => {
  const f = await fixture();
  try {
    const { lodDir, a, b } = await bake(f);
    const pack = await f.store.lodPack("testworld", 0, 0, 0, 0);
    assert.ok(pack);
    assert.deepEqual(new Uint8Array(pack.bytes), a, "byte for byte");
    assert.equal(pack.version, lodVersion(a), "the version the manifest lists");
    assert.equal(pack.units, 2);
    assert.equal((await f.store.lodPack("testworld", 1, 2, -1, 0))?.version, lodVersion(b));
    assert.equal(await f.store.lodPack("testworld", 0, 0, 9, 9), null);
    assert.equal(await f.store.lodPack("testworld", 0, 0, 90_000, 0), null, "outside the coordinate limit");
    await writeFile(path.join(lodDir, "2.0.0.0.bclp"), a); // a rotation-0 pack under rotation 2's name
    await assert.rejects(f.store.lodPack("testworld", 2, 0, 0, 0), (error: unknown) => error instanceof TileStoreError && error.code === "INVALID_PACK");
    await writeFile(path.join(lodDir, "0.1.0.0.bclp"), Buffer.from("BCLP but not really a pack at all, no"));
    await assert.rejects(f.store.lodPack("testworld", 0, 1, 0, 0), (error: unknown) => error instanceof TileStoreError && error.code === "INVALID_PACK");
    const small = new TilePackStore(f.root, { maxPackBytes: 64 });
    await assert.rejects(small.lodPack("testworld", 0, 0, 0, 0), (error: unknown) => error instanceof TileStoreError && error.code === "TOO_LARGE");
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("LOD freshness follows the extraction; a missing bake is null and a broken manifest an error", async () => {
  const f = await fixture();
  try {
    const { lodDir, extraction, manifest } = await bake(f);
    assert.equal((await f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0))!.fresh, true);
    extraction.regions["0,0"].stamp = "re-extracted";
    await writeFile(path.join(f.dir, "manifest.json"), JSON.stringify(extraction));
    assert.equal((await f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0))!.fresh, true, "cached until the stat interval passes");
    f.advance(1500);
    assert.equal((await f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0))!.fresh, false, "the bake lags behind the new extraction");
    await writeFile(path.join(lodDir, "manifest.json"), JSON.stringify({ ...manifest, source: undefined }));
    f.advance(1500);
    assert.equal((await f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0))!.fresh, false, "a bake that names no extraction is never fresh");
    await rm(path.join(lodDir, "manifest.json"));
    f.advance(1500);
    assert.equal(await f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0), null);
    await writeFile(path.join(lodDir, "manifest.json"), "{ broken");
    f.advance(1500);
    await assert.rejects(f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0), TileStoreError);
    await writeFile(path.join(lodDir, "manifest.json"), JSON.stringify({ ...manifest, format: 2 }));
    f.advance(1500);
    await assert.rejects(f.store.lodQuery("testworld", 0, 0, 0, 0, 0, 0), TileStoreError);
  } finally { await f.store.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("LOD parameters are strict and the extraction stamp covers what shapes the tiles", () => {
  assert.deepEqual(["0", "3", "4", "01", "", "-1", null].map(v => parseLodRotation(v)), [0, 3, null, null, null, null, null]);
  assert.deepEqual(["0", "5", "6", "05", "x", null].map(v => parseLodLevel(v)), [0, 5, null, null, null, null]);
  const base = { registryHash: "r", sections: 24, minSection: -4, regions: { "0,0": { stamp: "a", tiles: 3 }, "1,0": { stamp: "b", tiles: 0 } } };
  const stamp = extractionStamp(base);
  assert.match(stamp, /^[0-9a-f]{24}$/);
  assert.equal(extractionStamp({ ...base, regions: { "1,0": { stamp: "b", tiles: 0 }, "0,0": { stamp: "a", tiles: 3 } } }), stamp, "key order does not matter");
  for (const changed of [{ ...base, sections: 25 }, { ...base, registryHash: "q" }, { ...base, regions: { ...base.regions, "0,0": { stamp: "a", tiles: 4 } } },
    { ...base, regions: { "0,0": { stamp: "a", tiles: 3 } } }]) assert.notEqual(extractionStamp(changed), stamp);
});
