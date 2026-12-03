import test from "node:test";
import assert from "node:assert/strict";
import { decodeSectionBiomes, biomeTintAt, swampGrassNoise, type ChunkBiomeTints } from "../../src/lib/native-map/biome-tints.ts";
import { BIOME_COLOR_DATA, BIOME_COLOR_DATA_REVISION } from "../../src/lib/native-map/biome-color-data.ts";
import { meshBlockModels } from "../../src/lib/native-map/model-mesh.ts";
import { cubeModel } from "./native-map-model-fixture.ts";
import type { NbtValue } from "../../src/lib/native-map/nbt.ts";

function packed(palette: string[], values: number[]) {
  const bits = Math.max(1, Math.ceil(Math.log2(palette.length))), perLong = Math.floor(64 / bits), bytes = Buffer.alloc(Math.ceil(64 / perLong) * 8);
  values.forEach((value, index) => { const offset = Math.floor(index / perLong) * 8; bytes.writeBigUInt64BE(bytes.readBigUInt64BE(offset) | BigInt(value) << BigInt(index % perLong * bits), offset); });
  return { palette, data: { kind: "long-array" as const, bytes } };
}
const field = (biome: string, section = 0): ChunkBiomeTints => ({ chunkX: -2, chunkZ: 3, sections: new Map([[section, decodeSectionBiomes({ palette: [biome] })!]]) });

test("official biome table covers 26.3 and preserves terrain color overrides", () => {
  assert.equal(BIOME_COLOR_DATA.length, 67); assert.match(BIOME_COLOR_DATA_REVISION, /^[a-f0-9]{64}$/);
  assert.equal(biomeTintAt(field("minecraft:cherry_grove"), "grass", 0, 0, 0), 0xb6db61);
  assert.equal(biomeTintAt(field("minecraft:badlands"), "foliage", 0, 0, 0), 0x9e814d);
  assert.equal(biomeTintAt(field("minecraft:swamp"), "water", 0, 0, 0), 0x617b64);
  assert.equal(biomeTintAt(field("minecraft:dappled_forest"), "grass", 0, 0, 0), 0xdf6827);
  assert.equal(biomeTintAt(field("minecraft:dappled_forest"), "dry_foliage", 0, 0, 0), 0x8c3a04);
});

test("saved quart palettes decode padded long arrays, YZX order and negative sections", () => {
  const palette = ["minecraft:plains", "minecraft:badlands", "minecraft:cherry_grove"], values = Array.from({ length: 64 }, (_, i) => i % 3);
  const data = decodeSectionBiomes(packed(palette, values))!, context: ChunkBiomeTints = { chunkX: -1, chunkZ: -1, sections: new Map([[-2, data]]) };
  for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) {
    const biome = palette[values[x + z * 4 + y * 16]], expected = biomeTintAt(field(biome), "grass", 0, 0, 0);
    assert.equal(biomeTintAt(context, "grass", x * 4 + 3, -32 + y * 4 + 3, z * 4 + 3), expected);
  }
  assert.equal(biomeTintAt(context, "grass", 0, -33, 0), null);
  for (const count of [2, 3, 5, 17, 33, 64]) {
    const names = Array.from({ length: count }, (_, i) => BIOME_COLOR_DATA[i][0]), indices = Array.from({ length: 64 }, (_, i) => i % count);
    const decoded = decodeSectionBiomes(packed(names, indices))!;
    assert.deepEqual([...decoded], indices.map(i => i + 1));
  }
});

test("missing or custom biomes keep the previous tint while malformed palettes fail closed", () => {
  assert.equal(decodeSectionBiomes(undefined), null);
  assert.equal(biomeTintAt(field("custom:world_painter"), "grass", 0, 0, 0), null);
  const invalid: NbtValue[] = ["minecraft:plains", {}, { palette: [] }, { palette: new Array(65).fill("minecraft:plains") }, { palette: ["../bad"] },
    { palette: ["minecraft:plains", "minecraft:swamp"] }, { palette: [1] }, { palette: ["minecraft:plains", "minecraft:swamp"], data: { kind: "long-array", bytes: Buffer.alloc(7) } }];
  const outOfRange = packed(["minecraft:plains", "minecraft:swamp", "minecraft:badlands"], [3]); invalid.push(outOfRange);
  for (const value of invalid) assert.throws(() => decodeSectionBiomes(value), { code: "INVALID_CHUNK" });
});

test("biome face colors split greedy rectangles without changing voxel culling or cloning models", () => {
  const model = cubeModel([.2, .3, .4]); for (const face of model.faces) face.biomeTint = "grass";
  const voxels = new Uint32Array(256); voxels[3] = voxels[4] = 1;
  const data = decodeSectionBiomes(packed(["minecraft:plains", "minecraft:badlands"], Array.from({ length: 64 }, (_, i) => (i % 4) === 0 ? 0 : 1)))!;
  const context: ChunkBiomeTints = { chunkX: 0, chunkZ: 0, sections: new Map([[0, data]]) };
  const originalFaces = model.faces.slice(), mesh = meshBlockModels(voxels, 1, 0, [model], context);
  assert.equal(mesh.positions.length / 3, 40, "Ten exterior faces; the shared internal face stays culled across the biome boundary");
  assert.equal(new Set(Array.from({ length: mesh.colors.length / 3 }, (_, i) => mesh.colors.slice(i * 3, i * 3 + 3).join(','))).size, 2);
  assert.deepEqual(model.faces, originalFaces); assert.deepEqual(model.faces[0].tint, [.2, .3, .4]);
  const solid = meshBlockModels(voxels, 1, 0, [model], field("minecraft:plains")); assert.equal(solid.positions.length / 3, 24, "Matching tint still merges exterior faces");
  model.occluding = false; for (const face of model.faces) face.biomeTint = "water";
  const water = meshBlockModels(voxels, 1, 0, [model], context); assert.equal(water.positions.length / 3, 40, "Water retains original same-state culling");
});

test("absent biome data and unknown definitions preserve exact previous mesh arrays", () => {
  const model = cubeModel([.25, .5, .75]); for (const face of model.faces) face.biomeTint = "grass";
  const voxels = new Uint32Array(4096).fill(1), old = meshBlockModels(voxels, 16, 0, [model]);
  assert.deepEqual(meshBlockModels(voxels, 16, 0, [model], field("custom:unknown")), old);
  assert.deepEqual(meshBlockModels(voxels, 16, 0, [model], { chunkX: 0, chunkZ: 0, sections: new Map() }), old);
  for (const face of model.faces) delete face.biomeTint;
  assert.deepEqual(meshBlockModels(voxels, 16, 0, [model], field("minecraft:swamp")), old);
});

test("swamp modifier remains deterministic across negative and positive absolute world coordinates", () => {
  assert.equal(swampGrassNoise(0, 0), 0);
  const low = field("minecraft:swamp"); low.chunkX = -1; low.chunkZ = -1;
  const expected = swampGrassNoise(-1, -1) < -.1 ? 5011004 : 6975545;
  assert.equal(biomeTintAt(low, "grass", 15, 0, 15), expected);
  for (const x of [-30000000, -513, -1, 0, 511, 30000000]) assert.ok(Number.isFinite(swampGrassNoise(x, -x)));
});

test("swamp float32 noise matches the official 26.3 Java implementation", () => {
  // Captured by BiomeNoiseOracle using the official client.jar, SHA256
  // 4508d006323f24fa02876310c192d739af56516eb259000ac50f0909a68c9a2d.
  const oracle = [[0, 0, 0], [1, 1, 1036515541], [16, 16, 3198633395], [-1, -1, 3183999189], [-16, 31, 3198130446],
    [1535, 759, 3205069690], [5000, 5000, 3198597658], [-5000, 5000, 3196024237], [29999999, -29999999, 1036515541], [123456, -654321, 1062480850]];
  const buffer = new ArrayBuffer(4), floats = new Float32Array(buffer), bits = new Uint32Array(buffer);
  for (const [x, z, expected] of oracle) { floats[0] = swampGrassNoise(x, z); assert.equal(bits[0], expected, `${x},${z}`); }
});
