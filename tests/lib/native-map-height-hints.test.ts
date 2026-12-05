import test from "node:test";
import assert from "node:assert/strict";
import { chunkHeightBounds, decodeSavedChunks, groundAtScreen, projectPoint, visibleSavedChunks, type ChunkMetadata, type View3D } from "../../src/lib/native-map/client-3d.ts";
import { MeshProcessingCore, packSelectedChunks } from "../../src/lib/native-map/mesh-processing-core.ts";
import { MapMeshProcessor } from "../../src/lib/native-map/mesh-processing.ts";

const hash = "a".repeat(64), assets = "b".repeat(64), scope = "c".repeat(64);
const view: View3D = { x: 0, y: 0, z: 0, zoom: 2, yaw: 0, pitch: 45, map: "isometric" };
const snapshot = () => ({ source: "saved", available: true, updatedAt: 0, bounds: { minX: -32, maxX: 31, minZ: -32, maxZ: 31 },
  chunks: [[0, 0], [1, 1]], metadata: [[0, 0, -20, 21, hash]], assetsRevision: assets, cacheScope: scope });

test("saved height and revision hints are bounded, unique, and tied to a listed chunk and atlas", () => {
  const decoded = decodeSavedChunks(snapshot());
  assert.deepEqual(decoded.metadata, [[0, 0, -20, 21, hash]]);
  assert.equal(decoded.assetsRevision, assets); assert.equal(decoded.cacheScope, scope);
  for (const entry of [[0, 0, NaN, 21, hash], [0, 0, -20, Infinity, hash], [0, 0, 22, 21, hash],
    [0, 0, -4097, 21, hash], [0, 0, -20, 4097, hash], [0, 0, -20, 21, "bad"], [2, 2, -20, 21, hash], [0.1, 0, -20, 21, hash]]) {
    assert.throws(() => decodeSavedChunks({ ...snapshot(), metadata: [entry] }));
  }
  assert.throws(() => decodeSavedChunks({ ...snapshot(), metadata: [snapshot().metadata[0], snapshot().metadata[0]] }));
  assert.throws(() => decodeSavedChunks({ ...snapshot(), assetsRevision: undefined }));
  assert.throws(() => decodeSavedChunks({ ...snapshot(), cacheScope: "not-a-scope" }));
  const old = snapshot(); delete (old as { metadata?: unknown }).metadata;
  assert.equal(decodeSavedChunks(old).metadata, undefined, "Older coordinate-only manifests remain compatible");
});

test("known low terrain no longer requests offscreen chunks while unknown and tall terrain remain visible", () => {
  const chunks: [number, number][] = [[0, 0], [0, 50]];
  assert.equal(visibleSavedChunks(view, 1280, 645, chunks).length, 2);
  const low: ChunkMetadata[] = [[0, 50, -20, 21, hash]];
  assert.deepEqual(visibleSavedChunks(view, 1280, 645, chunks, chunkHeightBounds(low)).map(({ x, z }) => [x, z]), [[0, 0]]);
  const tower: ChunkMetadata[] = [[0, 50, -20, 810, hash]];
  assert.equal(visibleSavedChunks(view, 1280, 645, chunks, chunkHeightBounds(tower)).length, 2, "The visible top of a tall build must remain requested");
  for (const y of [-2050, 2050]) {
    const point = groundAtScreen(view, 1280, 645, 640, 322.5, y);
    const chunk: [number, number] = [Math.floor(point.x / 16), Math.floor(point.z / 16)];
    assert.equal(visibleSavedChunks(view, 1280, 645, [chunk]).length, 1, "Unknown terrain must include every height the server can generate");
  }
});

test("height pruning preserves every projected mesh bound across orbit angles and 2D", () => {
  const chunks: [number, number][] = [], metadata: ChunkMetadata[] = [];
  for (let z = -24; z <= 24; z += 2) for (let x = -24; x <= 24; x += 2) {
    chunks.push([x, z]); const base = (x * 7 + z * 11) % 200;
    metadata.push([x, z, base, base + 80, hash]);
  }
  const hints = chunkHeightBounds(metadata);
  let conservative = 0, precise = 0;
  for (const map of ["surface", "isometric"] as const) for (const yaw of [0, 45, 90, 170, 270]) for (const pitch of [30, 55, 90]) {
    const camera = { ...view, map, yaw, pitch };
    const selected = new Set(visibleSavedChunks(camera, 800, 600, chunks, hints).map(chunk => `${chunk.x}:${chunk.z}`));
    conservative += visibleSavedChunks(camera, 800, 600, chunks).length; precise += selected.size;
    for (const [x, z, minY, maxY] of metadata) {
      const points = [-2, 18].flatMap(dx => [-2, 18].flatMap(dz => [minY, maxY].map(y => projectPoint(camera, 800, 600, x * 16 + dx, y, z * 16 + dz))));
      const outside = points.every(point => point.x < 0) || points.every(point => point.x > 800) || points.every(point => point.y < 0) || points.every(point => point.y > 600);
      if (!outside) assert.ok(selected.has(`${x}:${z}`), `Visible mesh bounds lost at ${map}/${yaw}/${pitch}/${x}/${z}`);
    }
  }
  assert.ok(precise < conservative * 0.75, "Known bounds should reduce offscreen requests without changing geometry");
});

test("worker height hints reset with each manifest and invalid hints cannot retain an old narrowed view", () => {
  const core = new MeshProcessingCore(), chunks: [number, number][] = [[0, 0], [0, 50]];
  core.handle({ kind: "chunks", coordinates: Int32Array.from(chunks.flat()), heights: new Float32Array([0, 50, -20, 21]) });
  const narrow = core.handle({ kind: "select", id: 1, view, width: 1280, height: 645 });
  if (narrow?.kind !== "select") assert.fail("Expected worker selection");
  assert.equal(narrow.coordinates.length, 3);
  core.handle({ kind: "chunks", coordinates: Int32Array.from(chunks.flat()) });
  const reset = core.handle({ kind: "select", id: 2, view, width: 1280, height: 645 });
  if (reset?.kind !== "select") assert.fail("Expected worker selection");
  assert.equal(reset.coordinates.length, 6);
  assert.equal(core.handle({ kind: "chunks", coordinates: Int32Array.from(chunks.flat()), heights: new Float32Array([0, 50, 50, 20]) })?.kind, "error");
  const cleared = core.handle({ kind: "select", id: 3, view, width: 1280, height: 645 });
  if (cleared?.kind !== "select") assert.fail("Expected worker selection");
  assert.equal(cleared.coordinates.length, 0);
});

test("worker-free selection uses the same current height hints and dropping hints restores unknown terrain", async () => {
  const processor = new MapMeshProcessor(), chunks: [number, number][] = [[0, 0], [0, 50]], metadata: ChunkMetadata[] = [[0, 50, -20, 21, hash]];
  try {
    processor.setChunks(chunks, metadata);
    assert.deepEqual(await processor.select(view, 1280, 645), packSelectedChunks(visibleSavedChunks(view, 1280, 645, chunks, chunkHeightBounds(metadata))));
    processor.setChunks(chunks);
    assert.deepEqual(await processor.select(view, 1280, 645), packSelectedChunks(visibleSavedChunks(view, 1280, 645, chunks)));
    assert.throws(() => processor.setChunks(chunks, [[0, 50, 50, 20, hash]]), /Invalid chunk heights/);
  } finally { processor.dispose(); }
});
