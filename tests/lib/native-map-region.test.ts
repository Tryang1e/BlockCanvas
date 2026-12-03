import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { deflateSync, gzipSync } from "node:zlib";
import ts from "typescript";
import sharp from "sharp";
import type * as Renderer from "../../src/lib/native-map/region.ts";

// Match application module resolution while executing the real renderer and native sharp.
const requireNode = createRequire(import.meta.url);
const modules = new Map<string, { exports: Record<string, unknown> }>();
function load(file: string): Record<string, unknown> {
  const cached = modules.get(file);
  if (cached) return cached.exports;
  const loadedModule = { exports: {} };
  modules.set(file, loadedModule);
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((specifier: string) => specifier.startsWith(".") ? load(path.resolve(path.dirname(file), specifier + ".ts")) : requireNode(specifier), loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
const { renderRegionTile, packedPaletteIndex } = load(path.resolve("src/lib/native-map/region.ts")) as typeof Renderer;

function text(value: string) { const bytes = Buffer.from(value); const size = Buffer.alloc(2); size.writeUInt16BE(bytes.length); return Buffer.concat([size, bytes]); }
function tag(type: number, name: string, payload: Buffer) { return Buffer.concat([Buffer.from([type]), text(name), payload]); }
function compound(...values: Buffer[]) { return Buffer.concat([...values, Buffer.from([0])]); }
function list(type: number, values: Buffer[]) { const header = Buffer.alloc(5); header[0] = type; header.writeInt32BE(values.length, 1); return Buffer.concat([header, ...values]); }
function paletteData(bits: number, values: Map<number, number>) {
  const perLong = Math.floor(64 / bits);
  const bytes = Buffer.alloc(Math.ceil(4096 / perLong) * 8);
  for (const [index, value] of values) {
    const offset = Math.floor(index / perLong) * 8;
    bytes.writeBigUInt64BE(bytes.readBigUInt64BE(offset) | (BigInt(value) << BigInt((index % perLong) * bits)), offset);
  }
  return bytes;
}
function section(y: number, names: string[], values = new Map<number, number>()) {
  const data = paletteData(Math.max(4, Math.ceil(Math.log2(names.length))), values);
  const length = Buffer.alloc(4); length.writeInt32BE(data.length / 8);
  return compound(tag(1, "Y", Buffer.from([y & 255])), tag(10, "block_states", compound(
    tag(9, "palette", list(10, names.map(name => compound(tag(8, "Name", text("minecraft:" + name)))))),
    ...(names.length > 1 ? [tag(12, "data", Buffer.concat([length, data]))] : []),
  )));
}
function chunk(...sections: Buffer[]) { return tag(10, "", compound(tag(9, "sections", list(10, sections)))); }
async function makeRegion(dir: string, name: string, nbt: Buffer, compression = 2, slot = 0, external = false) {
  const body = compression === 1 ? gzipSync(nbt) : compression === 2 ? deflateSync(nbt) : nbt;
  const sectors = Math.ceil((5 + (external ? 0 : body.length)) / 4096);
  const bytes = Buffer.alloc(8192 + sectors * 4096);
  bytes.writeUIntBE(2, slot * 4, 3); bytes[slot * 4 + 3] = sectors;
  bytes.writeUInt32BE(external ? 1 : body.length + 1, 8192); bytes[8196] = compression | (external ? 128 : 0);
  if (external) {
    const match = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(name)!;
    await writeFile(path.join(dir, `c.${Number(match[1]) * 32 + (slot & 31)}.${Number(match[2]) * 32 + (slot >>> 5)}.mcc`), body);
  } else body.copy(bytes, 8197);
  const file = path.join(dir, name); await writeFile(file, bytes); return file;
}
function colorAt(raw: Buffer, x: number, z: number) { const offset = (z * 512 + x) * 4; return [...raw.subarray(offset, offset + 4)]; }

test("padded palettes decode all supported widths, including bits spanning the 32-bit halves", () => {
  for (let bits = 4; bits <= 12; bits++) {
    const values = new Map(Array.from({ length: 4096 }, (_, index) => [index, index & ((1 << bits) - 1)]));
    const bytes = paletteData(bits, values);
    for (const [index, expected] of values) assert.equal(packedPaletteIndex(bytes, bits, index), expected);
  }
  assert.throws(() => packedPaletteIndex(Buffer.alloc(1), 4, 0), /Truncated/);
});

test("region surfaces choose the highest non-air block, retain transparency and use X-right/Z-down", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bc-native-map-"));
  try {
    const nbt = chunk(section(-1, ["stone"]), section(0, ["air", "red_concrete", "water"], new Map([[15 << 8, 1], [(2 << 8) | (5 << 4) | 3, 2]])));
    const file = await makeRegion(dir, "r.0.0.mca", nbt);
    const [a, b] = await Promise.all([renderRegionTile(file), renderRegionTile(file)]);
    assert.equal(a.png, b.png, "simultaneous requests share the same render result");
    assert.equal(a.groundY, 0, "median surface excludes two isolated taller columns");
    const raw = await sharp(a.png).raw().toBuffer();
    assert.equal(raw.length, 512 * 512 * 4);
    const red = colorAt(raw, 0, 0); assert.ok(red[0] > red[1] * 2); assert.equal(red[3], 255);
    const water = colorAt(raw, 3, 5); assert.ok(water[2] > water[0] * 1.5); assert.equal(water[3], 255);
    const stone = colorAt(raw, 5, 3); assert.equal(stone[0], stone[1]);
    assert.equal(colorAt(raw, 16, 0)[3], 0);
    assert.equal((await renderRegionTile(file)).png, a.png, "unchanged region uses its cached PNG");
    await makeRegion(dir, "r.0.0.mca", chunk(section(0, ["gold_block"])));
    await utimes(file, new Date(), new Date(a.modifiedAt + 2000));
    const changed = await renderRegionTile(file);
    assert.notEqual(changed.png, a.png);
    assert.ok(changed.modifiedAt > a.modifiedAt);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("negative region coordinates resolve external chunks safely, with gzip/zlib/plain support", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bc-native-map-"));
  try {
    for (const compression of [1, 2, 3]) {
      const file = await makeRegion(dir, `r.-1.-${compression}.mca`, chunk(section(0, ["stone"])), compression, 1, true);
      const tile = await renderRegionTile(file);
      const raw = await sharp(tile.png).raw().toBuffer();
      assert.equal(colorAt(raw, 16, 0)[3], 255);
      assert.equal(colorAt(raw, 0, 16)[3], 0);
    }
    const file = await makeRegion(dir, "r.3.3.mca", chunk(section(0, ["stone"])), 4);
    await assert.rejects(renderRegionTile(file), { code: "UNSUPPORTED_COMPRESSION" });
    await assert.rejects(renderRegionTile(path.join(dir, "r.10.10.mca")), { code: "ENOENT" });
    await assert.rejects(renderRegionTile(path.join(dir, "not-a-region.mca")), { code: "INVALID_REGION" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("worker cache bypass observes external MCC changes and returns the new surface height", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bc-native-map-"));
  try {
    const file = await makeRegion(dir, "r.0.0.mca", chunk(section(0, ["stone"])), 2, 0, true);
    const original = await renderRegionTile(file);
    assert.equal(original.groundY, 16);
    await writeFile(path.join(dir, "c.0.0.mcc"), deflateSync(chunk(section(1, ["gold_block"]))));
    const fresh = await renderRegionTile(file, { cache: false });
    assert.equal(fresh.groundY, 32);
    assert.notDeepEqual(fresh.png, original.png);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("26.x palettes accept simple strings, state IDs and heterogeneous-list string wrappers", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bc-native-map-"));
  try {
    const shapes = [list(8, [text("minecraft:gold_block")]), list(10, [compound(tag(8, "id", text("minecraft:gold_block")))]), list(10, [compound(tag(8, "", text("minecraft:gold_block")))])];
    for (let index = 0; index < shapes.length; index++) {
      const section = compound(tag(1, "Y", Buffer.from([0])), tag(10, "block_states", compound(tag(9, "palette", shapes[index]))));
      const file = await makeRegion(dir, `r.${index}.5.mca`, chunk(section));
      const raw = await sharp((await renderRegionTile(file)).png).raw().toBuffer();
      const pixel = colorAt(raw, 0, 0);
      assert.equal(pixel[3], 255);
      assert.ok(pixel[0] > pixel[2] * 2);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("render work rejects excess queued regions instead of growing without a bound", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bc-native-map-"));
  try {
    const files = await Promise.all(Array.from({ length: 72 }, async (_, index) => {
      const file = path.join(dir, `r.${index}.0.mca`);
      await writeFile(file, Buffer.alloc(8192));
      return file;
    }));
    const outcomes = await Promise.allSettled(files.map(file => renderRegionTile(file)));
    const rejected = outcomes.filter(result => result.status === "rejected");
    assert.ok(rejected.length > 0);
    for (const result of rejected) assert.equal(result.reason.code, "OVERLOADED");
    assert.ok(outcomes.some(result => result.status === "fulfilled"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
