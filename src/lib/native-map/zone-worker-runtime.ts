import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { PreparedMapArtifact } from "./store";
import type { ZoneMemberMetadata } from "./zone-mesh";
import type { FusedZoneInput, FusedZoneSummary } from "./fused-zone";

export type ZoneRepresentation = { bytes: number; hash: string };
export type BuiltZonePage = { revision: string; slots: number[]; identity: ZoneRepresentation; gzip: ZoneRepresentation; br: ZoneRepresentation; storage?: "compressed"; format?: 2 };
export type ZoneAssembly = { revision: string; pages: BuiltZonePage[]; members: ZoneMemberMetadata[]; geometry: { id: string; revision: string }[]; format?: 2 };
export type ZoneAssemblyInput = { zoneX: number; zoneZ: number; assetsRevision: string; inputs: PreparedMapArtifact[]; inputRoot: string; outputDirectory: string; maxOutputBytes?: number; compressedStorage?: boolean; compact?: boolean };

/** CPU work is admitted by NativeMapStore; this worker never owns an independent work queue. */
export class ZoneAssemblyWorker {
  private worker: Worker | null = null;
  async assemble(input: ZoneAssemblyInput): Promise<ZoneAssembly> {
    return this.request<ZoneAssembly>(input, input.inputs);
  }
  async prepareFused(input: FusedZoneInput) { return this.request<FusedZoneSummary & { token: string }>({ kind: "fused-prepare", input }, input.preparedInputs, 120_000); }
  async assembleFused(token: string, output: Pick<ZoneAssemblyInput, "outputDirectory" | "maxOutputBytes" | "compressedStorage" | "compact">) {
    return this.request<ZoneAssembly>({ kind: "fused-assemble", token, ...output });
  }
  async discardFused(token: string) { if (this.worker) await this.request<boolean>({ kind: "fused-discard", token }); }
  private async request<T>(input: object, inputs: PreparedMapArtifact[] = [], timeoutMs = 30_000): Promise<T> {
    if (!this.worker) {
      const root = path.resolve(process.env.BLOCKCANVAS_MAP_RUNTIME_DIR || process.cwd());
      this.worker = new Worker(path.join(root, "scripts/native-map-zone-worker.mjs"), {
        execArgv: ["--experimental-transform-types", "--import", pathToFileURL(path.join(root, "scripts/native-map-register.mjs")).href],
        resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
      });
      const created = this.worker;
      created.on("error", () => { if (this.worker === created) this.worker = null; });
      created.on("exit", () => { if (this.worker === created) this.worker = null; });
    }
    const worker = this.worker, id = randomUUID();
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timeout); worker.off("message", onMessage); worker.off("error", fail); worker.off("exit", onExit); };
      const fail = (error: unknown) => { cleanup(); if (this.worker === worker) this.worker = null; void worker.terminate(); reject(error); };
      const onExit = () => fail(new Error("Zone worker exited"));
      const onMessage = (message: { id: string; ok: boolean; result?: T; error?: string; code?: string; inputId?: string }) => {
        if (message.id !== id) return;
        cleanup();
        if (message.ok && message.result) resolve(message.result);
        else reject(Object.assign(new Error(message.error || "Zone assembly failed"),
          message.code === "PREPARED_INPUT_CORRUPT" && inputs.some(entry => entry.id === message.inputId)
            ? { code: message.code, inputId: message.inputId } : message.code === "SOURCE_CHANGED" ? { code: message.code } : {}));
      };
      const timeout = setTimeout(() => fail(new Error("Zone assembly timed out")), timeoutMs);
      worker.on("message", onMessage); worker.once("error", fail); worker.once("exit", onExit);
      worker.postMessage({ id, ...input }); worker.unref();
    });
  }
  async close() { const worker = this.worker; this.worker = null; if (worker) await worker.terminate(); }
}
