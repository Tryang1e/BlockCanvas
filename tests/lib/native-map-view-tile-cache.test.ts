import test from "node:test";
import assert from "node:assert/strict";
import { cameraBasis, pixelsPerBlock, projectPoint, type View3D } from "../../src/lib/native-map/client-3d.ts";
import { chooseCachedView, eligibleCachedViews, planViewTiles, terrainRasterSize, transformedViewTile, viewTileBand, viewTileCoverage,
  viewTileTransform, viewTileUnionCoverage, VIEW_TILE_CACHE_BYTES, type CachedViewFrame } from "../../src/lib/native-map/view-tile-cache.ts";

const view: View3D = { x: 30_000_000 - 1024, y: 160, z: -30_000_000 + 1024, yaw: 315, pitch: 35.26, map: "isometric", zoom: 2 };
const frame = (change: Partial<CachedViewFrame> = {}): CachedViewFrame => ({ view, width: 800, height: 600, pixelWidth: 1600, pixelHeight: 1200, binding: "scope/world/source/assets/day", ...change });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} differs from ${b}`);

test("terrain keeps native resolution when distant and limits magnified blocks to 16 physical pixels", () => {
  assert.deepEqual(terrainRasterSize(-5, 800, 600, 2), { pixelWidth: 1600, pixelHeight: 1200 });
  assert.deepEqual(terrainRasterSize(2, 800, 600, 2), { pixelWidth: 1600, pixelHeight: 1200 });
  assert.deepEqual(terrainRasterSize(3, 800, 600, 2), { pixelWidth: 800, pixelHeight: 600 });
  assert.deepEqual(terrainRasterSize(4, 800, 600, 2), { pixelWidth: 400, pixelHeight: 300 });
  assert.deepEqual(terrainRasterSize(8, 800, 600, 2), { pixelWidth: 25, pixelHeight: 18 });
  for (const zoom of [2.1, 2.5, 3, 4.75, 8]) {
    const width = 801.5, height = 601.25, size = terrainRasterSize(zoom, width, height, 2);
    assert.ok(size.pixelWidth / width * pixelsPerBlock(zoom) <= 16);
    assert.ok(size.pixelHeight / height * pixelsPerBlock(zoom) <= 16);
  }
});

test("terrain bounds DPR and allocation without exceeding the original pixel ratio", () => {
  assert.deepEqual(terrainRasterSize(0, 800, 600, 4), { pixelWidth: 1600, pixelHeight: 1200 });
  assert.deepEqual(terrainRasterSize(0, 800, 600, .75), { pixelWidth: 600, pixelHeight: 450 });
  for (const dpr of [NaN, Infinity, 0, -1])
    assert.deepEqual(terrainRasterSize(0, 800, 600, dpr), { pixelWidth: 800, pixelHeight: 600 });
  assert.deepEqual(terrainRasterSize(0, 65536, 32768, 2), { pixelWidth: 32768, pixelHeight: 16384 });
  assert.deepEqual(terrainRasterSize(8, 1, 1, 2), { pixelWidth: 1, pixelHeight: 1 });
  assert.deepEqual(terrainRasterSize(1000, 800, 600, 2), { pixelWidth: 1, pixelHeight: 1 });
  for (const [zoom, width, height] of [[NaN, 800, 600], [Infinity, 800, 600], [1024, 800, 600],
    [-1076, 800, 600], [3, NaN, 600], [3, 800, Infinity], [3, 0, 600], [3, 800, -1]])
    assert.deepEqual(terrainRasterSize(zoom, width, height, 2), { pixelWidth: 1, pixelHeight: 1 });
});

test("cached orthographic pan and zoom maps every height to the same physical pixel as original geometry", () => {
  for (const map of ["surface", "isometric"] as const) {
    const original = frame({ view: { ...view, map } });
    const next = frame({ view: { ...view, map, x: view.x + 17, y: 192, z: view.z - 23, zoom: 2.5 }, width: 1024, height: 700, pixelWidth: 1536, pixelHeight: 1050 });
    const transform = viewTileTransform(original, next)!; assert.ok(transform);
    for (const y of [-2048, -64, 0, 65, 320, 2048]) {
      const point = [view.x + 31.25, y, view.z - 10.5];
      const a = projectPoint(original.view, original.width, original.height, point[0], point[1], point[2]);
      const b = projectPoint(next.view, next.width, next.height, point[0], point[1], point[2]);
      near(a.x * original.pixelWidth / original.width * transform.scaleX + transform.translateX, b.x * next.pixelWidth / next.width);
      near((original.height - a.y) * original.pixelHeight / original.height * transform.scaleY + transform.translateY,
        (next.height - b.y) * next.pixelHeight / next.height);
    }
  }
});

test("rotation and changed source identity cannot reuse a flattened old image", () => {
  const old = frame();
  for (const changed of [frame({ binding: "revoked" }), frame({ view: { ...view, yaw: view.yaw + .001 } }),
    frame({ view: { ...view, pitch: view.pitch + .001 } }), frame({ view: { ...view, map: "surface" } }),
    frame({ view: { ...view, zoom: 4 } }), frame({ binding: "" }), frame({ width: 0 })]) assert.equal(viewTileTransform(old, changed), null);
  assert.ok(viewTileTransform(old, frame({ view: { ...view, yaw: view.yaw + 360 } })));
  assert.equal(viewTileBand({ zoom: -1.25 }), -2);
});

test("magnified cached terrain reprojects across distant zooms at every geometry height", () => {
  for (const map of ["surface", "isometric"] as const) for (const [fromZoom, toZoom] of [[3, 8], [8, 3]]) {
    const original = frame({ view: { ...view, map, zoom: fromZoom }, ...terrainRasterSize(fromZoom, 800, 600, 2) });
    const next = frame({ view: { ...view, map, x: view.x + 17, y: 192, z: view.z - 23, zoom: toZoom },
      width: 1024, height: 701, ...terrainRasterSize(toZoom, 1024, 701, 2) });
    const transform = viewTileTransform(original, next)!; assert.ok(transform);
    for (const y of [-2048, -64, 0, 65, 320, 2048]) {
      const point = [view.x + 31.25, y, view.z - 10.5];
      const a = projectPoint(original.view, original.width, original.height, point[0], point[1], point[2]);
      const b = projectPoint(next.view, next.width, next.height, point[0], point[1], point[2]);
      near(a.x * original.pixelWidth / original.width * transform.scaleX + transform.translateX, b.x * next.pixelWidth / next.width);
      near((original.height - a.y) * original.pixelHeight / original.height * transform.scaleY + transform.translateY,
        (next.height - b.y) * next.pixelHeight / next.height);
    }
  }
});

test("magnified cache reuse keeps orientation, identity and lower zoom boundaries", () => {
  const old = frame({ view: { ...view, zoom: 3 }, ...terrainRasterSize(3, 800, 600, 2) });
  const target = frame({ view: { ...view, zoom: 8 }, ...terrainRasterSize(8, 800, 600, 2) });
  assert.ok(viewTileTransform(old, target));
  assert.equal(viewTileCoverage(planViewTiles(old.pixelWidth, old.pixelHeight), old, target), 1);
  for (const changed of [
    { ...target, binding: "changed assets or authorization" },
    { ...target, view: { ...target.view, yaw: view.yaw + .001 } },
    { ...target, view: { ...target.view, pitch: view.pitch + .001 } },
    { ...target, view: { ...target.view, map: "surface" as const } },
    { ...target, view: { ...target.view, zoom: NaN } },
    { ...target, pixelWidth: 0 },
  ]) assert.equal(viewTileTransform(old, changed), null);
  assert.equal(viewTileTransform(frame({ view: { ...view, zoom: 2.99 } }), target), null);
  assert.equal(viewTileTransform(target, frame({ view: { ...view, zoom: 2.99 } })), null);
  assert.equal(viewTileTransform(old, target, NaN), null);
  assert.equal(viewTileTransform(old, target, -1), null);
});

test("tile planning covers odd-sized output exactly and stays within the optional GPU allowance", () => {
  const tiles = planViewTiles(2050, 1030);
  assert.equal(tiles.reduce((sum, tile) => sum + tile.width * tile.height, 0), 2050 * 1030);
  for (const tile of tiles) {
    assert.ok(tile.width > 0 && tile.width <= 512 && tile.height > 0 && tile.height <= 512);
    assert.ok(tile.x + tile.width <= 2050 && tile.y + tile.height <= 1030);
  }
  const target = frame({ pixelWidth: 2050, pixelHeight: 1030 });
  assert.equal(viewTileCoverage(tiles, target, target), 1);
  for (const budget of [0, 4, 512 * 512 * 4, VIEW_TILE_CACHE_BYTES, VIEW_TILE_CACHE_BYTES * 2]) {
    const large = planViewTiles(16384, 16384, budget);
    assert.ok(large.reduce((sum, tile) => sum + tile.width * tile.height * 4, 0) <= Math.min(budget, VIEW_TILE_CACHE_BYTES));
    assert.ok(large.length <= 256);
  }
  const center = planViewTiles(4096, 4096, 512 * 512 * 4)[0];
  assert.ok(center.x >= 1536 && center.x <= 2048 && center.y >= 1536 && center.y <= 2048);
});

test("partial pan caches never claim full coverage; separate histories can fill the missing edge", () => {
  const old = frame({ view: { ...view, map: "surface" }, pixelWidth: 800, pixelHeight: 600 });
  const next = { ...old, view: { ...old.view, x: old.view.x + 50 } };
  const tiles = planViewTiles(800, 600), moved = tiles.map(tile => transformedViewTile(tile, old, next)!);
  near(viewTileCoverage(tiles, old, next), .5);
  near(viewTileUnionCoverage([...moved, ...moved], 800, 600), .5);
  near(viewTileUnionCoverage([...moved, { x: 400, y: 0, width: 400, height: 600 }], 800, 600), 1);
  const far = { ...old, view: { ...old.view, x: old.view.x + 200 } };
  assert.equal(viewTileCoverage(tiles, old, far), 0);
});

test("candidate selection prefers coverage before zoom and never mutates history order", () => {
  const target = frame({ view: { ...view, map: "surface" }, pixelWidth: 800, pixelHeight: 600 });
  const exact = { name: "exact partial", frame: target, tiles: [{ x: 0, y: 0, width: 400, height: 600 }] };
  const lower = { name: "coarse full", frame: { ...target, view: { ...target.view, zoom: 1 } }, tiles: planViewTiles(800, 600) };
  const native = { name: "exact full", frame: target, tiles: planViewTiles(800, 600) };
  assert.equal(chooseCachedView([exact, lower], target), lower);
  assert.equal(chooseCachedView([lower, native], target), native);
  const entries = [lower, exact]; assert.deepEqual(eligibleCachedViews(entries, target), [exact, lower]); assert.deepEqual(entries, [lower, exact]);
  assert.equal(chooseCachedView([{ ...native, frame: { ...target, binding: "other viewer" } }], target), null);
});

test("target-plane pan produces the exact inverse screen offset without a ground-height approximation", () => {
  const original = frame(), basis = cameraBasis(view), shift = 12;
  const next = frame({ view: { ...view, x: view.x + basis.up[0] * shift, y: view.y + basis.up[1] * shift, z: view.z + basis.up[2] * shift } });
  const transform = viewTileTransform(original, next)!;
  assert.ok(Math.abs(transform.translateX) < 1e-6); near(transform.translateY, -shift * 8 * 2);
});
