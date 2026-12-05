import { brotliCompress, brotliDecompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";

export type MeshEncoding = "identity" | "br" | "gzip";
const compressBrotli = promisify(brotliCompress), decompressBrotli = promisify(brotliDecompress), compressGzip = promisify(gzip);
const MAX_MESH_BYTES = 28_000_064;

/** One asynchronous zlib job at a time; map requests never synchronously compress on the web thread. */
export class MeshEncodingLane {
  private tail: Promise<unknown> = Promise.resolve();

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.catch(() => {}).then(operation);
    this.tail = result;
    return result;
  }

  encode(bytes: Buffer, encoding: Exclude<MeshEncoding, "identity">) {
    return this.run(() => encoding === "br"
      ? compressBrotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
      : compressGzip(bytes, { level: 6 }));
  }

  decode(bytes: Buffer) { return this.run(() => decompressBrotli(bytes, { maxOutputLength: MAX_MESH_BYTES })); }
}
