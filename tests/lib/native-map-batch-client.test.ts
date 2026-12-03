import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { readMeshBatchResponse, decodeMeshBatchEntry } from "../../src/lib/native-map/mesh-batch-client.ts";
import { encodeMeshBatchHeader, MAX_ENCODED_BATCH_BYTES } from "../../src/lib/native-map/mesh-batch.ts";
import { decodeSavedChunks } from "../../src/lib/native-map/client-3d.ts";

const header = () => encodeMeshBatchHeader({ version: 1, world: "plotworld", cacheScope: "a".repeat(64), assetsRevision: "",
  entries: [{ x: 0, z: 0, status: "queued", bytes: 0, retryAfter: 1 }] });

test("batch reader accepts automatically decompressed response with a different wire length", async () => {
  const bytes = header();
  const result = await readMeshBatchResponse(new Response(bytes, { headers: { "Content-Encoding": "gzip", "Content-Length": "100", "X-Map-Decoded-Length": String(bytes.byteLength) } }));
  assert.equal(result.header.world, "plotworld");
  assert.equal(result.entries[0].status, "queued");
});

test("batch reader bounds both wire and decoded data, cancels overruns and rejects truncation", async () => {
  const bytes = header();
  for (const headers of [
    { "Content-Length": String(MAX_ENCODED_BATCH_BYTES + 1) },
    { "Content-Length": "-1" },
    { "X-Map-Decoded-Length": String(MAX_ENCODED_BATCH_BYTES + 1) },
    { "X-Map-Decoded-Length": String(bytes.length + 1) },
  ]) await assert.rejects(readMeshBatchResponse(new Response(bytes, { headers })), /batch/i);
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); }, cancel() { cancelled = true; } });
  await assert.rejects(readMeshBatchResponse(new Response(body, { headers: { "X-Map-Decoded-Length": "8" } })), /limit/i);
  assert.equal(cancelled, true);
  let headerCancelled = false;
  const invalidBody = new ReadableStream<Uint8Array>({ cancel() { headerCancelled = true; } });
  await assert.rejects(readMeshBatchResponse(new Response(invalidBody, { headers: { "Content-Length": "-1" } })), /batch/i);
  assert.equal(headerCancelled, true);
});

test("batch members decompress separately without changing geometry and enforce raw limits", async () => {
  const raw = Uint8Array.from({ length: 4096 }, (_, index) => index % 251), data = gzipSync(raw);
  const entry = { x: 0, z: 0, status: "ready" as const, bytes: raw.length, wireBytes: data.length, encoding: "gzip" as const, revision: "a".repeat(64), data };
  assert.deepEqual(new Uint8Array(await decodeMeshBatchEntry(entry)), raw);
  await assert.rejects(decodeMeshBatchEntry({ ...entry, bytes: 64 }), /limit/i);
  await assert.rejects(decodeMeshBatchEntry({ ...entry, bytes: 4097 }), /mismatch/i);
  await assert.rejects(decodeMeshBatchEntry({ ...entry, data: data.subarray(0, 12) }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(decodeMeshBatchEntry(entry, controller.signal), { name: "AbortError" });
  assert.deepEqual(new Uint8Array(await decodeMeshBatchEntry({ ...entry, encoding: "identity", data: raw, wireBytes: raw.length })), raw);
});

test("batch capability is optional for older servers and strictly bounded when advertised", () => {
  const snapshot = { source: "saved", available: true, updatedAt: 1, chunks: [[0, 0]], bounds: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 } };
  assert.equal(decodeSavedChunks(snapshot).batchSize, undefined);
  assert.equal(decodeSavedChunks({ ...snapshot, batchSize: 8 }).batchSize, 8);
  for (const batchSize of [0, 9, 1.5, "8", null]) assert.throws(() => decodeSavedChunks({ ...snapshot, batchSize }), /batch size/i);
});
