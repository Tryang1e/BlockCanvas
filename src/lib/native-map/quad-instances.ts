/** Exact model-face instancing. The four positions/UVs remain bit-for-bit unchanged. */
export const QUAD_INSTANCE_FLOATS = 32;
export const QUAD_INSTANCE_BYTES = QUAD_INSTANCE_FLOATS * 4;
export const QUAD_INDEX_PATTERN = [0, 1, 2, 0, 2, 3] as const;
export type QuadInstances = { data: Float32Array; count: number };
export type QuadGPUInstances = { buffer: WebGLBuffer; count: number };

type Input = { vertices: Float32Array; indices: Uint32Array; stride?: number; slots?: Uint8Array; quadsOnly?: boolean };
const MAX_INPUT_BYTES = 32 * 1024 * 1024;
// Flat attributes are shared by all four corners; positions and UVs are never reconstructed.
const FLAT = [3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15] as const;

/** A bounded, worker-only conversion; any noncanonical triangle/attribute retains the old path. */
export function packQuadInstances(mesh: Input): QuadInstances | undefined {
  const { vertices, indices, slots } = mesh;
  if ((mesh.stride !== undefined && mesh.stride !== 16) || !indices.length || indices.length % 6 ||
    vertices.length !== indices.length / 6 * 64 ||
    vertices.byteLength + indices.byteLength + (slots?.byteLength || 0) > MAX_INPUT_BYTES ||
    (slots && slots.length !== vertices.length / 16)) return;
  const count = indices.length / 6, words = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
  for (let quad = 0; quad < count; quad++) {
    const vertex = quad * 4, base = vertex * 16, slot = slots?.[vertex] || 0;
    if (slot > 3) return;
    for (let i = 0; i < 6; i++) if (indices[quad * 6 + i] !== vertex + QUAD_INDEX_PATTERN[i]) return;
    for (let corner = 1; corner < 4; corner++) {
      if (slots && slots[vertex + corner] !== slot) return;
      for (const attribute of FLAT) if (words[base + attribute] !== words[base + corner * 16 + attribute]) return;
    }
  }
  const data = new Float32Array(count * QUAD_INSTANCE_FLOATS), output = new Uint32Array(data.buffer);
  // Avoid allocating ten temporary typed-array views per face. Copy integer
  // words directly so NaNs/signed zero and all model attributes remain exact.
  for (let quad = 0; quad < count; quad++) {
    const base = quad * 64, target = quad * QUAD_INSTANCE_FLOATS;
    for (let corner = 0; corner < 4; corner++) {
      const source = base + corner * 16;
      const position = target + corner * 3, uv = target + 12 + corner * 2;
      output[position] = words[source]; output[position + 1] = words[source + 1]; output[position + 2] = words[source + 2];
      output[uv] = words[source + 9]; output[uv + 1] = words[source + 10];
    }
    for (let attribute = 0; attribute < 6; attribute++) output[target + 20 + attribute] = words[base + 3 + attribute];
    for (let attribute = 0; attribute < 5; attribute++) output[target + 26 + attribute] = words[base + 11 + attribute];
    // Attribute 6 is read as uint, not as the Float32Array view's numeric value.
    output[target + 31] = slots?.[quad * 4] || 0;
  }
  return { data, count };
}

/** Exact bounded inverse for legacy GPUs and canonical source-cache reuse. */
export function expandQuadInstances(quads: QuadInstances) {
  if (!Number.isSafeInteger(quads.count) || quads.count < 1 || quads.count * 284 > MAX_INPUT_BYTES ||
    !(quads.data instanceof Float32Array) || quads.data.length !== quads.count * QUAD_INSTANCE_FLOATS) throw new Error("Invalid compact quad size");
  const source = new Uint32Array(quads.data.buffer, quads.data.byteOffset, quads.data.length);
  const vertices = new Float32Array(quads.count * 64), target = new Uint32Array(vertices.buffer);
  const indices = new Uint32Array(quads.count * 6), slots = new Uint8Array(quads.count * 4);
  for (let quad = 0; quad < quads.count; quad++) {
    const base = quad * QUAD_INSTANCE_FLOATS, slot = source[base + 31];
    if (slot > 3) throw new Error("Invalid compact quad slot");
    for (let corner = 0; corner < 4; corner++) {
      const offset = quad * 64 + corner * 16;
      const position = base + corner * 3, uv = base + 12 + corner * 2;
      target[offset] = source[position]; target[offset + 1] = source[position + 1]; target[offset + 2] = source[position + 2];
      for (let attribute = 0; attribute < 6; attribute++) target[offset + 3 + attribute] = source[base + 20 + attribute];
      target[offset + 9] = source[uv]; target[offset + 10] = source[uv + 1];
      for (let attribute = 0; attribute < 5; attribute++) target[offset + 11 + attribute] = source[base + 26 + attribute];
      slots[quad * 4 + corner] = slot;
    }
    for (let index = 0; index < 6; index++) indices[quad * 6 + index] = quad * 4 + QUAD_INDEX_PATTERN[index];
  }
  return { vertices, indices, slots };
}

const support = new WeakMap<WebGL2RenderingContext, boolean>();
export function supportsQuadInstances(gl: WebGL2RenderingContext) {
  let result = support.get(gl);
  if (result === undefined) {
    try {
      result = typeof gl.drawElementsInstanced === "function" && typeof gl.vertexAttribDivisor === "function" &&
        typeof gl.getParameter === "function" && gl.getParameter(gl.MAX_VERTEX_ATTRIBS) >= 14;
    } catch { result = false; }
    support.set(gl, result);
  }
  return result;
}

/** Changing the base instance offset is necessary because WebGL2 has no baseInstance draw. */
export function bindQuadInstanceAttributes(gl: WebGL2RenderingContext, buffer: WebGLBuffer, first = 0, configure = true) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const [attribute, size, offset] of [
    [0, 3, 0], [7, 3, 12], [8, 3, 24], [9, 3, 36],
    [3, 2, 48], [10, 2, 56], [11, 2, 64], [12, 2, 72],
    [1, 3, 80], [2, 3, 92], [4, 4, 104], [5, 1, 120],
  ]) {
    if (configure) gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, QUAD_INSTANCE_BYTES, first * QUAD_INSTANCE_BYTES + offset);
    if (configure) gl.vertexAttribDivisor(attribute, 1);
  }
  if (configure) gl.enableVertexAttribArray(6);
  gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_INT, QUAD_INSTANCE_BYTES, first * QUAD_INSTANCE_BYTES + 124);
  if (configure) gl.vertexAttribDivisor(6, 1);
}

export function usableQuadInstances(gl: WebGL2RenderingContext, mesh: Input & { quads?: QuadInstances }) {
  const quads = mesh.quads;
  const topology = mesh.quadsOnly ? mesh.vertices.length === 0 && mesh.indices.length === 0 && !mesh.slots?.length : quads?.count === mesh.indices.length / 6;
  return quads && topology && quads.count > 0 && Number.isSafeInteger(quads.count) && quads.count * 284 <= MAX_INPUT_BYTES &&
    quads.data.length === quads.count * QUAD_INSTANCE_FLOATS && supportsQuadInstances(gl) ? quads : undefined;
}

export function meshGPUBytes(gl: WebGL2RenderingContext, mesh: Input & { quads?: QuadInstances }) {
  const quads = usableQuadInstances(gl, mesh);
  if (quads) return quads.data.byteLength + 28;
  if (mesh.quadsOnly) {
    if (!mesh.quads || !Number.isSafeInteger(mesh.quads.count) || mesh.quads.count < 1 || mesh.quads.count * 284 > MAX_INPUT_BYTES ||
      mesh.quads.data.length !== mesh.quads.count * QUAD_INSTANCE_FLOATS) throw new Error("Invalid compact mesh");
    return mesh.quads.count * 284;
  }
  return mesh.vertices.byteLength + mesh.indices.byteLength + (mesh.slots?.byteLength || 0);
}
