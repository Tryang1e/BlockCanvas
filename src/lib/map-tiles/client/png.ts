/**
 * Minimal PNG codec for map images: 8-bit RGBA (colour type 6) or RGB (2), non-interlaced.
 *
 * Values are stored and returned exactly, with no colour management or alpha conversion. That lets
 * the map keep premultiplied RGBA in a PNG container (LOD images) and read the block atlas without
 * the canvas round trip, which rounds semi-transparent texels when it premultiplies and back.
 * The zlib codec comes from the caller: Node passes zlib.deflateSync / inflateSync, browsers
 * DecompressionStream("deflate").
 */
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type PngInfo = { width: number; height: number; channels: 3 | 4; data: Uint8Array };

/**
 * Encodes RGBA pixels. `bottomUp`: rows are stored bottom row first (texture order); the PNG gets
 * them top-down. Rows are left unfiltered: map images are flat-coloured faces on a transparent
 * background whose edges move two texels per row, which deflate matches across rows by itself.
 * Measured on 600 tile images: 1.0 KB unfiltered vs 1.6 KB with per-row adaptive filters (libpng
 * likewise 1.7 KB; lossless WebP would be 0.7 KB but needs a browser decode that keeps values exact).
 */
export function encodePng(pixels: Uint8Array, width: number, height: number, deflate: (data: Uint8Array) => Uint8Array, bottomUp = false): Uint8Array {
  if (width < 1 || height < 1 || pixels.length !== width * height * 4) throw new Error("PNG pixel buffer does not match its size");
  const stride = width * 4, filtered = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = (bottomUp ? height - 1 - y : y) * stride;
    filtered.set(pixels.subarray(row, row + stride), y * (stride + 1) + 1); // filter type 0
  }
  const idat = deflate(filtered);
  const out = new Uint8Array(8 + 25 + 12 + idat.length + 12);
  const view = new DataView(out.buffer);
  out.set(SIGNATURE, 0);
  let at = 8;
  const chunk = (type: string, body: (offset: number) => number) => {
    const start = at + 4;
    for (let i = 0; i < 4; i++) out[start + i] = type.charCodeAt(i);
    const length = body(start + 4);
    view.setUint32(at, length);
    view.setUint32(start + 4 + length, crc32(out, start, start + 4 + length));
    at = start + 4 + length + 4;
  };
  chunk("IHDR", offset => {
    view.setUint32(offset, width); view.setUint32(offset + 4, height);
    out[offset + 8] = 8; out[offset + 9] = 6; out[offset + 10] = 0; out[offset + 11] = 0; out[offset + 12] = 0;
    return 13;
  });
  chunk("IDAT", offset => { out.set(idat, offset); return idat.length; });
  chunk("IEND", () => 0);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Header and concatenated (still compressed) image data of a PNG; throws on anything unsupported. */
export function readPng(bytes: Uint8Array): PngInfo {
  if (bytes.length < 8 + 25 + 12 || SIGNATURE.some((value, i) => bytes[i] !== value)) throw new Error("Not a PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8, width = 0, height = 0, channels: 3 | 4 = 4, ended = false;
  const parts: Uint8Array[] = [];
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at), type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const start = at + 8, end = start + length;
    if (end + 4 > bytes.length) throw new Error("Truncated PNG chunk");
    if (at === 8) {
      if (type !== "IHDR" || length !== 13) throw new Error("PNG must start with IHDR");
      width = view.getUint32(start); height = view.getUint32(start + 4);
      const depth = bytes[start + 8], colour = bytes[start + 9];
      if (depth !== 8 || (colour !== 6 && colour !== 2) || bytes[start + 10] || bytes[start + 11] || bytes[start + 12]) throw new Error("Unsupported PNG format");
      if (!width || !height || width > 16384 || height > 16384) throw new Error("Unsupported PNG size");
      channels = colour === 6 ? 4 : 3;
    } else if (type === "IDAT") parts.push(bytes.subarray(start, end));
    else if (type === "IEND") { ended = true; break; }
    at = end + 4;
  }
  if (!ended || !parts.length) throw new Error("Incomplete PNG");
  let data = parts[0];
  if (parts.length > 1) {
    data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { data.set(part, offset); offset += part.length; }
  }
  return { width, height, channels, data };
}

/**
 * Reverses the row filters of inflated PNG data into RGBA pixels (RGB gets alpha 255).
 * `bottomUp`: the output's first row is the image's bottom row (texture order).
 */
export function unfilterPng(info: PngInfo, inflated: Uint8Array, bottomUp = false): Uint8Array {
  const { width, height, channels } = info, stride = width * channels;
  if (inflated.length !== (stride + 1) * height) throw new Error("PNG data does not match its size");
  const rows = new Uint8Array(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    const type = inflated[i++], row = y * stride, prev = row - stride;
    switch (type) {
      case 0: for (let x = 0; x < stride; x++) rows[row + x] = inflated[i++]; break;
      case 1: for (let x = 0; x < stride; x++) rows[row + x] = inflated[i++] + (x >= channels ? rows[row + x - channels] : 0); break;
      case 2: for (let x = 0; x < stride; x++) rows[row + x] = inflated[i++] + (y ? rows[prev + x] : 0); break;
      case 3: for (let x = 0; x < stride; x++) rows[row + x] = inflated[i++] + (((x >= channels ? rows[row + x - channels] : 0) + (y ? rows[prev + x] : 0)) >> 1); break;
      case 4: for (let x = 0; x < stride; x++) {
        const a = x >= channels ? rows[row + x - channels] : 0, b = y ? rows[prev + x] : 0, c = x >= channels && y ? rows[prev + x - channels] : 0;
        rows[row + x] = inflated[i++] + paeth(a, b, c);
      } break;
      default: throw new Error("Invalid PNG filter");
    }
  }
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const src = y * stride, dst = (bottomUp ? height - 1 - y : y) * width * 4;
    if (channels === 4) out.set(rows.subarray(src, src + stride), dst);
    else for (let x = 0; x < width; x++) { out[dst + x * 4] = rows[src + x * 3]; out[dst + x * 4 + 1] = rows[src + x * 3 + 1]; out[dst + x * 4 + 2] = rows[src + x * 3 + 2]; out[dst + x * 4 + 3] = 255; }
  }
  return out;
}
