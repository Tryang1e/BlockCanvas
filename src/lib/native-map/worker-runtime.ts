import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

/** Operators may pin renderer source separately from the mutable application checkout. */
export function createNativeMapWorker(): Worker {
  const runtimeRoot = path.resolve(process.env.BLOCKCANVAS_MAP_RUNTIME_DIR || process.cwd());
  return new Worker(path.join(runtimeRoot, "scripts/native-map-worker.mjs"), {
    execArgv: ["--experimental-transform-types", "--import", pathToFileURL(path.join(runtimeRoot, "scripts/native-map-register.mjs")).href],
    // Keep the application's cwd and environment: cache/world paths are not relative to renderer source.
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
  });
}
