import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { meshBlockModels } from "../../src/lib/native-map/model-mesh.ts";
import { encodeChunkMesh } from "../../src/lib/native-map/mesh-binary.ts";
import { cubeModel } from "./native-map-model-fixture.ts";
import { mesherFixtures, fixtureMesh } from "./native-map-mesher-fixtures.ts";

const oracle = JSON.parse(readFileSync(new URL("../fixtures/native-map-mesher-equivalence.json", import.meta.url), "utf8")) as { cases: { name: string; geometry: string; binary: string; legacy: string }[] };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function geometryHash(value: ReturnType<typeof meshBlockModels>) {
  const digest = createHash("sha256");
  for (const name of ["positions", "normals", "colors", "uvs", "atlasRects", "emissive", "indices"] as const) {
    digest.update(name); const values = Float64Array.from(value[name]); digest.update(Buffer.from(values.buffer));
  }
  return digest.digest("hex");
}
for (const entry of mesherFixtures()) test(`frozen renderer equivalence: ${entry.name}`, () => {
  const expected = oracle.cases.find(value => value.name === entry.name); assert.ok(expected);
  const result = meshBlockModels(entry.voxels, entry.height, entry.baseY, entry.models);
  assert.equal(geometryHash(result), expected.geometry, "every original float64 attribute, signed zero and index stays ordered");
  assert.equal(hash(encodeChunkMesh(fixtureMesh(result))), expected.binary, "BCM2 bytes stay identical to the frozen production renderer");
  assert.equal(hash(encodeChunkMesh({ ...fixtureMesh(result), version: 1 })), expected.legacy, "legacy BCM1 output remains byte-identical too");
});

test("cached model analysis follows in-place shape, UV, normal and face-list edits", () => {
  const model = cubeModel(), voxels = new Uint32Array(512); voxels.fill(1, 0, 18);
  const compare = () => assert.deepEqual(meshBlockModels(voxels, 2, 0, [model]), meshBlockModels(voxels, 2, 0, [structuredClone(model)]));
  compare();
  model.faces[0].uv[0] = .125; compare();
  model.faces[1].positions[1] = .25; compare();
  model.faces[2].normal[0] = .125; compare();
  delete model.faces[3].cullface; compare();
  model.occluding = false; compare();
  model.faces.reverse(); compare();
  model.faces[0].emissive = .7; model.faces[0].tint[1] = .3; compare();
  model.faces = model.faces.slice(1); compare();
});

test("the direct binary writer retains all invalid-attribute rejection boundaries", () => {
  const voxels = new Uint32Array(256); voxels[0] = 1;
  const mesh = fixtureMesh(meshBlockModels(voxels, 1, 0, [cubeModel()]));
  for (const key of ["positions", "normals", "colors", "uvs", "atlasRects", "emissive"] as const) {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const changed = structuredClone(mesh); changed[key]![0] = bad;
      assert.throws(() => encodeChunkMesh(changed));
    }
  }
  for (const bad of [-1, .5, mesh.positions.length / 3]) assert.throws(() => encodeChunkMesh({ ...mesh, indices: [bad, 0, 1] }));
});
