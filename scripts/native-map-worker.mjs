import { parentPort } from "node:worker_threads";
import path from "node:path";
import { renderChunkMesh } from "../src/lib/native-map/mesh.ts";
import { encodeChunkMesh } from "../src/lib/native-map/mesh-binary.ts";

if (!parentPort) throw new Error("The native map renderer must run inside a worker thread");

let busy = false;
const validId = (id) => (typeof id === "string" && id.length > 0 && id.length <= 128) || (typeof id === "number" && Number.isSafeInteger(id));

parentPort.on("message", async (request) => {
  const id = request?.id;
  if (!validId(id)) return;
  if (!request || (request.kind !== "mesh" && request.kind !== "mesh-binary" && request.kind !== "tile" && request.kind !== "terrain") ||
      typeof request.regionFile !== "string" || !path.isAbsolute(request.regionFile)) {
    parentPort.postMessage({ id, ok: false, code: "INVALID_REQUEST", message: "Invalid native map worker request" });
    return;
  }
  if (busy) {
    parentPort.postMessage({ id, ok: false, code: "BUSY", message: "The native map worker is already rendering" });
    return;
  }
  busy = true;
  try {
    if (request.kind === "mesh" || request.kind === "mesh-binary") {
      const mesh = await renderChunkMesh(request.regionFile, request.chunkX, request.chunkZ);
      if (request.kind === "mesh-binary") {
        // Validate and pack on the renderer thread. Buffer.alloc in the encoder owns
        // exactly this body, so transferring it never clones the large JS arrays or
        // exposes an unrelated pooled Buffer backing store.
        const bytes = encodeChunkMesh(mesh);
        parentPort.postMessage({ id, ok: true, bytes, assetsRevision: mesh.assetsRevision }, [bytes.buffer]);
      } else parentPort.postMessage({ id, ok: true, mesh });
    } else if (request.kind === "tile") {
      const { renderRegionTile } = await import("../src/lib/native-map/region.ts");
      const { png, modifiedAt, groundY } = await renderRegionTile(request.regionFile, { cache: false });
      // Transfer exactly the PNG bytes, never a larger pooled Buffer backing store.
      const bytes = Uint8Array.from(png);
      parentPort.postMessage({ id, ok: true, png: bytes, modifiedAt, groundY }, [bytes.buffer]);
    } else {
      const { renderRegionTerrain } = await import("../src/lib/native-map/region.ts");
      const result = await renderRegionTerrain(request.regionFile);
      const bytes = Uint8Array.from(result.bytes);
      parentPort.postMessage({ id, ok: true, bytes, modifiedAt: result.modifiedAt, groundY: result.groundY }, [bytes.buffer]);
    }
  } catch (error) {
    parentPort.postMessage({ id, ok: false,
      code: error && typeof error === "object" && typeof error.code === "string" ? error.code : "RENDER_FAILED",
      message: error instanceof Error ? error.message : "Native map render failed",
    });
  } finally { busy = false; }
});
