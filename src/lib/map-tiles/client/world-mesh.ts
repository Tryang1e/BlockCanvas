/**
 * Free-camera tile meshes (camera.ts): every face a free view can see (visitFaces with ANY_VIEW), in
 * unrotated tile-local blocks, built by the tile worker and drawn directly every frame while the view
 * turns (baked images hold one fixed angle each).
 *
 * A free view's cost is per face (four vertices each, every frame), so neighbouring whole block faces that
 * look the same (one plane and facing, atlas cell, colour, alpha and texture orientation) become one
 * rectangle whose texture repeats block by block (texturePoint, renderer.ts WORLD_FS): plain ground (4096
 * tops a tile) is a single face; plotworld keeps a fifth of its faces in all (its busy tiles three fifths),
 * the closely built Free_map two thirds (2026-12-05). Blended side faces (glass, water) merge along their
 * block row only, for the draw order (see blendY). Faces that are not a
 * whole block face (models, slabs, cross plants, partial textures) stay as they are. A merged face reaches
 * GROW past its edges: a neighbour's corner part way along one of them (a T-junction) is projected with its
 * own rounding, and a hairline crack there showed the background as single dark pixels. A face left on its
 * own keeps its exact corners, in its own order.
 *
 * Vertices (WORLD_VERTEX_BYTES): position f32 x 3; the texture coordinate in cells (u16 x 2, in 1/LOCAL_SCALE
 * cells, LOCAL_BIAS added), 0..1 across one copy of the cell's texture and 0..extent across a merged face; the cell's atlas
 * column and row and the face's extent in cells (u8 x 4: copies along u and v, 1 x 1 for a single face);
 * colour u8 x 4 normalized. Four per face, opaque and cut-out faces first, then the blended ones. Every
 * face is the quad (0, 1, 2), (0, 2, 3) of its own four vertices, so one shared index buffer (quadIndices)
 * serves every mesh, where per-mesh indices would add six 32-bit indices per face.
 * Faces keep the winding the face test uses (corners 0, 1, 2 turn counter-clockwise seen from outside),
 * so the GPU's back-face culling drops exactly the faces turned away from the camera.
 */
import type { NeighbourRims } from "./biome-colors";
import { ANY_VIEW, visitFaces, type DecodedTile, type MeshContext } from "./mesher";

export const WORLD_VERTEX_BYTES = 24;
/**
 * Texture coordinates are u16 in 1/LOCAL_SCALE cells plus LOCAL_BIAS: model UVs are 1/256 of a cell, a face
 * spans at most MAX_SPAN cells, and a merged face's coordinate runs GROW past 0 at its grown edges.
 */
export const LOCAL_SCALE = 512, LOCAL_BIAS = 1 / 16;
/**
 * Blocks a merged face reaches past each edge: at the smallest free scale (about 1-2 px a block) still a few
 * of the rasterizer's 1/256 px steps, so a T-junction crack is covered; at 32 px a block 1/8 px.
 */
export const GROW = 1 / 256;
/** Most blocks a merged face spans on a side (a tile is 64 wide; taller walls take more faces). */
export const MAX_SPAN = 64;

/** Tile-local box of a mesh's faces (blocks; y is the world height). All zero for an empty mesh. */
export type WorldBox = { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number };
export type WorldMesh = { vertices: ArrayBuffer; opaqueFaces: number; blendFaces: number; box: WorldBox };

/**
 * Where in its cell's texture (0..1 on each axis) a point of a face samples: `local` is the point's texture
 * coordinate in cells and `extent` the face's (copies along u and v). The coordinate wraps every cell,
 * except that the face's far edge keeps its last copy's edge (1, not 0): a pixel on that edge must not
 * sample the opposite side of the texture. WORLD_FS (renderer.ts) does the same in GLSL.
 */
export function texturePoint(local: number, extent: number): number {
  const c = Math.min(extent, Math.max(0, local));
  return c - Math.min(Math.floor(c), extent - 1);
}

/** A growable vertex list in the WORLD_VERTEX_BYTES layout. */
class Vertices {
  count = 0;
  private buffer = new ArrayBuffer(1024 * WORLD_VERTEX_BYTES);
  private f32 = new Float32Array(this.buffer);
  private u16 = new Uint16Array(this.buffer);
  private u8 = new Uint8Array(this.buffer);

  reserve(extra: number) {
    if ((this.count + extra) * WORLD_VERTEX_BYTES <= this.buffer.byteLength) return;
    const next = new ArrayBuffer(Math.max(this.buffer.byteLength * 2, (this.count + extra) * WORLD_VERTEX_BYTES));
    new Uint8Array(next).set(this.u8);
    this.buffer = next; this.f32 = new Float32Array(next); this.u16 = new Uint16Array(next); this.u8 = new Uint8Array(next);
  }

  /** A vertex: position, texture coordinate (cells), the face's look (cell column, row, extent along u and v, colour bytes). */
  push(x: number, y: number, z: number, u: number, v: number, look: Look, eu: number, ev: number) {
    const f = this.count * 6, h = this.count * 12, o = this.count * WORLD_VERTEX_BYTES;
    this.f32[f] = x; this.f32[f + 1] = y; this.f32[f + 2] = z;
    this.u16[h + 6] = Math.min(65535, Math.max(0, Math.round((u + LOCAL_BIAS) * LOCAL_SCALE)));
    this.u16[h + 7] = Math.min(65535, Math.max(0, Math.round((v + LOCAL_BIAS) * LOCAL_SCALE)));
    this.u8[o + 16] = look.column; this.u8[o + 17] = look.row; this.u8[o + 18] = eu; this.u8[o + 19] = ev;
    this.u8[o + 20] = look.r; this.u8[o + 21] = look.g; this.u8[o + 22] = look.b; this.u8[o + 23] = look.a;
    this.count++;
  }

  bytes() { return new Uint8Array(this.buffer, 0, this.count * WORLD_VERTEX_BYTES); }
}

/** What a face looks like apart from its shape: atlas cell (column, row) and colour bytes (alpha 254 marks a cut-out). */
type Look = { column: number; row: number; r: number; g: number; b: number; a: number };

/**
 * Whole block faces of one look in one plane, to merge: `axis` (0 x, 1 y, 2 z) is the plane's normal and
 * `p` its coordinate; (a, b) are the other two axes (y faces: x, z; x faces: z, y; z faces: x, y). `corners`:
 * the (a, b) corner (bit 0: a + 1, bit 1: b + 1) of each of the first face's corners, in its order, which
 * every face of the group shares up to where it starts. `uAlongB`: the texture's u runs along b (else
 * along a); `uFlip`/`vFlip`: it runs against that axis. `at`: the faces' (a, b) corners, packed (pack), and
 * where each came in visitFaces' order times 256 plus its own corner order (2 bits per corner).
 */
type Group = { look: Look; blended: boolean; axis: number; p: number; corners: number[]; uAlongB: boolean; uFlip: boolean; vFlip: boolean; at: Map<number, number> };

const PACK_OFFSET = 4096, PACK_SPAN = 16384;
/** (a, b) of a face's lowest corner as one number, b major: (a + 1, b) is pack + 1 and (a, b + 1) is pack + PACK_SPAN. */
const pack = (a: number, b: number) => (b + PACK_OFFSET) * PACK_SPAN + a + PACK_OFFSET;
/** Plane axes (a, b) per normal axis. */
const PLANE_A = [2, 0, 0], PLANE_B = [1, 2, 1];
const near = (value: number, target: number) => Math.abs(value - target) < 1e-6;

/** Builds the free-camera mesh of one decoded tile (same faces, colours and atlas cells as the bake meshes, from every side but below). */
export function buildWorldMesh(tile: DecodedTile, context: MeshContext, rims: NeighbourRims | null = null): WorldMesh {
  const { cellStride: stride, cellSize, cellColumns: columns, atlasSize: atlas } = context.registry;
  const opaque = new Vertices(), blend = new Vertices();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const corner = (list: Vertices, x: number, y: number, z: number, u: number, v: number, look: Look, eu: number, ev: number) => {
    list.push(x, y, z, u, v, look, eu, ev);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  };
  // Blended faces are drawn in mesh order without depth writes (renderer.ts drawWorlds), so their order is
  // what layers of glass or water look like: back to front. A free camera always looks down (30 degrees or
  // more), so along a line of sight whatever comes later is lower, and blended faces go by height: a top
  // face at its plane, a side face at its middle. That holds while no side face is more than a block row
  // tall, so blended side faces merge along their row only (one tall face of a glass wall drawn at its
  // middle covered the panes behind its upper half). Faces at one height keep visitFaces' order
  // (`blendSeq`). The bakes draw in visitFaces' order, each column top down, so where glass of two colours
  // is stacked a bake shows the lower block's top over the upper one's side, and the two views differ there.
  const blendY: number[] = [], blendSeq: number[] = [];
  let seq = 0;
  // Groups by look and facing (a number), then by plane coordinate (in 1/256 blocks, like model coordinates).
  const groups = new Map<number, Map<number, Group>>();
  const lu = [0, 0, 0, 0], lv = [0, 0, 0, 0], at = [0, 0, 0, 0];
  visitFaces(tile, context, ANY_VIEW, face => {
    const { corners, uvs } = face, list = face.alpha === 2 ? blend : opaque, order = seq++;
    const column = face.cell % columns, row = Math.floor(face.cell / columns), ox = column * stride + 1, oy = row * stride + 1;
    const look: Look = {
      column, row, r: Math.round(face.r * 255), g: Math.round(face.g * 255), b: Math.round(face.b * 255), a: face.alpha === 1 ? 254 : 255,
    };
    for (let k = 0; k < 4; k++) { lu[k] = (uvs[k * 2] * atlas - ox) / cellSize; lv[k] = (uvs[k * 2 + 1] * atlas - oy) / cellSize; }
    const single = () => {
      list.reserve(4);
      for (let k = 0; k < 4; k++) corner(list, corners[k * 3], corners[k * 3 + 1], corners[k * 3 + 2], lu[k], lv[k], look, 1, 1);
      if (list === blend) { blendY.push((corners[1] + corners[4] + corners[7] + corners[10]) / 4); blendSeq.push(order); }
    };
    // A whole block face: a 1 x 1 square on the block grid of an axis plane, showing the whole cell once,
    // turned by quarter turns or mirrored.
    const ex = corners[3] - corners[0], ey = corners[4] - corners[1], ez = corners[5] - corners[2];
    const fx = corners[6] - corners[0], fy = corners[7] - corners[1], fz = corners[8] - corners[2];
    const n = [ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx];
    const axis = n[0] !== 0 && n[1] === 0 && n[2] === 0 ? 0 : n[1] !== 0 && n[0] === 0 && n[2] === 0 ? 1 : n[2] !== 0 && n[0] === 0 && n[1] === 0 ? 2 : -1;
    if (axis < 0) { single(); return; }
    const ia = PLANE_A[axis], ib = PLANE_B[axis], p = corners[axis];
    let a0 = Infinity, b0 = Infinity;
    for (let k = 0; k < 4; k++) { a0 = Math.min(a0, corners[k * 3 + ia]); b0 = Math.min(b0, corners[k * 3 + ib]); }
    if (!Number.isInteger(a0) || !Number.isInteger(b0)) { single(); return; }
    let seen = 0;
    for (let k = 0; k < 4; k++) {
      const da = corners[k * 3 + ia] - a0, db = corners[k * 3 + ib] - b0;
      if (corners[k * 3 + axis] !== p || (da !== 0 && da !== 1) || (db !== 0 && db !== 1)) { single(); return; }
      at[k] = da | (db << 1);
      seen |= 1 << at[k];
    }
    if (seen !== 15) { single(); return; }
    // Texture coordinates at the corners (a0, b0), (a0 + 1, b0), (a0, b0 + 1), (a0 + 1, b0 + 1).
    const k00 = at.indexOf(0), k10 = at.indexOf(1), k01 = at.indexOf(2), k11 = at.indexOf(3);
    const dua = lu[k10] - lu[k00], dub = lu[k01] - lu[k00], dva = lv[k10] - lv[k00], dvb = lv[k01] - lv[k00];
    const uAlongB = near(dua, 0);
    const du = uAlongB ? dub : dua, dv = uAlongB ? dva : dvb, uFlip = du < 0, vFlip = dv < 0;
    if (!near(Math.abs(du), 1) || !near(Math.abs(dv), 1) || !near(uAlongB ? dua : dub, 0) || !near(uAlongB ? dvb : dva, 0)
      || !near(lu[k00], uFlip ? 1 : 0) || !near(lv[k00], vFlip ? 1 : 0)
      || !near(lu[k11], lu[k00] + dua + dub) || !near(lv[k11], lv[k00] + dva + dvb)) { single(); return; }
    // Same look, facing, texture orientation and plane: a group.
    const facing = axis * 2 + (n[axis] > 0 ? 1 : 0), orientation = (uAlongB ? 4 : 0) | (uFlip ? 2 : 0) | (vFlip ? 1 : 0);
    const key = (((face.alpha * 8 + facing) * 8 + orientation) * 65536 + row * 256 + column) * 16777216 + look.r * 65536 + look.g * 256 + look.b;
    let planes = groups.get(key);
    if (!planes) groups.set(key, planes = new Map());
    const plane = Math.round(p * 256);
    let group = planes.get(plane);
    if (!group) planes.set(plane, group = { look, blended: face.alpha === 2, axis, p, corners: [...at], uAlongB, uFlip, vFlip, at: new Map() });
    const spot = pack(a0, b0);
    if (group.at.has(spot)) { single(); return; } // the same face twice (two layers of a blended one show): kept as it is
    group.at.set(spot, order * 256 + (at[0] | (at[1] << 2) | (at[2] << 4) | (at[3] << 6)));
  }, rims);

  // Greedy rectangles per group: from each face not taken yet (b, then a, ascending), as far along a as the
  // row goes, then as many rows along b as are whole (b is the height on a side plane: one row for blended
  // faces, see blendY).
  for (const planes of groups.values()) for (const group of planes.values()) {
    const { at: faces, axis, p, look, corners } = group, list = group.blended ? blend : opaque;
    const rowsMax = group.blended && axis !== 1 ? 1 : MAX_SPAN;
    for (const start of [...faces.keys()].sort((m, n) => m - n)) {
      if (!faces.has(start)) continue;
      let w = 1;
      while (w < MAX_SPAN && faces.has(start + w)) w++;
      let h = 1;
      rows: while (h < rowsMax) {
        for (let k = 0; k < w; k++) if (!faces.has(start + h * PACK_SPAN + k)) break rows;
        h++;
      }
      let first = Infinity;
      for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) {
        const spot = start + j * PACK_SPAN + k;
        first = Math.min(first, faces.get(spot)!);
        faces.delete(spot);
      }
      const a = (start % PACK_SPAN) - PACK_OFFSET, b = Math.floor(start / PACK_SPAN) - PACK_OFFSET;
      // A face on its own: exactly as visitFaces gave it (its corners in its order, not grown).
      const alone = w === 1 && h === 1, grow = alone ? 0 : GROW, own = first % 256;
      // Texture extent: copies along u and v; a corner's texture coordinate runs 0..extent (or back) along its
      // axis, and GROW further where the corner is grown (texturePoint shows the edge texel there).
      const eu = group.uAlongB ? h : w, ev = group.uAlongB ? w : h;
      list.reserve(4);
      for (let k = 0; k < 4; k++) {
        const bits = alone ? (own >> (k * 2)) & 3 : corners[k];
        const ta = bits & 1, tb = bits >> 1, ca = a + ta * w + (ta ? grow : -grow), cb = b + tb * h + (tb ? grow : -grow);
        const tu = group.uAlongB ? tb : ta, tv = group.uAlongB ? ta : tb;
        const u = (group.uFlip ? 1 - tu : tu) * eu + (group.uFlip ? -1 : 1) * (tu ? grow : -grow);
        const v = (group.vFlip ? 1 - tv : tv) * ev + (group.vFlip ? -1 : 1) * (tv ? grow : -grow);
        const x = axis === 0 ? p : ca, y = axis === 1 ? p : cb, z = axis === 2 ? p : axis === 0 ? ca : cb;
        corner(list, x, y, z, u, v, look, eu, ev);
      }
      if (group.blended) { blendY.push(axis === 1 ? p : b + h / 2); blendSeq.push(Math.floor(first / 256)); }
    }
  }

  const vertices = new Uint8Array((opaque.count + blend.count) * WORLD_VERTEX_BYTES);
  vertices.set(opaque.bytes());
  const blendBytes = blend.bytes(), faceBytes = 4 * WORLD_VERTEX_BYTES, base = opaque.count * WORLD_VERTEX_BYTES;
  const order = Array.from(blendY, (_, i) => i).sort((i, j) => blendY[i] - blendY[j] || blendSeq[i] - blendSeq[j]);
  order.forEach((face, i) => vertices.set(blendBytes.subarray(face * faceBytes, (face + 1) * faceBytes), base + i * faceBytes));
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
