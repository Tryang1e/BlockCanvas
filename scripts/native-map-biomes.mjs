// Explicit offline extraction of color facts from the locally installed official client.
// This does not open worlds, connect to Minecraft, or change prepared map caches.
import { open, lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';
const root = path.resolve(import.meta.dirname, '..');
const jar = path.join(root, '.blockcanvas-map-cache/assets-source/26.3/client.jar');
const output = path.join(root, 'src/lib/native-map/biome-color-data.ts');
const verify = process.argv.includes('--verify');
assert.ok(process.argv.slice(2).every(value => value === '--verify'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const info = await lstat(jar); assert.ok(info.isFile() && !info.isSymbolicLink() && info.size < 1024 ** 3);
const file = await open(jar, 'r');
async function bytes(offset, length) {
  assert.ok(Number.isSafeInteger(offset) && offset >= 0 && length > 0 && length <= 8 * 1024 ** 2 && offset + length <= info.size);
  const result = Buffer.alloc(length); assert.equal((await file.read(result, 0, length, offset)).bytesRead, length); return result;
}
try {
  const tail = await bytes(Math.max(0, info.size - 65557), Math.min(info.size, 65557));
  let end = tail.length - 22;
  while (end >= 0 && (tail.readUInt32LE(end) !== 0x06054b50 || end + 22 + tail.readUInt16LE(end + 20) !== tail.length)) end--;
  assert.ok(end >= 0); assert.equal(tail.readUInt16LE(end + 4), 0); assert.equal(tail.readUInt16LE(end + 6), 0);
  const count = tail.readUInt16LE(end + 10), central = await bytes(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
  assert.ok(count < 65535); const entries = new Map(); let offset = 0;
  for (let index = 0; index < count; index++) {
    assert.equal(central.readUInt32LE(offset), 0x02014b50);
    const nameLength = central.readUInt16LE(offset + 28), extra = central.readUInt16LE(offset + 30), comment = central.readUInt16LE(offset + 32);
    const name = central.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (/^data\/minecraft\/worldgen\/biome\/[a-z0-9_]+\.json$/.test(name) || /^assets\/minecraft\/textures\/colormap\/(grass|foliage|dry_foliage)\.png$/.test(name)) {
      assert.ok(!entries.has(name)); entries.set(name, { flags: central.readUInt16LE(offset + 8), method: central.readUInt16LE(offset + 10), compressed: central.readUInt32LE(offset + 20), size: central.readUInt32LE(offset + 24), offset: central.readUInt32LE(offset + 42) });
    }
    offset += 46 + nameLength + extra + comment;
  }
  assert.equal(offset, central.length); assert.equal(entries.size, 70, 'Expected 67 biome definitions and three colormaps from 26.3');
  const extracted = new Map(), inputs = [];
  for (const [name, entry] of [...entries].sort(([a], [b]) => a < b ? -1 : 1)) {
    assert.equal(entry.flags & 1, 0); assert.ok([0, 8].includes(entry.method)); assert.ok(entry.compressed > 0 && entry.compressed <= 131072 && entry.size <= 131072);
    const header = await bytes(entry.offset, 30); assert.equal(header.readUInt32LE(0), 0x04034b50);
    const raw = await bytes(entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.compressed);
    const body = entry.method === 8 ? inflateRawSync(raw, { maxOutputLength: 131072 }) : raw;
    assert.equal(body.length, entry.size); extracted.set(name, body); inputs.push({ path: name, sha256: sha(body) });
  }
  const maps = {};
  for (const name of ['grass', 'foliage', 'dry_foliage']) {
    const { data, info } = await sharp(extracted.get(`assets/minecraft/textures/colormap/${name}.png`), { limitInputPixels: 65536 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 256); assert.equal(info.height, 256); assert.equal(info.channels, 3); maps[name] = data;
  }
  const color = value => { if (typeof value === 'string' && /^#[a-fA-F0-9]{6}$/.test(value)) return Number.parseInt(value.slice(1), 16); assert.ok(Number.isInteger(value) && value >= 0 && value <= 0xffffff); return value; };
  const rows = [];
  for (const [name, data] of extracted) {
    if (!name.endsWith('.json')) continue;
    const biome = JSON.parse(data), effects = biome.effects; assert.ok(effects);
    const temperature = Math.max(0, Math.min(1, Math.fround(biome.temperature))), humidity = Math.max(0, Math.min(1, Math.fround(biome.downfall)));
    assert.ok(Number.isFinite(temperature) && Number.isFinite(humidity));
    const x = Math.trunc((1 - temperature) * 255), z = Math.trunc((1 - humidity * temperature) * 255), pixel = (x + z * 256) * 3;
    const lookup = kind => { const map = maps[kind]; return (map[pixel] << 16) | (map[pixel + 1] << 8) | map[pixel + 2]; };
    const modifier = effects.grass_color_modifier ?? 'none'; assert.ok(['none', 'dark_forest', 'swamp'].includes(modifier));
    let grass = effects.grass_color === undefined ? lookup('grass') : color(effects.grass_color);
    if (modifier === 'dark_forest') grass = ((grass & 0xfefefe) + 0x28340a) >> 1;
    rows.push([`minecraft:${path.basename(name, '.json')}`, grass, effects.foliage_color === undefined ? lookup('foliage') : color(effects.foliage_color),
      effects.dry_foliage_color === undefined ? lookup('dry_foliage') : color(effects.dry_foliage_color), color(effects.water_color), modifier === 'swamp']);
  }
  const provenance = { minecraftVersion: '26.3', algorithm: 'quart-biome-tints-1', entries: inputs };
  const revision = sha(JSON.stringify({ provenance, rows }));
  const text = `// Generated by scripts/native-map-biomes.mjs from official 26.3 biome definitions and colormaps.\n// [id, grassRGB, foliageRGB, dryFoliageRGB, waterRGB, swampGrassModifier]\nexport const BIOME_COLOR_DATA_REVISION = ${JSON.stringify(revision)};\nexport const BIOME_COLOR_DATA = ${JSON.stringify(rows, null, 2)} as const;\n`;
  if (verify) assert.equal(await readFile(output, 'utf8'), text); else await writeFile(output, text);
  console.log(JSON.stringify({ ok: true, verify, biomes: rows.length, inputs: inputs.length, revision, bytes: Buffer.byteLength(text) }));
} finally { await file.close(); }
