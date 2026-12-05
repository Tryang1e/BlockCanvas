import { parentPort } from "node:worker_threads";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { brotliDecompress, brotliCompress, gzip, constants } from "node:zlib";
import { promisify } from "node:util";
import path from "node:path";
import { encodeZonePages, geometryRevision } from "../src/lib/native-map/zone-mesh-encoder.ts";
import { prepareFusedZone, fusedZoneSummary } from "../src/lib/native-map/fused-zone.ts";

if (!parentPort) throw new Error("Zone assembly requires a worker");
const decode = promisify(brotliDecompress), compress = promisify(brotliCompress), zip = promisify(gzip);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
let busy = false;
let fused = null;
async function publish(request, members, geometry) {
  const maxOutputBytes = request.maxOutputBytes ?? 4 * 3 * (32 * 1024 ** 2 + 100_000);
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0 || maxOutputBytes > 2 * 1024 ** 3 ||
    !path.isAbsolute(request.inputRoot) || !path.isAbsolute(request.outputDirectory) ||
    request.compressedStorage !== undefined && typeof request.compressedStorage !== "boolean") throw new Error("Invalid zone output reservation");
  const root = await realpath(request.inputRoot), output = await realpath(request.outputDirectory);
  if (path.relative(path.resolve(request.outputDirectory), output) !== "" || !path.relative(root, output).startsWith(`zones${path.sep}temporary${path.sep}`)) throw new Error("Invalid zone output directory");
  const built = encodeZonePages({ zoneX: request.zoneX, zoneZ: request.zoneZ, assetsRevision: request.assetsRevision, members, compact: request.compact });
  members.length = 0;
  const pages = []; let outputBytes = 0;
  for (const page of built.pages) {
    const descriptors = {};
    for (const encoding of ["identity", "gzip", "br"]) {
      const bytes = encoding === "identity" ? page.bytes : encoding === "gzip" ? await zip(page.bytes, { level: 6 }) : await compress(page.bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
      descriptors[encoding] = { bytes: bytes.length, hash: hash(bytes) };
      if (encoding === "identity" && request.compressedStorage) continue;
      if (bytes.length > maxOutputBytes - outputBytes) throw new Error("Zone assembly exceeded its disk reservation");
      outputBytes += bytes.length;
      const suffix = encoding === "identity" ? "" : encoding === "gzip" ? ".gz" : ".br";
      await writeFile(path.join(output, `${page.revision}.bcz${suffix}`), bytes, { mode: 0o600, flag: "wx" });
    }
    pages.push({ revision: page.revision, slots: page.slots, ...descriptors, ...(request.compressedStorage ? { storage: "compressed" } : {}), ...(page.format ? { format: page.format } : {}) });
    page.bytes = new Uint8Array(0);
  }
  return { revision: built.revision, pages, members: built.members, geometry, ...(built.format ? { format: built.format } : {}) };
}
parentPort.on("message", async request => {
  const id = request?.id;
  if (typeof id !== "string" || id.length > 128) return;
  if (busy) { parentPort.postMessage({ id, ok: false, error: "Zone worker busy" }); return; }
  busy = true;
  try {
    if (request.kind === "fused-discard") {
      if (fused?.token === request.token) fused = null;
      parentPort.postMessage({ id, ok: true, result: true }); return;
    }
    if (request.kind === "fused-prepare") {
      if (fused) throw new Error("Previous fused preparation was not released");
      const prepared = await prepareFusedZone(request.input);
      fused = { token: id, input: request.input, prepared };
      const summary = fusedZoneSummary(prepared);
      parentPort.postMessage({ id, ok: true, result: { token: id, ...summary } }); return;
    }
    if (request.kind === "fused-assemble") {
      if (!fused || fused.token !== request.token) throw new Error("Fused preparation expired");
      const pending = fused; fused = null;
      const result = await publish({ ...request, zoneX: pending.input.zoneX, zoneZ: pending.input.zoneZ, assetsRevision: pending.input.assetsRevision,
        inputRoot: pending.input.inputRoot }, pending.prepared.members, pending.prepared.geometry);
      parentPort.postMessage({ id, ok: true, result }); return;
    }
    if (fused) throw new Error("Fused preparation holds this worker");
    if (!Array.isArray(request.inputs) || request.inputs.length > 4 || !path.isAbsolute(request.inputRoot) || !path.isAbsolute(request.outputDirectory)) throw new Error("Invalid zone assembly input");
    const maxOutputBytes = request.maxOutputBytes ?? 4 * 3 * (32 * 1024 ** 2 + 100_000);
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0 || maxOutputBytes > 2 * 1024 ** 3) throw new Error("Invalid zone output reservation");
    if (request.compressedStorage !== undefined && typeof request.compressedStorage !== "boolean") throw new Error("Invalid zone storage mode");
    const root = await realpath(request.inputRoot), output = await realpath(request.outputDirectory);
    if (path.relative(path.resolve(request.outputDirectory), output) !== "" || !path.relative(root, output).startsWith(`zones${path.sep}temporary${path.sep}`)) throw new Error("Invalid zone output directory");
    const members = [], geometry = [];
    for (const input of request.inputs) {
      if (!/^[a-f0-9]{64}$/.test(input.id) || path.dirname(input.file) !== root || path.basename(input.file) !== `${input.id}.bcm${input.encoding === "br" ? ".br" : ""}`) throw new Error("Invalid prepared mesh path");
      const corrupt = message => Object.assign(new Error(message), { code: "PREPARED_INPUT_CORRUPT", inputId: input.id });
      const info = await lstat(input.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== input.bytes || input.bytes > 28_100_064 || input.rawBytes > 28_000_064) throw corrupt("Invalid prepared mesh size");
      const encoded = await readFile(input.file);
      if (encoded.length !== input.bytes || input.hash && hash(encoded) !== input.hash) throw corrupt("Prepared mesh changed");
      let raw, revision;
      try {
        raw = input.encoding === "br" ? await decode(encoded, { maxOutputLength: 28_000_064 }) : encoded;
        if (raw.length !== input.rawBytes) throw new Error("Invalid prepared mesh length");
        revision = geometryRevision(raw);
      } catch { throw corrupt("Invalid prepared mesh encoding"); }
      if (input.geometryRevision && input.geometryRevision !== revision) throw corrupt("Prepared geometry changed");
      members.push({ revision, buffer: raw }); geometry.push({ id: input.id, revision });
    }
    parentPort.postMessage({ id, ok: true, result: await publish(request, members, geometry) });
  } catch (error) { parentPort.postMessage({ id, ok: false, error: error instanceof Error ? error.message : "Zone assembly failed",
    ...(error?.code === "PREPARED_INPUT_CORRUPT" ? { code: error.code, inputId: error.inputId } : error?.code === "SOURCE_CHANGED" ? { code: error.code } : {}) }); }
  finally { busy = false; }
});
