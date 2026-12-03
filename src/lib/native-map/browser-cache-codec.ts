/** Lossless storage compression only. Wire/GPU formats and decoded geometry stay unchanged. */
const MIN_COMPRESS_BYTES = 16 * 1024;
const MAX_CODEC_BODY_BYTES = 32 * 1024 * 1024;
const CODEC_TIMEOUT_MS = 2000;
const MAX_QUEUED_READS = 8;
let encoding = false;

export type StoredCacheBody = { buffer: ArrayBuffer; encoding?: "gzip"; decodedBytes?: number };

/** Queue keys before reading IDB bodies, so queued reads do not retain large cloned payloads. */
export class CacheReadScheduler {
  private active = false;
  private pending: (() => void)[] = [];

  run<T>(fallback: T, current: () => boolean, action: () => Promise<T>): Promise<T> {
    if (!current() || this.pending.length >= MAX_QUEUED_READS) return Promise.resolve(fallback);
    return new Promise(resolve => {
      const start = () => {
        this.active = true;
        void (async () => {
          try { resolve(current() ? await action() : fallback); }
          catch { resolve(fallback); }
          finally {
            this.active = false;
            this.pending.shift()?.();
          }
        })();
      };
      if (this.active) this.pending.push(start); else start();
    });
  }
}

/** Shared across map instances: at most one cloned/read/decompressed body and one encoder. */
export const cacheBodyReads = new CacheReadScheduler();

async function transform(buffer: ArrayBuffer, stream: CompressionStream | DecompressionStream,
  maximum: number, current: () => boolean): Promise<ArrayBuffer | null> {
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) { controller.enqueue(new Uint8Array(buffer)); controller.close(); },
  });
  const reader = source.pipeThrough(stream).getReader();
  let expired = false, length = 0;
  const parts: Uint8Array[] = [];
  const timeout = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, CODEC_TIMEOUT_MS);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (expired || !current()) return null;
      if (done) break;
      if (length + value.byteLength > maximum) return null;
      parts.push(value); length += value.byteLength;
    }
    const result = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.byteLength; }
    return result.buffer;
  } catch { return null; }
  finally {
    clearTimeout(timeout);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Compression is optional, bounded, and skipped for small/busy/unsupported inputs. */
export async function encodeCacheBody(buffer: ArrayBuffer, current: () => boolean): Promise<StoredCacheBody> {
  const raw: StoredCacheBody = { buffer };
  if (buffer.byteLength < MIN_COMPRESS_BYTES || buffer.byteLength > MAX_CODEC_BODY_BYTES || encoding || !current()) return raw;
  let compressor: CompressionStream;
  try { compressor = new CompressionStream("gzip"); } catch { return raw; }
  encoding = true;
  try {
    // A gzip body must save at least 5% and 64 bytes; otherwise retain the original bytes.
    const maximum = buffer.byteLength - Math.max(64, Math.ceil(buffer.byteLength * .05));
    const compressed = await transform(buffer, compressor, maximum, current);
    return compressed && current() ? { buffer: compressed, encoding: "gzip", decodedBytes: buffer.byteLength } : raw;
  } finally { encoding = false; }
}

/** A stored length is a hard expansion limit, never a hint for unbounded Response.arrayBuffer(). */
export async function decodeCacheBody(buffer: ArrayBuffer, decodedBytes: number, maximum: number,
  current: () => boolean): Promise<ArrayBuffer | null> {
  if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || !Number.isSafeInteger(maximum) || maximum < 64 || maximum > MAX_CODEC_BODY_BYTES || !Number.isSafeInteger(decodedBytes) ||
    decodedBytes < 64 || decodedBytes > maximum || buffer.byteLength >= decodedBytes || !current()) return null;
  let decompressor: DecompressionStream;
  try { decompressor = new DecompressionStream("gzip"); } catch { return null; }
  const decoded = await transform(buffer, decompressor, decodedBytes, current);
  return decoded?.byteLength === decodedBytes && current() ? decoded : null;
}
