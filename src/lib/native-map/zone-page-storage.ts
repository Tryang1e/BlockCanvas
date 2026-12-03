import { createHash } from "node:crypto";
import { brotliDecompress } from "node:zlib";
import { promisify } from "node:util";
import type { BuiltZonePage } from "./zone-worker-runtime";
import type { MeshEncoding } from "./mesh-http";
import { ZONE_MAX_BYTES } from "./zone-mesh";

const decompress = promisify(brotliDecompress);
const HASH = /^[a-f0-9]{64}$/;

/** Identity remains a wire representation; compressed pages retain only these files. */
export function storedZoneEncodings(page: BuiltZonePage): readonly MeshEncoding[] {
  return page.storage === "compressed" ? ["gzip", "br"] : ["identity", "gzip", "br"];
}

export function storedZoneBytes(page: BuiltZonePage) {
  return storedZoneEncodings(page).reduce((bytes, encoding) => bytes + page[encoding].bytes, 0);
}

/** No queue: a second independent decode returns busy without retaining its input. */
export class ZoneIdentityDecoder {
  private active = false;
  constructor(private readonly inflate: (bytes: Buffer, maximum: number) => Promise<Buffer> = (bytes, maximum) => decompress(bytes, { maxOutputLength: maximum })) {}

  decode(bytes: Buffer, rawBytes: number, expectedHash: string): Promise<Buffer> | null {
    if (this.active) return null;
    if (!Number.isSafeInteger(rawBytes) || rawBytes < 1 || rawBytes > ZONE_MAX_BYTES || bytes.length > ZONE_MAX_BYTES + 100_000 || !HASH.test(expectedHash)) throw new Error("Invalid zone identity bounds");
    this.active = true;
    return Promise.resolve().then(() => this.inflate(bytes, rawBytes)).then(raw => {
      if (raw.length !== rawBytes || createHash("sha256").update(raw).digest("hex") !== expectedHash) throw new Error("Invalid zone identity body");
      return raw;
    }).finally(() => { this.active = false; });
  }
}
