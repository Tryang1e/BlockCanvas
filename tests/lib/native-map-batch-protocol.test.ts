import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { encodeMeshBatchHeader, parseMeshBatch, selectMeshBatchEncoding, validateMeshBatchRequest, MAX_MESH_BATCH_BYTES, type MeshBatchHeader } from "../../src/lib/native-map/mesh-batch.ts";

const hash = "a".repeat(64), assets = "b".repeat(64), scope = "c".repeat(64);
const header = (): MeshBatchHeader => ({ version: 1, world: "plotworld", assetsRevision: assets, cacheScope: scope,
  entries: [{ x: -1, z: 0, status: "ready", revision: hash, bytes: 64 }, { x: 0, z: 0, status: "not-modified", revision: hash, bytes: 0 }, { x: 1, z: 0, status: "queued", bytes: 0, retryAfter: 1 }] });
const exactBuffer = (value: Uint8Array) => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;

test("legacy batch framing preserves exact bytes and creates zero-copy views", () => {
  const raw = Buffer.alloc(64, 43), prefix = encodeMeshBatchHeader(header());
  const buffer = exactBuffer(Buffer.concat([prefix, raw])), result = parseMeshBatch(buffer);
  assert.deepEqual(result.header, header());
  assert.deepEqual(result.entries[0].data, new Uint8Array(raw));
  assert.equal(result.entries[0].data?.buffer, buffer);
  assert.equal(result.entries[1].data, undefined);
  assert.equal(result.entries[2].data, undefined);
});

test("BCB2 keeps each gzip member explicitly framed and independently decodable", () => {
  const bodies = Array.from({ length: 8 }, (_, x) => Buffer.alloc(256, x));
  const encoded = bodies.map(bytes => gzipSync(bytes));
  const value: MeshBatchHeader = { ...header(), version: 2, entries: bodies.map((bytes, x) => ({ x, z: 0, status: "ready", bytes: bytes.length, wireBytes: encoded[x].length, encoding: "gzip", revision: hash })) };
  const buffer = exactBuffer(Buffer.concat([encodeMeshBatchHeader(value), ...encoded]));
  const parsed = parseMeshBatch(buffer);
  assert.equal(new Uint8Array(buffer)[3], 50);
  assert.equal(parsed.header.version, 2);
  for (let index = 0; index < 8; index++) {
    assert.equal(parsed.entries[index].data!.buffer, buffer);
    assert.deepEqual(gunzipSync(parsed.entries[index].data!), bodies[index]);
  }
  const badMagic = Buffer.from(buffer); badMagic[3] = 49;
  assert.throws(() => parseMeshBatch(exactBuffer(badMagic)), /budget/);
  for (const change of [{ wireBytes: -1 }, { encoding: "br" }, { encoding: "identity" }, { wireBytes: undefined }]) {
    assert.throws(() => encodeMeshBatchHeader({ ...value, entries: [{ ...value.entries[0], ...change }] } as MeshBatchHeader), /encoded/);
  }
  assert.throws(() => encodeMeshBatchHeader({ ...value, entries: [0, 1].map(x => ({ x, z: 0, status: "ready", bytes: 20 * 1024 * 1024, wireBytes: 1024, encoding: "gzip", revision: hash })) }), /budget/);
});

test("batch parser rejects truncated, overlong and malformed payload envelopes before exposing entries", () => {
  const valid = Buffer.concat([encodeMeshBatchHeader(header()), Buffer.alloc(64)]);
  for (const bytes of [Buffer.from("BAD1"), valid.subarray(0, -1), Buffer.concat([valid, Buffer.alloc(1)])]) assert.throws(() => parseMeshBatch(exactBuffer(bytes)));
  const badMagic = Buffer.from(valid); badMagic[0] = 0;
  assert.throws(() => parseMeshBatch(exactBuffer(badMagic)));
  const badLength = Buffer.from(valid); badLength.writeUInt32LE(8193, 4);
  assert.throws(() => parseMeshBatch(exactBuffer(badLength)));
  assert.throws(() => parseMeshBatch(new ArrayBuffer(MAX_MESH_BATCH_BYTES + 1)));
  for (const change of [
    { cacheScope: "viewer" }, { assetsRevision: "" },
    { entries: [header().entries[0], header().entries[0]] },
    { entries: [{ x: 0, z: 0, status: "ready", bytes: 64, revision: "invalid" }] },
    { entries: [{ x: 0, z: 0, status: "missing", bytes: 64 }] },
    { entries: [{ x: 0, z: 0, status: "busy", bytes: 0, retryAfter: Infinity }] },
  ]) assert.throws(() => encodeMeshBatchHeader({ ...header(), ...change } as MeshBatchHeader));
});

test("request coordinates, conditional revisions and count are bounded and normalized", () => {
  assert.deepEqual(validateMeshBatchRequest({ world: "private", chunks: [{ x: -1, z: -33, revision: hash, assetsRevision: assets }] }),
    { world: "private", chunks: [{ x: -1, z: -33, revision: hash, assetsRevision: assets }] });
  for (const request of [null, {}, { world: "../private", chunks: [{ x: 0, z: 0 }] }, { world: "private", chunks: [] },
    { world: "private", chunks: Array.from({ length: 9 }, (_, x) => ({ x, z: 0 })) },
    { world: "private", chunks: [{ x: 0, z: 0 }, { x: 0, z: 0 }] },
    ...[NaN, Infinity, 1.5, 1875001, "0"].map(x => ({ world: "private", chunks: [{ x, z: 0 }] })),
    { world: "private", chunks: [{ x: 0, z: 0, revision: hash }] },
  ]) assert.throws(() => validateMeshBatchRequest(request));
});

test("batch encoding respects explicit rejection, wildcard and quality preferences", () => {
  for (const [header, expected] of [[null, "identity"], ["br,gzip", "gzip"], ["br", "identity"], ["gzip;q=0", "identity"],
    ["gzip;q=0.5,identity;q=0.2", "gzip"], ["*;q=0", null], ["gzip;q=0,identity;q=0,br", null], ["gzip;q=1.1,identity;q=0", null], ["*", "gzip"]]) {
    assert.equal(selectMeshBatchEncoding(header), expected);
  }
});
