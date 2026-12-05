import test from "node:test";
import assert from "node:assert/strict";
import {
  FREE_TILE_LIMIT, STANDARD_PITCH, axesOf, clampPitch, depthAt, freeMinScale, groundUnder, isStandardAngle, nearestRotation, normalizeYaw,
  screenOf, turnBetween,
} from "../../src/lib/map-tiles/client/camera.ts";
import { ANY_VIEW, MeshContext, VERTEX_BYTES, buildTileMesh, decodeTile, visitFaces, type ClientRegistry } from "../../src/lib/map-tiles/client/mesher.ts";
import { D, V, groundAt, rotateLocal, rotateXZ, unrotateXZ, type Rotation } from "../../src/lib/map-tiles/client/projection.ts";
import { GROW, LOCAL_BIAS, LOCAL_SCALE, MAX_SPAN, WORLD_VERTEX_BYTES, buildWorldMesh, quadIndices, texturePoint } from "../../src/lib/map-tiles/client/world-mesh.ts";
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

type WorldFace = { corners: number[][]; local: number[][]; cell: number[]; extent: number[]; rgba: number[] };
/**
 * The faces of a free mesh (WORLD_VERTEX_BYTES layout), four vertices each: positions, texture coordinates
 * (cells), and corner 0's atlas cell (column, row), extent (cells) and colour.
 */
function faces(vertices: ArrayBuffer, count = vertices.byteLength / WORLD_VERTEX_BYTES / 4, first = 0) {
  const f32 = new Float32Array(vertices), u16 = new Uint16Array(vertices), u8 = new Uint8Array(vertices), out: WorldFace[] = [];
  for (let f = first; f < first + count; f++) {
    const corners = [0, 1, 2, 3].map(k => { const v = (f * 4 + k) * 6; return [f32[v], f32[v + 1], f32[v + 2]]; });
    const local = [0, 1, 2, 3].map(k => { const h = (f * 4 + k) * 12 + 6; return [u16[h] / LOCAL_SCALE - LOCAL_BIAS, u16[h + 1] / LOCAL_SCALE - LOCAL_BIAS]; });
    const o = f * 4 * WORLD_VERTEX_BYTES;
    out.push({ corners, local, cell: [u8[o + 16], u8[o + 17]], extent: [u8[o + 18], u8[o + 19]], rgba: [u8[o + 20], u8[o + 21], u8[o + 22], u8[o + 23]] });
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

/** Every face visitFaces gives a free view, unmerged: corners and texture coordinates in cells (cell-local, 0..1). */
function unmergedFaces(t: ReturnType<typeof tile>, context: MeshContext) {
  const out: { corners: number[][]; local: number[][]; cell: number; rgb: number[] }[] = [];
  visitFaces(t, context, ANY_VIEW, face => {
    const ox = (face.cell % 56) * 18 + 1, oy = Math.floor(face.cell / 56) * 18 + 1;
    out.push({
      corners: [0, 1, 2, 3].map(k => [face.corners[k * 3], face.corners[k * 3 + 1], face.corners[k * 3 + 2]]),
      local: [0, 1, 2, 3].map(k => [(face.uvs[k * 2] * 1024 - ox) / 16, (face.uvs[k * 2 + 1] * 1024 - oy) / 16]),
      cell: face.cell, rgb: [face.r, face.g, face.b].map(c => Math.round(c * 255)),
    });
  });
  return out;
}
const sub = (p: number[], q: number[]) => p.map((v, i) => v - q[i]);
const dot = (p: number[], q: number[]) => p.reduce((sum, v, i) => sum + v * q[i], 0);
/** A point of a (rectangular) face at fractions (s, t) along its edges 0-1 and 0-3, and its texture coordinate there. */
const pointOf = (face: { corners: number[][]; local: number[][] }, s: number, t: number) => {
  const e1 = sub(face.corners[1], face.corners[0]), e3 = sub(face.corners[3], face.corners[0]);
  const l1 = sub(face.local[1], face.local[0]), l3 = sub(face.local[3], face.local[0]);
  return { at: face.corners[0].map((v, i) => v + s * e1[i] + t * e3[i]), local: face.local[0].map((v, i) => v + s * l1[i] + t * l3[i]) };
};
/** Fractions (s, t) of `at` along a rectangular face's edges 0-1 and 0-3 (null when it is off the face's plane or outside it). */
const fractionsOn = (face: { corners: number[][] }, at: number[]) => {
  const e1 = sub(face.corners[1], face.corners[0]), e3 = sub(face.corners[3], face.corners[0]), d = sub(at, face.corners[0]);
  const s = dot(d, e1) / dot(e1, e1), t = dot(d, e3) / dot(e3, e3);
  const off = sub(d, e1.map((v, i) => s * v + t * e3[i]));
  return Math.hypot(...off) < 1e-9 && s >= 0 && s <= 1 && t >= 0 && t <= 1 ? [s, t] : null;
};

test("whole faces that look the same merge, and every block of a merged face shows its texture as before", () => {
  const context = new MeshContext(registry);
  // A 3 x 2 patch of grass (x 2..4, z 5..6) with its exposed faces: the tops and the patch's rim.
  const records: TestRecord[] = [];
  for (let x = 2; x <= 4; x++) for (let z = 5; z <= 6; z++) {
    records.push({ x, z, y: 64, state: 0, faces: 1 | (z === 5 ? 4 : 0) | (z === 6 ? 8 : 0) | (x === 2 ? 16 : 0) | (x === 4 ? 32 : 0) });
  }
  // Water two wide, beside it: a merged blended surface and sides.
  records.push({ x: 8, z: 5, y: 64, state: 1, faces: 1 | 4 | 8 | 16 }, { x: 9, z: 5, y: 64, state: 1, faces: 1 | 4 | 8 | 32 });
  const t = tile(records), mesh = buildWorldMesh(t, context), merged = faces(mesh.vertices);
  assert.equal(mesh.opaqueFaces, 5, "one top and one face per side of the patch, instead of 6 + 3 + 3 + 2 + 2");
  // Water open on top stops at its level (a source's 14/16, fluid-surface.ts), so its sides are not whole faces.
  assert.equal(mesh.blendFaces, 1 + 6, "the water: one surface, and its sides one per block");
  const tops = merged.slice(0, mesh.opaqueFaces).filter(face => normalOf(face.corners)[1] > 0);
  assert.equal(tops.length, 1);
  const xs = tops[0].corners.map(c => c[0]), zs = tops[0].corners.map(c => c[2]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], [2 - GROW, 5 + GROW, 5 - GROW, 7 + GROW].map(Math.fround), "grown by GROW past every edge");
  assert.deepEqual([...tops[0].extent].sort(), [2, 3], "three by two copies of the texture");
  // Each block face as it was before merging: the merged face covering it shows the same texture point
  // everywhere on it (sampled off-centre, so a mirrored or turned texture would not pass), with its winding.
  const reference = unmergedFaces(t, context);
  assert.equal(reference.length, 16 + 8, "16 grass faces and 8 water faces");
  for (const face of reference) {
    for (const [s, u] of [[0.2, 0.7], [0.9, 0.1], [0.5, 0.5]]) {
      const { at, local } = pointOf(face, s, u);
      const covering = merged.filter(m => fractionsOn(m, at) && dot(normalOf(m.corners), normalOf(face.corners)) > 0);
      assert.equal(covering.length, 1, `one merged face covers ${at}`);
      const [ms, mt] = fractionsOn(covering[0], at)!, there = pointOf(covering[0], ms, mt).local;
      const shown = there.map((v, i) => texturePoint(v, covering[0].extent[i]));
      assert.ok(Math.abs(shown[0] - local[0]) < 1e-6 && Math.abs(shown[1] - local[1]) < 1e-6, `texture at ${at}: ${shown} vs ${local}`);
      assert.deepEqual(covering[0].cell, [face.cell % 56, Math.floor(face.cell / 56)]);
      assert.deepEqual(covering[0].rgba.slice(0, 3), face.rgb);
    }
  }
});

test("faces that differ in cell, height or shape stay apart; tall walls split at MAX_SPAN", () => {
  const context = new MeshContext(registry);
  const mesh = buildWorldMesh(tile([
    { x: 0, z: 0, y: 64, state: 0, faces: 1 }, { x: 1, z: 0, y: 64, state: 2, faces: 1 }, // grass beside leaves: two cells
    { x: 2, z: 0, y: 65, state: 0, faces: 1 }, // grass one higher
    { x: 5, z: 0, y: 64, state: 3, faces: ALL }, { x: 6, z: 0, y: 64, state: 3, faces: ALL }, // two poppies: no whole faces
  ]), context);
  assert.equal(mesh.opaqueFaces, 3 + 4);
  // A wall 70 blocks tall, seen from the west: two faces, 64 and 6 tall.
  const wall = buildWorldMesh(tile(Array.from({ length: 70 }, (_, i) => ({ x: 10, z: 10, y: i, state: 0, faces: 16 }))), context);
  const parts = faces(wall.vertices).map(face => Math.max(...face.corners.map(c => c[1])) - Math.min(...face.corners.map(c => c[1]))).sort((p, q) => p - q);
  assert.deepEqual(parts.map(h => Math.round(h - 2 * GROW)), [70 - MAX_SPAN, MAX_SPAN]);
});

test("blended faces: side faces merge along their row only, and every blended face comes lower first", () => {
  const context = new MeshContext(registry);
  // Water as a wall two wide and three tall, its north side showing, and a water top beside it at 66.
  const records: TestRecord[] = [];
  for (let x = 20; x <= 21; x++) for (let y = 64; y <= 66; y++) records.push({ x, z: 30, y, state: 1, faces: 4 });
  records.push({ x: 25, z: 30, y: 65, state: 1, faces: 1 });
  const mesh = buildWorldMesh(tile(records), context);
  assert.equal(mesh.blendFaces, 3 + 1, "one face per row of the wall, not one 2 x 3 face");
  const blended = faces(mesh.vertices, mesh.blendFaces, mesh.opaqueFaces);
  const span = (face: WorldFace, i: number) => Math.max(...face.corners.map(c => c[i])) - Math.min(...face.corners.map(c => c[i]));
  const middle = (face: WorldFace) => face.corners.reduce((sum, c) => sum + c[1], 0) / 4;
  assert.deepEqual(blended.map(face => +middle(face).toFixed(3)), [64.5, 65.5, 65.875, 66.5], "lower first: a top at its plane (a source's 14/16), a side at its middle");
  assert.deepEqual(blended.filter(face => span(face, 1) > 0).map(face => [+span(face, 0).toFixed(3), +span(face, 1).toFixed(3)]),
    Array(3).fill([+(2 + 2 * GROW).toFixed(3), +(1 + 2 * GROW).toFixed(3)]));
});

test("texturePoint wraps every cell but keeps a face's far edge on its own last texel", () => {
  assert.equal(texturePoint(0, 3), 0);
  assert.equal(texturePoint(2.25, 3), 0.25);
  assert.equal(texturePoint(1, 3), 0, "a seam inside a merged face: either side's texel is the same texture's");
  assert.equal(texturePoint(3, 3), 1, "the far edge: its own last texel, not the first");
  assert.equal(texturePoint(1, 1), 1);
  assert.equal(texturePoint(-0.001, 2), 0, "a hair outside the face: its edge");
  assert.equal(texturePoint(2.001, 2), 1);
  assert.equal(texturePoint(0.75, 1), 0.75, "an unmerged face's coordinate is its own");
});
