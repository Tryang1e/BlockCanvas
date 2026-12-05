import test from "node:test";
import assert from "node:assert/strict";
import { cameraBasis, cameraDepthExtent, cameraMatrix, fullSavedChunkBounds, groundAtScreen, MAX_VISIBLE_CHUNKS, MIN_MAP_ZOOM, orbitChunkIntersectsPivotRay, orbitSurfacePivot, pixelsPerBlock, projectPoint, savedChunkBounds, wheelZoomDelta, zoomAtPointer, type View3D } from "../../src/lib/native-map/client-3d.ts";

const base: View3D = { x: 1535.5, y: 64, z: 759.5, yaw: 45, pitch: 55, map: "isometric", zoom: 2 };

test("maximum zoom-out keeps one CSS pixel per camera-plane block through viewport changes and 2D/3D rotation", () => {
  assert.equal(MIN_MAP_ZOOM, -1);
  assert.equal(pixelsPerBlock(MIN_MAP_ZOOM), 1);
  for (const [width, height] of [[1280, 720], [375, 600], [3840, 2160], [3200, 180], [180, 3200], [1, 1]]) {
    for (const map of ["surface", "isometric"] as const) for (let yaw = 0; yaw < 360; yaw += 15) for (const pitch of [-45, 0, 30, 45, 55, 60, 75, 90, 180]) {
      const view = { ...base, map, yaw, pitch, zoom: MIN_MAP_ZOOM }, matrix = cameraMatrix(view, width, height);
      assert.ok([...matrix].every(Number.isFinite));
      const { right, up } = cameraBasis(view);
      for (const [direction, dx, dy] of [[right, 1, 0], [up, 0, -1]] as const) {
        const point = projectPoint(view, width, height, view.x + direction[0], view.y + direction[1], view.z + direction[2]);
        assert.ok(Math.abs(point.x - width / 2 - dx) < 1e-8 && Math.abs(point.y - height / 2 - dy) < 1e-8,
          `Pixel scale changed for ${width}x${height} at ${map}/${yaw}/${pitch}`);
      }
    }
  }
});

test("buttons and wheel cannot zoom out or shift the pointer anchor beyond the fixed minimum", () => {
  for (const [width, height] of [[1280, 720], [375, 600], [3200, 180]]) {
    for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 90, 225]) for (const pitch of [30, 55, 90]) {
      const view = { ...base, map, yaw, pitch, zoom: MIN_MAP_ZOOM };
      for (const [px, py] of [[0, 0], [width / 2, height / 2], [width, height]]) {
        for (const target of [-100, MIN_MAP_ZOOM - .5, MIN_MAP_ZOOM + wheelZoomDelta(120, 0, height)]) {
          assert.deepEqual(zoomAtPointer(view, width, height, target, px, py), { zoom: MIN_MAP_ZOOM, x: view.x, y: view.y, z: view.z });
        }
      }
    }
  }
});

test("synthetic wide camera math and orbit pivot rays still share an extended finite depth interval", () => {
  // Pure geometry remains defensive for old/imported data; this scale is not exposed by the UI.
  const close = { ...base, zoom: 2 }, wide = { ...base, zoom: -5 };
  assert.equal(cameraDepthExtent(close), 8192); assert.equal(cameraDepthExtent(wide), 32768);
  const { back } = cameraBasis(wide), depth = 12000;
  const x = wide.x + back[0] * depth, y = wide.y + back[1] * depth, z = wide.z + back[2] * depth;
  assert.equal(orbitChunkIntersectsPivotRay(close, Math.floor(x / 16), Math.floor(z / 16), y, y), false);
  assert.equal(orbitChunkIntersectsPivotRay(wide, Math.floor(x / 16), Math.floor(z / 16), y, y), true);
  const pivot = orbitSurfacePivot(wide, [{ minX: x - 1, maxX: x + 1, minZ: z - 1, maxZ: z + 1, y }]);
  assert.ok(Math.abs(pivot.x - x) < 1e-6 && Math.abs(pivot.y - y) < 1e-6 && Math.abs(pivot.z - z) < 1e-6);
});

test("the full camera footprint is separate from each bounded saved-chunk request", () => {
  const view = { ...base, map: "surface" as const, zoom: MIN_MAP_ZOOM };
  for (const [width, height] of [[1280, 720], [100000, 400]]) {
    const full = fullSavedChunkBounds(view, width, height), bounded = savedChunkBounds(view, width, height);
    for (const [px, py] of [[0, 0], [0, height], [width, 0], [width, height]]) {
      const point = groundAtScreen(view, width, height, px, py);
      assert.ok(full.minX <= Math.floor(point.x / 16) && full.maxX >= Math.floor(point.x / 16));
      assert.ok(full.minZ <= Math.floor(point.z / 16) && full.maxZ >= Math.floor(point.z / 16));
    }
    assert.equal(bounded.limited, width === 100000);
    if (!bounded.limited) assert.deepEqual(bounded.bounds, full);
    assert.ok((bounded.bounds.maxX - bounded.bounds.minX + 1) * (bounded.bounds.maxZ - bounded.bounds.minZ + 1) <= MAX_VISIBLE_CHUNKS);
    assert.ok(bounded.bounds.maxX - bounded.bounds.minX < 512 && bounded.bounds.maxZ - bounded.bounds.minZ < 512);
  }
});
