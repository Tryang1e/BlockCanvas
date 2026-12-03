import { createHash } from "node:crypto";
import { decodeChunkMesh, surfaceHeights, type ChunkMesh } from "./client-3d";
import {
  ZONE_HEADER_BYTES, ZONE_MEMBER_BYTES, ZONE_HEIGHT_COUNT, ZONE_MAGIC, ZONE_COMPACT_MAGIC, ZONE_TARGET_BYTES,
  zoneCoordinates, zonePageLayout, zoneCompactLayout, validZoneCoordinate, type ZoneMemberMetadata,
} from "./zone-mesh";
import { packQuadInstances, type QuadInstances } from "./quad-instances";

export type ZoneMeshInput = { revision: string; buffer: ArrayBuffer | Uint8Array };
export type EncodedZonePage = { revision: string; bytes: Uint8Array; slots: number[]; format?: 2 };
export type EncodedZonePages = { revision: string; pages: EncodedZonePage[]; members: ZoneMemberMetadata[]; format?: 2 };
type PreparedMember = { mesh: ChunkMesh; revision: string; slot: number; quads?: QuadInstances };
const HASH = /^[a-f0-9]{64}$/;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const view = (buffer: ArrayBuffer | Uint8Array) => buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

/** Timestamp does not change geometry. The other BCM bytes, including coordinates, remain part of identity. */
export function geometryRevision(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = view(buffer);
  if (bytes.length < 64 || bytes.length > 28_000_064) throw new Error("Invalid geometry size");
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), magic = data.getUint32(0, true), version = data.getUint32(4, true);
  if (!((magic === 0x324d4342 && version === 2) || (magic === 0x314d4342 && version === 1))) throw new Error("Invalid geometry header");
  return createHash("sha256").update(bytes.subarray(0, 40)).update(bytes.subarray(48)).digest("hex");
}

function assemble(zoneX: number, zoneZ: number, assetsRevision: string, members: PreparedMember[]): EncodedZonePage {
  const vertexCount = members.reduce((sum, entry) => sum + entry.mesh.vertices.length / 16, 0);
  const indexCount = members.reduce((sum, entry) => sum + entry.mesh.indices.length, 0);
  const compact = vertexCount > 0 && members.every(member => !!member.quads);
  const expandedLayout = zonePageLayout(members.length, vertexCount, indexCount);
  const compactLayout = compact ? zoneCompactLayout(members.length, vertexCount, indexCount) : null;
  const layout = compactLayout ? { ...expandedLayout, ...compactLayout } : expandedLayout;
  const bytes = new Uint8Array(layout.bytes), data = new DataView(bytes.buffer);
  const revision = digest([compact ? "BCZ2-page" : "BCZ1-page", assetsRevision, zoneX, zoneZ, members.map(entry => [entry.slot, entry.revision])]);
  data.setUint32(0, compact ? ZONE_COMPACT_MAGIC : ZONE_MAGIC, true); data.setUint32(4, compact ? 2 : 1, true); data.setUint32(8, bytes.length, true);
  data.setInt32(12, zoneX, true); data.setInt32(16, zoneZ, true); data.setUint32(20, members.length, true);
  data.setUint32(24, vertexCount, true); data.setUint32(28, indexCount, true);
  for (const [index, offset] of (compactLayout ? [compactLayout.quadOffset, 0, 0, compactLayout.heightOffset] : [layout.vertexOffset, layout.indexOffset, layout.slotOffset, layout.heightOffset]).entries()) data.setUint32(32 + index * 4, offset, true);
  bytes.set(Buffer.from(revision, "hex"), 48); bytes.set(Buffer.from(assetsRevision, "hex"), 80);
  const indices = compact ? null : new Uint32Array(bytes.buffer, layout.indexOffset, indexCount);
  const slots = compact ? null : new Uint8Array(bytes.buffer, layout.slotOffset, vertexCount);
  let firstVertex = 0, firstIndex = 0;
  for (const [index, entry] of members.entries()) {
    const { mesh, slot } = entry, count = mesh.vertices.length / 16;
    const offset = ZONE_HEADER_BYTES + index * ZONE_MEMBER_BYTES;
    data.setUint32(offset, slot, true); data.setInt32(offset + 4, mesh.chunkX, true); data.setInt32(offset + 8, mesh.chunkZ, true);
    data.setUint32(offset + 12, firstVertex, true); data.setUint32(offset + 16, count, true);
    data.setUint32(offset + 20, firstIndex, true); data.setUint32(offset + 24, mesh.indices.length, true);
    data.setFloat32(offset + 28, mesh.minY, true); data.setFloat32(offset + 32, mesh.maxY, true); data.setFloat32(offset + 36, mesh.groundY, true);
    bytes.set(Buffer.from(entry.revision, "hex"), offset + 40);
    if (compactLayout) {
      const quads = entry.quads!, quadOffset = compactLayout.quadOffset + firstVertex / 4 * 128;
      bytes.set(new Uint8Array(quads.data.buffer, quads.data.byteOffset, quads.data.byteLength), quadOffset);
      for (let quad = 0; quad < quads.count; quad++) data.setUint32(quadOffset + quad * 128 + 124, slot, true);
    } else {
      bytes.set(new Uint8Array(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength), layout.vertexOffset + firstVertex * 64);
      for (let i = 0; i < mesh.indices.length; i++) indices![firstIndex + i] = mesh.indices[i] + firstVertex;
      slots!.fill(slot, firstVertex, firstVertex + count);
    }
    new Float32Array(bytes.buffer, layout.heightOffset + index * ZONE_HEIGHT_COUNT * 4, ZONE_HEIGHT_COUNT).set(surfaceHeights(mesh));
    firstVertex += count; firstIndex += mesh.indices.length;
  }
  return { revision, bytes, slots: members.map(entry => entry.slot), ...(compact ? { format: 2 as const } : {}) };
}

/** Whole-chunk packing; sparse membership is authoritative and supplied only after source validation. */
export function encodeZonePages(input: { zoneX: number; zoneZ: number; assetsRevision: string; members: ZoneMeshInput[]; compact?: boolean }): EncodedZonePages {
  const { zoneX, zoneZ, assetsRevision } = input;
  if (!validZoneCoordinate(zoneX) || !validZoneCoordinate(zoneZ) || !HASH.test(assetsRevision) || !Array.isArray(input.members) || input.members.length > 4 || input.compact !== undefined && typeof input.compact !== "boolean") throw new Error("Invalid zone input");
  const occupied = new Set<number>();
  const prepared = input.members.map(entry => {
    if (!HASH.test(entry.revision) || geometryRevision(entry.buffer) !== entry.revision) throw new Error("Zone geometry revision mismatch");
    const bytes = view(entry.buffer);
    const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer ? bytes.buffer : Uint8Array.from(bytes).buffer;
    const mesh = decodeChunkMesh(buffer), location = zoneCoordinates(mesh.chunkX, mesh.chunkZ);
    if (mesh.stride !== 16 || location.zoneX !== zoneX || location.zoneZ !== zoneZ || occupied.has(location.slot)) throw new Error("Invalid zone member source");
    occupied.add(location.slot);
    const quads = input.compact ? !mesh.vertices.length && !mesh.indices.length ? { data: new Float32Array(0), count: 0 } : packQuadInstances(mesh) : undefined;
    return { mesh, revision: entry.revision, slot: location.slot, ...(input.compact ? { quads } : {}) };
  }).sort((a, b) => a.slot - b.slot);
  const pages: EncodedZonePage[] = [], members: ZoneMemberMetadata[] = [];
  let group: PreparedMember[] = [], vertexCount = 0, indexCount = 0;
  for (const entry of prepared) {
    const count = entry.mesh.vertices.length / 16, nextIndices = indexCount + entry.mesh.indices.length;
    // A single legal BCM2 chunk fits the hard cap even when it exceeds the soft target.
    zonePageLayout(1, count, entry.mesh.indices.length);
    const estimated = ZONE_HEADER_BYTES + (group.length + 1) * (ZONE_MEMBER_BYTES + ZONE_HEIGHT_COUNT * 4) + (vertexCount + count) * 65 + nextIndices * 4 + 3;
    if (group.length && estimated > ZONE_TARGET_BYTES) {
      pages.push(assemble(zoneX, zoneZ, assetsRevision, group)); group = []; vertexCount = 0; indexCount = 0;
    }
    group.push(entry); vertexCount += count; indexCount += entry.mesh.indices.length;
    members.push({ x: entry.mesh.chunkX, z: entry.mesh.chunkZ, slot: entry.slot, revision: entry.revision, vertexCount: count, indexCount: entry.mesh.indices.length, minY: entry.mesh.minY, maxY: entry.mesh.maxY, groundY: entry.mesh.groundY });
  }
  if (group.length) pages.push(assemble(zoneX, zoneZ, assetsRevision, group));
  const membership = Array.from({ length: 4 }, (_, slot) => prepared.find(entry => entry.slot === slot)?.revision ?? null);
  return { revision: digest([input.compact ? "BCZ2-zone" : "BCZ1-zone", assetsRevision, zoneX, zoneZ, membership]), pages, members, ...(input.compact ? { format: 2 as const } : {}) };
}
