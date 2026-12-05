import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile, rm, mkdir, utimes, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import type * as Revision from "../../src/lib/native-map/revision.ts";
import type * as Binary from "../../src/lib/native-map/mesh-binary.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";

const requireNode = createRequire(import.meta.url);
function load(file: string) {
  const loaded = { exports: {} };
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function("require", "module", "exports", code)((specifier: string) => specifier.startsWith(".")
    ? load(path.resolve(path.dirname(file), specifier + ".ts")) : requireNode(specifier), loaded, loaded.exports);
  return loaded.exports;
}
const { chunkRevision, validateMapSource } = load(path.resolve("src/lib/native-map/revision.ts")) as typeof Revision;
const { encodeChunkMesh } = load(path.resolve("src/lib/native-map/mesh-binary.ts")) as typeof Binary;

async function temporary(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(path.join(tmpdir(), "bc-map-storage-"));
  t.after(async () => { const relative = path.relative(tmpdir(), directory); assert.ok(relative.startsWith("bc-map-storage-") && !relative.includes(path.sep)); await rm(directory, { recursive: true, force: true }); });
  return directory;
}
type StoredChunk = { slot: number; body: Buffer; compression?: number; external?: boolean };
function region(chunks: StoredChunk[]) {
  const sizes = chunks.map(chunk => Math.ceil((5 + (chunk.external ? 0 : chunk.body.length)) / 4096));
  const bytes = Buffer.alloc((2 + sizes.reduce((sum, size) => sum + size, 0)) * 4096);
  let sector = 2;
  chunks.forEach((chunk, index) => {
    bytes.writeUIntBE(sector, chunk.slot * 4, 3); bytes[chunk.slot * 4 + 3] = sizes[index];
    bytes.writeUInt32BE(chunk.external ? 1 : chunk.body.length + 1, sector * 4096);
    bytes[sector * 4096 + 4] = (chunk.compression ?? 2) | (chunk.external ? 128 : 0);
    if (!chunk.external) chunk.body.copy(bytes, sector * 4096 + 5);
    sector += sizes[index];
  });
  return bytes;
}

test("chunk revision survives unrelated saves and relocation but invalidates changed bytes or compression", async (t) => {
  const directory = await temporary(t), file = path.join(directory, "r.0.0.mca");
  const a = { slot: 0, body: Buffer.from([10, 20, 30]), compression: 2 };
  await writeFile(file, region([a, { slot: 1, body: Buffer.from([7]) }]));
  const original = await chunkRevision(file, 0, 0);
  const unrelated = region([{ slot: 1, body: Buffer.alloc(5000, 9) }, a]);
  unrelated.writeUInt32BE(12345, 4096); // Chunk timestamp is not content identity.
  await writeFile(file, unrelated); await utimes(file, new Date(), new Date(original.modifiedAt + 2000));
  const relocated = await chunkRevision(file, 0, 0);
  assert.equal(relocated.revision, original.revision); assert.ok(relocated.modifiedAt > original.modifiedAt);
  await writeFile(file, region([{ ...a, body: Buffer.from([10, 20, 31]) }]));
  assert.notEqual((await chunkRevision(file, 0, 0)).revision, original.revision);
  await writeFile(file, region([{ ...a, compression: 3 }]));
  assert.notEqual((await chunkRevision(file, 0, 0)).revision, original.revision);
});

test("negative external MCC revisions track external bytes even when the MCA is unchanged", async (t) => {
  const directory = await temporary(t), file = path.join(directory, "r.-1.-2.mca"), externalFile = path.join(directory, "c.-1.-33.mcc");
  const body = Buffer.from([1, 2, 3]);
  await writeFile(file, region([{ slot: 1023, body, external: true }])); await writeFile(externalFile, body);
  const a = await chunkRevision(file, -1, -33);
  await writeFile(externalFile, Buffer.from([1, 2, 4])); await utimes(externalFile, new Date(), new Date(a.modifiedAt + 2000));
  const b = await chunkRevision(file, -1, -33);
  assert.notEqual(a.revision, b.revision); assert.ok(b.modifiedAt > a.modifiedAt);
  await writeFile(externalFile, Buffer.alloc(0));
  await assert.rejects(chunkRevision(file, -1, -33), { code: "INVALID_CHUNK" });
  await rm(externalFile);
  await assert.rejects(chunkRevision(file, -1, -33), { code: "ENOENT" });
});

test("revision rejects wrong regions, missing slots, truncated sectors and unsupported payload markers", async (t) => {
  const directory = await temporary(t), file = path.join(directory, "r.0.0.mca");
  await assert.rejects(chunkRevision(file, 0, 0), { code: "ENOENT" });
  await writeFile(file, Buffer.alloc(8192));
  await assert.rejects(chunkRevision(file, 0, 0), { code: "CHUNK_MISSING" });
  await assert.rejects(chunkRevision(file, 32, 0), { code: "INVALID_REGION" });
  await assert.rejects(chunkRevision(file, 0.5, 0), { code: "INVALID_REGION" });
  await writeFile(file, Buffer.alloc(8191));
  await assert.rejects(chunkRevision(file, 0, 0), { code: "INVALID_REGION" });
  const valid = region([{ slot: 0, body: Buffer.from([1, 2, 3]) }]);
  await writeFile(file, valid.subarray(0, valid.length - 1));
  await assert.rejects(chunkRevision(file, 0, 0), { code: "INVALID_CHUNK" });
  const badLength = Buffer.from(valid); badLength.writeUInt32BE(5000, 8192); await writeFile(file, badLength);
  await assert.rejects(chunkRevision(file, 0, 0), { code: "INVALID_CHUNK" });
  const emptyBody = Buffer.from(valid); emptyBody.writeUInt32BE(1, 8192); await writeFile(file, emptyBody);
  await assert.rejects(chunkRevision(file, 0, 0), { code: "INVALID_CHUNK" });
  const badCompression = Buffer.from(valid); badCompression[8196] = 4; await writeFile(file, badCompression);
  await assert.rejects(chunkRevision(file, 0, 0), { code: "UNSUPPORTED_COMPRESSION" });
});

test("map source validation requires root containment and exact region coordinates", async (t) => {
  const directory = await temporary(t), sourceRoot = path.join(directory, "server");
  await mkdir(sourceRoot);
  const file = path.join(sourceRoot, "r.0.0.mca"), outside = path.join(directory, "r.0.0.mca");
  await writeFile(file, Buffer.alloc(8192)); await writeFile(outside, Buffer.alloc(8192));
  // Match the authorized catalog, which hands workers canonical paths (Windows TEMP may use 8.3 names).
  await validateMapSource(sourceRoot, await realpath(file), 0, 0);
  await assert.rejects(validateMapSource(sourceRoot, outside, 0, 0), { code: "INVALID_REGION" });
  await assert.rejects(validateMapSource(sourceRoot, file, -1, 0), { code: "INVALID_REGION" });
});

function triangle(): NativeChunkMesh {
  return { version: 1, chunkX: -5, chunkZ: 7, minY: -64, maxY: -63, groundY: -63,
    positions: [0, -64, 0, 1, -64, 0, 1, -64, 1], normals: [0, -1, 0, 0, -1, 0, 0, -1, 0],
    colors: [1, 0.5, 0, 0, 0.25, 1, 0.125, 0, 0.75], indices: [0, 1, 2], modifiedAt: 1_700_000_000_123.5 };
}

test("BCM1 header, interleaved floats and indices have exact offsets and little-endian layout", () => {
  const mesh = triangle(), bytes = encodeChunkMesh(mesh);
  assert.equal(bytes.length, 64 + 3 * 36 + 3 * 4);
  assert.equal(bytes.toString("ascii", 0, 4), "BCM1"); assert.equal(bytes.readUInt32LE(4), 1);
  assert.equal(bytes.readUInt32LE(8), 3); assert.equal(bytes.readUInt32LE(12), 3);
  assert.equal(bytes.readInt32LE(16), -5); assert.equal(bytes.readInt32LE(20), 7);
  assert.equal(bytes.readFloatLE(24), -64); assert.equal(bytes.readFloatLE(28), -63); assert.equal(bytes.readFloatLE(32), -63);
  assert.equal(bytes.readUInt32LE(36), 0); assert.equal(bytes.readDoubleLE(40), mesh.modifiedAt);
  assert.ok(bytes.subarray(48, 64).every(value => value === 0));
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => bytes.readFloatLE(64 + i * 4)), [0, -64, 0, 0, -1, 0, 1, 0.5, 0]);
  assert.deepEqual(Array.from({ length: 3 }, (_, i) => bytes.readUInt32LE(64 + 108 + i * 4)), mesh.indices);
});

test("BCM1 rejects invalid indices, incomplete triangles, nonfinite values and out-of-contract metadata", () => {
  for (const indices of [[0, 1, 3], [-1, 1, 2], [0, 0.5, 2], [0, 1, NaN], [0, 1]]) assert.throws(() => encodeChunkMesh({ ...triangle(), indices }));
  for (const change of [
    { version: 2 }, { chunkX: 0.5 }, { chunkX: 2_147_483_648 }, { minY: 2 }, { groundY: Infinity },
    { groundY: -65 }, { modifiedAt: -1 }, { normals: [0, 1, 0] }, { positions: [0, -64, 0, 1, -64, 0, NaN, -64, 1] },
    { positions: [0, -64, 0, 1, -64, 0, 17, -64, 1] }, { colors: [1.1, 0, 0, 0, 0, 0, 0, 0, 0] },
  ]) assert.throws(() => encodeChunkMesh({ ...triangle(), ...change } as NativeChunkMesh));
  const empty = encodeChunkMesh({ ...triangle(), minY: 0, maxY: 0, groundY: 0, positions: [], normals: [], colors: [], indices: [] });
  assert.equal(empty.length, 64); assert.equal(empty.readUInt32LE(8), 0);
});
