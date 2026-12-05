import { MAX_ENCODED_BATCH_BYTES, MAX_MESH_BYTES, parseMeshBatch, type MeshBatchEntry } from "./mesh-batch";

/** Fetch exposes decompressed bytes; enforce both wire and decoded budgets. */
export async function readMeshBatchResponse(response: Response) {
  const wire = Number(response.headers.get("Content-Length"));
  const decodedHeader = response.headers.get("X-Map-Decoded-Length");
  const expected = decodedHeader === null ? null : Number(decodedHeader);
  if (!Number.isSafeInteger(wire) || wire < 0 || wire > MAX_ENCODED_BATCH_BYTES ||
    (expected !== null && (!Number.isSafeInteger(expected) || expected < 8 || expected > MAX_ENCODED_BATCH_BYTES))) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Invalid map batch length");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Map batch stream unavailable");
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_ENCODED_BATCH_BYTES || (expected !== null && length > expected)) throw new Error("Map batch limit exceeded");
      chunks.push(value);
    }
    if (expected !== null && length !== expected) throw new Error("Map batch length mismatch");
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return parseMeshBatch(bytes.buffer);
}

/** Cached gzip members are decoded independently: HTTP gzip ignores later members in Chromium. */
export async function decodeMeshBatchEntry(entry: MeshBatchEntry & { data?: Uint8Array }, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!entry.data || !Number.isSafeInteger(entry.bytes) || entry.bytes < 64 || entry.bytes > MAX_MESH_BYTES) throw new Error("Invalid batch mesh size");
  if (signal?.aborted) throw new DOMException("Map batch cancelled", "AbortError");
  if (entry.encoding !== "gzip") {
    if (entry.data.byteLength !== entry.bytes) throw new Error("Batch mesh size mismatch");
    return entry.data.slice().buffer;
  }
  if (typeof DecompressionStream !== "function") throw new Error("Map decompression unavailable");
  const reader = new Blob([entry.data.slice()]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  const result = new Uint8Array(entry.bytes); let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (signal?.aborted) throw new DOMException("Map batch cancelled", "AbortError");
      if (done) break;
      if (offset + value.byteLength > result.byteLength) throw new Error("Decoded batch mesh exceeds limit");
      result.set(value, offset); offset += value.byteLength;
    }
    if (offset !== entry.bytes) throw new Error("Decoded batch mesh size mismatch");
    return result.buffer;
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { signal?.removeEventListener("abort", cancel); reader.releaseLock(); }
}
