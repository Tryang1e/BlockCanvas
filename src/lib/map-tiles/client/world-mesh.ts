/**
 * Free-camera tile meshes (camera.ts): every face a free view can see (visitFaces with ANY_VIEW), in
 * unrotated tile-local blocks, built by the tile worker and drawn directly every frame while the view
 * turns (baked images hold one fixed angle each).
 *
 * Vertices use the bake meshes' layout (mesher.ts VERTEX_BYTES: position f32 x 3, atlas uv u16 x 2
 * normalized, colour u8 x 4 normalized), four per face, opaque and cut-out faces first, then the blended
 * ones. Every face is the quad (0, 1, 2), (0, 2, 3) of its own four vertices, so one shared index buffer
 * (quadIndices) serves every mesh, where per-mesh indices would add six 32-bit indices per face.
 * Faces keep the winding the face test uses (corners 0, 1, 2 turn counter-clockwise seen from outside),
 * so the GPU's back-face culling drops exactly the faces turned away from the camera.
 */
import type { NeighbourRims } from "./biome-colors";
import { ANY_VIEW, VERTEX_BYTES, visitFaces, type DecodedTile, type MeshContext } from "./mesher";

/** Tile-local box of a mesh's faces (blocks; y is the world height). All zero for an empty mesh. */
export type WorldBox = { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number };
export type WorldMesh = { vertices: ArrayBuffer; opaqueFaces: number; blendFaces: number; box: WorldBox };

/** A growable vertex list in the VERTEX_BYTES layout. */
class Vertices {
  count = 0;
  private buffer = new ArrayBuffer(1024 * VERTEX_BYTES);
  private f32 = new Float32Array(this.buffer);
  private u16 = new Uint16Array(this.buffer);
  private u8 = new Uint8Array(this.buffer);

  reserve(extra: number) {
    if ((this.count + extra) * VERTEX_BYTES <= this.buffer.byteLength) return;
    const next = new ArrayBuffer(Math.max(this.buffer.byteLength * 2, (this.count + extra) * VERTEX_BYTES));
    new Uint8Array(next).set(this.u8);
    this.buffer = next; this.f32 = new Float32Array(next); this.u16 = new Uint16Array(next); this.u8 = new Uint8Array(next);
  }

  push(x: number, y: number, z: number, u: number, v: number, r: number, g: number, b: number, a: number) {
    const f = this.count * 5, h = this.count * 10, o = this.count * VERTEX_BYTES;
    this.f32[f] = x; this.f32[f + 1] = y; this.f32[f + 2] = z;
    this.u16[h + 6] = Math.round(Math.min(1, Math.max(0, u)) * 65535); this.u16[h + 7] = Math.round(Math.min(1, Math.max(0, v)) * 65535);
    this.u8[o + 16] = r; this.u8[o + 17] = g; this.u8[o + 18] = b; this.u8[o + 19] = a;
    this.count++;
  }

  bytes() { return new Uint8Array(this.buffer, 0, this.count * VERTEX_BYTES); }
}

/** Builds the free-camera mesh of one decoded tile (same faces, colours and atlas cells as the bake meshes, from every side but below). */
export function buildWorldMesh(tile: DecodedTile, context: MeshContext, rims: NeighbourRims | null = null): WorldMesh {
  const opaque = new Vertices(), blend = new Vertices();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  visitFaces(tile, context, ANY_VIEW, face => {
    const list = face.alpha === 2 ? blend : opaque, { corners, uvs } = face;
    const r = Math.round(face.r * 255), g = Math.round(face.g * 255), b = Math.round(face.b * 255), a = face.alpha === 1 ? 254 : 255;
    list.reserve(4);
    for (let k = 0; k < 4; k++) {
      const x = corners[k * 3], y = corners[k * 3 + 1], z = corners[k * 3 + 2];
      list.push(x, y, z, uvs[k * 2], uvs[k * 2 + 1], r, g, b, a);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
  }, rims);
  const vertices = new Uint8Array((opaque.count + blend.count) * VERTEX_BYTES);
  vertices.set(opaque.bytes()); vertices.set(blend.bytes(), opaque.count * VERTEX_BYTES);
  const faces = (opaque.count + blend.count) / 4;
  return {
    vertices: vertices.buffer, opaqueFaces: opaque.count / 4, blendFaces: blend.count / 4,
    box: faces ? { x0, x1, y0, y1, z0, z1 } : { x0: 0, x1: 0, y0: 0, y1: 0, z0: 0, z1: 0 },
  };
}

/** Index list drawing `faces` quads of the WorldMesh layout: (0, 1, 2), (0, 2, 3) of each face's four vertices. */
export function quadIndices(faces: number): Uint32Array {
  const out = new Uint32Array(faces * 6);
  for (let f = 0, i = 0, v = 0; f < faces; f++, i += 6, v += 4) {
    out[i] = v; out[i + 1] = v + 1; out[i + 2] = v + 2; out[i + 3] = v; out[i + 4] = v + 2; out[i + 5] = v + 3;
  }
  return out;
}
