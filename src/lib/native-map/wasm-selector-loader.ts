import { WasmSavedChunkSelector } from "./wasm-selector";
import { MAP_SELECTOR_WASM } from "./wasm-selector-manifest";

const MAX_MODULE_BYTES = 256 * 1024;

/** One attempt per worker. Blocked/unsupported WASM leaves the existing JS path running. */
export function createMapSelectorLoader(fetcher: typeof fetch = fetch, timeoutMs = 5000) {
  let pending: Promise<WasmSavedChunkSelector | null> | undefined;
  return () => pending ??= initialize();

  async function initialize(): Promise<WasmSavedChunkSelector | null> {
    if (typeof WebAssembly === "undefined" || typeof crypto === "undefined" || !crypto.subtle) return null;
    const manifest = MAP_SELECTOR_WASM;
    if (!/^[a-f0-9]{64}$/.test(manifest.sha256) || manifest.url !== `/map-wasm/map-selector.${manifest.sha256}.wasm` ||
      manifest.abiVersion !== 1 || !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 8 || manifest.bytes > MAX_MODULE_BYTES) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(5000, timeoutMs)));
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetcher(manifest.url, { cache: "force-cache", credentials: "omit", redirect: "error", signal: controller.signal });
      if (!response.ok || !response.body) return null;
      const length = response.headers.get("content-length");
      const encoding = response.headers.get("content-encoding");
      // Fetch decompresses gzip/br bodies; their Content-Length is the wire size.
      if ((!encoding || encoding === "identity") && length !== null && (!/^\d+$/.test(length) || Number(length) !== manifest.bytes)) return null;
      const bytes = new Uint8Array(manifest.bytes);
      let offset = 0;
      reader = response.body.getReader();
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        if (controller.signal.aborted || offset + next.value.byteLength > bytes.length) return null;
        bytes.set(next.value, offset); offset += next.value.byteLength;
      }
      if (offset !== bytes.length || controller.signal.aborted) return null;
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (Array.from(hash, value => value.toString(16).padStart(2, "0")).join("") !== manifest.sha256 || controller.signal.aborted) return null;
      // Verify all bytes before compiling. No cross-origin code or imported host functions.
      const compiled = await WebAssembly.compile(bytes);
      if (controller.signal.aborted || WebAssembly.Module.imports(compiled).length !== 0) return null;
      const instance = await WebAssembly.instantiate(compiled, {});
      return controller.signal.aborted ? null : new WasmSavedChunkSelector(instance);
    } catch { return null; }
    finally {
      clearTimeout(timer);
      controller.abort();
      try { await reader?.cancel(); } catch { /* Fetch abort can already have closed the reader. */ }
      reader?.releaseLock();
    }
  }
}

export const loadMapSelector = createMapSelectorLoader();
