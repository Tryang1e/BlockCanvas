import { FLAT_BLOCKS } from "../flatPreset";

/** Approximate top-surface colors, independent of game textures or mapping plugins. */
const exact: Record<string, number> = Object.assign(Object.create(null), Object.fromEntries(FLAT_BLOCKS.map(block => [block.id.replace("minecraft:", ""), Number.parseInt(block.color.slice(1), 16)])));
Object.assign(exact, {
  grass_block: 0x78a64b, water: 0x3f76b5, lava: 0xe67624,
  dirt_path: 0xa48a50, snow: 0xeef3f6, powder_snow: 0xeef3f6,
  bricks: 0x965e50, nether_bricks: 0x382429, red_nether_bricks: 0x6b2b29,
  end_stone: 0xdbdda5, end_stone_bricks: 0xd6d8a0, netherrack: 0x723c3b,
  sea_lantern: 0xc3d8cc, glowstone: 0xbfa278, shroomlight: 0xe8a65a,
  iron_block: 0xd3d6d5, gold_block: 0xe8ca4b, diamond_block: 0x6be0d5,
  emerald_block: 0x3acb79, lapis_block: 0x255caa, redstone_block: 0xa52c22,
  amethyst_block: 0x9474b8, budding_amethyst: 0x8a6aac, quartz_block: 0xe8e3da,
  quartz_bricks: 0xe4dfd7, quartz_pillar: 0xe7e3da, smooth_quartz: 0xe8e3da,
  glass: 0xc2dbe0, tinted_glass: 0x645d70, terracotta: 0xa77964,
  prismarine: 0x669e8b, dark_prismarine: 0x35675c, prismarine_bricks: 0x63a797,
  sponge: 0xc8c75c, wet_sponge: 0xa6ad49, slime_block: 0x73ae5d,
  honey_block: 0xe1aa45, honeycomb_block: 0xd69433, purpur_block: 0xa579a5,
  purpur_pillar: 0xa67ba7, bookshelf: 0x957646, crafting_table: 0x8f6840,
  chest: 0x997039, trapped_chest: 0x976733, barrel: 0x88663f,
  packed_mud: 0x8f6a4c, mud_bricks: 0x8b664e, moss_carpet: 0x667f3d,
  copper_block: 0xc27552, exposed_copper: 0x9a795e, weathered_copper: 0x6c9874,
  oxidized_copper: 0x52a488, waxed_copper_block: 0xc27552,
});

const dyes: Record<string, number> = {
  white: 0xe4e5df, orange: 0xdf7930, magenta: 0xb54aaf, light_blue: 0x56a9cd,
  yellow: 0xe4c740, lime: 0x79b73b, pink: 0xd98fa5, gray: 0x4c5154,
  light_gray: 0x9b9b94, cyan: 0x23818b, purple: 0x7b42a4, blue: 0x394d9c,
  brown: 0x795438, green: 0x586e2c, red: 0xa73832, black: 0x242628,
};
const woods: Record<string, number> = {
  dark_oak: 0x4e3925, pale_oak: 0xc9bfa9, oak: 0xa58a53, spruce: 0x75603b,
  birch: 0xc9b77e, jungle: 0xad7e57, acacia: 0xb46c46, mangrove: 0x7e3c38,
  cherry: 0xdfb0ad, bamboo: 0xc5b35b, crimson: 0x76394e, warped: 0x37827c,
};
const invisible = new Set([
  "air", "cave_air", "void_air", "structure_void", "barrier", "light",
  "short_grass", "tall_grass", "fern", "large_fern", "dead_bush", "vine",
  "seagrass", "tall_seagrass", "kelp", "kelp_plant", "tripwire", "string",
]);

/** null means no visible surface at this cell. Unknown modded blocks remain visible. */
export function blockColor(blockName: string): number | null {
  const name = blockName.replace(/^minecraft:/, "");
  if (invisible.has(name)) return null;
  if (exact[name] !== undefined) return exact[name];
  for (const [dye, color] of Object.entries(dyes)) {
    if (name.startsWith(dye + "_")) return color;
  }
  if (name.includes("leaves")) return name.includes("cherry") ? 0xd69eae : name.includes("pale_oak") ? 0x87917d : 0x507b39;
  for (const [wood, color] of Object.entries(woods)) {
    if (name.includes(wood)) return color;
  }
  if (name.includes("oxidized_copper")) return 0x52a488;
  if (name.includes("weathered_copper")) return 0x6c9874;
  if (name.includes("exposed_copper")) return 0x9a795e;
  if (name.includes("copper")) return 0xc27552;
  if (name.includes("deepslate")) return 0x4f5155;
  if (name.includes("blackstone")) return 0x38343c;
  if (name.includes("sandstone")) return name.includes("red") ? 0xb86a3a : 0xd5c58f;
  if (name.includes("quartz")) return 0xe8e3da;
  if (name.includes("purpur")) return 0xa579a5;
  if (name.includes("tuff")) return 0x6c7065;
  if (name.includes("stone") || name.includes("ore") || name.includes("furnace")) return 0x858681;
  if (name.includes("glass")) return 0xc2dbe0;
  if (name.includes("snow")) return 0xeef3f6;
  if (name.includes("ice")) return 0x86b1da;
  if (name.includes("moss") || name.includes("azalea")) return 0x657c3c;
  if (name.includes("flower") || name.includes("tulip")) return 0xb79578;
  return 0x918777;
}
