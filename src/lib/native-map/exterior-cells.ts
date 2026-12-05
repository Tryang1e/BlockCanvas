export type ExteriorModel = { readonly occluding: boolean };
export type ExteriorCellComputer = (voxels: Uint32Array, height: number, models: readonly ExteriorModel[], atWorldFloor: boolean) => Uint8Array | null;

/** Reference flood used when the optional accelerator is absent. Unknown sides
 * are outside; transparent/partial blocks do not seal water, glass or tunnels. */
export function exteriorCellsJS(voxels: Uint32Array, height: number, models: readonly ExteriorModel[], atWorldFloor: boolean): Uint8Array {
  const visible = new Uint8Array(voxels.length);
  if (!height) return visible;
  const queue = new Uint32Array(voxels.length);
  let head = 0, tail = 0;
  const visit = (index: number) => {
    if (visible[index] || models[voxels[index] - 1]?.occluding) return;
    visible[index] = 1; queue[tail++] = index;
  };
  const top = (height - 1) * 256;
  for (let index = 0; index < 256; index++) {
    visit(top + index);
    if (!atWorldFloor) visit(index);
  }
  for (let y = 0; y < height; y++) {
    const level = y * 256;
    for (let edge = 0; edge < 16; edge++) {
      visit(level + edge); visit(level + 240 + edge);
      visit(level + edge * 16); visit(level + edge * 16 + 15);
    }
  }
  while (head < tail) {
    const index = queue[head++], x = index & 15, z = (index >>> 4) & 15;
    if (x > 0) visit(index - 1);
    if (x < 15) visit(index + 1);
    if (z > 0) visit(index - 16);
    if (z < 15) visit(index + 16);
    if (index >= 256) visit(index - 256);
    if (index < top) visit(index + 256);
  }
  return visible;
}
