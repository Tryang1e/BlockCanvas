import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import type * as ModelMesh from "../../src/lib/native-map/model-mesh.ts";
import type * as Binary from "../../src/lib/native-map/mesh-binary.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";
import { cubeModel } from "./native-map-model-fixture.ts";

const requireNode = createRequire(import.meta.url);
function load(file: string): Record<string, unknown> {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((specifier: string) => specifier.startsWith(".") ? load(path.resolve(path.dirname(file), specifier + ".ts")) : requireNode(specifier), loaded, loaded.exports);
  return loaded.exports;
}
const { meshBlockModels } = load(path.resolve("src/lib/native-map/model-mesh.ts")) as typeof ModelMesh;
const { encodeChunkMesh } = load(path.resolve("src/lib/native-map/mesh-binary.ts")) as typeof Binary;
const voxel = (x: number, y: number, z: number) => y * 256 + z * 16 + x;
function winding(mesh: ReturnType<typeof meshBlockModels>) {
  for (let offset = 0; offset < mesh.indices.length; offset += 3) {
    const [a, b, c] = mesh.indices.slice(offset, offset + 3).map(index => mesh.positions.slice(index * 3, index * 3 + 3));
    const u = b.map((value, i) => value - a[i]), v = c.map((value, i) => value - a[i]);
    const normal = mesh.normals.slice(mesh.indices[offset] * 3, mesh.indices[offset] * 3 + 3);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(cross.reduce((sum, value, i) => sum + value * normal[i], 0) > 0);
  }
}

test("full cubes share geometry while texture UV repeats once for each original block", () => {
  const out = meshBlockModels(new Uint32Array(16 * 256).fill(1), 16, -32, [cubeModel()]);
  assert.equal(out.positions.length, 24 * 3);
  assert.equal(out.indices.length, 36);
  assert.equal(Math.max(...out.uvs), 16, "a 16 block face repeats the texture 16 times instead of stretching one texture");
  assert.ok(out.atlasRects.every((value, i) => value === [.25, .5, .125, .125][i % 4]));
  assert.equal(Math.min(...out.positions.filter((_, i) => i % 3 === 1)), -32);
  winding(out);
});

test("partial models keep subblock dimensions, protruding heights and neighbor-visible faces", () => {
  const slab = cubeModel(); slab.occluding = false;
  for (const face of slab.faces) {
    for (let i = 1; i < face.positions.length; i += 3) face.positions[i] *= .5;
    if (face.cullface === "up") delete face.cullface;
  }
  const fence = cubeModel(); fence.occluding = false;
  for (const face of fence.faces) {
    delete face.cullface;
    for (let i = 0; i < face.positions.length; i += 3) {
      face.positions[i] = .375 + face.positions[i] * .25;
      face.positions[i + 1] *= 1.5;
      face.positions[i + 2] = .375 + face.positions[i + 2] * .25;
    }
  }
  const voxels = new Uint32Array(256); voxels[voxel(2, 0, 2)] = 1; voxels[voxel(3, 0, 2)] = 2;
  const out = meshBlockModels(voxels, 1, 64, [slab, fence]);
  assert.equal(out.positions.length / 3, 48, "the slab remains visible beside a non-occluding fence");
  assert.ok(out.positions.some((value, i) => i % 3 === 1 && value === 64.5));
  assert.ok(out.positions.some((value, i) => i % 3 === 1 && value === 65.5));
  assert.ok(out.positions.some((value, i) => i % 3 === 0 && value === 3.375));
  winding(out);
});

test("alpha cards and emission survive beside opaque blocks and are never turned into mass cubes", () => {
  const fire = cubeModel(); fire.occluding = false; fire.faces = [fire.faces[4]];
  delete fire.faces[0].cullface; fire.faces[0].emissive = 1;
  const voxels = new Uint32Array(256); voxels[0] = 1; voxels[1] = 2;
  const out = meshBlockModels(voxels, 1, 0, [fire, cubeModel()]);
  assert.equal(out.positions.length / 3, 28);
  assert.equal(out.emissive.filter(value => value === 1).length, 4);
  assert.ok(out.colors.every(value => value === 1), "untinted texture colors are not multiplied by old flat palette colors");
});

test("deep equal-fluid columns cull interior faces instead of exceeding detailed geometry budgets", () => {
  const water = cubeModel(); water.occluding = false;
  for (const face of water.faces) for (let axis = 1; axis < face.positions.length; axis += 3) face.positions[axis] *= .875;
  const out = meshBlockModels(new Uint32Array(100 * 256).fill(1), 100, -64, [water]);
  assert.equal(out.positions.length / 3, (100 * 16 * 4 + 16 * 16 * 2) * 4);
  assert.ok(out.indices.length < 60_000, "submerged internal faces are not sent to the client");
});

test("BCM2 binary preserves UV, atlas, emission and partial-model bounds with strict validation", () => {
  const model = cubeModel(); model.faces[0].emissive = .75;
  const voxels = new Uint32Array(256); voxels[0] = 1;
  const out = meshBlockModels(voxels, 1, 64, [model]);
  const mesh: NativeChunkMesh = { version: 2, ...out, chunkX: -2, chunkZ: 3, minY: 64, maxY: 65, groundY: 65, modifiedAt: 123, assetsRevision: "a".repeat(64) };
  const bytes = encodeChunkMesh(mesh);
  assert.equal(bytes.toString("ascii", 0, 4), "BCM2");
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.length, 64 + 24 * 64 + 36 * 4);
  assert.equal(bytes.readInt32LE(16), -2);
  assert.equal(bytes.readFloatLE(64 + 9 * 4), out.uvs[0]);
  assert.equal(bytes.readFloatLE(64 + 11 * 4), .25);
  assert.equal(bytes.readFloatLE(64 + 15 * 4), .75);
  assert.throws(() => encodeChunkMesh({ ...mesh, uvs: [] }), /attributes/);
  assert.throws(() => encodeChunkMesh({ ...mesh, uvs: out.uvs.map((value, i) => i ? value : Infinity) }), /UV/);
  assert.throws(() => encodeChunkMesh({ ...mesh, atlasRects: out.atlasRects.map((value, i) => i ? value : 1) }), /atlas/);
  assert.throws(() => encodeChunkMesh({ ...mesh, emissive: out.emissive.map(() => 2) }), /emission/);
});

test("detailed mesh bounds pathological geometry without substituting coarse blocks", () => {
  const model = cubeModel(); model.occluding = false;
  for (const face of model.faces) delete face.cullface;
  const voxels = new Uint32Array(70 * 256).fill(1);
  assert.throws(() => meshBlockModels(voxels, 70, 0, [model]), { code: "MESH_TOO_LARGE" });
  assert.throws(() => meshBlockModels(new Uint32Array(1), 1, 0, [model]), { code: "INVALID_CHUNK" });
});
