/**
 * Per-face light of tile version 2 (native/map-extract/README.md): the records whose open faces are not all lit
 * alike, each with the light (sky << 4 | block) of every open face in face-mask bit order. Every face of an
 * unlisted record, and a face that is not open, takes the record's own light.
 */
export type FaceLights = {
  /** Listed record indices (column order), ascending. */
  records: Uint32Array;
  /** Where each listed record's lights start in `lights`. */
  start: Uint32Array;
  lights: Uint8Array;
};

/** Open faces below each bit of a 6-bit face mask: the position of a face's light in its record's list. */
const POPCOUNT = Uint8Array.from({ length: 64 }, (_, mask) => { let n = 0; for (let m = mask; m; m &= m - 1) n++; return n; });

/**
 * Reads the list at `offset`: an entry count, then per entry a gap from the previous listed record (varints)
 * and that record's lights. `mask(record)` gives a record's face mask (`total` records). Throws on damage.
 */
export function readFaceLights(bytes: Uint8Array, offset: number, total: number, mask: (record: number) => number): { lights: FaceLights | null; end: number } {
  let o = offset;
  const varint = () => {
    let value = 0, shift = 0, byte;
    do {
      if (o >= bytes.length || shift > 28) throw new RangeError("Truncated face lights");
      byte = bytes[o++]; value += (byte & 127) * 2 ** shift; shift += 7;
    } while (byte & 128);
    return value;
  };
  const count = varint();
  if (!count) return { lights: null, end: o };
  if (count > total) throw new RangeError("Face lights list more records than the tile has");
  const records = new Uint32Array(count), start = new Uint32Array(count), parts: Uint8Array[] = [];
  let record = -1, length = 0;
  for (let e = 0; e < count; e++) {
    record += varint() + 1;
    if (record >= total) throw new RangeError("Face light of a record the tile does not have");
    const n = POPCOUNT[mask(record) & 63];
    if (!n) throw new RangeError("Face light of a record with no open face");
    if (o + n > bytes.length) throw new RangeError("Truncated face lights");
    records[e] = record; start[e] = length;
    parts.push(bytes.subarray(o, o + n)); o += n; length += n;
  }
  const lights = new Uint8Array(length);
  for (let e = 0; e < count; e++) lights.set(parts[e], start[e]);
  return { lights: { records, start, lights }, end: o };
}

/** Light of face `bit` (face-mask bit, 0..5) of listed entry `entry` whose record has face mask `mask`; -1 when that face is not open. */
export function faceLightAt(list: FaceLights, entry: number, mask: number, bit: number): number {
  if (!(mask & (1 << bit))) return -1;
  return list.lights[list.start[entry] + POPCOUNT[mask & ((1 << bit) - 1)]];
}
