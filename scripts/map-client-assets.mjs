// Builds the browser-side block model registry and 16px texture atlas for the tile renderer.
//
// Read-only inputs: the prepared official 26.3 model bundle (.blockcanvas-map-cache/assets) and the
// data-generator block report. Output (<tilesRoot>/client/): registry-<hash>.json, atlas-<hash>.png
// and client.json naming the current pair. Files are content-addressed, so they can be cached forever.
//
// Registry format 2 (kept small: geometry and materials are deduplicated separately):
//   geometries[g]  flat list of faces, 21 ints each: 4 corners xyz (block units x256),
//                  4 corner uv (texture units x256), cull direction (-1 | index into `directions`)
//   models[m]      [g, mat0, mat1, ...] one material per face of geometry g, optionally followed by an
//                  array of fixed RGB tints (only when some face uses tint 5)
//   material       atlasCell | tint << 12 | alpha << 15 | emissive(0..15) << 17 | shade << 21
//                  tint: 0 none, 1 grass, 2 foliage, 3 dry_foliage, 4 water, 5 fixed; alpha: 0 opaque, 1 cutout, 2 blend
//                  shade: 0 by the face direction, 1 none (model shade:false), 2..7 like an up, down, north, south,
//                  west, east face (26.3 shade_direction_override: crossed plants shade like tops). Readers that
//                  predate it ignore these bits.
//   states         canonical state string -> model index; unknownModel for anything else
//   biomes         biome id -> [grassRGB, foliageRGB, dryFoliageRGB, waterRGB], plus a 5th entry 1 when
//                  grass takes the swamp noise colours (swamp, mangrove_swamp; client/biome-colors.ts)
//
// Run: tools/node-v24.22.1/node.exe --experimental-transform-types \
//        --import ./scripts/native-map-register.mjs scripts/map-client-assets.mjs [tilesRoot]
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { BlockModelResolver } from "../src/lib/native-map/model-resolver.ts";
import { BIOME_COLOR_DATA } from "../src/lib/native-map/biome-color-data.ts";

// The prepared 4096^2 atlas stores 16px textures upscaled 4x in 72px cells (64px + 4px padding);
// a nearest 1/4 downscale restores the exact 16px textures in 18px cells.
const ATLAS_SIZE = 1024, CELL_STRIDE = 18, CELL_SIZE = 16, CELL_COLUMNS = 56;
const DIRS = ["up", "down", "north", "south", "west", "east"]; // index = face-mask bit in BCT1 records
const TINT = { grass: 1, foliage: 2, dry_foliage: 3, water: 4 };
const SHADE = { none: 1, up: 2, down: 3, north: 4, south: 5, west: 6, east: 7 };
// Faces of these blocks are blended (partially transparent textures); other non-opaque textures are cut out.
const TRANSLUCENT = /(^water$|^bubble_column$|stained_glass|^tinted_glass$|^ice$|^frosted_ice$|^slime_block$|^honey_block$|^nether_portal$)/;

const root = process.cwd();
const cache = path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || path.join(root, ".blockcanvas-map-cache"));
const tilesRoot = path.resolve(process.argv[2] || process.env.BLOCKCANVAS_MAP_TILES_DIR || path.join(cache, "tiles-v2"));
const reportFile = path.resolve(process.env.BLOCKCANVAS_MAP_BLOCK_REPORT || path.join(cache, "assets-source", "26.3", "generated", "reports", "blocks.json"));

const current = JSON.parse(await readFile(path.join(cache, "assets", "current.json"), "utf8"));
if (typeof current.revision !== "string" || !/^[a-f0-9]{64}$/.test(current.revision)) throw new Error("Prepared map assets are missing; run scripts/native-map-assets.mjs first");
const bundleDir = path.join(cache, "assets", current.revision);
const bundle = JSON.parse(await readFile(path.join(bundleDir, "models.json"), "utf8"));
const resolver = new BlockModelResolver(new Map(bundle.blockstates), new Map(bundle.models), new Map(bundle.textures), bundle.missing, new Map(bundle.defaults));
const opaqueByAtlas = new Map(bundle.textures.map(([, entry]) => [entry.atlas.join(","), entry.opaque]));
const report = JSON.parse(await readFile(reportFile, "utf8"));

const canonical = (name, props) => {
  const keys = Object.keys(props).sort();
  return keys.length ? `${name}[${keys.map(key => `${key}=${props[key]}`).join(",")}]` : name;
};

function cellOf(rect) {
  const [x, y, w, h] = rect.map(v => Math.round(v * ATLAS_SIZE));
  const col = (x - 1) / CELL_STRIDE, row = (y - 1) / CELL_STRIDE;
  if (w !== CELL_SIZE || h !== CELL_SIZE || !Number.isInteger(col) || !Number.isInteger(row) || col >= CELL_COLUMNS) throw new Error(`Unexpected atlas rect ${rect}`);
  return row * CELL_COLUMNS + col;
}

const geometries = [], geometryIndex = new Map(), models = [], modelIndex = new Map(), states = {};
const intern = (list, index, value) => {
  const key = JSON.stringify(value);
  let at = index.get(key);
  if (at === undefined) { at = list.length; list.push(value); index.set(key, at); }
  return at;
};

function encodeModel(faces, short) {
  const geometry = [], materials = [], fixed = [];
  let anyFixed = false;
  for (const face of faces) {
    geometry.push(...face.positions.map(v => Math.round(v * 256)), ...face.uv.map(v => Math.round(v * 256)), face.cullface ? DIRS.indexOf(face.cullface) : -1);
    const opaque = opaqueByAtlas.get(face.atlas.join(",")) === true;
    const alpha = TRANSLUCENT.test(short) ? 2 : opaque ? 0 : 1;
    let tint = 0, rgb = 0;
    if (face.biomeTint) tint = TINT[face.biomeTint] ?? 0;
    else if (face.tint.some(v => Math.abs(v - 1) > 1e-6)) { tint = 5; anyFixed = true; rgb = (Math.round(face.tint[0] * 255) << 16) | (Math.round(face.tint[1] * 255) << 8) | Math.round(face.tint[2] * 255); }
    const emissive = Math.max(0, Math.min(15, Math.round((face.emissive || 0) * 15)));
    materials.push(cellOf(face.atlas) | (tint << 12) | (alpha << 15) | (emissive << 17) | ((face.shade ? SHADE[face.shade] : 0) << 21));
    fixed.push(rgb);
  }
  const g = intern(geometries, geometryIndex, geometry);
  return intern(models, modelIndex, anyFixed ? [g, ...materials, fixed] : [g, ...materials]);
}

const unknownModel = encodeModel(resolver.resolve("blockcanvas:unknown_block", {}).faces, "unknown");
let stateCount = 0;
for (const [name, value] of Object.entries(report)) {
  const short = name.slice(name.indexOf(":") + 1);
  for (const state of value.states) {
    const props = state.properties || {};
    states[canonical(name, props)] = encodeModel(resolver.resolve(name, props).faces, short);
    stateCount++;
  }
}
const biomes = Object.fromEntries(BIOME_COLOR_DATA.map(([id, grass, foliage, dry, water, swamp]) => [id, swamp ? [grass, foliage, dry, water, 1] : [grass, foliage, dry, water]]));
const registry = {
  format: 2, assetsRevision: current.revision, atlasSize: ATLAS_SIZE, cellStride: CELL_STRIDE, cellSize: CELL_SIZE, cellColumns: CELL_COLUMNS,
  directions: DIRS, unknownModel, geometries, models, states, biomes,
};
const registryJson = JSON.stringify(registry);
const registryHash = createHash("sha256").update(registryJson).digest("hex").slice(0, 16);

const { default: sharp } = await import("sharp");
const atlas = await sharp(await readFile(path.join(bundleDir, "atlas.png"))).resize(ATLAS_SIZE, ATLAS_SIZE, { kernel: "nearest" }).png({ compressionLevel: 9 }).toBuffer();
const atlasHash = createHash("sha256").update(atlas).digest("hex").slice(0, 16);

const outDir = path.join(tilesRoot, "client");
await mkdir(outDir, { recursive: true });
const publish = async (file, bytes) => { const target = path.join(outDir, file); await writeFile(`${target}.tmp`, bytes); await rename(`${target}.tmp`, target); };
await publish(`registry-${registryHash}.json`, registryJson);
await publish(`atlas-${atlasHash}.png`, atlas);
const manifest = { format: 2, registry: `registry-${registryHash}.json`, atlas: `atlas-${atlasHash}.png`, atlasSize: ATLAS_SIZE, registryHash, atlasHash, generatedAt: new Date().toISOString() };
await publish("client.json", JSON.stringify(manifest));
console.log(JSON.stringify({ ...manifest, outDir, states: stateCount, geometries: geometries.length, models: models.length, registryBytes: registryJson.length, atlasBytes: atlas.length }));
