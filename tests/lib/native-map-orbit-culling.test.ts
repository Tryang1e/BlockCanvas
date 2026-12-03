import test from "node:test";
import assert from "node:assert/strict";
import { cameraBasis, orbitChunkIntersectsPivotRay, orbitSurfacePivot, type OrbitSurface, type View3D } from "../../src/lib/native-map/client-3d.ts";

const base: View3D = { x: 8, y: 64, z: 8, yaw: 0, pitch: 55, map: "isometric", zoom: 2 };

test("orbit chunk culling handles axis-parallel rays, disjoint height intervals and clip distance", () => {
  const top = { ...base, map: "surface" as const };
  assert.equal(orbitChunkIntersectsPivotRay(top, 0, 0, -64, 320), true);
  assert.equal(orbitChunkIntersectsPivotRay(top, 1, 0, -64, 320), false);
  assert.equal(orbitChunkIntersectsPivotRay(top, 0, 1, -64, 320), false);
  assert.equal(orbitChunkIntersectsPivotRay(top, 0, 0, 0, 0), true, "A flat surface is a valid box");
  assert.equal(orbitChunkIntersectsPivotRay(top, 0, 0, 64 + 8200, 64 + 8300), false);
  assert.equal(orbitChunkIntersectsPivotRay(top, 0, 0, 64 - 8300, 64 - 8200), false);
  assert.equal(orbitChunkIntersectsPivotRay(top, 0, 0, 10, 0), false);
  assert.equal(orbitChunkIntersectsPivotRay(base, 0, 10, 0, 1), false, "XZ and Y must intersect at the same ray depth");
  assert.equal(orbitChunkIntersectsPivotRay({ ...top, x: 16, z: 16 }, 1, 1, 0, 128), true);
});

test("center-ray points inside the pivot clip range survive all rotations and world-border coordinates", () => {
  for (const origin of [0, 29_990_000, -29_990_000]) {
    for (const yaw of [0, 45, 90, 135, 180, 225, 270, 359.99]) for (const pitch of [30, 55, 89.999, 90]) {
      const view = { ...base, x: origin + 8, z: -origin + 8, yaw, pitch };
      const { back } = cameraBasis(view);
      for (const depth of [-8191.999, -2000, -1, 0, 1, 2000, 8191.999]) {
        const x = view.x + back[0] * depth, y = view.y + back[1] * depth, z = view.z + back[2] * depth;
        assert.equal(orbitChunkIntersectsPivotRay(view, Math.floor(x / 16), Math.floor(z / 16), y, y), true,
          `center hit was culled at yaw=${yaw}, pitch=${pitch}, depth=${depth}, origin=${origin}`);
      }
    }
  }
});

test("chunk pruning preserves the exact closest detailed roof and excludes most off-ray chunks", () => {
  const chunks: { x: number; z: number; minY: number; maxY: number; surfaces: OrbitSurface[] }[] = [];
  for (let z = -8; z <= 8; z++) for (let x = -8; x <= 8; x++) {
    const surfaces: OrbitSurface[] = [];
    for (let dz = 0; dz < 16; dz++) for (let dx = 0; dx < 16; dx++) {
      if ((dx + dz) % 5 === 0) continue;
      const y = 65 + ((x * 5 + z * 3 + dx + dz + 256) % 16);
      surfaces.push({ minX: x * 16 + dx, maxX: x * 16 + dx + 1, minZ: z * 16 + dz, maxZ: z * 16 + dz + 1, y });
    }
    chunks.push({ x, z, minY: 65, maxY: 80, surfaces });
  }
  const all = chunks.flatMap(chunk => chunk.surfaces);
  for (const yaw of [0, 45, 90, 135, 180, 225, 270]) for (const pitch of [30, 55, 90]) {
    const view = { ...base, yaw, pitch };
    const visible = chunks.filter(chunk => orbitChunkIntersectsPivotRay(view, chunk.x, chunk.z, chunk.minY, chunk.maxY));
    assert.ok(visible.length < chunks.length / 10, "The center ray should prune off-ray terrain before visiting block heights");
    assert.deepEqual(orbitSurfacePivot(view, visible.flatMap(chunk => chunk.surfaces)), orbitSurfacePivot(view, all));
  }
});
