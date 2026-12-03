import type { NativeChunkMesh } from "./mesh";

/** BCM2: LE header + position/normal/tint/UV/atlas-rectangle/emission floats + uint32 indices. */
export function encodeChunkMesh(mesh: NativeChunkMesh): Buffer {
  const vertices = mesh.positions.length / 3;
  const textured = mesh.version === 2, stride = textured ? 64 : 36;
  if ((mesh.version !== 1 && mesh.version !== 2) || ![mesh.chunkX, mesh.chunkZ].every(value => Number.isInteger(value) && Math.abs(value) <= 1_875_000) ||
    !Number.isInteger(vertices) || vertices > (textured ? 400_000 : 100_000) || mesh.indices.length > (textured ? 600_000 : 300_000) || mesh.indices.length % 3 !== 0 ||
    mesh.normals.length !== mesh.positions.length || mesh.colors.length !== mesh.positions.length ||
    ![mesh.minY, mesh.maxY, mesh.groundY, mesh.modifiedAt].every(Number.isFinite) || mesh.modifiedAt < 0 ||
    mesh.minY > mesh.maxY || Math.abs(mesh.minY) > 32_768 || Math.abs(mesh.maxY) > 32_768 ||
    mesh.groundY < mesh.minY || mesh.groundY > mesh.maxY) throw new Error("Invalid mesh output");
  if (textured && (mesh.uvs?.length !== vertices * 2 || mesh.atlasRects?.length !== vertices * 4 || mesh.emissive?.length !== vertices)) throw new Error("Invalid textured mesh attributes");
  const bytes = Buffer.alloc(64 + vertices * stride + mesh.indices.length * 4);
  bytes.write(textured ? "BCM2" : "BCM1", 0, "ascii");
  bytes.writeUInt32LE(mesh.version, 4);
  bytes.writeUInt32LE(vertices, 8);
  bytes.writeUInt32LE(mesh.indices.length, 12);
  bytes.writeInt32LE(mesh.chunkX, 16);
  bytes.writeInt32LE(mesh.chunkZ, 20);
  bytes.writeFloatLE(mesh.minY, 24);
  bytes.writeFloatLE(mesh.maxY, 28);
  bytes.writeFloatLE(mesh.groundY, 32);
  bytes.writeDoubleLE(mesh.modifiedAt, 40);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const attributes = [mesh.positions, mesh.normals, mesh.colors];
  let offset = 64;
  for (let vertex = 0; vertex < vertices; vertex++) {
    for (let attribute = 0; attribute < 3; attribute++) {
      const values = attributes[attribute];
      for (let axis = 0; axis < 3; axis++) {
        const value = values[vertex * 3 + axis];
        if (!Number.isFinite(value) ||
          (attribute === 0 && (axis === 1 ? value < mesh.minY || value > mesh.maxY : value < (textured ? -2 : 0) || value > (textured ? 18 : 16))) ||
          (attribute === 1 && Math.abs(value) > 1) || (attribute === 2 && (value < 0 || value > 1))) throw new Error("Invalid mesh vertex");
        data.setFloat32(offset, value, true); offset += 4;
      }
    }
    if (textured) {
      for (let axis = 0; axis < 2; axis++) {
        const uv = mesh.uvs![vertex * 2 + axis];
        if (!Number.isFinite(uv) || Math.abs(uv) > 8192) throw new Error("Invalid mesh UV");
        data.setFloat32(offset, uv, true); offset += 4;
      }
      const rect = mesh.atlasRects!, start = vertex * 4;
      for (let component = 0; component < 4; component++) {
        const value = rect[start + component];
        if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error("Invalid mesh atlas rectangle");
        data.setFloat32(offset, value, true); offset += 4;
      }
      if (rect[start + 2] <= 0 || rect[start + 3] <= 0 || rect[start] + rect[start + 2] > 1.000001 || rect[start + 1] + rect[start + 3] > 1.000001) throw new Error("Invalid mesh atlas rectangle");
      const light = mesh.emissive![vertex];
      if (!Number.isFinite(light) || light < 0 || light > 1) throw new Error("Invalid mesh emission");
      data.setFloat32(offset, light, true); offset += 4;
    }
  }
  for (const index of mesh.indices) {
    if (!Number.isInteger(index) || index < 0 || index >= vertices) throw new Error("Invalid mesh index");
    data.setUint32(offset, index, true); offset += 4;
  }
  return bytes;
}
