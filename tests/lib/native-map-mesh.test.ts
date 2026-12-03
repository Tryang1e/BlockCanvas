import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile, rm, utimes, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { deflateSync, gzipSync } from "node:zlib";
import { setImmediate as yieldTurn } from "node:timers/promises";
import ts from "typescript";
import type * as Mesher from "../../src/lib/native-map/mesh.ts";
import { cubeModel, fixtureAssets } from "./native-map-model-fixture.ts";
import { chunkRevision } from "../../src/lib/native-map/revision.ts";

const requireNode = createRequire(import.meta.url);
function loadMesher(onYield = yieldTurn, assets = fixtureAssets): typeof Mesher {
  const modules = new Map<string, { exports: Record<string, unknown> }>();
  function load(file: string): Record<string, unknown> {
    if (modules.has(file)) return modules.get(file)!.exports;
    const loadedModule = { exports: {} }; modules.set(file, loadedModule);
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    new Function("require", "module", "exports", code)((specifier: string) => specifier === "./block-assets" ? { getBlockAssets: async () => assets } : specifier === "node:timers/promises" ? { setImmediate: onYield } : specifier.startsWith(".") ? load(path.resolve(path.dirname(file), specifier + ".ts")) : requireNode(specifier), loadedModule, loadedModule.exports);
    return loadedModule.exports;
  }
  return load(path.resolve("src/lib/native-map/mesh.ts")) as typeof Mesher;
}
const { greedyVoxelMesh, renderChunkMesh, MAX_MESH_VERTICES, paletteBlockState } = loadMesher();
const voxel = (x: number, y: number, z: number) => y * 256 + z * 16 + x;

test("block palettes retain old and 26.3 shape properties for model selection", () => {
  for (const key of ["Name", "id", ""]) {
    const state = paletteBlockState({ [key]: "minecraft:oak_stairs", Properties: { facing: "east", half: "top", shape: "inner_left" } });
    assert.equal(state.name, "minecraft:oak_stairs");
    assert.deepEqual({ ...state.properties }, { facing: "east", half: "top", shape: "inner_left" });
  }
  const state = paletteBlockState("minecraft:oak_fence[north=true,east=false]");
  assert.deepEqual({ ...state.properties }, { north: "true", east: "false" });
  // Actual 26.3 MCA palette forms: only non-default states serialize their properties.
  const changed = paletteBlockState({ id: "minecraft:oak_stairs", properties: { facing: "east", waterlogged: "false", half: "top", shape: "straight" } });
  assert.deepEqual({ ...changed.properties }, { facing: "east", waterlogged: "false", half: "top", shape: "straight" });
  for (const compact of ["minecraft:oak_slab", { "": "minecraft:oak_slab" }]) {
    assert.equal(paletteBlockState(compact).name, "minecraft:oak_slab");
    assert.deepEqual({ ...paletteBlockState(compact).properties }, {}, "the resolver supplies registered defaults for omitted properties");
  }
  assert.throws(() => paletteBlockState({ Name: "minecraft:stone", Properties: { invalid: 1 } }), { code: "INVALID_CHUNK" });
});

function assertWinding(mesh: ReturnType<typeof greedyVoxelMesh>) {
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const offsets = mesh.indices.slice(i, i + 3).map((index) => index * 3);
    const a = mesh.positions.slice(offsets[0], offsets[0] + 3), b = mesh.positions.slice(offsets[1], offsets[1] + 3), c = mesh.positions.slice(offsets[2], offsets[2] + 3);
    const u = b.map((value, axis) => value - a[axis]), v = c.map((value, axis) => value - a[axis]);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(cross.reduce((sum, value, axis) => sum + value * mesh.normals[offsets[0] + axis], 0) > 0, "triangle winding agrees with its outward normal");
  }
}

test("greedy mesh collapses a solid chunk to six correctly wound faces with absolute Y", () => {
  const mesh = greedyVoxelMesh(new Uint32Array(16 * 256).fill(0xff0001), 16, -32);
  assert.equal(mesh.positions.length / 3, 24); assert.equal(mesh.indices.length, 36);
  assert.equal(Math.min(...mesh.positions.filter((_, index) => index % 3 === 1)), -32);
  assert.equal(Math.max(...mesh.positions.filter((_, index) => index % 3 === 1)), -16);
  assert.deepEqual(mesh.colors.slice(0, 3), [1, 0, 0]);
  assertWinding(mesh);
});

test("greedy mesh retains sealed cave walls, overhang undersides and color boundaries", () => {
  const shell = new Uint32Array(3 * 256);
  for (let y = 0; y < 3; y++) for (let z = 2; z < 5; z++) for (let x = 2; x < 5; x++) shell[voxel(x, y, z)] = 0x888889;
  shell[voxel(3, 1, 3)] = 0;
  const cave = greedyVoxelMesh(shell, 3);
  assert.equal(cave.positions.length / 3, 48, "six exterior and six interior cavity faces survive"); assertWinding(cave);
  const overhang = new Uint32Array(6 * 256); overhang[voxel(4, 0, 4)] = 1; overhang[voxel(4, 5, 4)] = 1;
  const bridge = greedyVoxelMesh(overhang, 6);
  assert.equal(bridge.positions.length / 3, 48);
  assert.ok(bridge.positions.some((y, index) => index % 3 === 1 && y === 5 && bridge.normals[index] === -1), "upper voxel has an underside");
  const colors = new Uint32Array(256); colors[voxel(0, 0, 0)] = 0xff0001; colors[voxel(1, 0, 0)] = 0x000100;
  const colored = greedyVoxelMesh(colors, 1);
  assert.equal(colored.positions.length / 3, 40, "shared internal face is removed without merging different exterior colors"); assertWinding(colored);
});

test("greedy mesh enforces output and input limits", () => {
  assert.throws(() => greedyVoxelMesh(new Uint32Array(1), 1), { code: "INVALID_CHUNK" });
  const volume = new Uint32Array(64 * 256);
  for (let y = 0; y < 64; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) if ((x + y + z) % 2 === 0) volume[voxel(x, y, z)] = 1;
  assert.throws(() => greedyVoxelMesh(volume, 64), { code: "MESH_TOO_LARGE" });
  assert.equal(MAX_MESH_VERTICES, 100_000);
});

function text(value: string) { const bytes = Buffer.from(value), header = Buffer.alloc(2); header.writeUInt16BE(bytes.length); return Buffer.concat([header, bytes]); }
function tag(type: number, name: string, bytes: Buffer) { return Buffer.concat([Buffer.from([type]), text(name), bytes]); }
function compound(...parts: Buffer[]) { return Buffer.concat([...parts, Buffer.from([0])]); }
function list(type: number, values: Buffer[]) { const header = Buffer.alloc(5); header[0] = type; header.writeInt32BE(values.length, 1); return Buffer.concat([header, ...values]); }
function section(y: number, shape: "old" | "string" | "id" | "wrapper" = "old", packed = false) {
  const names = packed ? ["air", "gold_block"] : ["gold_block"];
  const palette = shape === "string" ? list(8, names.map((name) => text(`minecraft:${name}`))) : list(10, names.map((name) => compound(tag(8, shape === "old" ? "Name" : shape === "id" ? "id" : "", text(`minecraft:${name}`)))));
  const data = Buffer.alloc(4 + 256 * 8); data.writeInt32BE(256);
  if (packed) { const index = (7 << 8) | (8 << 4) | 8; data.writeBigUInt64BE(1n << BigInt((index % 16) * 4), 4 + Math.floor(index / 16) * 8); }
  return compound(tag(1, "Y", Buffer.from([y & 255])), tag(10, "block_states", compound(tag(9, "palette", palette), ...(packed ? [tag(12, "data", data)] : []))));
}
function chunk(...sections: Buffer[]) { return tag(10, "", compound(tag(9, "sections", list(10, sections)))); }
async function region(directory: string, chunkX: number, chunkZ: number, data: Buffer, compression = 2, external = false) {
  const encoded = compression === 1 ? gzipSync(data) : compression === 2 ? deflateSync(data) : data;
  const sectors = Math.ceil((5 + (external ? 0 : encoded.length)) / 4096), bytes = Buffer.alloc(8192 + sectors * 4096);
  const slot = ((chunkZ % 32 + 32) % 32) * 32 + ((chunkX % 32 + 32) % 32);
  bytes.writeUIntBE(2, slot * 4, 3); bytes[slot * 4 + 3] = sectors;
  bytes.writeUInt32BE(external ? 1 : encoded.length + 1, 8192); bytes[8196] = compression | (external ? 128 : 0);
  if (external) await writeFile(path.join(directory, `c.${chunkX}.${chunkZ}.mcc`), encoded);
  else encoded.copy(bytes, 8197);
  const file = path.join(directory, `r.${Math.floor(chunkX / 32)}.${Math.floor(chunkZ / 32)}.mca`); await writeFile(file, bytes); return file;
}
async function temporary(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(path.join(tmpdir(), "bc-native-mesh-"));
  t.after(async () => { const relative = path.relative(tmpdir(), directory); assert.ok(relative.startsWith("bc-native-mesh-") && !relative.includes(path.sep)); await rm(directory, { recursive: true, force: true }); });
  return directory;
}

test("saved MCA biome-only changes recolor geometry and change source revisions without terrain writes", async t => {
  const directory = await temporary(t), model = cubeModel([.2, .3, .4]); for (const face of model.faces) face.biomeTint = "grass";
  const { renderChunkMesh: render } = loadMesher(yieldTurn, { revision: "a".repeat(64), resolver: { resolve: () => model } });
  const withBiome = (name: string) => { const base = section(-2); return Buffer.concat([base.subarray(0, -1), tag(10, "biomes", compound(tag(9, "palette", list(8, [text(name)])))), Buffer.from([0])]); };
  const file = await region(directory, -33, -17, chunk(withBiome("minecraft:badlands")));
  const sourceBefore = await readFile(file), before = await chunkRevision(file, -33, -17), badlands = await render(file, -33, -17);
  assert.deepEqual(await readFile(file), sourceBefore); assert.equal(badlands.minY, -32); assert.equal(badlands.maxY, -16);
  assert.deepEqual(badlands.colors.slice(0, 3), [0x90 / 255, 0x81 / 255, 0x4d / 255]);
  await region(directory, -33, -17, chunk(withBiome("minecraft:cherry_grove")));
  const after = await chunkRevision(file, -33, -17), cherry = await render(file, -33, -17);
  assert.notEqual(after.revision, before.revision); assert.deepEqual(cherry.positions, badlands.positions);
  assert.deepEqual(cherry.colors.slice(0, 3), [0xb6 / 255, 0xdb / 255, 0x61 / 255]);
});

test("chunk extraction reads old and 26.3 palettes, padded blocks and center ground height", async (t) => {
  const directory = await temporary(t);
  for (const shape of ["old", "string", "id", "wrapper"] as const) {
    const file = await region(directory, 0, 0, chunk(section(-2, shape, true)));
    const mesh = await renderChunkMesh(file, 0, 0);
    assert.equal(mesh.version, 2); assert.equal(mesh.positions.length / 3, 24);
    assert.equal(mesh.minY, -25); assert.equal(mesh.maxY, -24); assert.equal(mesh.groundY, -24);
    assert.ok(mesh.colors[0] > mesh.colors[2] * 2); assertWinding(mesh);
  }
});

test("saved chunks omit only a verified world floor and retain floating or unknown undersides", async t => {
  const directory = await temporary(t);
  const withFloor = (sectionY: number, floor: number | string | undefined) => {
    const value = Buffer.alloc(4); if (typeof floor === "number") value.writeInt32BE(floor);
    const floorTag = floor === undefined ? [] : [typeof floor === "string" ? tag(8, "yPos", text(floor)) : tag(3, "yPos", value)];
    return tag(10, "", compound(...floorTag, tag(9, "sections", list(10, [section(sectionY)]))));
  };
  for (const [sectionY, floor, quads] of [
    [-4, -4, 5], [-2, -4, 6], [-4, undefined, 6], [-4, "-4", 6], [-4, -129, 6], [-4, 128, 6], [-4, -3, 6],
  ] as const) {
    const file = await region(directory, 0, 0, withFloor(sectionY, floor));
    const before = await readFile(file), mesh = await renderChunkMesh(file, 0, 0);
    assert.equal(mesh.indices.length / 6, quads, `section=${sectionY}, yPos=${floor}`);
    assert.equal(mesh.minY, sectionY * 16); assert.equal(mesh.maxY, (sectionY + 1) * 16);
    assert.equal(mesh.groundY, (sectionY + 1) * 16); assertWinding(mesh);
    assert.deepEqual(await readFile(file), before, "surface filtering never writes to a saved world");
  }
});

test("the production MCA path excludes sealed cavity faces before encoding", async t => {
  const directory = await temporary(t), data = Buffer.alloc(4 + 256 * 8, 0x11); data.writeInt32BE(256);
  const index = voxel(8, 7, 8), offset = 4 + Math.floor(index / 16) * 8;
  data.writeBigUInt64BE(data.readBigUInt64BE(offset) & ~(15n << BigInt((index % 16) * 4)), offset);
  const palette = list(8, [text("minecraft:air"), text("minecraft:gold_block")]);
  const saved = compound(tag(1, "Y", Buffer.from([0])), tag(10, "block_states", compound(tag(9, "palette", palette), tag(12, "data", data))));
  const file = await region(directory, 0, 0, chunk(saved)), mesh = await renderChunkMesh(file, 0, 0);
  assert.equal(mesh.indices.length / 6, 6, "six exterior faces survive while six closed cave faces are omitted");
  assert.equal(mesh.minY, 0); assert.equal(mesh.maxY, 16); assertWinding(mesh);
});

test("negative chunk addresses safely resolve external gzip, zlib and raw MCC files", async (t) => {
  const directory = await temporary(t);
  for (const compression of [1, 2, 3]) {
    const file = await region(directory, -1, -33, chunk(section(0)), compression, true);
    const mesh = await renderChunkMesh(file, -1, -33);
    assert.equal(mesh.chunkX, -1); assert.equal(mesh.chunkZ, -33); assert.equal(mesh.maxY, 16); assert.equal(mesh.groundY, 16);
    await assert.rejects(renderChunkMesh(file, 0, 0), { code: "INVALID_REGION" });
    await assert.rejects(renderChunkMesh(file, -2, -33), { code: "CHUNK_MISSING" });
  }
});

test("meshing rejects region and external chunk modifications instead of publishing mixed revisions", async (t) => {
  const directory = await temporary(t);
  for (const external of [false, true]) {
    const file = await region(directory, 0, 0, chunk(section(0)), 2, external);
    const target = external ? path.join(directory, "c.0.0.mcc") : file;
    let changed = false;
    const mesher = loadMesher(async () => { if (!changed) { changed = true; await utimes(target, new Date(), new Date(Date.now() + 2000)); } await yieldTurn(); });
    await assert.rejects(mesher.renderChunkMesh(file, 0, 0), { code: "SOURCE_CHANGED" });
  }
});

test("missing, unsupported and malformed chunks fail explicitly; reads leave source bytes unchanged", async (t) => {
  const directory = await temporary(t);
  let file = await region(directory, 0, 0, chunk(section(0)), 4);
  await assert.rejects(renderChunkMesh(file, 0, 0), { code: "UNSUPPORTED_COMPRESSION" });
  file = await region(directory, 0, 0, Buffer.from([10, 0, 0, 12, 0]));
  await assert.rejects(renderChunkMesh(file, 0, 0), { code: "INVALID_CHUNK" });
  file = await region(directory, 0, 0, chunk(section(0)));
  const before = await readFile(file); await renderChunkMesh(file, 0, 0); assert.deepEqual(await readFile(file), before);
});
