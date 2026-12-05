import { cubeModel } from "./native-map-model-fixture.ts";
import type { ModelGeometry } from "../../src/lib/native-map/model-mesh.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";

export function mesherFixtures() {
  const stone = cubeModel(), tinted = cubeModel([.17, .625, .91]);
  const cropped = cubeModel();
  for (const face of cropped.faces) face.uv = face.uv.map(value => .125 + value * .5);
  const rotated = cubeModel();
  for (const face of rotated.faces) face.uv = [1, 1, 0, 1, 0, 0, 1, 0];
  const slab = cubeModel(); slab.occluding = false;
  for (const face of slab.faces) { for (let i = 1; i < 12; i += 3) face.positions[i] *= .5; if (face.cullface === "up") delete face.cullface; }
  const fence = cubeModel(); fence.occluding = false;
  for (const face of fence.faces) {
    delete face.cullface;
    for (let i = 0; i < 12; i += 3) { face.positions[i] = .375 + face.positions[i] * .25; face.positions[i + 1] *= 1.5; face.positions[i + 2] = .375 + face.positions[i + 2] * .25; }
  }
  const fire = cubeModel([1, .2, .3]); fire.occluding = false; fire.faces = [fire.faces[4]];
  delete fire.faces[0].cullface; fire.faces[0].emissive = 1;
  fire.faces[0].positions = [0, 0, 0, 0, 1, 0, 1, 1, 1, 1, 0, 1];
  const water = cubeModel(); water.occluding = false;
  for (const face of water.faces) for (let i = 1; i < 12; i += 3) face.positions[i] *= .875;
  const precise = cubeModel(); precise.occluding = false;
  for (const face of precise.faces) { delete face.cullface; face.uv = [-0, 1 + 2 ** -24, Number.MIN_VALUE, -.125, .7, .125, .3, .9]; face.tint = [-0, .3, .999999999]; face.emissive = Number.MIN_VALUE; }
  const models = [stone, tinted, cropped, rotated, slab, fence, fire, water, precise];
  const fixtures: { name: string; voxels: Uint32Array; height: number; baseY: number; models: typeof models }[] = [];
  function volume(name: string, height: number, baseY: number) {
    const entry = { name, voxels: new Uint32Array(height * 256), height, baseY, models }; fixtures.push(entry); return entry.voxels;
  }
  const at = (x: number, y: number, z: number) => y * 256 + z * 16 + x;
  volume("empty", 0, 0);
  volume("solid-opaque", 16, -32).fill(1);
  volume("solid-fluid", 48, -64).fill(8);
  const cave = volume("sealed-cave", 32, -64);
  for (let y = 14; y < 19; y++) for (let z = 3; z < 8; z++) for (let x = 3; x < 8; x++) if (y === 14 || y === 18 || x === 3 || x === 7 || z === 3 || z === 7) cave[at(x, y, z)] = 1;
  const gap = volume("maximum-height-void-gaps", 4096, -2048);
  for (const y of [0, 15, 16, 2047, 2048, 4095]) { gap[at(0, y, 0)] = 1; gap[at(15, y, 15)] = 6; gap[at(8, y, 3)] = 4; }
  const boundary = volume("section-boundaries-partial-models", 64, -32);
  for (const y of [0, 15, 16, 31, 32, 63]) for (let x = 0; x < models.length; x++) boundary[at(x, y, x % 4)] = x + 1;
  const checker = volume("checkerboard-colors-and-occlusion", 16, 0);
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) checker[at(x, y, z)] = (x + y + z) % 3 ? 1 + (x + y + z) % 2 : 0;
  for (let seed = 1; seed <= 8; seed++) {
    const voxels = volume(`random-mixed-${seed}`, 32, seed * 16 - 64);
    let state = seed;
    for (let i = 0; i < voxels.length; i++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; if (state % 11 === 0) voxels[i] = 1 + (state >>> 8) % models.length; }
  }
  return fixtures;
}

export function fixtureMesh(geometry: ModelGeometry): NativeChunkMesh {
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < geometry.positions.length; i += 3) { minY = Math.min(minY, geometry.positions[i]); maxY = Math.max(maxY, geometry.positions[i]); }
  if (!Number.isFinite(minY)) minY = maxY = 0;
  return { version: 2, ...geometry, chunkX: -7, chunkZ: 11, minY, maxY, groundY: minY, modifiedAt: 123456789, assetsRevision: "a".repeat(64) };
}
