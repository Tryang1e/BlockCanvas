/** Browser-safe BCT1 codec. Cell order is Z-major, X-minor; heights are top surfaces (block Y + 1). */
export const TERRAIN_GRID_SIZE = 256;
export const TERRAIN_STEP = 2;
export const TERRAIN_HEADER_BYTES = 64;
export const TERRAIN_CELL_BYTES = 6;
export const TERRAIN_BYTES = TERRAIN_HEADER_BYTES + TERRAIN_GRID_SIZE * TERRAIN_GRID_SIZE * TERRAIN_CELL_BYTES;
export type RegionTerrainData = {
  regionX: number; regionZ: number; gridSize: 256; step: 2; groundY: number; modifiedAt: number;
  heights: Int16Array; colors: Uint8Array;
};
type TerrainMetadata = Omit<RegionTerrainData, "heights" | "colors">;
const CELL_COUNT = TERRAIN_GRID_SIZE * TERRAIN_GRID_SIZE;

function validMetadata(value: TerrainMetadata) {
  return [value.regionX, value.regionZ].every(n => Number.isInteger(n) && Math.abs(n) <= 60_000) &&
    value.gridSize === TERRAIN_GRID_SIZE && value.step === TERRAIN_STEP &&
    Number.isFinite(value.groundY) && Math.abs(value.groundY) <= 4096 && Number.isFinite(value.modifiedAt) && value.modifiedAt >= 0;
}

/** Validates without allocating decoded cell arrays; accepts a byte view with an arbitrary offset. */
export function inspectRegionTerrain(bytes: ArrayBuffer | Uint8Array): TerrainMetadata {
  const view = bytes instanceof Uint8Array ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new DataView(bytes);
  if (view.byteLength !== TERRAIN_BYTES || view.getUint32(0, true) !== 0x31544342 || view.getUint32(4, true) !== 1) throw new Error("Invalid BCT1 terrain header");
  const value: TerrainMetadata = {
    regionX: view.getInt32(8, true), regionZ: view.getInt32(12, true), gridSize: view.getUint32(16, true) as 256,
    step: view.getUint32(20, true) as 2, groundY: view.getFloat32(24, true), modifiedAt: view.getFloat64(32, true),
  };
  if (!validMetadata(value)) throw new Error("Invalid BCT1 terrain metadata");
  for (const [start, end] of [[28, 32], [40, TERRAIN_HEADER_BYTES]]) for (let offset = start; offset < end; offset++) {
    if (view.getUint8(offset) !== 0) throw new Error("Unsupported BCT1 terrain flags");
  }
  for (let cell = 0; cell < CELL_COUNT; cell++) {
    const offset = TERRAIN_HEADER_BYTES + cell * TERRAIN_CELL_BYTES, height = view.getInt16(offset, true), alpha = view.getUint8(offset + 5);
    if (Math.abs(height) > 4096 || (alpha !== 0 && alpha !== 255)) throw new Error("Invalid BCT1 terrain cell");
  }
  return value;
}

export function decodeRegionTerrain(buffer: ArrayBuffer): RegionTerrainData {
  const metadata = inspectRegionTerrain(buffer), view = new DataView(buffer);
  const heights = new Int16Array(CELL_COUNT), colors = new Uint8Array(CELL_COUNT * 4);
  for (let cell = 0; cell < CELL_COUNT; cell++) {
    const offset = TERRAIN_HEADER_BYTES + cell * TERRAIN_CELL_BYTES;
    heights[cell] = view.getInt16(offset, true);
    for (let channel = 0; channel < 4; channel++) colors[cell * 4 + channel] = view.getUint8(offset + 2 + channel);
  }
  return { ...metadata, heights, colors };
}

export function encodeRegionTerrain(data: RegionTerrainData): ArrayBuffer {
  if (!validMetadata(data) || data.heights.length !== CELL_COUNT || data.colors.length !== CELL_COUNT * 4) throw new Error("Invalid terrain data");
  const buffer = new ArrayBuffer(TERRAIN_BYTES), view = new DataView(buffer);
  view.setUint32(0, 0x31544342, true); view.setUint32(4, 1, true);
  view.setInt32(8, data.regionX, true); view.setInt32(12, data.regionZ, true);
  view.setUint32(16, TERRAIN_GRID_SIZE, true); view.setUint32(20, TERRAIN_STEP, true);
  view.setFloat32(24, data.groundY, true); view.setFloat64(32, data.modifiedAt, true);
  for (let cell = 0; cell < CELL_COUNT; cell++) {
    const height = data.heights[cell], alpha = data.colors[cell * 4 + 3];
    if (Math.abs(height) > 4096 || (alpha !== 0 && alpha !== 255)) throw new Error("Invalid terrain cell");
    const offset = TERRAIN_HEADER_BYTES + cell * TERRAIN_CELL_BYTES;
    view.setInt16(offset, height, true);
    for (let channel = 0; channel < 4; channel++) view.setUint8(offset + 2 + channel, data.colors[cell * 4 + channel]);
  }
  return buffer;
}
