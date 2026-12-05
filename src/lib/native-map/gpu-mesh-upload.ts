import type { ChunkMesh } from "./client-3d";
import { bindQuadInstanceAttributes, expandQuadInstances, QUAD_INDEX_PATTERN, supportsQuadInstances, usableQuadInstances, type QuadGPUInstances } from "./quad-instances";

export type MeshGPUHandles = { vao: WebGLVertexArrayObject; vertex: WebGLBuffer; index: WebGLBuffer; slot?: WebGLBuffer; instances?: QuadGPUInstances };
export const GPU_UPLOAD_BYTES_PER_FRAME = 2 * 1024 * 1024;

function uploadError(message: string, code: "ALLOCATION_FAILED" | "OUT_OF_MEMORY" | "UPLOAD_FAILED") {
  return Object.assign(new Error(message), { code });
}

/** Owns unfinished GPU buffers. Keep the previous mesh visible until commit() succeeds. */
export class MeshGPUUpload {
  readonly vao: WebGLVertexArrayObject;
  readonly vertex: WebGLBuffer;
  readonly index: WebGLBuffer;
  readonly slot?: WebGLBuffer;
  readonly instances?: QuadGPUInstances;
  private vertexSource: Uint8Array;
  private indexSource: Uint8Array;
  private slotSource: Uint8Array;
  private vertexOffset = 0;
  private indexOffset = 0;
  private slotOffset = 0;
  private complete = false;
  private committed = false;
  private disposed = false;

  constructor(private readonly gl: WebGL2RenderingContext, mesh: Pick<ChunkMesh, "vertices" | "indices" | "stride" | "quads"> & { slots?: Uint8Array; quadsOnly?: boolean }) {
    if (mesh.stride !== 9 && mesh.stride !== 16) throw new Error("Invalid mesh stride");
    if (mesh.quadsOnly && !usableQuadInstances(gl, mesh)) {
      if (!mesh.quads || mesh.stride !== 16 || mesh.vertices.length || mesh.indices.length || mesh.slots?.length) throw new Error("Invalid compact mesh");
      mesh = { ...mesh, ...expandQuadInstances(mesh.quads), quadsOnly: false, quads: undefined };
    }
    if (mesh.slots && (mesh.stride !== 16 || mesh.slots.length !== mesh.vertices.length / mesh.stride || mesh.slots.some(slot => slot > 3))) throw new Error("Invalid mesh slots");
    const quads = usableQuadInstances(gl, mesh), vertices = quads?.data || mesh.vertices;
    const indices = quads ? new Uint32Array(QUAD_INDEX_PATTERN) : mesh.indices;
    this.vertexSource = new Uint8Array(vertices.buffer, vertices.byteOffset, vertices.byteLength);
    this.indexSource = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
    this.slotSource = quads ? new Uint8Array([0, 1, 2, 3]) : mesh.slots || new Uint8Array(0);
    let vao: WebGLVertexArrayObject | null = null, vertex: WebGLBuffer | null = null, index: WebGLBuffer | null = null, slot: WebGLBuffer | null = null;
    try {
      vao = gl.createVertexArray(); vertex = gl.createBuffer(); index = gl.createBuffer();
      if (!vao || !vertex || !index) throw uploadError("GPU mesh allocation failed", "ALLOCATION_FAILED");
      this.vao = vao; this.vertex = vertex; this.index = index;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertex);
      gl.bufferData(gl.ARRAY_BUFFER, this.vertexSource.byteLength, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indexSource.byteLength, gl.STATIC_DRAW);
      if (quads) {
        bindQuadInstanceAttributes(gl, vertex);
        this.instances = { buffer: vertex, count: quads.count };
        // WebGL requires one active, enabled divisor-zero attribute, even with gl_VertexID.
        slot = gl.createBuffer();
        if (!slot) throw uploadError("GPU corner allocation failed", "ALLOCATION_FAILED");
        this.slot = slot;
        gl.bindBuffer(gl.ARRAY_BUFFER, slot);
        gl.bufferData(gl.ARRAY_BUFFER, this.slotSource.byteLength, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(13);
        gl.vertexAttribIPointer(13, 1, gl.UNSIGNED_BYTE, 0, 0);
        gl.vertexAttribDivisor(13, 0);
      } else {
        const stride = mesh.stride * 4;
        for (const [attribute, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 3, 24], [3, 2, 36], [4, 4, 44], [5, 1, 60]]) {
          if (mesh.stride === 9 && attribute >= 3) {
            gl.disableVertexAttribArray(attribute);
            if (attribute === 4) gl.vertexAttrib4f(attribute, 0, 0, 1, 1);
            continue;
          }
          gl.enableVertexAttribArray(attribute);
          gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, stride, offset);
        }
        if (mesh.slots) {
          slot = gl.createBuffer();
          if (!slot) throw uploadError("GPU slot allocation failed", "ALLOCATION_FAILED");
          this.slot = slot;
          gl.bindBuffer(gl.ARRAY_BUFFER, slot);
          gl.bufferData(gl.ARRAY_BUFFER, this.slotSource.byteLength, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(6);
          gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_BYTE, 0, 0);
        } else {
          gl.disableVertexAttribArray(6);
          gl.vertexAttribI4ui(6, 0, 0, 0, 0);
        }
        if (supportsQuadInstances(gl)) { gl.disableVertexAttribArray(13); gl.vertexAttribI4ui(13, 0, 0, 0, 0); }
      }
      this.checkError();
    } catch (error) {
      this.disposed = true;
      this.deleteHandles(vao, vertex, index, slot);
      this.releaseSources();
      throw error;
    } finally { this.unbind(); }
  }

  /** Remaining transfer bytes, excluding the CPU height grid and already copied slices. */
  get remainingBytes() {
    return this.disposed || this.committed ? 0
      : this.vertexSource.byteLength - this.vertexOffset + this.indexSource.byteLength - this.indexOffset + this.slotSource.byteLength - this.slotOffset;
  }

  /** Upload at most the caller's remaining frame budget, without copying or rounding attributes. */
  step(maxBytes = GPU_UPLOAD_BYTES_PER_FRAME): boolean {
    if (this.disposed) throw new Error("GPU mesh upload is disposed");
    if (this.complete || this.committed) return true;
    try {
      if (!Number.isFinite(maxBytes) || maxBytes < 1) throw new Error("Invalid GPU upload budget");
      let remaining = Math.min(GPU_UPLOAD_BYTES_PER_FRAME, Math.floor(maxBytes));
      const gl = this.gl;
      gl.bindVertexArray(this.vao);
      if (this.vertexOffset < this.vertexSource.byteLength) {
        const count = Math.min(remaining, this.vertexSource.byteLength - this.vertexOffset);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vertex);
        gl.bufferSubData(gl.ARRAY_BUFFER, this.vertexOffset, this.vertexSource.subarray(this.vertexOffset, this.vertexOffset + count));
        this.vertexOffset += count; remaining -= count;
      }
      if (remaining > 0 && this.indexOffset < this.indexSource.byteLength) {
        const count = Math.min(remaining, this.indexSource.byteLength - this.indexOffset);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, this.indexOffset, this.indexSource.subarray(this.indexOffset, this.indexOffset + count));
        this.indexOffset += count; remaining -= count;
      }
      if (remaining > 0 && this.slotOffset < this.slotSource.byteLength) {
        const count = Math.min(remaining, this.slotSource.byteLength - this.slotOffset);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.slot!);
        gl.bufferSubData(gl.ARRAY_BUFFER, this.slotOffset, this.slotSource.subarray(this.slotOffset, this.slotOffset + count));
        this.slotOffset += count;
      }
      if (this.remainingBytes === 0) {
        // GPU queries can stall: check allocation and completion, never every partial upload.
        this.checkError(); this.complete = true;
      }
      return this.complete;
    } catch (error) { this.dispose(); throw error; }
    finally { this.unbind(); }
  }

  /** Transfer ownership to the renderer only after every byte has reached its final buffer. */
  commit(): MeshGPUHandles {
    if (this.disposed) throw new Error("GPU mesh upload is disposed");
    if (this.committed) throw new Error("GPU mesh upload is already committed");
    if (!this.complete) { this.dispose(); throw new Error("GPU mesh upload is incomplete"); }
    this.committed = true; this.releaseSources();
    return { vao: this.vao, vertex: this.vertex, index: this.index, ...(this.slot ? { slot: this.slot } : {}), ...(this.instances ? { instances: this.instances } : {}) };
  }

  dispose() {
    if (this.disposed || this.committed) return;
    this.disposed = true;
    this.deleteHandles(this.vao, this.vertex, this.index, this.slot);
    this.releaseSources();
  }

  private checkError() {
    const error = this.gl.getError();
    if (error === this.gl.OUT_OF_MEMORY) throw uploadError("GPU mesh allocation exceeded memory", "OUT_OF_MEMORY");
    if (error !== this.gl.NO_ERROR) throw uploadError("GPU mesh upload failed", "UPLOAD_FAILED");
  }

  private releaseSources() { this.vertexSource = new Uint8Array(0); this.indexSource = new Uint8Array(0); this.slotSource = new Uint8Array(0); }
  private unbind() {
    // Context loss or a failed allocation must not hide the original error during cleanup.
    try { this.gl.bindVertexArray(null); this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null); } catch { /* Lost context. */ }
  }
  private deleteHandles(vao: WebGLVertexArrayObject | null, vertex: WebGLBuffer | null, index: WebGLBuffer | null, slot?: WebGLBuffer | null) {
    try { if (vao) this.gl.deleteVertexArray(vao); } catch { /* Continue freeing the other allocations. */ }
    try { if (vertex) this.gl.deleteBuffer(vertex); } catch { /* Continue freeing the other allocation. */ }
    try { if (index) this.gl.deleteBuffer(index); } catch { /* Lost context. */ }
    try { if (slot) this.gl.deleteBuffer(slot); } catch { /* Lost context. */ }
  }
}
