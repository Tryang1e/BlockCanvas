import test from "node:test";
import assert from "node:assert/strict";
import { BlockModelResolver, resourceId } from "../../src/lib/native-map/model-resolver.ts";

const texture = { atlas: [.1, .2, .01, .01] as [number, number, number, number], opaque: true };
const cube = { from: [0, 0, 0] as [number, number, number], to: [16, 16, 16] as [number, number, number], faces: Object.fromEntries(["down", "up", "north", "south", "west", "east"].map(face => [face, { texture: "#all", cullface: face }])) };
function resolver(states: Record<string, object>, models: Record<string, object>, opaque = true) {
  return new BlockModelResolver(new Map(Object.entries(states).map(([key, value]) => [`minecraft:${key}`, value])), new Map(Object.entries(models).map(([key, value]) => [`minecraft:${key}`, value])), new Map([["minecraft:block/stone", { ...texture, opaque }]]), texture);
}

test("inherited texture references make outward, UV-mapped full cube faces", () => {
  const r = resolver({ stone: { variants: { "": { model: "block/stone" } } } }, { "block/cube": { textures: { alias: "#all" }, elements: [cube] }, "block/stone": { parent: "block/cube", textures: { all: "block/stone" } } });
  const output = r.resolve("stone");
  assert.equal(output.occluding, true); assert.equal(output.fallback, false); assert.equal(output.faces.length, 6);
  for (const face of output.faces) {
    assert.deepEqual(face.atlas, texture.atlas); assert.equal(face.uv.length, 8);
    const a = face.positions.slice(0, 3), b = face.positions.slice(3, 6).map((n, i) => n - a[i]), c = face.positions.slice(6, 9).map((n, i) => n - a[i]);
    const cross = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]];
    assert.ok(cross.reduce((sum, n, i) => sum + n * face.normal[i], 0) > 0);
  }
});

test("biome channels follow registered terrain tint layers and preserve fixed block colors", () => {
  const expected = { grass_block: "grass", oak_leaves: "foliage", mangrove_leaves: "foliage", vine: "foliage", leaf_litter: "dry_foliage", spruce_leaves: undefined, birch_leaves: undefined,
    redstone_wire: undefined, lily_pad: undefined, attached_melon_stem: undefined, custom_block: undefined, pink_petals: undefined };
  const states = Object.fromEntries(Object.keys(expected).map(name => [name, { variants: { "": { model: "block/tinted" } } }]));
  const tinted = { ...cube, faces: Object.fromEntries(Object.entries(cube.faces).map(([key, value]) => [key, { ...value, tintindex: 0 }])) };
  const r = resolver(states, { "block/tinted": { textures: { all: "block/stone" }, elements: [tinted] } });
  for (const [name, kind] of Object.entries(expected)) assert.ok(r.resolve(name).faces.every(face => face.biomeTint === kind), name);
  const petals = resolver({ pink_petals: states.pink_petals }, { "block/tinted": { textures: { all: "block/stone" }, elements: [{ ...tinted, faces: { up: { texture: "#all", tintindex: 1 } } }] } });
  assert.equal(petals.resolve("pink_petals").faces[0].biomeTint, "grass");
  assert.ok(r.resolve("water").faces.every(face => face.biomeTint === "water"));
});

test("multipart conditions select connected fence rails and rotate their geometry", () => {
  const r = resolver({ fence: { multipart: [{ apply: { model: "block/post" } }, { when: { OR: [{ north: "true" }, { AND: [{ east: "true" }, { waterlogged: "false" }] }] }, apply: { model: "block/rail", y: 90, uvlock: true } }] } }, {
    "block/post": { textures: { all: "block/stone" }, elements: [{ ...cube, from: [6, 0, 6], to: [10, 16, 10] }] },
    "block/rail": { textures: { all: "block/stone" }, elements: [{ ...cube, from: [7, 6, 0], to: [9, 9, 8] }] },
  });
  assert.equal(r.resolve("fence", { north: "false", east: "false" }).faces.length, 6);
  const connected = r.resolve("fence", { east: "true", waterlogged: "false" });
  assert.equal(connected.faces.length, 12); assert.equal(connected.occluding, false);
  assert.ok(connected.faces.slice(6).some(face => face.positions.some((n, i) => i % 3 === 0 && n > .99)));
});

test("slabs, crossed fire planes and alpha textures do not occlude full neighbors", () => {
  const r = resolver({ slab: { variants: { "type=bottom": { model: "block/slab" }, "type=top": { model: "block/slab", x: 180 } } }, fire: { variants: { "": { model: "block/fire" } } } }, {
    "block/slab": { textures: { all: "block/stone" }, elements: [{ ...cube, to: [16, 8, 16] }] },
    "block/fire": { textures: { all: "block/stone" }, elements: [{ from: [0, 0, 8], to: [16, 22.4, 8], rotation: { origin: [8, 8, 8], axis: "y", angle: 45, rescale: true }, faces: { north: { texture: "#all" }, south: { texture: "#all" } } }] },
  }, false);
  const bottom = r.resolve("slab", { type: "bottom" }), top = r.resolve("slab", { type: "top" });
  assert.equal(bottom.occluding, false); assert.equal(Math.max(...bottom.faces.flatMap(face => face.positions.filter((_, i) => i % 3 === 1))), .5);
  assert.ok(Math.min(...top.faces.flatMap(face => face.positions.filter((_, i) => i % 3 === 1))) > .49999);
  const fire = r.resolve("fire"); assert.equal(fire.faces.length, 2); assert.equal(fire.occluding, false);
  assert.ok(fire.faces.every(face => face.emissive === 1));
  assert.ok(fire.faces.some(face => Math.abs(face.normal[0]) > .5 && Math.abs(face.normal[2]) > .5));
});

test("block entities use explicit static block geometry while truly invisible blocks remain empty", () => {
  const r = resolver({}, {});
  const chest = r.resolve("chest", { facing: "north" });
  assert.equal(chest.faces.length, 18); assert.equal(chest.fallback, false); assert.equal(chest.occluding, false);
  assert.equal(r.approximatedBlocks.has("minecraft:chest"), true);
  assert.equal(r.resolve("air").faces.length, 0);
  assert.equal(r.resolve("unknown_mod_block").fallback, true);
});

test("resource paths and cyclic model/texture inheritance are bounded", () => {
  for (const name of ["../stone", "minecraft:block/../../stone", "minecraft:/stone", "minecraft:block//stone"]) assert.throws(() => resourceId(name));
  const r = resolver({ stone: { variants: { "": { model: "block/a" } } } }, { "block/a": { parent: "block/b" }, "block/b": { parent: "block/a" } });
  assert.throws(() => r.resolve("stone"), /Cyclic/);
  const textures = resolver({ stone: { variants: { "": { model: "block/a" } } } }, { "block/a": { textures: { all: "#loop", loop: "#all" }, elements: [cube] } });
  assert.equal(textures.resolve("stone").faces.length, 6); assert.ok(textures.missingTextures.size > 0);
});

test("26.3 XYZ rotations, bare texture slots and intentionally empty growth models are supported", () => {
  const r = resolver({ sign: { variants: { "": { model: "block/sign" } } }, crop: { variants: { "": { model: "block/empty" } } } }, {
    "block/sign": { textures: { all: "block/stone" }, elements: [{ ...cube, from: [3, 0, 7], to: [13, 10, 9], rotation: { x: 180, y: -67.5, z: -180, origin: [8, 0, 8] }, faces: { north: { texture: "all" }, south: { texture: "all" } } }] },
    "block/empty": { textures: { particle: "block/stone" } },
  });
  const sign = r.resolve("sign"); assert.equal(sign.faces.length, 2); assert.equal(r.missingTextures.size, 0);
  assert.ok(sign.faces.every(face => face.positions.every(Number.isFinite)));
  assert.deepEqual(r.resolve("crop"), { faces: [], occluding: false, invisible: true, fallback: false });
});

test("omitted 26.3 palette properties hydrate registry defaults rather than first variant", () => {
  const states = new Map([
    ["minecraft:oak_slab", { variants: { "type=double": { model: "block/full" }, "type=top": { model: "block/slab", x: 180 }, "type=bottom": { model: "block/slab" } } }],
    ["minecraft:oak_stairs", { variants: { "facing=east,half=bottom,shape=inner_left": { model: "block/full" }, "facing=north,half=bottom,shape=straight": { model: "block/stairs" } } }],
  ]);
  const models = new Map([
    ["minecraft:block/full", { textures: { all: "block/stone" }, elements: [cube] }],
    ["minecraft:block/slab", { textures: { all: "block/stone" }, elements: [{ ...cube, to: [16, 8, 16] }] }],
    ["minecraft:block/stairs", { textures: { all: "block/stone" }, elements: [{ ...cube, to: [16, 8, 16] }, { ...cube, from: [0, 8, 8] }] }],
  ]);
  const defaults = new Map([
    ["minecraft:oak_slab", { type: "bottom", waterlogged: "false" }],
    ["minecraft:oak_stairs", { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" }],
  ]);
  const r = new BlockModelResolver(states, models, new Map([["minecraft:block/stone", texture]]), texture, defaults);
  const slab = r.resolve("minecraft:oak_slab");
  assert.equal(slab.fallback, false); assert.equal(slab.occluding, false);
  assert.equal(Math.max(...slab.faces.flatMap(face => face.positions.filter((_, i) => i % 3 === 1))), .5);
  const stairs = r.resolve("minecraft:oak_stairs");
  assert.equal(stairs.fallback, false); assert.equal(stairs.faces.length, 12);
  assert.equal(r.resolve("minecraft:oak_slab", { type: "double" }).occluding, true);
});

test("26.3 shade_direction_override and shade:false say how a face is shaded (crossed plants are lit like tops)", () => {
  // The 26.3 block/cross: a 45-degree plane the game shades as if it faced up (full brightness), not by its diagonal normal.
  const plane = { from: [0.8, 0, 8], to: [15.2, 16, 8], rotation: { origin: [8, 8, 8], axis: "y", angle: 45, rescale: true }, faces: { north: { texture: "#all" }, south: { texture: "#all" } } };
  const top = { from: [0, 0, 0], to: [16, 16, 16], shade_direction_override: "up", faces: { up: { texture: "#all", cullface: "up" } } };
  const r = resolver({
    short_grass: { variants: { "": { model: "block/cross" } } }, old_grass: { variants: { "": { model: "block/old_cross" } } },
    stone: { variants: { "": { model: "block/stone" } } }, log: { variants: { "": { model: "block/top", x: 90 } } },
  }, {
    "block/cross": { textures: { all: "block/stone" }, elements: [{ ...plane, shade_direction_override: "up" }] },
    "block/old_cross": { textures: { all: "block/stone" }, elements: [{ ...plane, shade: false }] },
    "block/stone": { textures: { all: "block/stone" }, elements: [cube] },
    "block/top": { textures: { all: "block/stone" }, elements: [top] },
  });
  assert.deepEqual(r.resolve("short_grass").faces.map(face => face.shade), ["up", "up"]);
  assert.deepEqual(r.resolve("old_grass").faces.map(face => face.shade), ["none", "none"], "shade:false means no directional shading");
  assert.ok(r.resolve("stone").faces.every(face => face.shade === undefined), "ordinary faces shade by their own direction");
  const [turned] = r.resolve("log").faces;
  assert.ok(turned.cullface && turned.cullface !== "up");
  assert.equal(turned.shade, turned.cullface, "the override turns with the blockstate rotation, like cullface");
});

test("a multipart wall state with no post or connected sides stays intentionally empty", () => {
  const r = resolver({ wall: { multipart: [{ when: { up: "true" }, apply: { model: "block/post" } }, { when: { north: "low|tall" }, apply: { model: "block/side" } }] } }, {});
  assert.deepEqual(r.resolve("wall", { up: "false", north: "none" }), { faces: [], occluding: false, invisible: true, fallback: false });
});
