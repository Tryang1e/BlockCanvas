// Builds the block-state registry used by the tile extractor (native/map-extract).
//
// Read-only inputs: the prepared official 26.3 model bundle (.blockcanvas-map-cache/assets)
// and the server data-generator block report. Output: one JSON file with, per global state id,
// the canonical state string, culling flags, cull group and an approximate top colour.
//
// Run: tools/node-v24.22.1/node.exe --experimental-transform-types \
//        --import ./scripts/native-map-register.mjs scripts/map-extract-registry.mjs [outDir]
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { BlockModelResolver } from "../src/lib/native-map/model-resolver.ts";
import { blockColor } from "../src/lib/native-map/colors.ts";

export const FLAG = { OCCLUDING: 1, EMPTY: 2, FLUID: 4, WATERLOGGED: 8, LEAVES: 16, FALLBACK: 32, UNKNOWN: 128 };

const root = process.cwd();
const cache = path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || path.join(root, ".blockcanvas-map-cache"));
const outDir = path.resolve(process.argv[2] || path.join(cache, "tiles-v1"));
const reportFile = path.resolve(process.env.BLOCKCANVAS_MAP_BLOCK_REPORT || path.join(cache, "assets-source", "26.3", "generated", "reports", "blocks.json"));

const current = JSON.parse(await readFile(path.join(cache, "assets", "current.json"), "utf8"));
if (typeof current.revision !== "string" || !/^[a-f0-9]{64}$/.test(current.revision)) throw new Error("Prepared map assets are missing; run scripts/native-map-assets.mjs first");
const bundle = JSON.parse(await readFile(path.join(cache, "assets", current.revision, "models.json"), "utf8"));
const resolver = new BlockModelResolver(new Map(bundle.blockstates), new Map(bundle.models), new Map(bundle.textures), bundle.missing, new Map(bundle.defaults));

const reportBytes = await readFile(reportFile);
const report = JSON.parse(reportBytes.toString("utf8"));

// The shared resolver only calls a model "occluding" when it has exactly six faces, so grass_block
// (base cube + tinted side overlays) and similar overlay blocks would leak light/visibility.
// Here a state occludes when each of the six directions has a full-square boundary face with an
// opaque texture; extra overlay faces are ignored.
const opaqueByAtlas = new Map();
for (const [, entry] of bundle.textures) opaqueByAtlas.set(entry.atlas.join(","), entry.opaque);
const AXIS_DIRS = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]];
const near = (a, b) => Math.abs(a - b) < 1e-4;
function fullOpaqueCube(faces) {
  return AXIS_DIRS.every(([axis, sign]) => faces.some(face => {
    if (!near(face.normal[axis], sign) || face.positions.length !== 12) return false;
    if (opaqueByAtlas.get(face.atlas.join(",")) !== true) return false;
    const plane = sign > 0 ? 1 : 0, others = [0, 1, 2].filter(other => other !== axis);
    for (let corner = 0; corner < 4; corner++) if (!near(face.positions[corner * 3 + axis], plane)) return false;
    return others.every(other => {
      const values = [0, 1, 2, 3].map(corner => face.positions[corner * 3 + other]);
      return near(Math.min(...values), 0) && near(Math.max(...values), 1);
    });
  }));
}

// Faces between two cells of the same group are hidden (vanilla glass/fluids; leaves as a map simplification).
const CULL_SAME = new Set(["glass", "tinted_glass", "ice", "frosted_ice", "slime_block", "honey_block", "powder_snow"]);
const canonical = (name, props) => {
  const keys = Object.keys(props).sort();
  return keys.length ? `${name}[${keys.map(key => `${key}=${props[key]}`).join(",")}]` : name;
};

let maxId = 0;
for (const value of Object.values(report)) for (const state of value.states) maxId = Math.max(maxId, state.id);
if (maxId >= 65535) throw new Error("State ids exceed u16");
const count = maxId + 1;
const states = new Array(count).fill("");
const flags = new Uint8Array(count), groups = new Uint16Array(count), colors = new Uint32Array(count).fill(0xffffffff);
const defaults = {};
const groupIds = new Map([["water", 1], ["lava", 2]]);
const stats = { blocks: 0, states: 0, occluding: 0, empty: 0, fallback: 0 };

for (const [name, value] of Object.entries(report)) {
  stats.blocks++;
  const short = name.slice(name.indexOf(":") + 1);
  const fallbackColor = blockColor(short);
  for (const state of value.states) {
    const props = state.properties || {};
    if (state.default) defaults[name] = props;
    const model = resolver.resolve(name, props);
    let flag = 0;
    if (!model.fallback && (model.occluding || fullOpaqueCube(model.faces))) flag |= FLAG.OCCLUDING;
    if (model.invisible) flag |= FLAG.EMPTY;
    if (short === "water" || short === "lava" || short === "bubble_column") flag |= FLAG.FLUID;
    if (props.waterlogged === "true") flag |= FLAG.WATERLOGGED;
    if (short.endsWith("_leaves")) flag |= FLAG.LEAVES;
    if (model.fallback) flag |= FLAG.FALLBACK;
    let group = 0;
    if (short === "water" || short === "bubble_column") group = 1;
    else if (short === "lava") group = 2;
    else if (CULL_SAME.has(short) || short.endsWith("_stained_glass") || short.endsWith("_leaves")) {
      group = groupIds.get(short) ?? groupIds.size + 1;
      groupIds.set(short, group);
    }
    states[state.id] = canonical(name, props);
    flags[state.id] = flag; groups[state.id] = group;
    if (fallbackColor !== null) colors[state.id] = fallbackColor;
    stats.states++;
    if (flag & FLAG.OCCLUDING) stats.occluding++;
    if (flag & FLAG.EMPTY) stats.empty++;
    if (flag & FLAG.FALLBACK) stats.fallback++;
  }
}
if (states.some(state => !state)) throw new Error("Block report has gaps in state ids");

const body = {
  format: 1,
  minecraft: "26.3",
  assetsRevision: current.revision,
  reportSha256: createHash("sha256").update(reportBytes).digest("hex"),
  flagBits: FLAG,
  states,
  flags: Buffer.from(flags).toString("base64"),
  groups: Buffer.from(groups.buffer).toString("base64"),
  colors: Buffer.from(colors.buffer).toString("base64"),
  defaults,
};
const json = JSON.stringify(body);
const registryHash = createHash("sha256").update(json).digest("hex").slice(0, 16);
await mkdir(outDir, { recursive: true });
const target = path.join(outDir, "registry.json");
await writeFile(`${target}.tmp`, JSON.stringify({ registryHash, ...body }));
await rename(`${target}.tmp`, target);
console.log(JSON.stringify({ target, registryHash, ...stats, cullGroups: groupIds.size, missingModels: resolver.missingModels.size, approximated: resolver.approximatedBlocks.size }));
