import test from "node:test";
import assert from "node:assert/strict";
import { MAX_NBT_BYTES, NbtParseError, isNbtCompound, isNbtLongArray, parseNbt } from "../../src/lib/native-map/nbt.ts";

function text(value: string) { const bytes = Buffer.from(value); const size = Buffer.alloc(2); size.writeUInt16BE(bytes.length); return Buffer.concat([size, bytes]); }
function tag(type: number, name: string, payload: Buffer) { return Buffer.concat([Buffer.from([type]), text(name), payload]); }
function root(...values: Buffer[]) { return tag(10, "", Buffer.concat([...values, Buffer.from([0])])); }

test("bounded NBT reader handles big-endian longs, signed coordinates and prototype-shaped names", () => {
  const x = Buffer.alloc(4); x.writeInt32BE(-1234);
  const longs = Buffer.alloc(12); longs.writeInt32BE(1); longs.writeBigUInt64BE(BigInt("0xfedcba9876543210"), 4);
  const result = parseNbt(root(tag(3, "xPos", x), tag(8, "__proto__", text("safe")), tag(12, "data", longs)));
  assert.equal(result.xPos, -1234);
  assert.equal(result.__proto__, "safe");
  assert.equal(Object.getPrototypeOf(result), null);
  assert.ok(isNbtCompound(result));
  assert.ok(isNbtLongArray(result.data));
  assert.equal(result.data.bytes.readBigUInt64BE(), BigInt("0xfedcba9876543210"));
});

test("NBT reader rejects truncation, invalid types and unbounded declared collections", () => {
  const negative = Buffer.alloc(4); negative.writeInt32BE(-1);
  const hugeList = Buffer.alloc(5); hugeList[0] = 1; hugeList.writeInt32BE(0x7fffffff, 1);
  const invalid = [Buffer.from([10, 0]), root(tag(7, "bytes", negative)), root(tag(9, "list", hugeList)), root(tag(13, "bad", Buffer.alloc(0))), Buffer.concat([root(), Buffer.from([1])])];
  for (const bytes of invalid) assert.throws(() => parseNbt(bytes), NbtParseError);
  assert.throws(() => parseNbt(Buffer.alloc(MAX_NBT_BYTES + 1)), /byte limit/);
});

test("NBT nesting is bounded independently of file size", () => {
  let nested = Buffer.from([0]);
  for (let i = 0; i < 70; i++) nested = Buffer.concat([tag(10, "nested", nested), Buffer.from([0])]);
  assert.throws(() => parseNbt(tag(10, "", nested)), /structural limit/);
});
