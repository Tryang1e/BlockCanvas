/**
 * Average colours of the atlas cells, as a small texture for the bake shader (renderer.ts BAKE_FS).
 *
 * A 16px block texture squeezed into a few pixels repeats block by block, so a zoomed-out map shows
 * a grid of per-block patterns (and sampled edges read as a border around every block). The shader
 * fades each texture into its cell's average colour as blocks shrink on screen: the colour far-view
 * tile images use (mesher.ts rasterizeTile), so close views keep their textures and far ones match.
 */
import { CELL_COLOR_STRIDE, type ClientRegistry } from "./mesher";

/** One RGBA8 texel per atlas cell, rows from the atlas top: mean straight rgb and mean alpha. */
export type CellMeans = {
  pixels: ArrayBuffer; columns: number; rows: number;
  /** Cells per atlas UV unit (atlas size / cell stride): floor(uv * cellsPerUv) is the cell's column and row. */
  cellsPerUv: number;
};

/**
 * Texture fade window, in log2 of atlas texels per pixel by area (log2(16 / pixels a block edge spans)):
 * full texture up to FADE_FROM (blocks of 16 / 2^FADE_FROM px), the average colour from FADE_TO on.
 */
export const TEXTURE_FADE_FROM = 1, TEXTURE_FADE_TO = 2.5;

/**
 * Packs computeCellColors' averages (CELL_COLOR_STRIDE floats per cell) into texels. Alpha is the mean
 * alpha: for every cut-out cell of the atlas it agrees with the rasterizer's coverage test (>= 0.5).
 */
export function cellMeanTexels(colors: Float32Array, layout: Pick<ClientRegistry, "atlasSize" | "cellStride" | "cellColumns">): CellMeans {
  const columns = layout.cellColumns, rows = Math.floor(layout.atlasSize / layout.cellStride);
  const pixels = new Uint8Array(columns * rows * 4);
  for (let cell = 0; cell < columns * rows; cell++) {
    for (let k = 0; k < 4; k++) pixels[cell * 4 + k] = Math.round(Math.min(1, Math.max(0, colors[cell * CELL_COLOR_STRIDE + k] ?? 0)) * 255);
  }
  return { pixels: pixels.buffer, columns, rows, cellsPerUv: layout.atlasSize / layout.cellStride };
}
