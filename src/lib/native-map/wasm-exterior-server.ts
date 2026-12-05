import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import path from "node:path";
import type { ExteriorCellComputer } from "./exterior-cells";
import { WasmExteriorCells } from "./wasm-exterior";
import { MAP_EXTERIOR_WASM } from "./wasm-exterior-manifest";

const MAX_MODULE_BYTES = 256 * 1024;
let pending: Promise<ExteriorCellComputer | null> | undefined;

/** Read one hash-pinned local artifact inside the already admitted mesh job.
 * Older deployment packages may omit it; they keep the identical JS fallback.
 * Content-addressed public assets are shared by frozen renderer generations. */
export function getServerExteriorCells(): Promise<ExteriorCellComputer | null> {
  return pending ??= initialize();
}

async function initialize(): Promise<ExteriorCellComputer | null> {
  try {
    const manifest = MAP_EXTERIOR_WASM;
    if (typeof WebAssembly === "undefined" || !/^[a-f0-9]{64}$/.test(manifest.sha256) || manifest.abiVersion !== 1 ||
      manifest.url !== `/map-wasm/map-exterior.${manifest.sha256}.wasm` || !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 8 || manifest.bytes > MAX_MODULE_BYTES) return null;
    const file = path.join(process.cwd(), "public", "map-wasm", path.basename(manifest.url));
    const handle = await open(file, "r");
    let bytes: Buffer;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== manifest.bytes) return null;
      bytes = Buffer.alloc(manifest.bytes); let offset = 0;
      while (offset < bytes.length) {
        const read = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!read.bytesRead) return null;
        offset += read.bytesRead;
      }
      if ((await handle.stat()).size !== manifest.bytes) return null;
    } finally { await handle.close(); }
    if (createHash("sha256").update(bytes).digest("hex") !== manifest.sha256) return null;
    const compiled = await WebAssembly.compile(Uint8Array.from(bytes));
    if (WebAssembly.Module.imports(compiled).length) return null;
    const instance = await WebAssembly.instantiate(compiled, {});
    return new WasmExteriorCells(instance).compute;
  } catch { return null; }
}
