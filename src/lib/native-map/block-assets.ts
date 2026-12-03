import { readFile, readdir, mkdir, writeFile, rename, stat, lstat } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BlockModelResolver, resourceId, SPECIAL_TEXTURES, type TextureEntry } from "./model-resolver";
import { BIOME_COLOR_DATA_REVISION } from "./biome-color-data";

const FORMAT = 5, SIZE = 4096, TILE = 64, PAD = 4, STRIDE = TILE + PAD * 2, COLUMNS = Math.floor(SIZE / STRIDE);
const MAX_JSON = 8 * 1024 * 1024, MAX_PNG = 32 * 1024 * 1024;
// Geometry policy changes must invalidate chunk/zone/HTTP/browser caches even
// when source NBT and the prepared texture bytes have not changed.
const RENDER_POLICY = "blockcanvas-exterior-v1";
type Json = Record<string, unknown>;
export type BlockAssetManifest = {
  format: number; revision: string; minecraftVersion: string; width: number; height: number; tileSize: number; padding: number;
  textureCount: number; blockstateCount: number; defaultStateCount: number; animatedTextureCount: number; missingTextures: string[];
  /** Animated resources use the first declared frame; game entity renderers are not executed. */
  animation: "first-frame";
  biomeColorsRevision: string;
};
type Bundle = { format: number; revision: string; biomeColorsRevision: string; blockstates: [string, Json][]; defaults: [string, Record<string, string>][]; models: [string, Json][]; textures: [string, TextureEntry][]; missing: TextureEntry };
export type BlockAssets = { revision: string; atlasPng: Buffer; manifest: BlockAssetManifest; resolver: BlockModelResolver };

function cacheDirectory() { return path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || path.join(process.cwd(), ".blockcanvas-map-cache"), "assets"); }
function sourceDirectory() {
  return path.resolve(process.env.BLOCKCANVAS_MAP_ASSETS_DIR || path.join(process.cwd(), ".blockcanvas-map-cache", "assets-source", "26.3", "assets", "minecraft"));
}
async function boundedRead(file: string, limit: number) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > limit) throw new Error("Invalid map resource file");
  const bytes = await readFile(file);
  if (bytes.length > limit) throw new Error("Map resource exceeds limit");
  return bytes;
}
async function json(file: string) { return JSON.parse((await boundedRead(file, MAX_JSON)).toString("utf8")); }
function restore(bundle: Bundle, manifest: BlockAssetManifest, atlasPng: Buffer): BlockAssets {
  if (bundle.biomeColorsRevision !== BIOME_COLOR_DATA_REVISION || manifest.biomeColorsRevision !== BIOME_COLOR_DATA_REVISION) throw new Error("Map biome colors changed");
  if (bundle.format !== FORMAT || manifest.format !== FORMAT || !/^[a-f0-9]{64}$/.test(bundle.revision) || bundle.revision !== manifest.revision || !Array.isArray(bundle.blockstates) || !Array.isArray(bundle.defaults) || !Array.isArray(bundle.models) || !Array.isArray(bundle.textures) || bundle.blockstates.length > 4096 || bundle.defaults.length > 4096 || bundle.models.length > 16384 || bundle.textures.length > COLUMNS ** 2 || manifest.width !== SIZE || manifest.height !== SIZE) throw new Error("Invalid map resource bundle");
  return { revision: bundle.revision, atlasPng, manifest, resolver: new BlockModelResolver(new Map(bundle.blockstates), new Map(bundle.models), new Map(bundle.textures), bundle.missing, new Map(bundle.defaults)) };
}
async function loadPrepared(cache: string) {
  const current = await json(path.join(cache, "current.json"));
  if (typeof current.revision !== "string" || !/^[a-f0-9]{64}$/.test(current.revision)) throw new Error("Invalid map asset revision");
  const directory = path.join(cache, current.revision);
  const [bundle, manifest, atlasPng] = await Promise.all([json(path.join(directory, "models.json")), json(path.join(directory, "manifest.json")), boundedRead(path.join(directory, "atlas.png"), MAX_PNG)]);
  if (createHash("sha256").update(atlasPng).digest("hex") !== current.atlasHash) throw new Error("Invalid map texture atlas");
  return restore(bundle, manifest, atlasPng);
}
async function files(directory: string, extension: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(path.join(directory, prefix), { withFileTypes: true });
  const result: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await files(directory, extension, name));
    else if (entry.isFile() && name.endsWith(extension)) result.push(name);
    if (result.length > 16384) throw new Error("Too many map asset files");
  }
  return result.sort();
}
function texturePath(source: string, id: string) {
  const [namespace, name] = resourceId(id).split(":");
  if (namespace !== "minecraft") return null;
  return path.join(source, "textures", ...name.split("/")) + ".png";
}

/** Explicit preparation returns the base resource revision used by current.json
 * and scripts/native-map-assets.mjs. Runtime consumers use getBlockAssets()'s
 * policy-bound revision instead; changing mesh policy never rebuilds the atlas.
 */
export async function prepareBlockAssets(options: { sourceDir?: string; cacheDir?: string; minecraftVersion?: string; blockReport?: string } = {}): Promise<BlockAssets> {
  const source = path.resolve(options.sourceDir || sourceDirectory()), cache = path.resolve(options.cacheDir || cacheDirectory());
  const sourceInfo = await stat(source);
  if (!sourceInfo.isDirectory()) throw new Error("Minecraft assets are not prepared");
  const hash = createHash("sha256").update(`blockcanvas-assets-${FORMAT}-${SIZE}-${TILE}-${PAD}-${BIOME_COLOR_DATA_REVISION}`);
  const blockReport = path.resolve(options.blockReport || process.env.BLOCKCANVAS_MAP_BLOCK_REPORT || path.join(source, "..", "..", "generated", "reports", "blocks.json"));
  const reportBytes = await boundedRead(blockReport, 32 * 1024 * 1024), report = JSON.parse(reportBytes.toString("utf8"));
  hash.update(reportBytes);
  const defaults: [string, Record<string, string>][] = [];
  for (const [id, value] of Object.entries(report)) {
    const states = value && typeof value === "object" && "states" in value ? value.states : undefined;
    if (!Array.isArray(states)) throw new Error("Invalid Minecraft block registry report");
    const found = states.filter(state => state?.default === true);
    if (found.length !== 1) throw new Error("Minecraft block default state is missing");
    const properties = found[0].properties || {};
    if (typeof properties !== "object" || Array.isArray(properties) || !Object.values(properties).every(value => typeof value === "string")) throw new Error("Invalid Minecraft block defaults");
    defaults.push([resourceId(id), properties]);
  }
  const blockstates: [string, Json][] = [], models: [string, Json][] = [], requested = new Set<string>(SPECIAL_TEXTURES.map(resourceId));
  // Include every vanilla block texture, including fluids and block-entity particle surfaces.
  for (const file of await files(path.join(source, "textures", "block"), ".png")) requested.add(`minecraft:block/${file.slice(0, -4)}`);
  for (const [folder, target] of [["blockstates", blockstates], ["models", models]] as const) {
    for (const file of await files(path.join(source, folder), ".json")) {
      // Item models do not contribute world blocks; referenced parents under block/ are retained.
      if (folder === "models" && !file.startsWith("block/")) continue;
      const bytes = await boundedRead(path.join(source, folder, file), MAX_JSON), value = JSON.parse(bytes.toString("utf8"));
      hash.update(folder).update(file).update(bytes);
      target.push([resourceId(file.slice(0, -5)), value]);
      if (value.textures && typeof value.textures === "object") for (const ref of Object.values(value.textures)) {
        const id = typeof ref === "string" ? ref : ref && typeof ref === "object" && "sprite" in ref ? ref.sprite : undefined;
        if (typeof id === "string" && !id.startsWith("#")) requested.add(resourceId(id));
      }
    }
  }
  if (requested.size + 1 > COLUMNS ** 2) throw new Error("Minecraft texture atlas capacity exceeded");
  const { default: sharp } = await import("sharp");
  const atlas = Buffer.alloc(SIZE * SIZE * 4), textureEntries: [string, TextureEntry][] = [], missingTextures: string[] = [];
  let animatedTextureCount = 0, slot = 0;
  function put(id: string, pixels: Buffer, opaque: boolean) {
    const left = (slot % COLUMNS) * STRIDE + PAD, top = Math.floor(slot / COLUMNS) * STRIDE + PAD;
    // Edge extrusion preserves cutouts and prevents adjacent materials bleeding through mipmaps.
    for (let y = -PAD; y < TILE + PAD; y++) for (let x = -PAD; x < TILE + PAD; x++) {
      const from = (Math.max(0, Math.min(TILE - 1, y)) * TILE + Math.max(0, Math.min(TILE - 1, x))) * 4;
      pixels.copy(atlas, ((top + y) * SIZE + left + x) * 4, from, from + 4);
    }
    const value: TextureEntry = { atlas: [left / SIZE, top / SIZE, TILE / SIZE, TILE / SIZE], opaque };
    textureEntries.push([id, value]); slot++; return value;
  }
  const checker = Buffer.alloc(TILE * TILE * 4);
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) { const i = (y * TILE + x) * 4, magenta = ((x >>> 4) + (y >>> 4)) % 2 === 0; checker[i] = checker[i + 2] = magenta ? 255 : 24; checker[i + 3] = 255; }
  const missing = put("minecraft:missingno", checker, true);
  for (const id of [...requested].sort()) {
    if (id === "minecraft:missingno") continue;
    const file = texturePath(source, id);
    if (!file) { missingTextures.push(id); continue; }
    let bytes: Buffer;
    try { bytes = await boundedRead(file, MAX_PNG); } catch { missingTextures.push(id); continue; }
    hash.update(id).update(bytes);
    const metadata = await sharp(bytes, { limitInputPixels: 16_777_216 }).metadata();
    const width = metadata.width || 0, height = metadata.height || 0;
    if (!width || !height || width > 4096 || height > 16384) throw new Error("Invalid Minecraft texture size");
    let frameWidth = width, frameHeight = height, frameIndex = 0;
    try {
      const animation = (await json(file + ".mcmeta")).animation;
      if (animation && typeof animation === "object") {
        frameWidth = Number.isInteger(animation.width) && animation.width > 0 ? animation.width : width;
        frameHeight = Number.isInteger(animation.height) && animation.height > 0 ? animation.height : Math.min(width, height);
        const first = Array.isArray(animation.frames) ? animation.frames[0] : 0;
        frameIndex = typeof first === "number" ? first : first?.index || 0;
        animatedTextureCount++;
        hash.update(JSON.stringify(animation));
      }
    } catch { /* Ordinary static textures have no mcmeta. */ }
    if (frameWidth > width || frameHeight > height || !Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= Math.floor(width / frameWidth) * Math.floor(height / frameHeight)) throw new Error("Invalid animated texture frame");
    const left = frameIndex % Math.floor(width / frameWidth) * frameWidth, top = Math.floor(frameIndex / Math.floor(width / frameWidth)) * frameHeight;
    const pixels = await sharp(bytes, { limitInputPixels: 16_777_216 }).extract({ left, top, width: frameWidth, height: frameHeight }).resize(TILE, TILE, { kernel: "nearest", fit: "fill" }).ensureAlpha().raw().toBuffer();
    let opaque = true; for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) { opaque = false; break; }
    put(id, pixels, opaque);
  }
  const revision = hash.digest("hex"), atlasPng = await sharp(atlas, { raw: { width: SIZE, height: SIZE, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer();
  const manifest: BlockAssetManifest = { format: FORMAT, revision, minecraftVersion: options.minecraftVersion || "26.3", width: SIZE, height: SIZE, tileSize: TILE, padding: PAD, textureCount: slot, blockstateCount: blockstates.length, defaultStateCount: defaults.length, animatedTextureCount, missingTextures, animation: "first-frame", biomeColorsRevision: BIOME_COLOR_DATA_REVISION };
  const bundle: Bundle = { format: FORMAT, revision, blockstates, defaults, models, textures: textureEntries, missing, biomeColorsRevision: BIOME_COLOR_DATA_REVISION };
  const directory = path.join(cache, revision); await mkdir(directory, { recursive: true });
  // Immutable revision paths make concurrent worker starts harmless; current.json publishes last.
  const write = async (file: string, bytes: string | Buffer) => { const temporary = `${file}.${randomUUID()}.tmp`; await writeFile(temporary, bytes); await rename(temporary, file); };
  await write(path.join(directory, "models.json"), JSON.stringify(bundle));
  await write(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  await write(path.join(directory, "atlas.png"), atlasPng);
  await write(path.join(cache, "current.json"), JSON.stringify({ revision, atlasHash: createHash("sha256").update(atlasPng).digest("hex") }));
  return restore(bundle, manifest, atlasPng);
}

let loaded: Promise<BlockAssets> | undefined;
/** Prepared resources are immutable for one server process; restart after an explicit asset refresh. */
export function getBlockAssets(): Promise<BlockAssets> {
  return loaded ||= loadPrepared(cacheDirectory()).catch(() => prepareBlockAssets()).then(assets => {
    // Wrap exactly once at the runtime boundary, preserving the shared resolver
    // and PNG buffer without rewriting the immutable prepared resource bundle.
    const revision = createHash("sha256").update(RENDER_POLICY).update("\0").update(assets.revision).digest("hex");
    return { ...assets, revision, manifest: { ...assets.manifest, revision } };
  }).catch(error => { loaded = undefined; throw error; });
}
