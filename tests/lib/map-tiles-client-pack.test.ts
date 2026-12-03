import test from "node:test";
import assert from "node:assert/strict";
import { parsePack } from "../../src/lib/map-tiles/client/pack.ts";
// @ts-expect-error -- plain ESM helper shared with the extractor (no type declarations)
import { PACK_COMPRESSION, encodePack } from "../../scripts/map-extract-lib.mjs";

/** An exact ArrayBuffer copy (small Node buffers share a pool, so .buffer alone is wrong). */
const arrayBuffer = (buf: Buffer) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer;

function pack(rx: number, rz: number, compression = PACK_COMPRESSION.gzip) {
  const tiles = [
    { tx: rx * 8 + 3, tz: rz * 8 + 7, compressed: Buffer.from("first tile bytes"), rawLength: 100, hash: "00112233445566778899aabbccddeeff" },
    { tx: rx * 8, tz: rz * 8, compressed: Buffer.from("second"), rawLength: 50, hash: "ffeeddccbbaa99887766554433221100" },
  ];
  return { tiles, bytes: encodePack({ rx, rz, registryHash: "0123456789abcdef", tiles, compression }) as Buffer };
}

test("region packs locate every stored tile, including negative regions", () => {
  const { tiles, bytes } = pack(-2, 3);
  const parsed = parsePack(arrayBuffer(bytes), -2, 3);
  assert.equal(parsed.encoding, "gzip");
  assert.deepEqual(parsed.tiles.map(t => [t.tx, t.tz, t.hash]), tiles.map(t => [t.tx, t.tz, t.hash]));
  for (const [i, entry] of parsed.tiles.entries()) {
    assert.deepEqual(Buffer.from(arrayBuffer(bytes).slice(entry.offset, entry.offset + entry.length)), tiles[i].compressed);
  }
  assert.equal(parsePack(arrayBuffer(pack(0, 0, PACK_COMPRESSION.brotli).bytes), 0, 0).encoding, "br");
});

test("packs that are corrupt or belong to another region are rejected", () => {
  const { bytes } = pack(1, 1);
  assert.throws(() => parsePack(arrayBuffer(bytes), 1, 2), /does not match/);
  assert.throws(() => parsePack(arrayBuffer(Buffer.from("not a pack, clearly not a pack!!")), 1, 1), /Not a BCTP/);
  assert.throws(() => parsePack(arrayBuffer(bytes.subarray(0, 40)), 1, 1), /Truncated/);
  const cut = Buffer.from(bytes.subarray(0, bytes.length - 1)); // last tile runs past the end
  assert.throws(() => parsePack(arrayBuffer(cut), 1, 1), /Invalid pack entry/);
  const duplicate = Buffer.from(bytes);
  duplicate[64] = duplicate[32]; duplicate[65] = duplicate[33]; // second entry at the first one's place
  assert.throws(() => parsePack(arrayBuffer(duplicate), 1, 1), /Invalid pack entry/);
});

test("each tile's top comes with it (the Y above its highest block); packs that do not record it say null", () => {
  const tiles = [
    { tx: 8, tz: 8, compressed: Buffer.from("tall"), rawLength: 10, hash: "00112233445566778899aabbccddeeff", top: 312 },
    { tx: 9, tz: 8, compressed: Buffer.from("below zero"), rawLength: 10, hash: "ffeeddccbbaa99887766554433221100", top: -60 },
    { tx: 10, tz: 8, compressed: Buffer.from("older"), rawLength: 10, hash: "0f0e0d0c0b0a09080706050403020100" },
  ];
  const parsed = parsePack(arrayBuffer(encodePack({ rx: 1, rz: 1, registryHash: "0", tiles }) as Buffer), 1, 1);
  assert.deepEqual(parsed.tiles.map(t => t.top), [312, -60, null]);
});
