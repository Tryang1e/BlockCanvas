import test from "node:test";
import assert from "node:assert/strict";
import {
  cameraBasis, cameraMatrix, ChunkLoadProgress, chunkLoadEstimateLabel, containsSavedBounds, savedChunkBounds, decodeChunkMesh, decodeSavedChunks, groundAtScreen, lightingFor, MAX_VISIBLE_CHUNKS, MIN_MAP_ZOOM,
  mapDragMode, mapRetryDelay, minimum3DZoom, normalizeYaw, orbitAngles, orbitPitch, orbitSurfacePivot, panInScreenPlane, projectPoint, screenPointOnTarget, selectAfterMapDrag,
  suppressMiddleMouseDefault, surfaceHeightAt, surfaceHeights, visibleChunks, visibleSavedChunks, visibleOverviewRegions, wheelZoomDelta, zoomAtPointer, type View3D,
} from "../../src/lib/native-map/client-3d.ts";

const near = (actual: number, expected: number, tolerance = 1e-8) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
const view: View3D = { x: -120.5, y: 72, z: 300.25, zoom: 4, yaw: 45, pitch: 55, map: "isometric" };

test("orthographic projection and ground intersection agree at every camera rotation", () => {
  for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 90, 180, 270, 359]) for (const pitch of [-90, -55, 15, 55, 85, 135, 225, 270]) {
    const camera = { ...view, map, yaw, pitch };
    for (const [x, y] of [[0, 0], [700, 350], [1399, 699], [250, 520]]) {
      const ground = groundAtScreen(camera, 1400, 700, x, y);
      const screen = projectPoint(camera, 1400, 700, ground.x, camera.y, ground.z);
      near(screen.x, x); near(screen.y, y);
    }
    const { right, up, back } = cameraBasis(camera);
    near(Math.hypot(...right), 1); near(Math.hypot(...up), 1); near(Math.hypot(...back), 1);
    near(right.reduce((sum, value, i) => sum + value * up[i], 0), 0);
    near(back.reduce((sum, value, i) => sum + value * up[i], 0), 0);
  }
});

test("GPU projection uses relative coordinates and matches marker placement near world border", () => {
  const camera = { ...view, x: 29_999_992, z: -29_999_992 };
  const matrix = cameraMatrix(camera, 1280, 720), delta = [3, 15, -7];
  const screen = projectPoint(camera, 1280, 720, camera.x + delta[0], camera.y + delta[1], camera.z + delta[2]);
  const clipX = matrix[0] * delta[0] + matrix[4] * delta[1] + matrix[8] * delta[2];
  const clipY = matrix[1] * delta[0] + matrix[5] * delta[1] + matrix[9] * delta[2];
  near((clipX + 1) * 640, screen.x, 1e-4); near((1 - clipY) * 360, screen.y, 1e-4);
});

test("minimum zoom bounds visible chunks on mobile and 4K, including imported out-of-range orbit angles", () => {
  for (const [width, height] of [[375, 600], [1600, 800], [3840, 2160], [3200, 180]]) {
    for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 90, 135]) for (const pitch of [-90, -55, -0.001, 0, 0.001, 15, 55, 85, 90, 135, 180, 225, 270, 360]) {
      const camera = { ...view, map, yaw, pitch, zoom: minimum3DZoom(width, height, { map, yaw, pitch }) };
      assert.ok(Number.isFinite(camera.zoom));
      assert.ok([...cameraMatrix(camera, width, height)].every(Number.isFinite));
      const chunks = visibleChunks(camera, width, height);
      assert.ok(chunks.length > 0 && chunks.length <= MAX_VISIBLE_CHUNKS);
      assert.ok(chunks.some((chunk) => chunk.x === Math.floor(camera.x / 16) && chunk.z === Math.floor(camera.z / 16)));
      const corners = [[0, 0], [width - .001, 0], [0, height - .001], [width - .001, height - .001]].map(([x, y]) => groundAtScreen(camera, width, height, x, y));
      for (const corner of corners) assert.ok(chunks.some((chunk) => chunk.x === Math.floor(corner.x / 16) && chunk.z === Math.floor(corner.z / 16)), "Visible corner must not be truncated");
    }
  }
});

test("orbit matches the reference drag direction and clamps its vertical angle between 30 and 90 degrees", () => {
  assert.equal(orbitPitch(-55), 30); assert.equal(orbitPitch(55), 55); assert.equal(orbitPitch(360), 90);
  assert.deepEqual(orbitAngles({ yaw: 45, pitch: 55 }, 100, 50), { yaw: 5, pitch: 70 });
  assert.deepEqual(orbitAngles({ yaw: 5, pitch: 70 }, 100, 500), { yaw: 325, pitch: 90 });
  assert.deepEqual(orbitAngles({ yaw: 5, pitch: 70 }, -100, -500), { yaw: 45, pitch: 30 });
  near(cameraBasis({ map: "isometric", yaw: 0, pitch: 90 }).back[1], 1);
  near(cameraBasis({ map: "isometric", yaw: 0, pitch: -90 }).back[1], .5);
});

test("orbit pivot picks the closest loaded roof on the center ray while retaining the current projection", () => {
  const camera = { ...view, x: 0, y: 64, z: 0, yaw: 0, pitch: 55 };
  const ground = { minX: -100, minZ: -100, maxX: 100, maxZ: 100, y: 65 };
  const roof = { minX: -2, minZ: 20, maxX: 2, maxZ: 30, y: 100 };
  const pivot = orbitSurfacePivot(camera, [roof, ground]);
  near(pivot.y, 100); assert.ok(pivot.z > 20 && pivot.z < 30);
  assert.deepEqual(orbitSurfacePivot(camera, [ground, roof]), pivot, "Draw order must not change the nearest ray hit");
  const groundOnly = orbitSurfacePivot(camera, [ground, { ...roof, minX: 20, maxX: 30 }]);
  near(groundOnly.y, 65);
  const moved = { ...camera, ...panInScreenPlane(camera, 45, -80) };
  const zoomed = { ...moved, ...zoomAtPointer(moved, 1280, 720, 5, 900, 120) };
  const target = orbitSurfacePivot(zoomed, [ground]);
  const locked = { ...zoomed, ...target };
  for (const point of [[0, 65, 0], [10, 100, 30], [-20, 40, -10]]) {
    const before = projectPoint(zoomed, 1280, 720, ...point as [number, number, number]);
    const after = projectPoint(locked, 1280, 720, ...point as [number, number, number]);
    near(after.x, before.x); near(after.y, before.y);
  }
  for (const angles of [{ yaw: 0, pitch: 30 }, { yaw: 45, pitch: 55 }, { yaw: 270, pitch: 90 }]) {
    const screen = projectPoint({ ...locked, ...angles }, 1280, 720, target.x, target.y, target.z);
    near(screen.x, 640); near(screen.y, 360);
  }
  const fallback = orbitSurfacePivot({ ...camera, y: 80 }, []);
  near(fallback.y, 64);
  near(projectPoint({ ...camera, y: 80 }, 1280, 720, fallback.x, fallback.y, fallback.z).y, 360);
  const outOfClip = orbitSurfacePivot(camera, [{ ...ground, y: 10000 }]);
  near(outOfClip.y, 64);
});

test("wheel zoom is bounded, direction-correct and pointer-anchored with valid and out-of-range angles", () => {
  assert.ok(wheelZoomDelta(-120, 0, 720) > 0);
  assert.ok(wheelZoomDelta(120, 0, 720) < 0);
  near(wheelZoomDelta(3, 1, 720), wheelZoomDelta(48, 0, 720));
  assert.equal(wheelZoomDelta(1, 2, 720), -.25);
  assert.equal(wheelZoomDelta(-100000, 0, 720), .25);
  for (const pitch of [-90, -55, -.001, 0, .001, 55, 135, 180, 225, 270, 360]) {
    for (const [px, py] of [[200, 120], [1100, 650], [640, 360]]) {
      const camera = { ...view, pitch, zoom: 5 };
      const before = screenPointOnTarget(camera, 1280, 720, px, py);
      const after = { ...camera, ...zoomAtPointer(camera, 1280, 720, camera.zoom + wheelZoomDelta(-90, 0, 720), px, py) };
      const screen = projectPoint(after, 1280, 720, before.x, before.y, before.z);
      near(screen.x, px); near(screen.y, py);
      const restored = { ...after, ...zoomAtPointer(after, 1280, 720, camera.zoom, px, py) };
      near(restored.x, camera.x); near(restored.y, camera.y); near(restored.z, camera.z);
    }
  }
});

test("screen-plane drag follows the cursor without changing orientation with valid and out-of-range angles", () => {
  for (const pitch of [-90, -55, -.001, 0, .001, 55, 135, 180, 225, 270, 360]) for (const yaw of [0, 45, 170, 270]) {
    const camera = { ...view, yaw, pitch };
    const point = { x: camera.x + 11, y: camera.y + 32, z: camera.z - 7 };
    const before = projectPoint(camera, 1280, 720, point.x, point.y, point.z);
    const after = { ...camera, ...panInScreenPlane(camera, 93, -47) };
    const retained = projectPoint(after, 1280, 720, point.x, point.y, point.z);
    near(retained.x, before.x + 93); near(retained.y, before.y - 47);
    near(retained.depth, before.depth);
  }
});

test("the supported zoom minimum and hostile synthetic scales preserve the legacy overview tile allocation guard", () => {
  for (const [width, height] of [[375, 600], [1280, 720], [1600, 800], [3840, 2160], [3200, 180]]) {
    const zoom = MIN_MAP_ZOOM;
    for (const yaw of [0, 15, 45, 90, 135, 170, 225, 270]) for (const pitch of [55, 90, 125, 235, 270, 305]) {
      const camera = { ...view, zoom, yaw, pitch };
      const tiles = visibleOverviewRegions(camera, width, height);
      assert.ok(tiles.length > 0 && tiles.length <= 25);
      assert.ok(tiles.every((tile) => Number.isFinite(tile.x) && Number.isFinite(tile.z)));
    }
    // Imported/legacy pure camera math remains bounded below the UI's allowed scale.
    for (const pitch of [-.001, 0, .001, 180, 359.999]) {
      const tiles = visibleOverviewRegions({ ...view, pitch, zoom: -4, y: 2048 }, width, height, -60);
      assert.ok(tiles.length > 0 && tiles.length <= 25);
      assert.ok(tiles.every((tile) => Number.isFinite(tile.x) && Number.isFinite(tile.z)));
    }
  }
});

test("middle-button drag or Alt-left drag orbits; middle clicks never select or autoscroll", () => {
  assert.equal(mapDragMode(1, false), "orbit"); assert.equal(mapDragMode(0, true), "orbit");
  assert.equal(mapDragMode(0, false), "pan"); assert.equal(mapDragMode(2, true), null);
  assert.equal(selectAfterMapDrag("orbit", false, 1), false);
  assert.equal(selectAfterMapDrag("orbit", true, 1), false);
  assert.equal(selectAfterMapDrag("pan", false, 1), true);
  assert.equal(selectAfterMapDrag("pan", true, 1), false);
  assert.equal(selectAfterMapDrag("pan", false, 2), false);
  let prevented = 0;
  for (const button of [0, 1, 2]) suppressMiddleMouseDefault({ button, preventDefault: () => { prevented++; } });
  assert.equal(prevented, 1);
});

test("surface mode is north-up regardless of imported angles and allows only ordinary panning", () => {
  const expected = { right: [1, 0, 0], up: [0, 0, -1], back: [0, 1, 0] };
  for (const yaw of [-90, 0, 45, 180, 359, 720]) for (const pitch of [-90, 0, 45, 90, 180, 270]) {
    const camera = { ...view, map: "surface" as const, yaw, pitch };
    assert.deepEqual(cameraBasis(camera), expected);
    const east = projectPoint(camera, 800, 600, camera.x + 1, camera.y + 50, camera.z);
    const north = projectPoint(camera, 800, 600, camera.x, camera.y - 10, camera.z - 1);
    assert.ok(east.x > 400); near(east.y, 300); near(north.x, 400); assert.ok(north.y < 300);
    const panned = panInScreenPlane(camera, 80, -40);
    near(panned.y, camera.y);
  }
  assert.equal(mapDragMode(1, false, "surface"), null);
  assert.equal(mapDragMode(0, true, "surface"), "pan");
  assert.equal(mapDragMode(0, false, "surface"), "pan");
});

function binary() {
  const buffer = new ArrayBuffer(64 + 3 * 36 + 3 * 4), data = new DataView(buffer);
  data.setUint32(0, 0x314d4342, true); data.setUint32(4, 1, true); data.setUint32(8, 3, true); data.setUint32(12, 3, true);
  data.setInt32(16, -2, true); data.setInt32(20, 7, true); data.setFloat32(24, -64, true); data.setFloat32(28, 71, true); data.setFloat32(32, 70, true); data.setFloat64(40, 1234567, true);
  new Float32Array(buffer, 64, 27).set([0, 70, 0, 0, 1, 0, .2, .8, .1, 0, 70, 16, 0, 1, 0, .2, .8, .1, 16, 70, 16, 0, 1, 0, .2, .8, .1]);
  new Uint32Array(buffer, 64 + 108).set([0, 1, 2]);
  return buffer;
}

test("BCM1 decodes typed geometry and rejects malformed or over-budget payloads", () => {
  const mesh = decodeChunkMesh(binary());
  assert.equal(mesh.chunkX, -2); assert.equal(mesh.chunkZ, 7); assert.equal(mesh.groundY, 70); assert.equal(mesh.modifiedAt, 1234567);
  assert.equal(mesh.vertices.length, 27); assert.deepEqual([...mesh.indices], [0, 1, 2]);
  for (const mutate of [
    (data: DataView) => data.setUint32(4, 2, true),
    (data: DataView) => data.setUint32(8, 100001, true),
    (data: DataView) => data.setUint32(12, 300003, true),
    (data: DataView) => data.setFloat32(32, Infinity, true),
    (data: DataView) => data.setFloat32(64, 17, true),
    (data: DataView) => data.setFloat32(64 + 4, NaN, true),
    (data: DataView) => data.setUint32(64 + 108, 3, true),
  ]) { const buffer = binary(); mutate(new DataView(buffer)); assert.throws(() => decodeChunkMesh(buffer)); }
  assert.throws(() => decodeChunkMesh(new ArrayBuffer(10)));
  assert.throws(() => decodeChunkMesh(binary().slice(0, -4)));
});

test("daylight follows Minecraft time and missing server time is explicitly marked", () => {
  assert.equal(lightingFor("server", 6000).daylight, 1);
  assert.equal(lightingFor("server", 18000).daylight, 0);
  assert.equal(lightingFor("day", 18000).daylight, 1);
  assert.equal(lightingFor("night", 6000).daylight, 0);
  assert.equal(lightingFor("server").fallback, true);
  assert.equal(lightingFor("server", 0).fallback, false);
  near(Math.hypot(...lightingFor("server", 0).direction), 1);
  assert.equal(normalizeYaw(-45), 315); assert.equal(normalizeYaw(405), 45);
});

test("camera surface height uses its own block column, including negative coordinates and higher roofs", () => {
  const vertices: number[] = [], indices: number[] = [];
  const quad = (x0: number, z0: number, x1: number, z1: number, y: number, normalY = 1) => {
    const base = vertices.length / 9;
    for (const [x, z] of [[x0, z0], [x0, z1], [x1, z1], [x1, z0]]) vertices.push(x, y, z, 0, normalY, 0, .5, .5, .5);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  quad(0, 0, 16, 16, 65); quad(5, 5, 11, 11, 121); quad(0, 0, 16, 16, 150, -1);
  const heights = surfaceHeights({ vertices: new Float32Array(vertices), indices: new Uint32Array(indices) });
  assert.equal(surfaceHeightAt(heights, 0, 0, 121), 65);
  assert.equal(surfaceHeightAt(heights, 8, 8, 121), 121);
  assert.equal(surfaceHeightAt(heights, -8, -8, 121), 121);
  assert.equal(surfaceHeightAt(heights, -1, -1, 121), 65);
  assert.equal(surfaceHeightAt(heights, 16, 16, 121), 65);
  const empty = surfaceHeights({ vertices: new Float32Array(), indices: new Uint32Array() });
  assert.equal(surfaceHeightAt(empty, 0, 0, -60), -60);
});

test("BCM2 retains repeated UVs, atlas rectangles, emission and protruding model geometry", () => {
  const buffer = new ArrayBuffer(64 + 3 * 64 + 12), header = new DataView(buffer);
  header.setUint32(0, 0x324d4342, true); header.setUint32(4, 2, true); header.setUint32(8, 3, true); header.setUint32(12, 3, true);
  header.setFloat32(24, 60, true); header.setFloat32(28, 72, true); header.setFloat32(32, 65, true); header.setFloat64(40, 123, true);
  const vertices = new Float32Array(buffer, 64, 48);
  for (let i = 0; i < 3; i++) vertices.set([-1 + i * 9,65,i * 4,0,1,0,1,.7,.4,16,3,.25,.5,.125,.125,1], i * 16);
  new Uint32Array(buffer, 256, 3).set([0,1,2]);
  const mesh = decodeChunkMesh(buffer);
  assert.equal(mesh.stride, 16); assert.equal(mesh.vertices[9], 16); assert.equal(mesh.vertices[11], .25); assert.equal(mesh.vertices[15], 1);
  for (const [offset, value] of [[9, Infinity], [11, .95], [13, -1], [15, 2]]) {
    const invalid = buffer.slice(0); new DataView(invalid).setFloat32(64 + offset * 4, value, true);
    assert.throws(() => decodeChunkMesh(invalid));
  }
});

test("saved chunk filtering keeps every visible saved chunk at far zoom and excludes absent coordinates", () => {
  const chunks: [number, number][] = [];
  for (let z = -20; z <= 20; z++) for (let x = -20; x <= 20; x++) chunks.push([x, z]);
  for (const map of ["surface", "isometric"] as const) {
    const camera = { ...view, x: 0, z: 0, map, zoom: MIN_MAP_ZOOM };
    const visible = visibleSavedChunks(camera, 1600, 900, chunks);
    assert.equal(visible.length, chunks.length, "Far view must not silently retain only256nearestchunks");
    assert.deepEqual(visibleSavedChunks(camera,1600,900,[]), []);
  }
  const bounds = { minX:-32, maxX:31, minZ:-32, maxZ:31 };
  const snapshot = decodeSavedChunks({ source:"saved", bounds, available: true, updatedAt: 123, chunks: [[-1,2],[-1,2],[3,4]], concurrency: 200, bytesPerSecond: 2097152 });
  assert.deepEqual(snapshot.chunks, [[-1,2],[3,4]]); assert.equal(snapshot.concurrency,2);
  assert.deepEqual(decodeSavedChunks({ source:"saved", bounds, available: false, chunks: [[0,0]] }).chunks, []);
  for (const chunks of [[[1.5,2]], [[1,2,3]], [[2_000_000,0]], ["0:0"]]) assert.throws(() => decodeSavedChunks({ source:"saved", bounds, available:true,updatedAt:123,chunks }));
});

test("saved manifest bounds include visible low and high structures at every orbit without excessive requests", () => {
  for (const map of ["surface", "isometric"] as const) for (const yaw of [0,45,90,180,270]) for (const pitch of [30,55,90]) {
    const camera = { ...view, map, yaw, pitch, zoom:2 };
    const { bounds, limited } = savedChunkBounds(camera,1280,720);
    assert.equal(limited,false);
    for (const y of [-2050, 64, 2050]) for (const [px,py] of [[0,0],[1279,719],[0,719],[1279,0]]) {
      const point=groundAtScreen(camera,1280,720,px,py,y), x=Math.floor(point.x/16), z=Math.floor(point.z/16);
      assert.ok(containsSavedBounds(bounds,{minX:x,maxX:x,minZ:z,maxZ:z}), `${map}/${yaw}/${pitch}/${y} is missing a visible corner`);
    }
  }
  for(const x of [-30_000_000,0,30_000_000]) {
    const { bounds, limited } = savedChunkBounds({...view,x,z:x,zoom:-4,pitch:30},16000,16000);
    assert.equal(limited,true);
    assert.ok(bounds.maxX-bounds.minX < 512 && bounds.maxZ-bounds.minZ < 512);
    assert.ok((bounds.maxX-bounds.minX+1)*(bounds.maxZ-bounds.minZ+1)<=MAX_VISIBLE_CHUNKS);
    assert.ok(Object.values(bounds).every(n=>Number.isInteger(n)&&Math.abs(n)<=1_875_000));
  }
});

test("saved manifest decoder rejects a live feed, mismatched coverage, and malformed bounds", () => {
  const value={source:"saved",available:true,updatedAt:0,bounds:{minX:0,maxX:31,minZ:0,maxZ:31},chunks:[[0,0]]};
  assert.deepEqual(decodeSavedChunks(value).chunks,[[0,0]]);
  assert.equal(decodeSavedChunks(value).bytesPerSecond,4*1024*1024);
  assert.equal(decodeSavedChunks({...value,available:false}).bytesPerSecond,4*1024*1024);
  assert.throws(()=>decodeSavedChunks({...value,source:"loaded"}));
  assert.throws(()=>decodeSavedChunks({...value,chunks:[[32,0]]}));
  assert.throws(()=>decodeSavedChunks({...value,bounds:{minX:0,maxX:511,minZ:0,maxZ:511}}));
  assert.throws(()=>decodeSavedChunks({...value,bounds:{minX:1,maxX:0,minZ:0,maxZ:0}}));
});

test("transient retry delays honor seconds and HTTP dates with bounded defaults", () => {
  const now=Date.parse("2026-11-02T00:00:00Z");
  assert.equal(mapRetryDelay(202,null,now),1000);
  assert.equal(mapRetryDelay(503,null,now),3000);
  assert.equal(mapRetryDelay(429,"7",now),7000);
  assert.equal(mapRetryDelay(429,"0",now),1000);
  assert.equal(mapRetryDelay(429,"120",now),15000);
  assert.equal(mapRetryDelay(503,"bad value",now),3000);
  assert.equal(mapRetryDelay(503,"Mon, 02 Nov 2026 00:00:09 GMT",now),9000);
  assert.equal(mapRetryDelay(503,"Mon, 02 Nov 2026 00:02:00 GMT",now),15000);
});

test("loading ETA waits for enough samples and includes server queue time in elapsed throughput", () => {
  const progress=new ChunkLoadProgress();progress.reset(0);
  progress.ready('a',500,false);progress.ready('b',1000,false);progress.ready('c',1500,false);
  assert.deepEqual(progress.estimate(18,1500),{state:'calculating'});
  assert.deepEqual(progress.estimate(18,3000),{state:'estimated',seconds:18});
  progress.reset(0);
  // Three chunks arrive only after a long server queue: the wait must remain in the denominator.
  progress.ready('a',10000,false);progress.ready('b',10500,false);progress.ready('c',11000,false);
  assert.deepEqual(progress.estimate(6,12000),{state:'estimated',seconds:24});
});

test("ETA excludes ready geometry revalidation and duplicate arrivals, and waits when progress stalls", () => {
  const progress=new ChunkLoadProgress();progress.reset(0);
  progress.ready('a',500,false);progress.ready('a',1000,false);
  progress.ready('retained',1500,true);progress.ready('retained',2000,false);
  assert.deepEqual(progress.estimate(10,2500),{state:'calculating'});
  progress.ready('b',3000,false);progress.ready('c',4000,false);
  assert.deepEqual(progress.estimate(12,6000),{state:'estimated',seconds:24});
  // Refreshes cannot make a stalled new-geometry transfer look as if it were progressing.
  progress.ready('a',18000,true);
  assert.deepEqual(progress.estimate(12,19000),{state:'waiting'});
  assert.equal(progress.estimate(0,19000),null);
  progress.reset(20000);
  assert.deepEqual(progress.estimate(12,21000),{state:'calculating'});
  assert.deepEqual(progress.estimate(12,35000),{state:'waiting'});
});

test("ETA follows recent slower throughput and resets samples after coverage or QoS changes", () => {
  const progress=new ChunkLoadProgress();progress.reset(0);
  for(let i=1;i<=30;i++)progress.ready(`fast-${i}`,i*1000,false);
  assert.deepEqual(progress.estimate(30,30000),{state:'estimated',seconds:30});
  for(let i=1;i<=3;i++)progress.ready(`slow-${i}`,30000+i*10000,false);
  assert.deepEqual(progress.estimate(30,60000),{state:'estimated',seconds:300});
  progress.reset(60000);
  assert.deepEqual(progress.estimate(30,60000),{state:'calculating'});
  progress.ready('slow-1',61000,false);progress.ready('slow-2',62000,false);progress.ready('slow-3',63000,false);
  assert.deepEqual(progress.estimate(30,63000),{state:'estimated',seconds:30});
  assert.equal(chunkLoadEstimateLabel({state:'estimated',seconds:30}),'남은 시간 약 30초 (예상)');
  assert.equal(chunkLoadEstimateLabel({state:'estimated',seconds:300}),'남은 시간 약 5분 (예상)');
  assert.equal(chunkLoadEstimateLabel({state:'waiting'}),'청크 수신 대기 중');
});
