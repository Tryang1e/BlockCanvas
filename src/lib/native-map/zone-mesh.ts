import { expandQuadInstances, packQuadInstances, QUAD_INSTANCE_FLOATS, QUAD_INSTANCE_BYTES } from "./quad-instances";

/** BCZ1 stores expanded geometry; BCZ2 stores exact canonical quad instances. */
export const ZONE_SIDE = 2;
export const ZONE_TARGET_BYTES = 8 * 1024 * 1024;
export const ZONE_MAX_BYTES = 32 * 1024 * 1024;
export const ZONE_HEADER_BYTES = 128;
export const ZONE_MEMBER_BYTES = 128;
export const ZONE_HEIGHT_COUNT = 256;
export const ZONE_VERTEX_BYTES = 64;
export const ZONE_MAGIC = 0x315a4342;
export const ZONE_COMPACT_MAGIC = 0x325a4342;
export const ZONE_MAX_CHUNK_COORDINATE = 1_875_000;

export type ZoneMember = {
  x: number; z: number; slot: number; revision: string;
  firstVertex: number; vertexCount: number; firstIndex: number; indexCount: number;
  minY: number; maxY: number; groundY: number; heights: Float32Array;
};
export type ZoneMemberMetadata = Omit<ZoneMember, "heights" | "firstVertex" | "firstIndex">;
export type DecodedZonePage = {
  quads?: import("./quad-instances").QuadInstances;
  quadsOnly?: true;
  zoneX: number; zoneZ: number; revision: string; assetsRevision: string;
  vertices: Float32Array; indices: Uint32Array; slots: Uint8Array; members: ZoneMember[]; bytes: number;
};

export function zoneCoordinates(x: number, z: number) {
  if (![x, z].every(value => Number.isSafeInteger(value) && Math.abs(value) <= ZONE_MAX_CHUNK_COORDINATE)) throw new Error("Invalid zone chunk coordinate");
  const zoneX = Math.floor(x / ZONE_SIDE), zoneZ = Math.floor(z / ZONE_SIDE);
  return { zoneX, zoneZ, slot: (z - zoneZ * ZONE_SIDE) * ZONE_SIDE + x - zoneX * ZONE_SIDE };
}

export function validZoneCoordinate(value: number) {
  return Number.isSafeInteger(value) && value >= Math.floor(-ZONE_MAX_CHUNK_COORDINATE / ZONE_SIDE) && value <= Math.floor(ZONE_MAX_CHUNK_COORDINATE / ZONE_SIDE);
}

export function zonePageLayout(memberCount: number, vertexCount: number, indexCount: number) {
  if (!Number.isSafeInteger(memberCount) || memberCount < 1 || memberCount > 4 ||
    !Number.isSafeInteger(vertexCount) || vertexCount < 0 || !Number.isSafeInteger(indexCount) || indexCount < 0 || indexCount % 3) throw new Error("Invalid zone counts");
  const vertexOffset = ZONE_HEADER_BYTES + memberCount * ZONE_MEMBER_BYTES;
  const indexOffset = vertexOffset + vertexCount * ZONE_VERTEX_BYTES;
  const slotOffset = indexOffset + indexCount * 4;
  const heightOffset = Math.ceil((slotOffset + vertexCount) / 4) * 4;
  const bytes = heightOffset + memberCount * ZONE_HEIGHT_COUNT * 4;
  if (!Number.isSafeInteger(bytes) || bytes > ZONE_MAX_BYTES) throw new Error("Zone page exceeds byte limit");
  return { vertexOffset, indexOffset, slotOffset, heightOffset, bytes };
}

/** Retain the expanded cap so even unsupported GPUs can expand one bounded page. */
export function zoneCompactLayout(memberCount: number, vertexCount: number, indexCount: number) {
  zonePageLayout(memberCount, vertexCount, indexCount);
  if (vertexCount < 4 || vertexCount % 4 || indexCount !== vertexCount / 4 * 6) throw new Error("Invalid compact zone counts");
  const quadOffset = ZONE_HEADER_BYTES + memberCount * ZONE_MEMBER_BYTES;
  const heightOffset = quadOffset + vertexCount / 4 * QUAD_INSTANCE_BYTES;
  return { quadOffset, heightOffset, bytes: heightOffset + memberCount * ZONE_HEIGHT_COUNT * 4 };
}

export function zoneHashHex(bytes: Uint8Array, offset: number) {
  let result = "";
  for (let index = offset; index < offset + 32; index++) result += bytes[index].toString(16).padStart(2, "0");
  return result;
}

/** Validate before GPU admission. Large views share one transferred buffer; heights own small copies. */
function decodeLegacyZonePage(buffer: ArrayBuffer): DecodedZonePage {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < ZONE_HEADER_BYTES + ZONE_MEMBER_BYTES || buffer.byteLength > ZONE_MAX_BYTES) throw new Error("Invalid zone page size");
  const data = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (data.getUint32(0, true) !== ZONE_MAGIC || data.getUint32(4, true) !== 1 || data.getUint32(8, true) !== bytes.length) throw new Error("Invalid zone page header");
  const zoneX = data.getInt32(12, true), zoneZ = data.getInt32(16, true);
  if (!validZoneCoordinate(zoneX) || !validZoneCoordinate(zoneZ)) throw new Error("Invalid zone coordinate");
  const memberCount = data.getUint32(20, true), vertexCount = data.getUint32(24, true), indexCount = data.getUint32(28, true);
  const layout = zonePageLayout(memberCount, vertexCount, indexCount);
  if (layout.bytes !== bytes.length || [layout.vertexOffset, layout.indexOffset, layout.slotOffset, layout.heightOffset].some((offset, i) => offset !== data.getUint32(32 + i * 4, true)) || bytes.subarray(112, 128).some(value => value !== 0)) throw new Error("Invalid zone layout");
  if (bytes.subarray(layout.slotOffset + vertexCount, layout.heightOffset).some(value => value !== 0)) throw new Error("Invalid zone padding");
  const vertices = new Float32Array(buffer, layout.vertexOffset, vertexCount * 16);
  const indices = new Uint32Array(buffer, layout.indexOffset, indexCount);
  const slots = new Uint8Array(buffer, layout.slotOffset, vertexCount);
  const members: ZoneMember[] = [];
  let nextVertex = 0, nextIndex = 0, previousSlot = -1;
  for (let member = 0; member < memberCount; member++) {
    const offset = ZONE_HEADER_BYTES + member * ZONE_MEMBER_BYTES;
    const slot = data.getUint32(offset, true), x = data.getInt32(offset + 4, true), z = data.getInt32(offset + 8, true);
    const location = zoneCoordinates(x, z);
    const firstVertex = data.getUint32(offset + 12, true), count = data.getUint32(offset + 16, true);
    const firstIndex = data.getUint32(offset + 20, true), countIndices = data.getUint32(offset + 24, true);
    const minY = data.getFloat32(offset + 28, true), maxY = data.getFloat32(offset + 32, true), groundY = data.getFloat32(offset + 36, true);
    if (slot <= previousSlot || slot > 3 || location.zoneX !== zoneX || location.zoneZ !== zoneZ || location.slot !== slot ||
      firstVertex !== nextVertex || firstIndex !== nextIndex || count > 400_000 || countIndices > 600_000 || countIndices % 3 ||
      count > vertexCount - nextVertex || countIndices > indexCount - nextIndex ||
      ![minY, maxY, groundY].every(Number.isFinite) || minY < -4096 || maxY > 4096 || minY > maxY || groundY < minY || groundY > maxY ||
      bytes.subarray(offset + 72, offset + ZONE_MEMBER_BYTES).some(value => value !== 0)) throw new Error("Invalid zone member");
    for (let vertex = firstVertex; vertex < firstVertex + count; vertex++) {
      const base = vertex * 16, px = vertices[base], py = vertices[base + 1], pz = vertices[base + 2];
      if (slots[vertex] !== slot || !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) || px < -2 || px > 18 || pz < -2 || pz > 18 || py < minY || py > maxY) throw new Error("Invalid zone vertex");
      for (let attribute = 3; attribute < 9; attribute++) if (!Number.isFinite(vertices[base + attribute]) || vertices[base + attribute] < (attribute < 6 ? -1 : 0) || vertices[base + attribute] > 1) throw new Error("Invalid zone attributes");
      for (let attribute = 9; attribute < 11; attribute++) if (!Number.isFinite(vertices[base + attribute]) || Math.abs(vertices[base + attribute]) > 4096) throw new Error("Invalid zone UV");
      for (let attribute = 11; attribute < 16; attribute++) if (!Number.isFinite(vertices[base + attribute]) || vertices[base + attribute] < 0 || vertices[base + attribute] > 1) throw new Error("Invalid zone texture attributes");
      if (vertices[base + 11] + vertices[base + 13] > 1.000001 || vertices[base + 12] + vertices[base + 14] > 1.000001) throw new Error("Invalid zone atlas rectangle");
    }
    for (let index = firstIndex; index < firstIndex + countIndices; index++) if (indices[index] < firstVertex || indices[index] >= firstVertex + count) throw new Error("Invalid zone member index");
    const heightView = new Float32Array(buffer, layout.heightOffset + member * ZONE_HEIGHT_COUNT * 4, ZONE_HEIGHT_COUNT);
    for (const height of heightView) if (!Number.isNaN(height) && (!Number.isFinite(height) || height < minY || height > maxY)) throw new Error("Invalid zone surface height");
    members.push({ x, z, slot, revision: zoneHashHex(bytes, offset + 40), firstVertex, vertexCount: count, firstIndex, indexCount: countIndices, minY, maxY, groundY, heights: heightView.slice() });
    nextVertex += count; nextIndex += countIndices; previousSlot = slot;
  }
  if (nextVertex !== vertexCount || nextIndex !== indexCount) throw new Error("Incomplete zone ranges");
  return { zoneX, zoneZ, revision: zoneHashHex(bytes, 48), assetsRevision: zoneHashHex(bytes, 80), vertices, indices, slots, members, bytes: bytes.length };
}

/** BCZ2 compact mode borrows its immutable wire buffer. Canonical BCZ1 is packed once,
 * then releases its redundant expanded views before returning to the rendering thread. */
export function decodeZonePage(buffer: ArrayBuffer, options: { compact?: boolean } = {}): DecodedZonePage {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < ZONE_HEADER_BYTES + ZONE_MEMBER_BYTES || buffer.byteLength > ZONE_MAX_BYTES) throw new Error("Invalid zone page size");
  const data = new DataView(buffer), bytes = new Uint8Array(buffer);
  if (data.getUint32(0, true) !== ZONE_COMPACT_MAGIC) {
    const page = decodeLegacyZonePage(buffer);
    const quads = options.compact ? packQuadInstances(page) : undefined;
    return quads ? { ...page, vertices: new Float32Array(0), indices: new Uint32Array(0), slots: new Uint8Array(0), quads, quadsOnly: true } : page;
  }
  if (data.getUint32(4, true) !== 2 || data.getUint32(8, true) !== bytes.length) throw new Error("Invalid compact zone header");
  const zoneX = data.getInt32(12, true), zoneZ = data.getInt32(16, true);
  if (!validZoneCoordinate(zoneX) || !validZoneCoordinate(zoneZ)) throw new Error("Invalid zone coordinate");
  const memberCount = data.getUint32(20, true), vertexCount = data.getUint32(24, true), indexCount = data.getUint32(28, true);
  const layout = zoneCompactLayout(memberCount, vertexCount, indexCount);
  if (layout.bytes !== bytes.length || [layout.quadOffset, 0, 0, layout.heightOffset].some((offset, i) => offset !== data.getUint32(32 + i * 4, true)) ||
    bytes.subarray(112, 128).some(value => value !== 0)) throw new Error("Invalid compact zone layout");
  const quads = { data: new Float32Array(buffer, layout.quadOffset, vertexCount / 4 * QUAD_INSTANCE_FLOATS), count: vertexCount / 4 };
  const words = new Uint32Array(buffer, layout.quadOffset, quads.data.length), values = quads.data;
  const members: ZoneMember[] = [];
  let nextVertex = 0, nextIndex = 0, previousSlot = -1;
  for (let member = 0; member < memberCount; member++) {
    const offset = ZONE_HEADER_BYTES + member * ZONE_MEMBER_BYTES;
    const slot = data.getUint32(offset, true), x = data.getInt32(offset + 4, true), z = data.getInt32(offset + 8, true), location = zoneCoordinates(x, z);
    const firstVertex = data.getUint32(offset + 12, true), count = data.getUint32(offset + 16, true);
    const firstIndex = data.getUint32(offset + 20, true), countIndices = data.getUint32(offset + 24, true);
    const minY = data.getFloat32(offset + 28, true), maxY = data.getFloat32(offset + 32, true), groundY = data.getFloat32(offset + 36, true);
    if (slot <= previousSlot || slot > 3 || location.zoneX !== zoneX || location.zoneZ !== zoneZ || location.slot !== slot ||
      firstVertex !== nextVertex || firstIndex !== nextIndex || count > 400_000 || countIndices > 600_000 || count % 4 || countIndices !== count / 4 * 6 ||
      count > vertexCount - nextVertex || countIndices > indexCount - nextIndex || ![minY, maxY, groundY].every(Number.isFinite) ||
      minY < -4096 || maxY > 4096 || minY > maxY || groundY < minY || groundY > maxY || bytes.subarray(offset + 72, offset + ZONE_MEMBER_BYTES).some(value => value !== 0)) throw new Error("Invalid compact zone member");
    for (let quad = firstVertex / 4; quad < (firstVertex + count) / 4; quad++) {
      const base = quad * QUAD_INSTANCE_FLOATS;
      if (words[base + 31] !== slot) throw new Error("Invalid compact zone slot");
      for (let corner = 0; corner < 4; corner++) {
        const px = values[base + corner * 3], py = values[base + corner * 3 + 1], pz = values[base + corner * 3 + 2];
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) || px < -2 || px > 18 || pz < -2 || pz > 18 || py < minY || py > maxY) throw new Error("Invalid compact zone position");
      }
      for (let attribute = 12; attribute < 20; attribute++) if (!Number.isFinite(values[base + attribute]) || Math.abs(values[base + attribute]) > 4096) throw new Error("Invalid compact zone UV");
      for (let attribute = 20; attribute < 31; attribute++) if (!Number.isFinite(values[base + attribute]) || values[base + attribute] < (attribute < 23 ? -1 : 0) || values[base + attribute] > 1) throw new Error("Invalid compact zone attributes");
      if (values[base + 26] + values[base + 28] > 1.000001 || values[base + 27] + values[base + 29] > 1.000001) throw new Error("Invalid compact atlas rectangle");
    }
    const heights = new Float32Array(buffer, layout.heightOffset + member * ZONE_HEIGHT_COUNT * 4, ZONE_HEIGHT_COUNT);
    for (const height of heights) if (!Number.isNaN(height) && (!Number.isFinite(height) || height < minY || height > maxY)) throw new Error("Invalid compact surface height");
    members.push({ x, z, slot, revision: zoneHashHex(bytes, offset + 40), firstVertex, vertexCount: count, firstIndex, indexCount: countIndices, minY, maxY, groundY, heights: heights.slice() });
    nextVertex += count; nextIndex += countIndices; previousSlot = slot;
  }
  if (nextVertex !== vertexCount || nextIndex !== indexCount) throw new Error("Incomplete compact zone ranges");
  const geometry = options.compact ? { vertices: new Float32Array(0), indices: new Uint32Array(0), slots: new Uint8Array(0), quads, quadsOnly: true as const } : expandQuadInstances(quads);
  return { zoneX, zoneZ, revision: zoneHashHex(bytes, 48), assetsRevision: zoneHashHex(bytes, 80), ...geometry, members, bytes: bytes.length };
}
