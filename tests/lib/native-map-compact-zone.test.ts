import test from "node:test";
import assert from "node:assert/strict";
import { encodeZonePages, geometryRevision } from "../../src/lib/native-map/zone-mesh-encoder.ts";
import { decodeZonePage, zoneCompactLayout, zonePageLayout, ZONE_HEADER_BYTES, ZONE_MEMBER_BYTES, ZONE_MAX_BYTES } from "../../src/lib/native-map/zone-mesh.ts";
import { extractZoneMember } from "../../src/lib/native-map/fused-zone.ts";
import { MeshProcessingCore, responseTransfers } from "../../src/lib/native-map/mesh-processing-core.ts";
import { expandQuadInstances } from "../../src/lib/native-map/quad-instances.ts";
import { MapMeshProcessor } from "../../src/lib/native-map/mesh-processing.ts";

const ASSETS = "a".repeat(64);
function mesh(x: number, z: number, quads = 64) {
  const bytes = Buffer.alloc(64 + quads * 280);
  bytes.write("BCM2"); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(quads * 4, 8); bytes.writeUInt32LE(quads * 6, 12);
  bytes.writeInt32LE(x, 16); bytes.writeInt32LE(z, 20); bytes.writeFloatLE(-20, 24); bytes.writeFloatLE(64, 28); bytes.writeFloatLE(64, 32); bytes.writeDoubleLE(1234, 40);
  const vertices = new Float32Array(bytes.buffer, bytes.byteOffset + 64, quads * 64), indices = new Uint32Array(bytes.buffer, bytes.byteOffset + 64 + vertices.byteLength, quads * 6);
  for (let q = 0; q < quads; q++) {
    for (let corner = 0; corner < 4; corner++) vertices.set([[0, 0, 16, 16][corner], q % 65, [0, 16, 16, 0][corner], -0, 1, 0, .2, .4, .6, corner * 2.5, -corner * .3, .1, .2, .1, .1, .25], q * 64 + corner * 16);
    indices.set([0, 1, 2, 0, 2, 3].map(n => n + q * 4), q * 6);
  }
  return bytes;
}
const encode = (inputs: Buffer[], compact = true) => encodeZonePages({ zoneX: -1, zoneZ: -1, assetsRevision: ASSETS, compact, members: inputs.map(buffer => ({ buffer, revision: geometryRevision(buffer) })) });

test("BCZ2 stores only exact packed quads and reconstructs every BCM2 byte for legacy GPUs and fused reuse", () => {
  const inputs = [mesh(-2, -2), mesh(-1, -2), mesh(-2, -1), mesh(-1, -1)];
  const compact = encode(inputs), legacy = encode(inputs, false), page = compact.pages[0];
  assert.equal(compact.format, 2); assert.equal(page.format, 2);
  assert.notEqual(page.revision, legacy.pages[0].revision); assert.notEqual(compact.revision, legacy.revision);
  assert.deepEqual(compact.members, legacy.members);
  const body = page.bytes.buffer as ArrayBuffer, expanded = decodeZonePage(body), packed = decodeZonePage(body, { compact: true });
  assert.equal(packed.quadsOnly, true); assert.equal(packed.quads?.data.buffer, body);
  assert.equal(packed.vertices.length + packed.indices.length + packed.slots.length, 0);
  assert.ok(page.bytes.length < legacy.pages[0].bytes.length * .5);
  for (const member of expanded.members) assert.deepEqual(extractZoneMember(expanded, member.x, member.z, 1234), inputs.find(input => input.readInt32LE(16) === member.x && input.readInt32LE(20) === member.z));
  const response = new MeshProcessingCore().handle({ kind: "decode-zone", id: 1, buffer: body });
  assert.equal(response?.kind, "decode-zone");
  if (response?.kind !== "decode-zone") return;
  assert.equal(response.result.quads?.data.buffer, body, "Worker must consume prepacked bytes directly, not repack an expanded mesh");
  const transferredBytes = responseTransfers(response).reduce((sum, buffer) => sum + buffer.byteLength, 0);
  assert.equal(transferredBytes, body.byteLength + 4 * 1024);
  const unsupported = new MeshProcessingCore().handle({ kind: "decode-zone", id: 2, buffer: body, compact: false });
  assert.equal(unsupported?.kind, "decode-zone");
  if (unsupported?.kind !== "decode-zone") return;
  assert.equal(unsupported.result.quadsOnly, undefined); assert.equal(unsupported.result.quads, undefined);
  assert.deepEqual(unsupported.result.vertices, expanded.vertices); assert.deepEqual(unsupported.result.indices, expanded.indices);
});

test("noncanonical per-corner attributes and topology remain on byte-identical BCZ1 pages", () => {
  for (const variant of ["color", "topology", "empty"] as const) {
    const input = mesh(-1, -1, variant === "empty" ? 0 : 1);
    if (variant === "color") input.writeFloatLE(.3, 64 + (16 + 6) * 4);
    if (variant === "topology") input.writeUInt32LE(3, 64 + 4 * 64 + 4);
    const compact = encode([input]), legacy = encode([input], false);
    assert.equal(compact.format, 2); assert.equal(compact.pages[0].format, undefined);
    assert.deepEqual(compact.pages[0].bytes, legacy.pages[0].bytes);
    assert.equal(decodeZonePage(compact.pages[0].bytes.buffer as ArrayBuffer, { compact: true }).quadsOnly, undefined);
  }
});

test("canonical BCZ1 discards its redundant expanded transfer only after exact compact validation", async () => {
  const built = encode([mesh(-2, -2, 512), mesh(-1, -1, 512)], false), original = built.pages[0].bytes.slice();
  const raw = original.slice().buffer, expanded = decodeZonePage(raw);
  const response = new MeshProcessingCore().handle({ kind: "decode-zone", id: 7, buffer: raw, compact: true });
  assert.equal(response?.kind, "decode-zone");
  if (response?.kind !== "decode-zone") return;
  const packed = response.result;
  assert.equal(packed.quadsOnly, true);
  assert.equal(packed.vertices.length + packed.indices.length + packed.slots.length, 0);
  assert.ok(packed.quads);
  assert.notEqual(packed.quads.data.buffer, raw, "The wire format and browser-cache payload remain unchanged");
  assert.deepEqual(new Uint8Array(raw), original);
  assert.deepEqual(packed.members, expanded.members);
  const reconstructed = expandQuadInstances(packed.quads);
  assert.deepEqual(new Uint32Array(reconstructed.vertices.buffer), new Uint32Array(expanded.vertices.buffer, expanded.vertices.byteOffset, expanded.vertices.length));
  assert.deepEqual(reconstructed.indices, expanded.indices); assert.deepEqual(reconstructed.slots, expanded.slots);
  const transfers = responseTransfers(response);
  assert.equal(transfers.includes(raw), false, "The unused expanded page must not be retained or transferred");
  assert.equal(transfers.reduce((sum, value) => sum + value.byteLength, 0), packed.quads.data.byteLength + 2 * 1024);
  const received = structuredClone(response, { transfer: transfers });
  assert.deepEqual(expandQuadInstances(received.result.quads!).indices, expanded.indices);
  const legacy = decodeZonePage(raw, { compact: false });
  assert.equal(legacy.quadsOnly, undefined); assert.deepEqual(legacy.vertices, expanded.vertices);

  // In Node no Worker exists: the browser's bounded no-worker fallback uses the
  // same canonical conversion rather than keeping both representations alive.
  const processor = new MapMeshProcessor();
  try {
    const fallback = await processor.decodeZone(raw.slice(0), true);
    assert.equal(fallback.quadsOnly, true);
    assert.deepEqual(expandQuadInstances(fallback.quads!).vertices, expanded.vertices);
  } finally { processor.dispose(); }
});

test("mixed saved empty chunks preserve membership and exact height grids in a compact sparse page", () => {
  const inputs = [mesh(-2, -2, 0), mesh(-1, -1, 2)], compact = encode(inputs), legacy = encode(inputs, false);
  assert.equal(compact.pages[0].format, 2); assert.deepEqual(compact.members, legacy.members);
  const page = decodeZonePage(compact.pages[0].bytes.buffer as ArrayBuffer), old = decodeZonePage(legacy.pages[0].bytes.buffer as ArrayBuffer);
  assert.deepEqual(page.members, old.members); assert.deepEqual(page.vertices, old.vertices); assert.deepEqual(page.indices, old.indices); assert.deepEqual(page.slots, old.slots);
  for (const member of page.members) assert.deepEqual(extractZoneMember(page, member.x, member.z, 1234), inputs.find(input => input.readInt32LE(16) === member.x));
  assert.equal(decodeZonePage(compact.pages[0].bytes.buffer as ArrayBuffer, { compact: true }).quads?.count, 2);
  assert.equal(encode([mesh(-2, -2, 0), mesh(-1, -1, 0)]).pages[0].format, undefined);
});

test("compact validation rejects invalid layouts, slots, attributes, ranges and oversized expanded output", () => {
  const built = encode([mesh(-2, -2, 1), mesh(-1, -1, 1)]), source = built.pages[0].bytes, layout = zoneCompactLayout(2, 8, 12);
  const second = ZONE_HEADER_BYTES + ZONE_MEMBER_BYTES;
  const faults = [
    (d: DataView) => d.setUint32(4, 1, true), (d: DataView) => d.setUint32(8, source.length - 4, true),
    (d: DataView) => d.setUint32(24, 400_004, true), (d: DataView) => d.setUint32(28, 0, true),
    (d: DataView) => d.setUint32(36, 4, true), (d: DataView) => d.setUint32(40, 4, true),
    (d: DataView) => d.setUint32(112, 1, true), (d: DataView) => d.setUint32(second + 12, 0, true),
    (d: DataView) => d.setUint32(second + 16, 3, true), (d: DataView) => d.setUint32(layout.quadOffset + 124, 3, true),
    (d: DataView) => d.setFloat32(layout.quadOffset, NaN, true), (d: DataView) => d.setFloat32(layout.quadOffset + 4, 100, true),
    (d: DataView) => d.setFloat32(layout.quadOffset + 12 * 4, 5000, true), (d: DataView) => d.setFloat32(layout.quadOffset + 20 * 4, 2, true),
    (d: DataView) => d.setFloat32(layout.quadOffset + 26 * 4, 1, true), (d: DataView) => d.setFloat32(layout.quadOffset + 30 * 4, -1, true),
    (d: DataView) => d.setFloat32(layout.heightOffset, Infinity, true),
  ];
  for (const [index, fault] of faults.entries()) { const copy = source.slice(); fault(new DataView(copy.buffer)); assert.throws(() => decodeZonePage(copy.buffer, { compact: true }), undefined, String(index)); }
  assert.throws(() => zoneCompactLayout(4, 1_600_000, 2_400_000));
  assert.ok(zonePageLayout(1, 400_000, 600_000).bytes <= ZONE_MAX_BYTES);
  assert.throws(() => decodeZonePage(new ArrayBuffer(ZONE_MAX_BYTES + 1), { compact: true }));
});
