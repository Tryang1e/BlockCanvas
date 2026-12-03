import type { ExteriorCellComputer } from "./exterior-cells";

export const EXTERIOR_CAPACITY = 4096 * 256;
export const EXTERIOR_MEMORY_LIMIT = 8 * 1024 * 1024;
// Small volumes keep the zero-initialization-cost reference path.
export const EXTERIOR_MIN_CELLS = 16 * 256;
type Kernel = {
  memory: WebAssembly.Memory;
  map_exterior_abi(): number;
  map_exterior_capacity(): number;
  map_exterior_input_ptr(): number;
  map_exterior_output_ptr(): number;
  map_exterior_run(height: number, atFloor: number): number;
};

/** One synchronous instance per existing preparation worker, with owned outputs.
 * No extra worker, shared memory, host imports, or unbounded allocator is needed. */
export class WasmExteriorCells {
  private readonly kernel: Kernel;
  private readonly input: number;
  private readonly output: number;
  private busy = false;
  private disabled = false;

  constructor(instance: WebAssembly.Instance) {
    const kernelExports = instance.exports;
    if (!(kernelExports.memory instanceof WebAssembly.Memory) ||
      ["map_exterior_abi", "map_exterior_capacity", "map_exterior_input_ptr", "map_exterior_output_ptr", "map_exterior_run"].some(name => typeof kernelExports[name] !== "function"))
      throw new Error("Invalid exterior kernel exports");
    this.kernel = kernelExports as unknown as Kernel;
    if (this.kernel.map_exterior_abi() !== 1 || this.kernel.map_exterior_capacity() !== EXTERIOR_CAPACITY) throw new Error("Invalid exterior kernel ABI");
    this.input = this.kernel.map_exterior_input_ptr(); this.output = this.kernel.map_exterior_output_ptr();
    const bytes = this.kernel.memory.buffer.byteLength;
    if (bytes > EXTERIOR_MEMORY_LIMIT || ![this.input, this.output].every(offset => Number.isSafeInteger(offset) && offset >= 0 && offset + EXTERIOR_CAPACITY <= bytes) ||
      Math.abs(this.input - this.output) < EXTERIOR_CAPACITY) throw new Error("Invalid exterior kernel memory");
  }

  readonly compute: ExteriorCellComputer = (voxels, height, models, atWorldFloor) => {
    if (this.disabled || this.busy || !(voxels instanceof Uint32Array) || !Number.isInteger(height) || height < 0 || height > 4096 ||
      voxels.length !== height * 256 || typeof atWorldFloor !== "boolean") return null;
    if (!height) return new Uint8Array(0);
    this.busy = true;
    try {
      if (this.kernel.memory.buffer.byteLength > EXTERIOR_MEMORY_LIMIT) throw new Error("Exterior kernel memory changed");
      const input = new Uint8Array(this.kernel.memory.buffer, this.input, voxels.length);
      // Exactly the reference predicate: air/unknown IDs and non-occluding
      // models pass. Invalid IDs are still rejected by the original mesher.
      // Translate the small palette once, avoiding an object/optional-property
      // lookup (especially models[-1] for air) for every cell in the volume.
      // Rebuild per call so an edited model cannot leave a stale solid flag.
      const solid = new Uint8Array(models.length + 1);
      for (let id = 1; id < solid.length; id++) solid[id] = models[id - 1]?.occluding ? 1 : 0;
      for (let i = 0; i < voxels.length; i++) input[i] = solid[voxels[i]] || 0;
      if (this.kernel.map_exterior_run(height, Number(atWorldFloor)) !== 1) throw new Error("Exterior kernel failed");
      return new Uint8Array(this.kernel.memory.buffer, this.output, voxels.length).slice();
    } catch { this.disabled = true; return null; }
    finally { this.busy = false; }
  };
}
