/** Minecraft blockstate/model JSON baker. This module has no filesystem or browser dependencies. */
import type { BiomeTintKind } from "./biome-tints";
export type Direction = "down" | "up" | "north" | "south" | "west" | "east";
export type Vec3 = [number, number, number];
export type AtlasRect = [number, number, number, number];
export type ModelFace = { positions: number[]; normal: Vec3; uv: number[]; atlas: AtlasRect; tint: Vec3; emissive: number; cullface?: Direction; biomeTint?: BiomeTintKind;
  /** How the face is shaded when not by its own direction: "none" (model `shade: false`) or the 26.3 `shade_direction_override` (rotated with the blockstate). */
  shade?: Direction | "none" };
export type ResolvedBlockModel = { faces: ModelFace[]; occluding: boolean; invisible: boolean; fallback: boolean };
export type TextureEntry = { atlas: AtlasRect; opaque: boolean };
type Json = Record<string, unknown>;
type Application = { model: string; x?: number; y?: number; uvlock?: boolean; weight?: number };
type Element = { from: Vec3; to: Vec3; rotation?: { origin: Vec3; axis?: "x" | "y" | "z"; angle?: number; x?: number; y?: number; z?: number; rescale?: boolean }; faces: Partial<Record<Direction, { texture: string; uv?: number[]; rotation?: number; cullface?: Direction; tintindex?: number }>>; shade?: boolean; shade_direction_override?: string };
type Model = { parent?: string; textures?: Record<string, string | { sprite: string }>; elements?: Element[] };
const directions: Direction[] = ["down", "up", "north", "south", "west", "east"];
const normals: Record<Direction, Vec3> = { down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
const hidden = new Set(["air", "cave_air", "void_air", "barrier", "light", "structure_void", "moving_piston"]);
const dyes: Record<string, Vec3> = { white: [1, 1, 1], orange: [.85, .42, .12], magenta: [.7, .2, .65], light_blue: [.4, .68, .9], yellow: [.95, .8, .15], lime: [.5, .8, .15], pink: [.95, .5, .65], gray: [.32, .35, .36], light_gray: [.65, .65, .6], cyan: [.1, .55, .6], purple: [.48, .23, .7], blue: [.2, .28, .7], brown: [.45, .3, .17], green: [.34, .48, .16], red: [.7, .14, .1], black: [.12, .12, .15] };
export const SPECIAL_TEXTURES = ["block/water_still", "block/lava_still", "block/obsidian", "block/end_portal_frame_top", "block/oak_planks", "entity/decorated_pot/decorated_pot_side", "block/copper_block", "block/exposed_copper", "block/weathered_copper", "block/oxidized_copper", "entity/chest/normal", "entity/chest/trapped", "entity/chest/ender", "entity/conduit/base", "entity/banner/base", "entity/shulker/shulker", "entity/skeleton/skeleton", "entity/skeleton/wither_skeleton", "entity/creeper/creeper", "entity/zombie/zombie", "entity/player/wide/steve", "block/quartz_block_side", "block/black_concrete", ...Object.keys(dyes).flatMap(dye => [`block/${dye}_wool`, `entity/shulker/shulker_${dye}`])];

export function resourceId(value: string): string {
  const id = value.includes(":") ? value : `minecraft:${value}`;
  if (!/^[a-z0-9_.-]+:[a-z0-9_/.-]+$/.test(id) || id.split(":")[1].split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid resource identifier");
  return id;
}
const record = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
function condition(value: unknown, properties: Record<string, string>): boolean {
  if (!record(value)) return false;
  return Object.entries(value).every(([key, wanted]) => {
    if (key === "OR") return Array.isArray(wanted) && wanted.some(child => condition(child, properties));
    if (key === "AND") return Array.isArray(wanted) && wanted.every(child => condition(child, properties));
    return typeof wanted === "string" && wanted.split("|").some(option => option.startsWith("!") ? properties[key] !== option.slice(1) : properties[key] === option);
  });
}
function application(value: unknown, seed: number): Application | undefined {
  const list = Array.isArray(value) ? value : [value];
  const candidates = list.filter((item): item is Application => record(item) && typeof item.model === "string");
  if (!candidates.length) return;
  const total = candidates.reduce((sum, item) => sum + Math.max(1, Math.min(1_000, item.weight || 1)), 0);
  let target = (seed >>> 0) % total;
  for (const item of candidates) { target -= Math.max(1, Math.min(1_000, item.weight || 1)); if (target < 0) return item; }
  return candidates[0];
}
function rotate(point: Vec3, axis: "x" | "y" | "z", degrees: number): Vec3 {
  const radians = degrees * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians), [x, y, z] = point;
  if (axis === "x") return [x, y * c - z * s, y * s + z * c];
  if (axis === "y") return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}
function stateRotation(point: Vec3, app: Application, centered: boolean): Vec3 {
  let p = centered ? point.map(n => n - .5) as Vec3 : point;
  // Minecraft's blockstate rotations are clockwise when looking down each axis.
  p = rotate(rotate(p, "x", -(app.x || 0)), "y", -(app.y || 0));
  return centered ? p.map(n => n + .5) as Vec3 : p;
}
function facePoints(from: Vec3, to: Vec3, face: Direction): number[] {
  const [x, y, z] = from, [X, Y, Z] = to;
  switch (face) {
    case "south": return [x, y, Z, X, y, Z, X, Y, Z, x, Y, Z];
    case "north": return [X, y, z, x, y, z, x, Y, z, X, Y, z];
    case "east": return [X, y, Z, X, y, z, X, Y, z, X, Y, Z];
    case "west": return [x, y, z, x, y, Z, x, Y, Z, x, Y, z];
    case "up": return [x, Y, Z, X, Y, Z, X, Y, z, x, Y, z];
    case "down": return [x, y, z, X, y, z, X, y, Z, x, y, Z];
  }
}
function defaultUV(from: Vec3, to: Vec3, face: Direction) {
  const [x, y, z] = from, [X, Y, Z] = to;
  switch (face) {
    case "down": return [x, 16 - Z, X, 16 - z];
    case "up": return [x, z, X, Z];
    case "north": return [16 - X, 16 - Y, 16 - x, 16 - y];
    case "south": return [x, 16 - Y, X, 16 - y];
    case "west": return [z, 16 - Y, Z, 16 - y];
    case "east": return [16 - Z, 16 - Y, 16 - z, 16 - y];
  }
}
function tint(name: string, properties: Record<string, string>): Vec3 {
  if (name === "redstone_wire") { const power = Math.max(0, Math.min(15, Number(properties.power) || 0)) / 15; return [.3 + power * .7, Math.max(0, power * power * .7 - .5), Math.max(0, power * power * .6 - .7)]; }
  if (name.includes("water") || name.includes("bubble")) return [.25, .46, .76];
  if (name.includes("spruce")) return [.38, .6, .38];
  if (name.includes("birch")) return [.5, .67, .33];
  if (name.includes("lily_pad")) return [.22, .45, .12];
  return [.56, .73, .32];
}
const grassTintBlocks = new Set(["grass_block", "grass", "short_grass", "tall_grass", "fern", "large_fern", "potted_fern", "bush", "sugar_cane"]);
const foliageTintBlocks = new Set(["oak_leaves", "jungle_leaves", "acacia_leaves", "dark_oak_leaves", "mangrove_leaves", "vine"]);
function biomeTint(name: string, index: number): BiomeTintKind | undefined {
  if (["water", "water_cauldron", "bubble_column"].includes(name)) return "water";
  if (name === "leaf_litter") return "dry_foliage";
  if (foliageTintBlocks.has(name)) return "foliage";
  if (grassTintBlocks.has(name) || ["pink_petals", "wildflowers"].includes(name) && index === 1) return "grass";
  return undefined;
}
function emission(name: string, properties: Record<string, string>) {
  if (properties.lit === "false") return 0;
  return /(^|_)(fire|lava|torch|lantern|glowstone|sea_lantern|shroomlight|froglight|end_rod|beacon|light|magma_block|jack_o_lantern)(_|$)/.test(name) || name.includes("campfire") || (properties.lit === "true" && /lamp|furnace|smoker/.test(name)) ? 1 : 0;
}
function cube(from: Vec3, to: Vec3, texture: string, uv?: number[]): Element {
  return { from, to, faces: Object.fromEntries(directions.map(direction => [direction, { texture, uv }])) };
}
function special(name: string, properties: Record<string, string>): Model | undefined {
  if (name === "water" || name === "lava" || name === "bubble_column") {
    const water = name !== "lava", level = Number(properties.level) || 0;
    const element = cube([0, 0, 0], [16, level >= 8 ? 16 : 14 - Math.min(7, level) * 1.5, 16], `minecraft:block/${water ? "water" : "lava"}_still`);
    for (const [direction, face] of Object.entries(element.faces)) if (face) {
      if (water) face.tintindex = 0;
      // Adjacent equal fluid states must not emit six hidden faces for every submerged block.
      face.cullface = direction as Direction;
    }
    return { elements: [element] };
  }
  if (/^(end_portal|end_gateway)$/.test(name)) return { elements: [cube([0, 0, 0], [16, 1, 16], "minecraft:block/obsidian")] };
  if (name.includes("chest")) {
    const texture = name.includes("copper") ? `minecraft:block/${name.includes("oxidized") ? "oxidized_copper" : name.includes("weathered") ? "weathered_copper" : name.includes("exposed") ? "exposed_copper" : "copper_block"}` : `minecraft:entity/chest/${name === "ender_chest" ? "ender" : name === "trapped_chest" ? "trapped" : "normal"}`;
    const copper = name.includes("copper"), base = cube([1, 0, 1], [15, 10, 15], texture, copper ? undefined : [3.5, 8.5, 7, 11]);
    const lid = cube([1, 10, 1], [15, 14, 15], texture, copper ? undefined : [3.5, 3.5, 7, 4.75]);
    if (!copper) { base.faces.down!.uv = [7, 4.75, 10.5, 8.25]; lid.faces.up!.uv = [3.5, 0, 7, 3.5]; }
    return { elements: [base, lid, cube([7, 7, 0], [9, 11, 1], "minecraft:block/gold_block")] };
  }
  if (name.includes("shulker_box")) {
    const dye = name.replace(/_?shulker_box$/, "");
    const texture = dye ? `minecraft:entity/shulker/shulker_${dye}` : "minecraft:entity/shulker/shulker";
    return { elements: [cube([0, 0, 0], [16, 8, 16], texture), cube([0, 8, 0], [16, 16, 16], texture)] };
  }
  if (name.includes("banner")) {
    const dye = name.replace(/_(wall_)?banner$/, ""), texture = `minecraft:block/${dye}_wool`;
    return { elements: [cube([1, 1, 7], [15, 25, 8], texture), cube([7, 0, 7], [9, 28, 9], "minecraft:block/oak_planks")] };
  }
  if (name.includes("head") || name.includes("skull")) {
    const texture = name.includes("creeper") ? "entity/creeper/creeper" : name.includes("wither") ? "entity/skeleton/wither_skeleton" : name.includes("skeleton") ? "entity/skeleton/skeleton" : name.includes("zombie") ? "entity/zombie/zombie" : "entity/player/wide/steve";
    return { elements: [cube([4, 0, 4], [12, 8, 12], `minecraft:${texture}`, [2, 2, 4, 4])] };
  }
  if (name === "decorated_pot") return { elements: [cube([1, 0, 1], [15, 16, 15], "minecraft:entity/decorated_pot/decorated_pot_side"), cube([5, 16, 5], [11, 18, 11], "minecraft:block/terracotta")] };
  if (name === "conduit") return { elements: [cube([5, 5, 5], [11, 11, 11], "minecraft:entity/conduit/base")] };
  if (name.includes("copper_golem_statue")) {
    const texture = `minecraft:block/${name.includes("oxidized") ? "oxidized_copper" : name.includes("weathered") ? "weathered_copper" : name.includes("exposed") ? "exposed_copper" : "copper_block"}`;
    return { elements: [cube([4, 0, 5], [7, 5, 11], texture), cube([9, 0, 5], [12, 5, 11], texture), cube([4, 5, 5], [12, 13, 11], texture), cube([3, 13, 4], [13, 23, 12], texture), cube([1, 5, 6], [4, 13, 10], texture), cube([12, 5, 6], [15, 13, 10], texture)] };
  }
}

export class BlockModelResolver {
  private inherited = new Map<string, Model>();
  private resolved = new Map<string, ResolvedBlockModel>();
  readonly missingModels = new Set<string>();
  readonly missingTextures = new Set<string>();
  readonly approximatedBlocks = new Set<string>();
  constructor(private readonly blockstates: ReadonlyMap<string, Json>, private readonly models: ReadonlyMap<string, Model>, private readonly textures: ReadonlyMap<string, TextureEntry>, private readonly missing: TextureEntry, private readonly defaults: ReadonlyMap<string, Record<string, string>> = new Map()) {}
  private model(id: string, stack = new Set<string>()): Model {
    id = resourceId(id);
    const cached = this.inherited.get(id); if (cached) return cached;
    if (stack.has(id) || stack.size >= 32) throw new Error("Cyclic block model parent");
    const raw = this.models.get(id);
    if (!raw) { this.missingModels.add(id); return {}; }
    stack.add(id);
    const parent = raw.parent && !raw.parent.includes("builtin/") ? this.model(raw.parent, stack) : {};
    const result = { ...parent, ...raw, textures: { ...parent.textures, ...raw.textures }, elements: raw.elements ?? parent.elements };
    stack.delete(id); this.inherited.set(id, result); return result;
  }
  private texture(id: string, model: Model) {
    // Newer assets also use a bare texture-slot name (e.g. heavy_core's "all").
    if (!id.startsWith("#") && !id.includes(":") && !id.includes("/") && model.textures?.[id]) id = `#${id}`;
    const visited = new Set<string>();
    while (id.startsWith("#")) {
      if (visited.has(id) || visited.size > 32) { this.missingTextures.add(id); return this.missing; }
      visited.add(id); const value = model.textures?.[id.slice(1)];
      if (!value) { this.missingTextures.add(id); return this.missing; }
      id = typeof value === "string" ? value : value.sprite;
    }
    const key = resourceId(id), value = this.textures.get(key);
    if (!value) this.missingTextures.add(key);
    return value || this.missing;
  }
  resolve(rawName: string, properties: Record<string, string> = {}, seed = 0): ResolvedBlockModel {
    const id = resourceId(rawName), name = id.slice(id.indexOf(":") + 1);
    // 26.3 serializes the default blockstate as just { "": "minecraft:oak_slab" }.
    // Missing properties therefore mean registry defaults, not the first JSON variant.
    properties = { ...this.defaults.get(id), ...properties };
    if (hidden.has(name)) return { faces: [], occluding: false, invisible: true, fallback: false };
    const key = `${id}|${Object.keys(properties).sort().map(k => `${k}=${properties[k]}`).join(",")}|${seed >>> 0}`;
    const cached = this.resolved.get(key); if (cached) return cached;
    const state = this.blockstates.get(id), applications: Application[] = [];
    if (record(state?.variants)) for (const [selector, choice] of Object.entries(state.variants)) {
      if (!selector || selector.split(",").every(part => { const at = part.indexOf("="); return at > 0 && part.slice(at + 1).split("|").includes(properties[part.slice(0, at)]); })) {
        const selected = application(choice, seed); if (selected) applications.push(selected); break;
      }
    }
    if (Array.isArray(state?.multipart)) for (const item of state.multipart) {
      if (record(item) && (!item.when || condition(item.when, properties))) { const selected = application(item.apply, seed + applications.length * 31); if (selected) applications.push(selected); }
    }
    // A registered multipart state may intentionally select no parts (wall up=false, all sides=none).
    if (Array.isArray(state?.multipart) && !applications.length) return { faces: [], occluding: false, invisible: true, fallback: false };
    const builtIn = special(name, properties);
    let fallback = false;
    let chosen = applications.map(app => ({ app, model: this.model(app.model) }));
    if (builtIn && !chosen.some(({ model }) => model.elements?.length)) {
      this.approximatedBlocks.add(id);
      const facing = ({ south: 0, west: 90, north: 180, east: 270 } as Record<string, number>)[properties.facing] || 0;
      chosen = [{ app: { model: id, y: facing || (Number(properties.rotation) || 0) * 22.5 }, model: builtIn }];
    }
    // Some legitimate growth states (young pitcher crop upper half) intentionally have no geometry.
    if (!builtIn && chosen.length && chosen.every(({ app, model }) => this.models.has(resourceId(app.model)) && !model.elements?.length)) {
      return { faces: [], occluding: false, invisible: true, fallback: false };
    }
    if (!chosen.some(({ model }) => Array.isArray(model.elements))) {
      fallback = true;
      chosen = [{ app: { model: id }, model: { elements: [cube([0, 0, 0], [16, 16, 16], "minecraft:missingno")] } }];
    }
    const faces: ModelFace[] = [];
    let opaque = true;
    for (const { app, model } of chosen) for (const element of model.elements || []) {
      if (!Array.isArray(element.from) || !Array.isArray(element.to) || element.from.length !== 3 || element.to.length !== 3 || ![...element.from, ...element.to].every(n => Number.isFinite(n) && Math.abs(n) <= 128)) throw new Error("Invalid model element");
      for (const direction of directions) {
        const face = element.faces?.[direction]; if (!face) continue;
        const texture = this.texture(face.texture, model); opaque &&= texture.opaque;
        const positions = facePoints(element.from, element.to, direction);
        for (let i = 0; i < positions.length; i += 3) {
          let point = positions.slice(i, i + 3) as Vec3;
          if (element.rotation) {
            const { axis, origin, angle, rescale } = element.rotation;
            if (!Array.isArray(origin) || origin.length !== 3 || !origin.every(Number.isFinite)) throw new Error("Invalid model rotation");
            point = point.map((n, axis) => n - origin[axis]) as Vec3;
            if (axis) {
              if (!["x", "y", "z"].includes(axis) || !Number.isFinite(angle) || Math.abs(angle!) > 360) throw new Error("Invalid model rotation");
              point = rotate(point, axis, angle!);
              if (rescale) { const factor = 1 / Math.max(.5, Math.cos(angle! * Math.PI / 180)), fixed = { x: 0, y: 1, z: 2 }[axis]; point = point.map((n, axis) => axis === fixed ? n : n * factor) as Vec3; }
            } else {
              // 26.3 includes XYZ element rotations for hanging-sign chains.
              for (const axis of ["x", "y", "z"] as const) {
                const degrees = element.rotation[axis] || 0;
                if (!Number.isFinite(degrees) || Math.abs(degrees) > 360) throw new Error("Invalid model rotation");
                point = rotate(point, axis, degrees);
              }
            }
            point = point.map((n, axis) => n + origin[axis]) as Vec3;
          }
          point = stateRotation(point.map(n => n / 16) as Vec3, app, true);
          positions.splice(i, 3, ...point);
        }
        const a = positions.slice(0, 3), b = positions.slice(3, 6), c = positions.slice(6, 9);
        const u = b.map((n, i) => n - a[i]), v = c.map((n, i) => n - a[i]);
        const cross: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const length = Math.hypot(...cross); if (length < 1e-10) continue;
        const normal = cross.map(n => n / length) as Vec3;
        const box = face.uv || defaultUV(element.from, element.to, direction);
        if (box.length !== 4 || !box.every(Number.isFinite)) throw new Error("Invalid model UV");
        let uv = [box[0], box[3], box[2], box[3], box[2], box[1], box[0], box[1]].map(n => n / 16);
        const turns = ((face.rotation || 0) / 90) % 4;
        if (!Number.isInteger(turns)) throw new Error("Invalid model UV rotation");
        if (turns) { const offset = (turns * 2 + 8) % 8; uv = [...uv.slice(offset), ...uv.slice(0, offset)]; }
        // For uvlock, counter-rotate the texture in the transformed face plane.
        if (app.uvlock && (app.x || app.y)) {
          const rotated = stateRotation(normals[direction], app, false), newDirection = directions.find(d => normals[d].every((n, i) => Math.abs(n - rotated[i]) < 1e-5));
          if (newDirection) {
            const reference = facePoints([0, 0, 0], [1, 1, 1], direction), transformed = reference.slice(0, 3) as Vec3;
            const point = stateRotation(transformed, app, true), target = facePoints([0, 0, 0], [1, 1, 1], newDirection);
            const corner = [0, 1, 2, 3].find(i => point.every((n, axis) => Math.abs(n - target[i * 3 + axis]) < 1e-5)) || 0;
            const original = uv; uv = [];
            for (let i = 0; i < 4; i++) uv.push(original[((i + corner) % 4) * 2], original[((i + corner) % 4) * 2 + 1]);
          }
        }
        let cullface: Direction | undefined;
        if (face.cullface && normals[face.cullface]) {
          const transformed = stateRotation(normals[face.cullface], app, false);
          cullface = directions.find(d => normals[d].every((n, i) => Math.abs(n - transformed[i]) < 1e-5));
        }
        // The game shades a face by its direction unless the element says otherwise: `shade: false` turns directional
        // shading off, and the 26.3 `shade_direction_override` (crossed plants: "up") shades it like another face.
        let shade: Direction | "none" | undefined;
        if (element.shade === false) shade = "none";
        else if (typeof element.shade_direction_override === "string" && (directions as readonly string[]).includes(element.shade_direction_override)) {
          const turned = stateRotation(normals[element.shade_direction_override as Direction], app, false);
          shade = directions.find(d => normals[d].every((n, i) => Math.abs(n - turned[i]) < 1e-5));
        }
        faces.push({ positions, normal, uv, atlas: texture.atlas, tint: typeof face.tintindex === "number" ? tint(name, properties) : [1, 1, 1], emissive: emission(name, properties), cullface,
          ...(typeof face.tintindex === "number" && biomeTint(name, face.tintindex) ? { biomeTint: biomeTint(name, face.tintindex) } : {}),
          ...(shade ? { shade } : {}) });
        if (faces.length > 2048) throw new Error("Model face count exceeds limit");
      }
    }
    const fullCube = faces.length === 6 && directions.every(direction => faces.some(face => face.normal.every((n, i) => Math.abs(n - normals[direction][i]) < 1e-5) && face.positions.every(n => Math.abs(n) < 1e-5 || Math.abs(n - 1) < 1e-5)));
    const result = { faces, occluding: opaque && fullCube && !fallback, invisible: faces.length === 0, fallback };
    // Weighted model variants remain deterministic without unbounded world-position caching.
    if (this.resolved.size >= 8192) this.resolved.delete(this.resolved.keys().next().value!);
    this.resolved.set(key, result); return result;
  }
}
