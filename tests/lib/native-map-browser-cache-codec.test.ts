import test from "node:test";
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { gzipSync } from "node:zlib";
import { CacheReadScheduler, decodeCacheBody, encodeCacheBody } from "../../src/lib/native-map/browser-cache-codec.ts";

const active = () => true;
const asBuffer = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;

test("native storage gzip round-trips every byte while leaving the decoded input untouched", async () => {
  const input = new Uint8Array(2 * 1024 * 1024);
  for (let i = 0; i < input.length; i++) input[i] = (i % 512) & 255;
  const before = input.slice(), encoded = await encodeCacheBody(input.buffer, active);
  assert.equal(encoded.encoding, "gzip"); assert.equal(encoded.decodedBytes, input.byteLength);
  assert.ok(encoded.buffer.byteLength < input.byteLength / 10, "Repeated block data fits more pages in the same storage budget");
  assert.deepEqual(input, before, "The wire buffer can still be transferred to the geometry worker");
  const decoded = await decodeCacheBody(encoded.buffer, input.byteLength, input.byteLength, active);
  assert.ok(decoded); assert.deepEqual(new Uint8Array(decoded), before);
});

test("tiny, incompressible and unsupported bodies retain the original storage format", async () => {
  const tiny = new ArrayBuffer(256), random = randomFillSync(new Uint8Array(32 * 1024));
  assert.deepEqual(await encodeCacheBody(tiny, active), { buffer: tiny });
  assert.deepEqual(await encodeCacheBody(random.buffer, active), { buffer: random.buffer });
  const original = Object.getOwnPropertyDescriptor(globalThis, "CompressionStream");
  Object.defineProperty(globalThis, "CompressionStream", { configurable: true, value: undefined });
  try {
    const input = new ArrayBuffer(32 * 1024);
    assert.deepEqual(await encodeCacheBody(input, active), { buffer: input });
  } finally { if (original) Object.defineProperty(globalThis, "CompressionStream", original); }
});

test("truncated, corrupt, false-length and over-expanding gzip bodies are cache misses", async () => {
  const input = new Uint8Array(1024 * 1024), compressed = asBuffer(gzipSync(input));
  assert.equal(await decodeCacheBody(compressed, input.byteLength, input.byteLength - 1, active), null);
  assert.equal(await decodeCacheBody(compressed, 128 * 1024, input.byteLength, active), null, "Expansion cannot exceed the metadata bound");
  assert.equal(await decodeCacheBody(compressed, input.byteLength + 1, input.byteLength + 1, active), null, "Short output cannot satisfy a false size");
  assert.equal(await decodeCacheBody(compressed.slice(0, -8), input.byteLength, input.byteLength, active), null);
  const corrupt = new Uint8Array(compressed.slice(0)); corrupt[0] = 0;
  assert.equal(await decodeCacheBody(corrupt.buffer, input.byteLength, input.byteLength, active), null);
  assert.equal(await decodeCacheBody(compressed, input.byteLength, input.byteLength, () => false), null);
  assert.equal(await decodeCacheBody(compressed, input.byteLength, Infinity, active), null);
  assert.equal(await decodeCacheBody(compressed, 64 * 1024 * 1024, 64 * 1024 * 1024, active), null);
});

test("concurrent compression skips a second encoder instead of duplicating native buffers", async () => {
  const original = globalThis.CompressionStream;
  let release!: () => void, constructed = 0;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  globalThis.CompressionStream = class {
    readable: ReadableStream; writable: WritableStream;
    constructor() {
      constructed++;
      const stream = new TransformStream({ async transform(chunk, controller) { await blocked; controller.enqueue(chunk); } });
      this.readable = stream.readable; this.writable = stream.writable;
    }
  } as typeof CompressionStream;
  try {
    const input = new ArrayBuffer(32 * 1024), first = encodeCacheBody(input, active);
    assert.deepEqual(await encodeCacheBody(input, active), { buffer: input });
    assert.equal(constructed, 1);
    release(); assert.deepEqual(await first, { buffer: input }, "A transform without savings falls back to raw data");
  } finally { release(); globalThis.CompressionStream = original; }
});

test("one active body read bounds cloning/decompression; queued entries retain only their callbacks", async () => {
  const scheduler = new CacheReadScheduler();
  let finish!: () => void, readers = 0, peak = 0;
  const pending = scheduler.run("miss", active, async () => {
    peak = Math.max(peak, ++readers);
    await new Promise<void>(resolve => { finish = resolve; }); readers--; return "first";
  });
  const rest = Array.from({ length: 8 }, (_, index) => scheduler.run("miss", active, async () => {
    peak = Math.max(peak, ++readers); await Promise.resolve(); readers--; return `queued-${index}`;
  }));
  assert.equal(await scheduler.run("miss", active, async () => "overflow"), "miss");
  assert.equal(readers, 1, "Queued requests have not read or cloned their IDB bodies");
  finish(); assert.equal(await pending, "first");
  assert.deepEqual(await Promise.all(rest), Array.from({ length: 8 }, (_, index) => `queued-${index}`));
  assert.equal(peak, 1);
});

test("closed queued reads are discarded and a failed reader cannot strand the next cache hit", async () => {
  const scheduler = new CacheReadScheduler();
  let finish!: () => void, current = true, called = false;
  const first = scheduler.run(null, active, async () => { await new Promise<void>(resolve => { finish = resolve; }); throw Error("IDB failure"); });
  const closed = scheduler.run(null, () => current, async () => { called = true; return "must not read"; });
  const next = scheduler.run(null, active, async () => "hit");
  current = false; finish();
  assert.equal(await first, null); assert.equal(await closed, null); assert.equal(called, false);
  assert.equal(await next, "hit");
});
