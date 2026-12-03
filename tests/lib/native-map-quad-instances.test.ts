import test from "node:test";
import assert from "node:assert/strict";
import { packQuadInstances, QUAD_INDEX_PATTERN, type QuadInstances } from "../../src/lib/native-map/quad-instances.ts";
import { meshBlockModels } from "../../src/lib/native-map/model-mesh.ts";
import { encodeChunkMesh } from "../../src/lib/native-map/mesh-binary.ts";
import { decodeChunkMesh } from "../../src/lib/native-map/client-3d.ts";
import { MeshProcessingCore, responseTransfers } from "../../src/lib/native-map/mesh-processing-core.ts";
import { cubeModel } from "./native-map-model-fixture.ts";

function modelMesh() {
  const slab = cubeModel(); slab.occluding = false;
  for (const face of slab.faces) {
    delete face.cullface;
    for (let i = 1; i < 12; i += 3) face.positions[i] *= .5;
    face.tint = [.3125, .6875, .9375]; face.emissive = .375;
  }
  const rotated = cubeModel(); rotated.occluding = false;
  for (const face of rotated.faces) {
    delete face.cullface;
    for (let i = 0; i < 12; i += 3) {
      const x = face.positions[i] - .5, z = face.positions[i + 2] - .5;
      face.positions[i] = .5 + x * Math.cos(.37) - z * Math.sin(.37);
      face.positions[i + 2] = .5 + x * Math.sin(.37) + z * Math.cos(.37);
    }
    face.uv = face.uv.map((v, i) => i % 2 ? v * .625 : v * 3.75);
  }
  const voxels = new Uint32Array(4 * 256);
  for (let i = 0; i < voxels.length; i += 3) voxels[i] = i % 2 + 1;
  const geometry = meshBlockModels(voxels, 4, -31, [slab, rotated]);
  return encodeChunkMesh({ ...geometry, version: 2, chunkX: 0, chunkZ: 0, minY: -31, maxY: -27, groundY: -27, modifiedAt: 1 });
}

/** Expand exactly the attributes selected by the instanced vertex shader, retaining triangle order. */
function expanded(quads: QuadInstances) {
  const source = new Uint32Array(quads.data.buffer), out = new Uint32Array(quads.count * 64);
  for (let q = 0; q < quads.count; q++) for (let v = 0; v < 4; v++) {
    const input = q * 32, target = q * 64 + v * 16;
    out.set(source.subarray(input + v * 3, input + v * 3 + 3), target);
    out.set(source.subarray(input + 20, input + 26), target + 3);
    out.set(source.subarray(input + 12 + v * 2, input + 14 + v * 2), target + 9);
    out.set(source.subarray(input + 26, input + 31), target + 11);
  }
  return out;
}

test("shared quad instances expand to every original model vertex bit and triangle in original order", () => {
  const buffer = modelMesh(), mesh = decodeChunkMesh(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  const quads = packQuadInstances(mesh)!;
  assert.ok(quads.count > 1000);
  assert.deepEqual(expanded(quads), new Uint32Array(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.length));
  const indices = Uint32Array.from({ length: quads.count * 6 }, (_, i) => Math.floor(i / 6) * 4 + QUAD_INDEX_PATTERN[i % 6]);
  assert.deepEqual(indices, mesh.indices, "Winding and alpha/cutout primitive order must be unchanged");
  assert.ok(quads.data.byteLength < (mesh.vertices.byteLength + mesh.indices.byteLength) * .46);
});

test("chunk slots and signed-zero attributes survive exact face sharing", () => {
  const buffer = modelMesh(), mesh = decodeChunkMesh(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  const slots = Uint8Array.from({ length: mesh.vertices.length / 16 }, (_, i) => Math.floor(i / 4) % 4);
  for (let corner = 0; corner < 4; corner++) mesh.vertices[corner * 16 + 3] = -0;
  const quads = packQuadInstances({ ...mesh, slots })!;
  assert.deepEqual(expanded(quads), new Uint32Array(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.length));
  const words = new Uint32Array(quads.data.buffer);
  for (let q = 0; q < quads.count; q++) assert.equal(words[q * 32 + 31], slots[q * 4]);
});

test("nonquad topology, varying corner lighting/material, inconsistent slots and legacy meshes fall back intact", () => {
  for (const fault of ["topology", "normal", "tint", "atlas", "emission", "slot", "legacy"] as const) {
    const buffer = modelMesh(), mesh = decodeChunkMesh(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    const slots = new Uint8Array(mesh.vertices.length / 16);
    if (fault === "topology") mesh.indices[1] = 2;
    else if (fault === "slot") slots[1] = 1;
    else if (fault === "legacy") mesh.stride = 9;
    else mesh.vertices[16 + ({ normal: 3, tint: 6, atlas: 11, emission: 15 }[fault])] += .125;
    const before = mesh.vertices.slice();
    assert.equal(packQuadInstances({ ...mesh, slots }), undefined, fault);
    assert.deepEqual(mesh.vertices, before);
  }
});

test("worker publishes a bounded owned instance transfer while preserving the immutable protocol body", () => {
  const body = modelMesh(), buffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  const response = new MeshProcessingCore().handle({ kind: "decode", id: 1, buffer });
  assert.equal(response?.kind, "decode");
  if (response?.kind !== "decode") return;
  assert.ok(response.result.mesh.quads);
  assert.equal(responseTransfers(response).length, 3, "Body, instances, and height grid each transfer once");
  const result = structuredClone(response, { transfer: responseTransfers(response) });
  assert.equal(buffer.byteLength, 0);
  assert.deepEqual(expanded(result.result.mesh.quads!), new Uint32Array(result.result.mesh.vertices.buffer, result.result.mesh.vertices.byteOffset, result.result.mesh.vertices.length));
});
