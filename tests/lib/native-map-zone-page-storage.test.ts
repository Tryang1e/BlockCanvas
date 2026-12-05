import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { brotliCompressSync } from "node:zlib";
import { ZoneIdentityDecoder } from "../../src/lib/native-map/zone-page-storage.ts";
import { ZONE_MAX_BYTES } from "../../src/lib/native-map/zone-mesh.ts";

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("compressed zone identity restores exact bytes and rejects corrupt content", async () => {
  const raw = Buffer.from("saved detailed block geometry".repeat(100)), decoder = new ZoneIdentityDecoder();
  assert.deepEqual(await decoder.decode(brotliCompressSync(raw), raw.length, hash(raw)), raw);
  await assert.rejects(decoder.decode(brotliCompressSync(Buffer.alloc(raw.length)), raw.length, hash(raw))!, /Invalid zone identity body/);
  assert.deepEqual(await decoder.decode(brotliCompressSync(raw), raw.length, hash(raw)), raw, "Failure releases the only decode lane");
});

test("zone identity decoder bounds decompression and has no queued requests", async () => {
  const raw = Buffer.from("bounded geometry"); let release!: (bytes: Buffer) => void, calls = 0;
  const decoder = new ZoneIdentityDecoder(async (_bytes, maximum) => { calls++; assert.equal(maximum, raw.length); return new Promise(resolve => { release = resolve; }); });
  const first = decoder.decode(Buffer.from("encoded"), raw.length, hash(raw));
  assert.equal(decoder.decode(Buffer.from("second"), raw.length, hash(raw)), null);
  await Promise.resolve(); assert.equal(calls, 1); release(raw); assert.deepEqual(await first, raw);
  assert.throws(() => decoder.decode(Buffer.alloc(0), ZONE_MAX_BYTES + 1, hash(raw)), /bounds/);
  const limited = new ZoneIdentityDecoder();
  await assert.rejects(limited.decode(brotliCompressSync(Buffer.alloc(1024 * 1024)), raw.length, hash(raw))!);
});
