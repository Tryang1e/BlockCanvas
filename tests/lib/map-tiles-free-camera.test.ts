import test from "node:test";
import assert from "node:assert/strict";
import {
  FREE_TILE_LIMIT, STANDARD_PITCH, axesOf, clampPitch, depthAt, freeMinScale, groundUnder, isStandardAngle, nearestRotation, normalizeYaw,
  screenOf, turnBetween,
} from "../../src/lib/map-tiles/client/camera.ts";
import { MeshContext, VERTEX_BYTES, buildTileMesh, decodeTile, type ClientRegistry } from "../../src/lib/map-tiles/client/mesher.ts";
import { D, V, groundAt, rotateLocal, rotateXZ, unrotateXZ, type Rotation } from "../../src/lib/map-tiles/client/projection.ts";
import { buildWorldMesh, quadIndices } from "../../src/lib/map-tiles/client/world-mesh.ts";
// @ts-expect-error -- plain ESM helper shared with the extractor (no type declarations)
import { encodeTile } from "../../scripts/map-extract-lib.mjs";

const ROTATIONS: Rotation[] = [0, 1, 2, 3];
const POINTS = [[0, 64, 0], [12.5, 70, -3.25], [-1000.125, -64, 2048.5], [31999.75, 319, -31999.5], [7, 0.875, 9]];
/** Bit-for-bit equality apart from the sign of zero (0 * -1 is -0: no pixel can tell). */
const plain = (values: number[]) => values.map(v => v + 0);

test("the free camera at a standard view's angles is projection.ts exactly", () => {
  for (const rotation of ROTATIONS) {
    const axes = axesOf(rotation * 90, STANDARD_PITCH);
    for (const [x, y, z] of POINTS) {
      const [rx, rz] = rotateXZ(x, z, rotation);
      assert.deepEqual(plain(screenOf(x, y, z, axes)), plain([rx - rz, (rx + rz) / 2 - y * V]), `rotation ${rotation} (${x}, ${y}, ${z})`);
      assert.ok(Math.abs(depthAt(x, y, z, axes) - (D * (rx + rz) + y / 2)) < 1e-9);
      const [sx, sy] = [rx - rz + 0.3, (rx + rz) / 2 - y * V - 1.7];
      const [gx, gz] = groundAt(sx, sy, y);
      assert.deepEqual(plain(groundUnder(sx, sy, y, axes)), plain(unrotateXZ(gx, gz, rotation)), `rotation ${rotation}: picking`);
    }
  }
});

test("at any angle the camera is a true orthographic one, and picking inverts projecting", () => {
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const [yaw, pitch] of [[17, 30], [123.4, 45], [271, 60], [359.9, 89], [200, 90], [90, 30]]) {
    const axes = axesOf(yaw, pitch);
    for (const [x, y, z] of POINTS) {
      const [sx, sy] = screenOf(x, y, z, axes), [gx, gz] = groundUnder(sx, sy, y, axes);
      assert.ok(Math.abs(gx - x) < 1e-6 && Math.abs(gz - z) < 1e-6, `${yaw}/${pitch}: (${x}, ${z}) -> (${gx}, ${gz})`);
    }
    // Rows of the projection (what one block along x, y, z adds): screen right and down are perpendicular and
    // √2 long (√2 screen units per block in every direction of the screen plane, so a scale means the same
    // closeness at every angle), and depth is the unit axis toward the camera, perpendicular to both.
    const steps = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const right = steps.map(([x, y, z]) => screenOf(x, y, z, axes)[0]), down = steps.map(([x, y, z]) => screenOf(x, y, z, axes)[1]);
    const toward = steps.map(([x, y, z]) => depthAt(x, y, z, axes));
    for (const [value, expected, what] of [[dot(right, right), 2, "right²"], [dot(down, down), 2, "down²"], [dot(toward, toward), 1, "depth²"],
      [dot(right, down), 0, "right·down"], [dot(right, toward), 0, "right·depth"], [dot(down, toward), 0, "down·depth"]] as const) {
      assert.ok(Math.abs(value - expected) < 1e-12, `${yaw}/${pitch}: ${what} = ${value}`);
    }
    assert.ok(toward[1] > 0 && down[1] <= 0, "the camera looks down from above: up comes closer and higher on screen");
  }
});

test("yaw and pitch helpers: wrapping, short turns, nearest quarter turn", () => {
  assert.equal(normalizeYaw(-90), 270);
  assert.equal(normalizeYaw(720), 0);
  assert.ok(Object.is(normalizeYaw(-360), 0), "never -0");
  assert.equal(turnBetween(350, 10), 20);
  assert.equal(turnBetween(10, 350), -20);
  assert.equal(turnBetween(0, 180), 180);
  assert.deepEqual([44, 46, 134, 226, 316, 359].map(nearestRotation), [0, 1, 1, 3, 0, 0]);
  assert.equal(isStandardAngle(270, 30), true);
  assert.equal(isStandardAngle(-90, 30), true);
  assert.equal(isStandardAngle(270, 31), false);
  assert.equal(isStandardAngle(275, 30), false);
  assert.deepEqual([10, 30, 55, 90, 120].map(clampPitch), [30, 30, 55, 90, 90]);
});

test("a free view keeps close enough to show about FREE_TILE_LIMIT tiles of ground", () => {
  for (const [w, h] of [[1920, 1080], [3840, 2160], [1125, 2436]]) {
    const scale = freeMinScale(w, h);
    // 1 screen unit² is 1 / (2 sin 30°) = 1 block² of ground at the standard pitch.
    assert.ok(Math.abs((w / scale) * (h / scale) / 4096 - FREE_TILE_LIMIT) < 1e-6, `${w}x${h}`);
  }
  assert.equal(freeMinScale(400, 300), 1, "small canvases still draw blocks at 2 pixels or more");
  assert.ok(freeMinScale(3840, 2160) > freeMinScale(1920, 1080));
});

// ---- the free-camera mesh, on a registry of unit cubes (outward winding, cull = direction index)
const DIRS = ["up", "down", "north", "south", "west", "east"];
const FACES: Record<string, number[][]> = {
  up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  down: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  north: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
  south: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  west: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  east: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
};
const cubeGeometry = DIRS.flatMap((dir, cull) => [...FACES[dir].flat().map(v => v * 256), 0, 0, 256, 0, 256, 256, 0, 256, cull]);
// A diagonal "cross" plane (like a flower), both sides, no cull direction: its normals are horizontal at 45°.
const crossGeometry = [
  ...[[0, 0, 0], [1, 0, 1], [1, 1, 1], [0, 1, 0]].flat().map(v => v * 256), 0, 0, 256, 0, 256, 256, 0, 256, -1,
  ...[[1, 0, 1], [0, 0, 0], [0, 1, 0], [1, 1, 1]].flat().map(v => v * 256), 0, 0, 256, 0, 256, 256, 0, 256, -1,
];
const mat = (cell: number, tint = 0, alpha = 0) => cell | (tint << 12) | (alpha << 15);
const registry: ClientRegistry = {
  format: 2, atlasSize: 1024, cellStride: 18, cellSize: 16, cellColumns: 56, directions: DIRS,
  unknownModel: 2,
  geometries: [cubeGeometry, crossGeometry],
  models: [
    [0, ...DIRS.map(d => mat(1, d === "up" ? 1 : 0))],
    [0, ...DIRS.map(() => mat(2, 4, 2))],
    [0, ...DIRS.map(() => mat(3))],
    [0, ...DIRS.map(() => mat(3, 0, 1))],
    [1, mat(5, 0, 1), mat(5, 0, 1)],
  ],
  states: { "minecraft:grass_block[snowy=false]": 0, "minecraft:water[level=0]": 1, "minecraft:oak_leaves": 3, "minecraft:poppy": 4 },
  biomes: { "minecraft:plains": [0x91bd59, 0x77ab2f, 0xa0a69c, 0x3f76e4] },
};
const STATES = ["minecraft:grass_block[snowy=false]", "minecraft:water[level=0]", "minecraft:oak_leaves", "minecraft:poppy"];
type TestRecord = { x: number; z: number; y: number; state: number; faces: number };
function tile(records: TestRecord[]) {
  const columns: Buffer[] = [];
  for (let c = 0; c < 4096; c++) {
    const list = records.filter(r => r.z * 64 + r.x === c).sort((a, b) => b.y - a.y);
    const column = Buffer.alloc(1 + list.length * 8);
    column[0] = list.length;
    list.forEach((r, i) => { const o = 1 + i * 8; column.writeInt16LE(r.y, o); column.writeUInt16LE(r.state, o + 2); column[o + 4] = r.faces; column[o + 5] = 0xf0; });
    columns.push(column);
  }
  const raw: Buffer = encodeTile({ tx: 3, tz: -2, minY: -64, height: 384, stateNames: STATES, biomeNames: ["minecraft:plains"], body: Buffer.concat(columns) });
  return decodeTile(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length) as ArrayBuffer);
}
const ALL = 63;

/** The faces of a mesh in the VERTEX_BYTES layout, four vertices each: positions and the colour of corner 0. */
function faces(vertices: ArrayBuffer, count = vertices.byteLength / VERTEX_BYTES / 4, first = 0) {
  const f32 = new Float32Array(vertices), u8 = new Uint8Array(vertices), out: { corners: number[][]; rgba: number[] }[] = [];
  for (let f = first; f < first + count; f++) {
    const corners = [0, 1, 2, 3].map(k => { const v = (f * 4 + k) * 5; return [f32[v], f32[v + 1], f32[v + 2]]; });
    const o = f * 4 * VERTEX_BYTES + 16;
    out.push({ corners, rgba: [u8[o], u8[o + 1], u8[o + 2], u8[o + 3]] });
  }
  return out;
}
const normalOf = (c: number[][]) => {
  const u = [c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]], v = [c[2][0] - c[0][0], c[2][1] - c[0][1], c[2][2] - c[0][2]];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
};

test("the free-camera mesh keeps every face but the bottoms, opaque first, in its tile-local box", () => {
  const context = new MeshContext(registry);
  // Palette indices: 0 grass, 1 water, 2 leaves, 3 poppy (STATES).
  const mesh = buildWorldMesh(tile([
    { x: 2, z: 3, y: 64, state: 0, faces: ALL },
    { x: 10, z: 3, y: 63, state: 1, faces: ALL },
    { x: 20, z: 40, y: 65, state: 2, faces: ALL },
  ]), context);
  assert.equal(mesh.opaqueFaces, 10, "grass and leaves: five faces each, no bottom");
  assert.equal(mesh.blendFaces, 5, "water: five blended faces");
  const all = faces(mesh.vertices), at = (face: { corners: number[][] }, x: number) => face.corners.every(([cx]) => cx === x || cx === x + 1);
  assert.equal(all.length, 15);
  assert.ok(all.slice(10).every(face => at(face, 10)), "the blended (water) faces come last");
  assert.deepEqual(all.slice(0, 10).map(face => at(face, 2) ? `grass ${face.rgba[3]}` : at(face, 20) ? `leaves ${face.rgba[3]}` : "?").sort(),
    [...Array(5).fill("grass 255"), ...Array(5).fill("leaves 254")], "opaque first; cut-out faces keep alpha 254");
  assert.ok(all.every(face => normalOf(face.corners)[1] >= 0), "no face looks down");
  const poppy = buildWorldMesh(tile([{ x: 0, z: 0, y: 64, state: 3, faces: ALL }]), context);
  assert.equal(poppy.opaqueFaces, 2, "a cross plane keeps both sides: at some free angle each one faces the camera");
  assert.deepEqual(mesh.box, { x0: 2, x1: 21, y0: 63, y1: 66, z0: 3, z1: 41 });
  assert.equal(buildWorldMesh(tile([{ x: 0, z: 0, y: 64, state: 0, faces: 2 }]), context).opaqueFaces, 0, "a block seen only from below draws nothing");
  const empty = buildWorldMesh(tile([]), context);
  assert.deepEqual([empty.opaqueFaces, empty.blendFaces, empty.vertices.byteLength, empty.box.y1], [0, 0, 0, 0]);
});

test("at a standard view's angles the free-camera mesh shows exactly the bake mesh's faces", () => {
  const context = new MeshContext(registry);
  const t = tile([
    { x: 0, z: 0, y: 64, state: 0, faces: ALL }, { x: 63, z: 63, y: 80, state: 0, faces: 1 | 8 | 32 }, { x: 5, z: 9, y: 70, state: 2, faces: ALL },
    { x: 30, z: 31, y: 64, state: 1, faces: 1 | 4 }, { x: 12, z: 50, y: 66, state: 2, faces: 1 | 2 | 16 }, { x: 40, z: 7, y: 65, state: 3, faces: ALL },
  ]);
  const world = faces(buildWorldMesh(t, context).vertices);
  const key = (face: { corners: number[][]; rgba: number[] }) => `${face.corners.map(c => c.join(",")).join(";")}|${face.rgba.join(",")}`;
  for (const rotation of ROTATIONS) {
    const bake = buildTileMesh(t, context, rotation), expected: string[] = [];
    const f32 = new Float32Array(bake.vertices), u8 = new Uint8Array(bake.vertices);
    for (let i = 0; i < bake.indices.length; i += 6) {
      const corners = [bake.indices[i], bake.indices[i + 1], bake.indices[i + 2], bake.indices[i + 5]].map(v => [f32[v * 5], f32[v * 5 + 1], f32[v * 5 + 2]]);
      const o = bake.indices[i] * VERTEX_BYTES + 16;
      expected.push(key({ corners, rgba: [u8[o], u8[o + 1], u8[o + 2], u8[o + 3]] }));
    }
    // The free mesh's faces turned to this rotation, keeping those facing its camera (rotated space: toward (D, 0.5, D)).
    const shown = world.map(face => ({ corners: face.corners.map(([x, y, z]) => { const [rx, rz] = rotateLocal(x, z, rotation); return [rx, y, rz]; }), rgba: face.rgba }))
      .filter(face => { const [nx, ny, nz] = normalOf(face.corners), n = Math.hypot(nx, ny, nz); return (nx * D + ny * 0.5 + nz * D) / n > 1e-4; })
      .map(key);
    assert.deepEqual(shown.sort(), expected.sort(), `rotation ${rotation}`);
  }
});

test("free-camera faces turn counter-clockwise on screen exactly when they face the camera (back-face culling)", () => {
  const context = new MeshContext(registry);
  const world = faces(buildWorldMesh(tile([{ x: 4, z: 4, y: 64, state: 0, faces: ALL }, { x: 9, z: 4, y: 64, state: 3, faces: ALL }]), context).vertices);
  for (const [yaw, pitch] of [[0, 30], [33, 30], [100, 50], [210, 75], [300, 89], [45, 30]]) {
    const axes = axesOf(yaw, pitch), toCamera = [(axes.k / 2) * (axes.c + axes.s), axes.sp, (axes.k / 2) * (axes.c - axes.s)];
    for (const face of world) {
      const [nx, ny, nz] = normalOf(face.corners), facing = (nx * toCamera[0] + ny * toCamera[1] + nz * toCamera[2]) / Math.hypot(nx, ny, nz);
      if (Math.abs(facing) < 1e-6) continue; // edge-on: covers no pixel either way
      // Clip space has y up: flip the screen's y (down).
      const [p0, p1, p2] = face.corners.slice(0, 3).map(([x, y, z]) => { const [sx, sy] = screenOf(x, y, z, axes); return [sx, -sy]; });
      const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
      assert.equal(area > 0, facing > 0, `${yaw}/${pitch}`);
    }
  }
});

test("one index list draws every free-camera mesh: two triangles per four vertices", () => {
  assert.deepEqual([...quadIndices(2)], [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  assert.equal(quadIndices(100_000).length, 600_000);
});
