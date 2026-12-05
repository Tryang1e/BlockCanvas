import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import type * as ModelMesh from "../../src/lib/native-map/model-mesh.ts";
import type { ResolvedBlockModel } from "../../src/lib/native-map/model-resolver.ts";
import { cubeModel } from "./native-map-model-fixture.ts";

const requireNode = createRequire(import.meta.url);
function load(file: string): Record<string, unknown> {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((specifier: string) => specifier.startsWith(".") ? load(path.resolve(path.dirname(file), specifier + ".ts")) : requireNode(specifier), loaded, loaded.exports);
  return loaded.exports;
}
const { meshBlockModels } = load(path.resolve("src/lib/native-map/model-mesh.ts")) as typeof ModelMesh;
const index = (x: number, y: number, z: number) => y * 256 + z * 16 + x;
const exterior = (voxels: Uint32Array, height: number, baseY: number, models: readonly ResolvedBlockModel[], floorY?: number) =>
  meshBlockModels(voxels, height, baseY, models, undefined, { surfaceOnly: true, floorY });

function faceCount(mesh: ModelMesh.ModelGeometry, axis: number, normal: number, plane?: number) {
  let count = 0;
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 4) {
    if (mesh.normals[vertex * 3 + axis] !== normal) continue;
    if (plane !== undefined && ![0, 1, 2, 3].every(corner => mesh.positions[(vertex + corner) * 3 + axis] === plane)) continue;
    count++;
  }
  return count;
}

function winding(mesh: ModelMesh.ModelGeometry) {
  for (let offset = 0; offset < mesh.indices.length; offset += 3) {
    const [a, b, c] = mesh.indices.slice(offset, offset + 3).map(vertex => mesh.positions.slice(vertex * 3, vertex * 3 + 3));
    const u = b.map((value, i) => value - a[i]), v = c.map((value, i) => value - a[i]);
    const normal = mesh.normals.slice(mesh.indices[offset] * 3, mesh.indices[offset] * 3 + 3);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(cross.reduce((sum, value, i) => sum + value * normal[i], 0) > 0);
  }
}

test("exterior mode removes sealed cave faces while its default preserves the original mesher", () => {
  const models = [cubeModel()], solid = new Uint32Array(5 * 256).fill(1), cave = solid.slice();
  cave[index(8, 2, 8)] = 0;
  const original = meshBlockModels(cave, 5, -64, models);
  assert.deepEqual(meshBlockModels(cave, 5, -64, models, undefined, { surfaceOnly: false, floorY: -64 }), original);
  assert.equal(original.indices.length, 12 * 6);
  const reduced = exterior(cave, 5, -64, models, -64);
  assert.deepEqual(reduced, exterior(solid, 5, -64, models, -64));
  assert.equal(reduced.indices.length, 5 * 6);
  assert.equal(faceCount(reduced, 1, -1, -64), 0);
  winding(reduced);
});

test("top and unknown side openings conservatively preserve connected cave geometry", () => {
  const models = [cubeModel()];
  for (const opening of ["side", "top"] as const) {
    const voxels = new Uint32Array(5 * 256).fill(1);
    voxels[index(8, 2, 8)] = 0;
    if (opening === "side") for (let x = 0; x < 8; x++) voxels[index(x, 2, 8)] = 0;
    else for (let y = 3; y < 5; y++) voxels[index(8, y, 8)] = 0;
    // A neighboring saved chunk may seal the side; without its data we keep the opening.
    assert.deepEqual(exterior(voxels, 5, -64, models), meshBlockModels(voxels, 5, -64, models));
  }
});

test("diagonal air contact never makes a sealed cell reachable", () => {
  const models = [cubeModel()], voxels = new Uint32Array(5 * 256).fill(1);
  for (let x = 0; x < 8; x++) voxels[index(x, 3, 8)] = 0;
  const cave = voxels.slice(); cave[index(8, 2, 8)] = 0;
  assert.deepEqual(exterior(cave, 5, -64, models), exterior(voxels, 5, -64, models));
});

test("roof eaves and exterior undersides retain full geometry and winding", () => {
  const voxels = new Uint32Array(5 * 256), models = [cubeModel()];
  for (let z = 3; z <= 12; z++) for (let x = 3; x <= 12; x++) voxels[index(x, 3, z)] = 1;
  for (let y = 0; y < 3; y++) for (const [x, z] of [[5, 5], [10, 5], [5, 10], [10, 10]]) voxels[index(x, y, z)] = 1;
  const reduced = exterior(voxels, 5, 64, models);
  assert.deepEqual(reduced, meshBlockModels(voxels, 5, 64, models));
  assert.ok(faceCount(reduced, 1, -1, 67) > 0);
  winding(reduced);
});

test("only a proven world floor suppresses bottoms; floating and unknown minima keep them", () => {
  const models = [cubeModel()], voxels = new Uint32Array(3 * 256).fill(1);
  // A chamber reachable only from below exercises bottom seeding, not only an outer bottom face.
  voxels[index(8, 0, 8)] = 0; voxels[index(8, 1, 8)] = 0;
  for (const floor of [undefined, -64, NaN, Infinity, 64.5, 80]) {
    assert.deepEqual(exterior(voxels, 3, 64, models, floor), meshBlockModels(voxels, 3, 64, models));
  }
  const atFloor = exterior(voxels, 3, -64, models, -64);
  assert.equal(faceCount(atFloor, 1, -1), 0);
  assert.ok(faceCount(exterior(voxels, 3, 64, models, -64), 1, -1, 66) > 0);
});

test("water does not occlude underwater solid faces or change the original fluid geometry", () => {
  const stone = cubeModel([.9, .7, .5]), water = cubeModel([.1, .5, 1]); water.occluding = false;
  for (const face of water.faces) for (let axis = 1; axis < face.positions.length; axis += 3) face.positions[axis] *= .875;
  const models = [stone, water], voxels = new Uint32Array(3 * 256).fill(2); voxels.fill(1, 0, 256);
  assert.deepEqual(exterior(voxels, 3, -64, models), meshBlockModels(voxels, 3, -64, models));
  const reduced = exterior(voxels, 3, -64, models, -64);
  assert.equal(faceCount(reduced, 1, 1, -63), 1, "the solid seabed remains visible through water");
  assert.equal(faceCount(reduced, 1, -1, -64), 0);
  const waterOnly = new Uint32Array(256).fill(2);
  assert.deepEqual(exterior(waterOnly, 1, -64, models, -64), meshBlockModels(waterOnly, 1, -64, models));
  assert.equal(faceCount(exterior(waterOnly, 1, -64, models, -64), 1, -1, -64), 256, "a proven floor does not flatten or remove fluid elements");
  winding(reduced);
});

test("transparent glass passes exterior reachability to the solid faces behind it", () => {
  const stone = cubeModel(), glass = cubeModel([.8, .9, 1]); glass.occluding = false;
  const voxels = new Uint32Array(5 * 256).fill(1);
  voxels[index(8, 2, 8)] = 0;
  for (let x = 0; x < 8; x++) voxels[index(x, 2, 8)] = 2;
  const models = [stone, glass], reduced = exterior(voxels, 5, -64, models);
  assert.deepEqual(reduced, meshBlockModels(voxels, 5, -64, models));
  winding(reduced);
});

test("exposed partial elements retain subblock, protruding and non-cullface geometry", () => {
  const fence = cubeModel(); fence.occluding = false;
  for (const face of fence.faces) {
    delete face.cullface;
    for (let i = 0; i < face.positions.length; i += 3) {
      face.positions[i] = .375 + face.positions[i] * .25;
      face.positions[i + 1] *= 1.5;
      face.positions[i + 2] = .375 + face.positions[i + 2] * .25;
    }
  }
  const models = [cubeModel(), fence], voxels = new Uint32Array(3 * 256);
  voxels[index(4, 0, 4)] = 2; voxels[index(5, 0, 4)] = 1;
  const reduced = exterior(voxels, 3, -64, models);
  assert.deepEqual(reduced, meshBlockModels(voxels, 3, -64, models));
  assert.ok(reduced.positions.some((value, i) => i % 3 === 1 && value === -62.5));
  winding(reduced);
  const sealed = new Uint32Array(3 * 256).fill(1); sealed[index(8, 1, 8)] = 2;
  assert.deepEqual(exterior(sealed, 3, -64, models), exterior(new Uint32Array(3 * 256).fill(1), 3, -64, models));
});

test("opaque models without cullface metadata stay visible when their own cell cannot be flooded", () => {
  const custom = cubeModel(); for (const face of custom.faces) delete face.cullface;
  const voxels = new Uint32Array(3 * 256); voxels[index(8, 1, 8)] = 1;
  assert.deepEqual(exterior(voxels, 3, 64, [custom]), meshBlockModels(voxels, 3, 64, [custom]));
});

test("opaque cubes with cropped UVs cull sealed cave and proven floor faces without merging their textures", () => {
  const cropped = cubeModel();
  for (const face of cropped.faces) face.uv = face.uv.map(value => value * .5);
  const models = [cropped], solid = new Uint32Array(5 * 256).fill(1), cave = solid.slice();
  cave[index(1, 2, 8)] = 0;
  // This chamber touches the same block as an outside wall: whole-cell visibility
  // alone cannot distinguish the valid outer face from its sealed inner face.
  const original = meshBlockModels(cave, 5, -64, models), reduced = exterior(cave, 5, -64, models, -64);
  assert.deepEqual(reduced, exterior(solid, 5, -64, models, -64));
  assert.equal(faceCount(reduced, 1, -1, -64), 0);
  assert.equal(reduced.indices.length / 6, 4 * 16 * 5 + 256);
  assert.equal(original.indices.length / 6 - reduced.indices.length / 6, 256 + 6);
  assert.ok(reduced.uvs.every(value => value === 0 || value === .5));
  const floating = exterior(cave, 5, 64, models, -64);
  assert.equal(faceCount(floating, 1, -1, 64), 256);
  winding(reduced); winding(floating);
});

test("maximum legal height uses bounded iterative traversal and invalid volumes still fail", () => {
  const height = 4096, voxels = new Uint32Array(height * 256), models = [cubeModel()];
  voxels[index(8, height - 1, 8)] = 1;
  const reduced = exterior(voxels, height, -2048, models);
  assert.equal(reduced.indices.length, 36);
  assert.ok(reduced.positions.some((value, i) => i % 3 === 1 && value === 2048));
  assert.equal(voxels[index(8, height - 1, 8)], 1);
  assert.deepEqual(exterior(new Uint32Array(0), 0, -64, []), meshBlockModels(new Uint32Array(0), 0, -64, []));
  assert.throws(() => exterior(new Uint32Array(0), 4097, 0, models), { code: "INVALID_CHUNK" });
  assert.throws(() => exterior(new Uint32Array(1), 1, 0, models), { code: "INVALID_CHUNK" });
  const unknown = new Uint32Array(256); unknown[0] = 2;
  assert.throws(() => exterior(unknown, 1, 0, models), { code: "INVALID_CHUNK" });
  winding(reduced);
});
