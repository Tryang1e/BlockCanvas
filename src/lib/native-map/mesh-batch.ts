/** Bounded, lossless transport envelope. Mesh vertices and indices stay in their original BCM2 form. */
export const MAX_MESH_BATCH_CHUNKS = 8;
export const MAX_MESH_BATCH_REQUEST_BYTES = 8192;
export const MAX_MESH_BATCH_HEADER_BYTES = 8192;
export const MAX_MESH_BATCH_BYTES = 32 * 1024 * 1024;
export const MAX_ENCODED_BATCH_BYTES = 33 * 1024 * 1024;
export const MAX_MESH_BYTES = 28_000_064;
const HASH = /^[a-f0-9]{64}$/;
const WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const STATES = new Set(["ready", "not-modified", "queued", "busy", "missing", "error"]);

export type MeshBatchChunkRequest = { x: number; z: number; revision?: string; assetsRevision?: string };
export type MeshBatchRequest = { world: string; chunks: MeshBatchChunkRequest[]; encoding?: "gzip" | "identity" };
export type MeshBatchEntry = { x: number; z: number; status: "ready" | "not-modified" | "queued" | "busy" | "missing" | "error"; bytes: number; revision?: string; retryAfter?: number; wireBytes?: number; encoding?: "gzip" | "identity" };
export type MeshBatchHeader = { version: 1 | 2; world: string; cacheScope: string; assetsRevision: string; entries: MeshBatchEntry[] };
export type ParsedMeshBatch = { header: MeshBatchHeader; entries: (MeshBatchEntry & { data?: Uint8Array })[] };

function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function coordinate(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1_875_000; }

/** Shared validation before storage work and before constructing a client request. */
export function validateMeshBatchRequest(value: unknown): MeshBatchRequest {
  if (!object(value) || typeof value.world !== "string" || !WORLD.test(value.world) || !Array.isArray(value.chunks) || !value.chunks.length || value.chunks.length > MAX_MESH_BATCH_CHUNKS) throw new Error("Invalid mesh batch request");
  if (value.encoding !== undefined && value.encoding !== "gzip" && value.encoding !== "identity") throw new Error("Invalid mesh batch encoding");
  const seen = new Set<string>();
  const chunks = value.chunks.map(item => {
    if (!object(item) || !coordinate(item.x) || !coordinate(item.z)) throw new Error("Invalid mesh batch coordinate");
    const key = `${item.x}:${item.z}`;
    if (seen.has(key)) throw new Error("Duplicate mesh batch coordinate");
    seen.add(key);
    const hasRevision = item.revision !== undefined || item.assetsRevision !== undefined;
    if (hasRevision && (typeof item.revision !== "string" || !HASH.test(item.revision) || typeof item.assetsRevision !== "string" || !HASH.test(item.assetsRevision))) throw new Error("Invalid mesh batch revision");
    return { x: item.x, z: item.z, ...(hasRevision ? { revision: item.revision as string, assetsRevision: item.assetsRevision as string } : {}) };
  });
  return { world: value.world, chunks, ...(value.encoding !== undefined ? { encoding: value.encoding } : {}) };
}

function validateHeader(value: unknown): MeshBatchHeader {
  if (!object(value) || (value.version !== 1 && value.version !== 2) || typeof value.world !== "string" || !WORLD.test(value.world) ||
    typeof value.cacheScope !== "string" || !HASH.test(value.cacheScope) || typeof value.assetsRevision !== "string" ||
    (value.assetsRevision !== "" && !HASH.test(value.assetsRevision)) || !Array.isArray(value.entries) || !value.entries.length || value.entries.length > MAX_MESH_BATCH_CHUNKS) throw new Error("Invalid mesh batch header");
  const seen = new Set<string>();
  for (const item of value.entries) {
    if (!object(item) || !coordinate(item.x) || !coordinate(item.z) || typeof item.status !== "string" || !STATES.has(item.status) ||
      typeof item.bytes !== "number" || !Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > MAX_MESH_BYTES) throw new Error("Invalid mesh batch entry");
    const key = `${item.x}:${item.z}`;
    if (seen.has(key)) throw new Error("Duplicate mesh batch entry");
    seen.add(key);
    const hasMesh = item.status === "ready" || item.status === "not-modified";
    if (hasMesh && (typeof item.revision !== "string" || !HASH.test(item.revision) || !value.assetsRevision)) throw new Error("Missing mesh batch revision");
    if (!hasMesh && item.revision !== undefined) throw new Error("Unexpected mesh batch revision");
    if ((item.status === "ready" ? item.bytes < 64 : item.bytes !== 0) || (item.retryAfter !== undefined &&
      (typeof item.retryAfter !== "number" || !Number.isSafeInteger(item.retryAfter) || item.retryAfter < 1 || item.retryAfter > 300))) throw new Error("Invalid mesh batch size or retry");
    if (value.version === 2) {
      if ((item.encoding !== "gzip" && item.encoding !== "identity") || typeof item.wireBytes !== "number" || !Number.isSafeInteger(item.wireBytes) || item.wireBytes < 0 || item.wireBytes > MAX_MESH_BYTES + 100_000 ||
        (item.status === "ready" ? item.wireBytes < 1 : item.wireBytes !== 0) || (item.encoding === "identity" && item.wireBytes !== item.bytes)) throw new Error("Invalid encoded mesh batch entry");
    } else if ((item.encoding !== undefined && item.encoding !== "identity") || (item.wireBytes !== undefined && item.wireBytes !== item.bytes)) throw new Error("Invalid legacy mesh batch encoding");
  }
  return value as MeshBatchHeader;
}

/** BCB2 carries independently encoded payloads, without multi-member HTTP gzip. */
export function encodeMeshBatchHeader(header: MeshBatchHeader): Uint8Array {
  validateHeader(header);
  const json = new TextEncoder().encode(JSON.stringify(header));
  if (json.byteLength > MAX_MESH_BATCH_HEADER_BYTES) throw new Error("Mesh batch header too large");
  if (8 + json.byteLength + header.entries.reduce((sum, entry) => sum + entry.bytes, 0) > MAX_MESH_BATCH_BYTES ||
    8 + json.byteLength + header.entries.reduce((sum, entry) => sum + (entry.wireBytes ?? entry.bytes), 0) > MAX_ENCODED_BATCH_BYTES) throw new Error("Mesh batch payload budget exceeded");
  const result = new Uint8Array(8 + json.byteLength);
  result.set([66, 67, 66, 48 + header.version]);
  new DataView(result.buffer).setUint32(4, json.byteLength, true);
  result.set(json, 8);
  return result;
}

/** Payload views share the envelope; copy only the entry about to be transferred to a Worker. */
export function parseMeshBatch(buffer: ArrayBuffer): ParsedMeshBatch {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 10 || buffer.byteLength > MAX_ENCODED_BATCH_BYTES) throw new Error("Invalid mesh batch size");
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (bytes[0] !== 66 || bytes[1] !== 67 || bytes[2] !== 66 || (bytes[3] !== 49 && bytes[3] !== 50)) throw new Error("Invalid mesh batch magic");
  const headerBytes = view.getUint32(4, true);
  if (headerBytes < 2 || headerBytes > MAX_MESH_BATCH_HEADER_BYTES || 8 + headerBytes > bytes.length) throw new Error("Invalid mesh batch header size");
  const header = validateHeader(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(8, 8 + headerBytes))));
  if (header.version !== bytes[3] - 48 || 8 + headerBytes + header.entries.reduce((sum, entry) => sum + entry.bytes, 0) > MAX_MESH_BATCH_BYTES) throw new Error("Invalid mesh batch decoded budget");
  let offset = 8 + headerBytes;
  const entries = header.entries.map(entry => {
    const size = entry.wireBytes ?? entry.bytes;
    if (size > bytes.length - offset) throw new Error("Truncated mesh batch payload");
    const result = { ...entry, ...(entry.status === "ready" ? { data: bytes.subarray(offset, offset + size) } : {}) };
    offset += size;
    return result;
  });
  if (offset !== bytes.length) throw new Error("Unexpected mesh batch trailing bytes");
  return { header, entries };
}

/** Legacy HTTP representation negotiation; BCB2 selects its inner artifact encoding in the request. */
export function selectMeshBatchEncoding(header: string | null): "gzip" | "identity" | null {
  if (!header) return "identity";
  const accepted = new Map<string, number>();
  for (const item of header.toLowerCase().slice(0, 4096).split(",")) {
    const [name, ...parameters] = item.trim().split(";");
    if (!["gzip", "identity", "*"].includes(name)) continue;
    let quality = 1;
    for (const parameter of parameters) if (parameter.trim().startsWith("q=")) {
      const raw = parameter.trim().slice(2);
      quality = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw) ? Number(raw) : 0;
    }
    accepted.set(name, quality);
  }
  const gzip = accepted.get("gzip") ?? accepted.get("*") ?? 0;
  const identity = accepted.get("identity") ?? (accepted.get("*") === 0 ? 0 : 1);
  return gzip > 0 && gzip >= identity ? "gzip" : identity > 0 ? "identity" : null;
}
