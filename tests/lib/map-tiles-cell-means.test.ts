import test from "node:test";
import assert from "node:assert/strict";
import { cellMeanTexels } from "../../src/lib/map-tiles/client/cell-means.ts";
import { computeCellColors, type ClientRegistry } from "../../src/lib/map-tiles/client/mesher.ts";

const LAYOUT = { atlasSize: 1024, cellStride: 18, cellSize: 16, cellColumns: 56 } as Pick<ClientRegistry, "atlasSize" | "cellStride" | "cellSize" | "cellColumns">;
const ROWS = Math.floor(LAYOUT.atlasSize / LAYOUT.cellStride);

test("cell averages become one texel per cell, rows from the atlas top", () => {
  // Cell c is filled with (c % 251, c % 7 * 30, 255 - c % 200) inside its 16px; its 1px padding is red, which
  // must not count. Cell 5 is a cut-out: its left half is transparent; cell 9 is half transparent everywhere.
  const pixels = new Uint8Array(LAYOUT.atlasSize * LAYOUT.atlasSize * 4);
  for (let row = 0; row < ROWS; row++) for (let col = 0; col < LAYOUT.cellColumns; col++) {
    const cell = row * LAYOUT.cellColumns + col, x0 = col * LAYOUT.cellStride, y0 = row * LAYOUT.cellStride;
    for (let y = 0; y < LAYOUT.cellStride; y++) for (let x = 0; x < LAYOUT.cellStride; x++) {
      const i = ((y0 + y) * LAYOUT.atlasSize + x0 + x) * 4, inner = x >= 1 && x <= 16 && y >= 1 && y <= 16;
      pixels.set(inner ? [cell % 251, (cell % 7) * 30, 255 - (cell % 200), cell === 5 && x <= 8 ? 0 : cell === 9 ? 128 : 255] : [255, 0, 0, 255], i);
    }
  }
  const means = cellMeanTexels(computeCellColors(pixels, LAYOUT as ClientRegistry), LAYOUT);
  assert.equal(means.columns, 56); assert.equal(means.rows, 56);
  assert.equal(means.cellsPerUv, 1024 / 18);
  const texels = new Uint8Array(means.pixels);
  assert.equal(texels.length, 56 * 56 * 4);
  for (const cell of [0, 1, 55, 56, 777, 56 * 56 - 1]) {
    assert.deepEqual([...texels.subarray(cell * 4, cell * 4 + 4)], [cell % 251, (cell % 7) * 30, 255 - (cell % 200), 255], `cell ${cell}`);
  }
  assert.deepEqual([...texels.subarray(5 * 4, 5 * 4 + 4)], [5, 150, 250, 128], "a cut-out averages its visible texels' colour; alpha is the mean");
  assert.deepEqual([...texels.subarray(9 * 4, 9 * 4 + 4)], [9, 60, 246, 128], "a translucent cell keeps its straight colour");
});

test("the shader's lookup floor(uv * cellsPerUv) finds every face's cell, edges included", () => {
  // visitFaces puts a face's corners at (cell origin + 1 + 0..16) / atlas; meshes store them as normalized u16
  // and the GPU multiplies in float32. Every corner (the extremes of any interpolated UV) must land in its cell.
  const { cellsPerUv } = cellMeanTexels(new Float32Array(56 * 56 * 5), LAYOUT);
  const f = Math.fround, gpu = (texel: number) => Math.floor(f(f(Math.round(texel / LAYOUT.atlasSize * 65535) / 65535) * f(cellsPerUv)));
  for (let cell = 0; cell < LAYOUT.cellColumns; cell++) {
    const origin = cell * LAYOUT.cellStride + 1;
    for (const local of [0, 0.5, 8, 15.5, 16]) assert.equal(gpu(origin + local), cell, `cell ${cell} at ${local}`);
  }
});
