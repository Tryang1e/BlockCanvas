import test from "node:test";
import assert from "node:assert/strict";
import { decodeChunkMesh, surfaceHeights } from "../../src/lib/native-map/client-3d.ts";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import { decodeZonePage, zoneCoordinates, zonePageLayout, ZONE_MAX_BYTES, ZONE_TARGET_BYTES, ZONE_HEADER_BYTES, ZONE_MEMBER_BYTES } from "../../src/lib/native-map/zone-mesh.ts";

const ASSETS = "a".repeat(64);
function mesh(x: number, z: number, vertices = 4, indices = 6) {
  const bytes = new Uint8Array(64 + vertices * 64 + indices * 4), data = new DataView(bytes.buffer);
  data.setUint32(0, 0x324d4342, true); data.setUint32(4, 2, true);
  data.setUint32(8, vertices, true); data.setUint32(12, indices, true);
  data.setInt32(16, x, true); data.setInt32(20, z, true);
  data.setFloat32(24, 0, true); data.setFloat32(28, 65, true); data.setFloat32(32, 65, true); data.setFloat64(40, 1000, true);
  const attributes = new Float32Array(bytes.buffer, 64, vertices * 16);
  for (const [i, [px, pz]] of [[.1, .2], [.1, 15.9], [15.8, 15.9], [15.8, .2]].entries()) {
    if (i < vertices) attributes.set([px, 65, pz, 0, 1, 0, .1, .2, .3, px, pz, .125, .25, .125, .125, .75], i * 16);
  }
  if (indices >= 6 && vertices >= 4) new Uint32Array(bytes.buffer, 64 + vertices * 64, indices).set([0, 1, 2, 0, 2, 3]);
  return bytes;
}
const member = (buffer: Uint8Array) => ({ revision: geometryRevision(buffer), buffer });
const encode = (members: Uint8Array[], zoneX = 0, zoneZ = 0) => encodeZonePages({ zoneX, zoneZ, assetsRevision: ASSETS, members: members.map(member) });

test("zone packing preserves every source vertex byte, rebases only indices and precomputes identical copied heights", () => {
  const inputs = [mesh(0, 0), mesh(1, 0), mesh(0, 1), mesh(1, 1)];
  const result = encode([...inputs].reverse());
  assert.equal(result.pages.length, 1); assert.deepEqual(result.pages[0].slots, [0, 1, 2, 3]);
  const page = decodeZonePage(result.pages[0].bytes.buffer as ArrayBuffer);
  assert.equal(page.revision, result.pages[0].revision); assert.equal(page.assetsRevision, ASSETS);
  assert.equal(page.vertices.buffer, page.indices.buffer); assert.equal(page.slots.buffer, page.vertices.buffer);
  for (const [i, entry] of page.members.entries()) {
    const original = decodeChunkMesh(inputs[i].buffer as ArrayBuffer);
    assert.equal(entry.firstVertex, i * 4); assert.equal(entry.firstIndex, i * 6);
    assert.deepEqual(new Uint8Array(page.vertices.buffer, page.vertices.byteOffset + entry.firstVertex * 64, entry.vertexCount * 64), new Uint8Array(original.vertices.buffer, original.vertices.byteOffset, original.vertices.byteLength));
    assert.deepEqual([...page.indices.subarray(entry.firstIndex, entry.firstIndex + entry.indexCount)].map(index => index - entry.firstVertex), [...original.indices]);
    assert.deepEqual([...page.slots.subarray(entry.firstVertex, entry.firstVertex + entry.vertexCount)], Array(4).fill(entry.slot));
    assert.deepEqual(entry.heights, surfaceHeights(original));
    assert.equal(entry.heights.byteLength, 1024); assert.notEqual(entry.heights.buffer, page.vertices.buffer);
    assert.equal(entry.heights.buffer.byteLength, 1024);
  }
  const padded = new Uint8Array(inputs[0].length + 19); padded.set(inputs[0], 7);
  assert.equal(geometryRevision(padded.subarray(7, 7 + inputs[0].length)), geometryRevision(inputs[0]));
  assert.deepEqual(encode([padded.subarray(7, 7 + inputs[0].length)]).pages[0].bytes, encode([inputs[0]]).pages[0].bytes);
  const pooled = Buffer.allocUnsafe(inputs[0].length + 19); pooled.set(inputs[0], 7);
  const pooledSlice = pooled.subarray(7, 7 + inputs[0].length);
  assert.ok(pooledSlice.byteOffset > 0 || pooledSlice.buffer.byteLength > pooledSlice.byteLength);
  assert.deepEqual(encode([pooledSlice]).pages[0].bytes, encode([inputs[0]]).pages[0].bytes, "Node Buffer slices must not expose their entire allocation slab to the decoder");
});

test("negative chunks use mathematical floor zones and canonical slots", () => {
  assert.deepEqual(zoneCoordinates(-1, -1), { zoneX: -1, zoneZ: -1, slot: 3 });
  assert.deepEqual(zoneCoordinates(-2, -2), { zoneX: -1, zoneZ: -1, slot: 0 });
  assert.deepEqual(zoneCoordinates(-3, 1), { zoneX: -2, zoneZ: 0, slot: 3 });
  const page = decodeZonePage(encode([mesh(-1, -1), mesh(-2, -2), mesh(-1, -2)], -1, -1).pages[0].bytes.buffer as ArrayBuffer);
  assert.deepEqual(page.members.map(entry => [entry.x, entry.z, entry.slot]), [[-2, -2, 0], [-1, -2, 1], [-1, -1, 3]]);
  for (const coordinate of [NaN, Infinity, 1.5, 1_875_001]) assert.throws(() => zoneCoordinates(coordinate, 0));
});

test("geometry and page identities ignore only timestamps and preserve unchanged independent pages", () => {
  const left = mesh(0, 0, 140_000), right = mesh(1, 0, 140_000);
  const original = encode([left, right]); assert.equal(original.pages.length, 2);
  const timestampOnly = right.slice(); new DataView(timestampOnly.buffer).setFloat64(40, 99_999, true);
  const timestamp = encode([left, timestampOnly]);
  assert.equal(timestamp.revision, original.revision);
  assert.deepEqual(timestamp.pages.map(page => page.revision), original.pages.map(page => page.revision));
  assert.deepEqual(timestamp.pages[1].bytes, original.pages[1].bytes);
  const changed = right.slice(); new DataView(changed.buffer).setFloat32(64 + 15 * 4, .5, true);
  const updated = encode([left, changed]);
  assert.notEqual(updated.revision, original.revision); assert.notEqual(updated.pages[1].revision, original.pages[1].revision);
  assert.equal(updated.pages[0].revision, original.pages[0].revision); assert.deepEqual(updated.pages[0].bytes, original.pages[0].bytes);
  const removed = encode([left]); assert.notEqual(removed.revision, original.revision);
  assert.equal(removed.pages[0].revision, original.pages[0].revision, "Aggregate membership and page count are excluded from an unchanged page");
  assert.ok(original.pages.every(page => page.bytes.length > ZONE_TARGET_BYTES && page.bytes.length <= ZONE_MAX_BYTES));
});

test("whole legal maximum chunks split rather than overflow or disappear", () => {
  const result = encode([mesh(0, 0, 400_000, 600_000), mesh(1, 0, 400_000, 600_000)]);
  assert.equal(result.pages.length, 2); assert.deepEqual(result.pages.map(page => page.slots), [[0], [1]]);
  for (const entry of result.pages) {
    assert.ok(entry.bytes.length <= ZONE_MAX_BYTES);
    const decoded = decodeZonePage(entry.bytes.buffer as ArrayBuffer);
    assert.equal(decoded.members[0].vertexCount, 400_000); assert.equal(decoded.members[0].indexCount, 600_000);
  }
  assert.throws(() => zonePageLayout(4, 1_600_000, 2_400_000), /byte limit/);
  const empty = encode([]); assert.equal(empty.pages.length, 0); assert.equal(empty.members.length, 0); assert.match(empty.revision, /^[a-f0-9]{64}$/);
});

test("zone assembly rejects false revisions, duplicate slots, another zone and invalid source attributes", () => {
  const valid = mesh(0, 0);
  assert.throws(() => encodeZonePages({ zoneX: 0, zoneZ: 0, assetsRevision: ASSETS, members: [{ revision: "0".repeat(64), buffer: valid }] }), /revision mismatch/);
  assert.throws(() => encode([valid, valid]), /member source/);
  assert.throws(() => encode([mesh(2, 0)]), /member source/);
  const malformed = valid.slice(); new DataView(malformed.buffer).setFloat32(64, NaN, true);
  assert.throws(() => encode([malformed]), /position/);
  assert.throws(() => encodeZonePages({ zoneX: 0, zoneZ: 0, assetsRevision: "invalid", members: [] }), /zone input/);
  assert.throws(() => encodeZonePages({ zoneX: 937_501, zoneZ: 0, assetsRevision: ASSETS, members: [] }), /zone input/);
});

test("zone decoder rejects malformed sizes, ranges, foreign indices, slots, floats and heights before GPU admission", () => {
  const source = encode([mesh(0, 0, 5), mesh(1, 0)]).pages[0].bytes;
  const layout = zonePageLayout(2, 9, 12), second = ZONE_HEADER_BYTES + ZONE_MEMBER_BYTES;
  const invalid: ((data: DataView, bytes: Uint8Array) => void)[] = [
    data => data.setUint32(0, 0, true), data => data.setUint32(4, 2, true),
    data => data.setUint32(8, source.length - 4, true), data => data.setInt32(12, 937_501, true),
    data => data.setUint32(20, 5, true), data => data.setUint32(24, 0xffffffff, true),
    data => data.setUint32(32, layout.vertexOffset + 4, true), data => data.setUint32(112, 1, true),
    data => data.setUint32(second, 0, true), data => data.setInt32(second + 4, 2, true),
    data => data.setUint32(second + 12, 0, true), data => data.setUint32(second + 20, 0, true),
    data => data.setUint32(ZONE_HEADER_BYTES + 16, 400_001, true), data => data.setUint32(ZONE_HEADER_BYTES + 24, 5, true),
    data => data.setFloat32(ZONE_HEADER_BYTES + 28, 66, true), data => data.setFloat32(ZONE_HEADER_BYTES + 36, 66, true),
    data => data.setUint32(ZONE_HEADER_BYTES + 72, 1, true),
    data => data.setUint32(layout.indexOffset, 5, true), // Globally valid, but belongs to another chunk.
    (data, bytes) => { bytes[layout.slotOffset] = 1; },
    (data, bytes) => { bytes[layout.slotOffset + 9] = 1; },
    data => data.setFloat32(layout.vertexOffset, NaN, true), data => data.setFloat32(layout.vertexOffset + 4, 66, true),
    data => data.setFloat32(layout.vertexOffset + 12, 2, true), data => data.setFloat32(layout.vertexOffset + 24, -.1, true),
    data => data.setFloat32(layout.vertexOffset + 36, 5000, true), data => data.setFloat32(layout.vertexOffset + 60, 2, true),
    data => data.setFloat32(layout.vertexOffset + 44, 1, true),
    data => data.setFloat32(layout.heightOffset, Infinity, true), data => data.setFloat32(layout.heightOffset, 66, true),
  ];
  for (const [index, mutate] of invalid.entries()) {
    const bytes = source.slice(); mutate(new DataView(bytes.buffer), bytes);
    assert.throws(() => decodeZonePage(bytes.buffer), undefined, `Malformed variant ${index}`);
  }
  assert.throws(() => decodeZonePage(source.buffer.slice(0, source.length - 1)));
  assert.throws(() => decodeZonePage(new ArrayBuffer(ZONE_MAX_BYTES + 1)));
});
