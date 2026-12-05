/** A bounded reader for Java Edition's big-endian, named NBT compounds. */
export interface NbtLongArray { kind: "long-array"; bytes: Buffer }
export interface NbtIntArray { kind: "int-array"; bytes: Buffer }
export interface NbtCompound { [key: string]: NbtValue }
export type NbtValue = number | bigint | string | Buffer | NbtLongArray | NbtIntArray | NbtCompound | NbtValue[];

export class NbtParseError extends Error {
  constructor(message: string) { super(message); this.name = "NbtParseError"; }
}

export const MAX_NBT_BYTES = 16 * 1024 * 1024;
const MAX_NODES = 250_000;
const MAX_DEPTH = 64;

export function isNbtCompound(value: NbtValue | undefined): value is NbtCompound {
  return !!value && typeof value === "object" && !Array.isArray(value) && !Buffer.isBuffer(value)
    && !("kind" in value && (value.kind === "long-array" || value.kind === "int-array"));
}

export function isNbtLongArray(value: NbtValue | undefined): value is NbtLongArray {
  return !!value && typeof value === "object" && "kind" in value && value.kind === "long-array"
    && "bytes" in value && Buffer.isBuffer(value.bytes);
}

export function parseNbt(bytes: Buffer): NbtCompound {
  if (bytes.length > MAX_NBT_BYTES) throw new NbtParseError("NBT exceeds the byte limit");
  let offset = 0;
  let nodes = 0;
  function take(length: number) {
    if (!Number.isSafeInteger(length) || length < 0 || length > bytes.length - offset) {
      throw new NbtParseError("NBT is truncated or has an invalid length");
    }
    const start = offset;
    offset += length;
    return start;
  }
  function u8() { return bytes.readUInt8(take(1)); }
  function i32() { return bytes.readInt32BE(take(4)); }
  function string() {
    const length = bytes.readUInt16BE(take(2));
    const start = take(length);
    return bytes.toString("utf8", start, start + length);
  }
  function payload(type: number, depth: number): NbtValue {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new NbtParseError("NBT exceeds the structural limit");
    switch (type) {
      case 1: return bytes.readInt8(take(1));
      case 2: return bytes.readInt16BE(take(2));
      case 3: return i32();
      case 4: return bytes.readBigInt64BE(take(8));
      case 5: return bytes.readFloatBE(take(4));
      case 6: return bytes.readDoubleBE(take(8));
      case 7: {
        const length = i32();
        const start = take(length);
        return bytes.subarray(start, start + length);
      }
      case 8: return string();
      case 9: {
        const itemType = u8();
        const length = i32();
        if (length < 0 || length > MAX_NODES - nodes || itemType > 12 || (itemType === 0 && length > 0)) {
          throw new NbtParseError("NBT list has an invalid type or length");
        }
        const list: NbtValue[] = [];
        for (let index = 0; index < length; index++) list.push(payload(itemType, depth + 1));
        return list;
      }
      case 10: {
        const compound: NbtCompound = Object.create(null);
        for (;;) {
          const tag = u8();
          if (tag === 0) return compound;
          const name = string();
          compound[name] = payload(tag, depth + 1);
        }
      }
      case 11:
      case 12: {
        const length = i32();
        if (length < 0) throw new NbtParseError("NBT array has a negative length");
        const byteLength = length * (type === 11 ? 4 : 8);
        const start = take(byteLength);
        return { kind: type === 11 ? "int-array" : "long-array", bytes: bytes.subarray(start, start + byteLength) };
      }
      default: throw new NbtParseError("NBT contains an unsupported tag");
    }
  }
  if (u8() !== 10) throw new NbtParseError("NBT root must be a compound");
  string();
  const root = payload(10, 0) as NbtCompound;
  if (offset !== bytes.length) throw new NbtParseError("NBT has trailing bytes");
  return root;
}
