import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { encodePng, readPng, unfilterPng } from "../../src/lib/map-tiles/client/png.ts";
import { LOD_HEADER, LOD_ENTRY, encodeLodPack, lodBand, lodIndexBytes, mergeUnitImage, parseLodPack, type LodImage, type LodPackImage } from "../../src/lib/map-tiles/client/lod.ts";
import { tileOrigin } from "../../src/lib/map-tiles/client/projection.ts";

const deflate = (data: Uint8Array) => new Uint8Array(deflateSync(data));
const inflate = (data: Uint8Array) => new Uint8Array(inflateSync(data));

/** Deterministic pseudo-random bytes (xorshift32). */
function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}

/** An independent PNG writer with a chosen filter type per row (PNG spec section 9), for decoder tests. */
function referencePng(pixels: Uint8Array, width: number, height: number, channels: 3 | 4, filters: number[], options: { colour?: number; depth?: number; interlace?: number } = {}) {
  const stride = width * channels, out: number[] = [];
  const at = (y: number, x: number) => (y < 0 || x < 0 ? 0 : pixels[y * stride + x]);
  for (let y = 0; y < height; y++) {
    const type = filters[y % filters.length];
    out.push(type);
    for (let x = 0; x < stride; x++) {
      const raw = at(y, x), a = at(y, x - channels), b = at(y - 1, x), c = at(y - 1, x - channels);
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][type];
      out.push((raw - predictor) & 255);
    }
  }
  const chunk = (type: string, body: Uint8Array) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = options.depth ?? 8; ihdr[9] = options.colour ?? (channels === 4 ? 6 : 2); ihdr[12] = options.interlace ?? 0;
  const idat = deflateSync(Uint8Array.from(out));
  // Split the image data over two IDAT chunks: decoders must concatenate them.
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", idat.subarray(0, 5)), chunk("IDAT", idat.subarray(5)), chunk("IEND", new Uint8Array(0))]));
}

test("PNG: our encoder round-trips exact RGBA values, bottom-up rows stored top row first", () => {
  const next = random(7), width = 13, height = 9, pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = next() & 255;
  const top = encodePng(pixels, width, height, deflate);
  const info = readPng(top);
  assert.deepEqual([info.width, info.height, info.channels], [width, height, 4]);
  assert.deepEqual(unfilterPng(info, inflate(info.data)), pixels, "values come back exactly (no premultiplication or colour management)");
  const flipped = readPng(encodePng(pixels, width, height, deflate, true));
  assert.deepEqual(unfilterPng(flipped, inflate(flipped.data), true), pixels, "bottomUp is symmetric");
  const topDown = unfilterPng(flipped, inflate(flipped.data));
  assert.deepEqual(topDown.subarray(0, width * 4), pixels.subarray((height - 1) * width * 4), "the PNG's first row is the texture's last");
  assert.throws(() => encodePng(pixels, width + 1, height, deflate), /does not match/);
});

test("PNG: every row filter, RGB and split image data decode like the spec says", () => {
  const next = random(99), width = 7, height = 10;
  for (const channels of [4, 3] as const) {
    const pixels = new Uint8Array(width * height * channels);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (next() & 255) >> (i % 3); // some structure for the predictors
    const png = referencePng(pixels, width, height, channels, [0, 1, 2, 3, 4]);
    const info = readPng(png);
    const decoded = unfilterPng(info, inflate(info.data));
    const expected = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      for (let c = 0; c < channels; c++) expected[p * 4 + c] = pixels[p * channels + c];
      if (channels === 3) expected[p * 4 + 3] = 255;
    }
    assert.deepEqual(decoded, expected, `${channels} channels`);
  }
});

test("PNG: unsupported or broken files are refused", () => {
  const pixels = new Uint8Array(4 * 4 * 4).fill(200);
  const good = referencePng(pixels, 4, 4, 4, [0]);
  assert.throws(() => readPng(good.subarray(1)), /Not a PNG/);
  assert.throws(() => readPng(referencePng(pixels, 4, 4, 4, [0], { colour: 3 })), /Unsupported PNG format/, "palette images");
  assert.throws(() => readPng(referencePng(pixels, 4, 4, 4, [0], { depth: 16 })), /Unsupported PNG format/);
  assert.throws(() => readPng(referencePng(pixels, 4, 4, 4, [0], { interlace: 1 })), /Unsupported PNG format/);
  assert.throws(() => readPng(good.subarray(0, good.length - 12)), /Incomplete PNG/, "no IEND");
  assert.throws(() => readPng(good.subarray(0, 48)), /Truncated PNG chunk/, "cut inside the first IDAT");
  const info = readPng(good);
  assert.throws(() => unfilterPng(info, inflate(info.data).subarray(1)), /does not match/);
  const bad = inflate(info.data); bad[0] = 9;
  assert.throws(() => unfilterPng(info, bad), /Invalid PNG filter/);
});

const HASH16 = "00112233445566778899aabbccddeeff";
const image = (lx: number, lz: number, size: number, extra: Partial<LodPackImage> = {}): LodPackImage => ({
  lx, lz, ox: -33 + lx, oy: -50 - lz, w: 66, h: 40 + lz, png: new Uint8Array(size).fill(lx * 8 + lz), contentHash: HASH16, sourceHash: "", inputHash: "0123456789abcdef", ...extra,
});

test("LOD packs: header, sorted index and images round-trip; the version covers header and index", () => {
  const header = { rotation: 2, level: 3, px: -4, pz: 7, registryHash: "0123456789abcdef", atlasHash: "fedcba9876543210" };
  const images = [image(5, 1, 30), image(0, 0, 11, { sourceHash: "ffeeddccbbaa99887766554433221100" }), image(7, 7, 3)];
  const bytes = encodeLodPack(header, images);
  const parsed = parseLodPack(bytes, { rotation: 2, level: 3, px: -4, pz: 7 });
  assert.deepEqual(parsed.header, header);
  assert.deepEqual(parsed.entries.map(e => [e.lx, e.lz]), [[0, 0], [5, 1], [7, 7]], "index sorted by lz, then lx");
  const first = parsed.entries[0];
  assert.deepEqual({ ...first, offset: 0 }, { lx: 0, lz: 0, ox: -33, oy: -50, w: 66, h: 40, offset: 0, length: 11, contentHash: HASH16, sourceHash: "ffeeddccbbaa99887766554433221100", inputHash: "0123456789abcdef" });
  assert.equal(parsed.entries[1].sourceHash, "", "zero hashes read back as empty");
  for (const entry of parsed.entries) assert.ok(bytes.subarray(entry.offset, entry.offset + entry.length).every(v => v === entry.lx * 8 + entry.lz));
  assert.equal(first.offset, LOD_HEADER + 3 * LOD_ENTRY, "images follow the index");
  assert.equal(lodIndexBytes(bytes), LOD_HEADER + 3 * LOD_ENTRY);
  assert.equal(lodBand(0), 0.5);
  assert.equal(lodBand(5), 0.5 / 32);
});

test("LOD packs: malformed or misplaced packs are refused", () => {
  const header = { rotation: 0, level: 0, px: 0, pz: 0, registryHash: "0123456789abcdef", atlasHash: "fedcba9876543210" };
  const bytes = encodeLodPack(header, [image(1, 2, 10)]);
  assert.throws(() => parseLodPack(bytes, { rotation: 0, level: 0, px: 1, pz: 0 }), /does not match its position/);
  assert.throws(() => parseLodPack(bytes.subarray(0, bytes.length - 1)), /Bad pack entry/, "image beyond the file");
  assert.throws(() => parseLodPack(bytes.subarray(0, LOD_HEADER + 10)), /Truncated pack index/);
  const magic = bytes.slice(); magic[0] = 0;
  assert.throws(() => parseLodPack(magic), /Not a BCLP v1 pack/);
  const rotation = bytes.slice(); rotation[5] = 4;
  assert.throws(() => parseLodPack(rotation), /Bad pack header/);
  const empty = bytes.slice(); empty.fill(0, LOD_HEADER + 12, LOD_HEADER + 14); // w = 0
  assert.throws(() => parseLodPack(empty), /Bad pack entry/);
  assert.throws(() => encodeLodPack(header, [image(1, 2, 10), image(1, 2, 4)]), /Bad pack entry/, "two images for one unit");
  assert.throws(() => encodeLodPack(header, [image(8, 0, 4)]), /Bad pack entry/);
  assert.throws(() => encodeLodPack({ ...header, atlasHash: "XYZ" }, []), /Bad hash/);
});

/**
 * The renderer's merge() texel by texel, the way the GPU draws it: each child quad, back to front,
 * covers the unit texels whose centres fall inside it; a centre lands on a child texel corner and the
 * 1/64-texel nudge picks the child texel right of and above it (rows counted down: 2M).
 */
function referenceMerge(level: number, ux: number, uz: number, child: (dx: number, dz: number) => LodImage | null): LodImage | null {
  const span = 1 << level, band = lodBand(level), [uox, uoy] = tileOrigin(ux * span, uz * span);
  const placed: { image: LodImage; x: number; y: number; order: number }[] = [];
  for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
    const image = child(dx, dz);
    if (!image) continue;
    const [ox, oy] = tileOrigin((ux * 2 + dx) * span / 2, (uz * 2 + dz) * span / 2);
    placed.push({ image, x: ox - uox + image.ox, y: oy - uoy + image.oy, order: ux * 2 + dx + uz * 2 + dz });
  }
  if (!placed.length) return null;
  const x0 = Math.floor(Math.min(...placed.map(p => p.x)) * band), y0 = Math.floor(Math.min(...placed.map(p => p.y)) * band);
  const w = Math.ceil(Math.max(...placed.map(p => p.x + p.image.w / p.image.band)) * band) - x0;
  const h = Math.ceil(Math.max(...placed.map(p => p.y + p.image.h / p.image.band)) * band) - y0;
  const out = new Uint8Array(w * h * 4);
  placed.sort((a, b) => a.order - b.order);
  for (let M = y0; M < y0 + h; M++) for (let I = x0; I < x0 + w; I++) {
    const d = ((h - 1 - (M - y0)) * w + I - x0) * 4;
    for (const { image, x, y } of placed) {
      const u = 2 * I + 1 - Math.round(x * image.band), row = 2 * M - Math.round(y * image.band);
      if (u < 0 || u >= image.w || row < 0 || row >= image.h) continue;
      const s = ((image.h - 1 - row) * image.w + u) * 4, a = image.pixels[s + 3];
      for (let c = 0; c < 4; c++) out[d + c] = Math.min(255, Math.round(image.pixels[s + c] + out[d + c] * (1 - a / 255)));
    }
  }
  return { pixels: out, w, h, ox: x0 / band, oy: y0 / band, band };
}

function randomImage(next: () => number, band: number): LodImage {
  const w = 3 + (next() % 70), h = 3 + (next() % 60), pixels = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const kind = next() % 4, a = kind === 0 ? 0 : kind === 1 ? 255 : next() & 255;
    for (let c = 0; c < 3; c++) pixels[i * 4 + c] = Math.round((next() & 255) * a / 255); // premultiplied
    pixels[i * 4 + 3] = a;
  }
  // Offsets in whole texels of the child's band, like rasterizeTile and merged units.
  return { pixels, w, h, ox: (-40 + (next() % 30)) / band, oy: (-90 + (next() % 70)) / band, band };
}

test("mergeUnitImage equals the GPU merge texel by texel at every level, including partial units", () => {
  const next = random(2024);
  for (let trial = 0; trial < 60; trial++) {
    const level = 1 + (trial % 5), ux = (next() % 9) - 4, uz = (next() % 9) - 4, present = 1 + (next() % 15);
    const children = [0, 1, 2, 3].map(i => (present >> i) & 1 ? randomImage(next, lodBand(level - 1)) : null);
    const pick = (dx: number, dz: number) => children[dz * 2 + dx];
    const actual = mergeUnitImage(level, ux, uz, pick), expected = referenceMerge(level, ux, uz, pick);
    assert.ok(actual && expected);
    assert.deepEqual([actual.w, actual.h, actual.ox, actual.oy, actual.band], [expected.w, expected.h, expected.ox, expected.oy, expected.band], `trial ${trial}`);
    assert.deepEqual(actual.pixels, expected.pixels, `trial ${trial}`);
  }
  assert.equal(mergeUnitImage(2, 0, 0, () => null), null, "a unit without children");
  assert.throws(() => mergeUnitImage(2, 0, 0, () => randomImage(next, lodBand(0))), /one band finer/);
});

test("mergeUnitImage composites back to front: the nearer child covers the farther one", () => {
  const solid = (value: number): LodImage => {
    const pixels = new Uint8Array(66 * 66 * 4).fill(value);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255; // opaque
    return { pixels, w: 66, h: 66, ox: -66, oy: -66, band: 0.5 };
  };
  // Children (0,0) and (1,1) are far apart; (1,0) and (0,1) overlap both and are drawn between them.
  const merged = mergeUnitImage(1, 0, 0, (dx, dz) => solid(dx * 100 + dz * 50 + 5))!;
  const at = (I: number, M: number) => merged.pixels[((merged.h - 1 - (M - merged.oy * merged.band)) * merged.w + I - merged.ox * merged.band) * 4];
  // The last child drawn (order 2: dx = dz = 1) wins wherever it reaches, including its own origin.
  const [ox, oy] = tileOrigin(1, 1);
  assert.equal(at(Math.floor((ox - 10) * 0.25), Math.floor((oy - 10) * 0.25)), 155);
});
