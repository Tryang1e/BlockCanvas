// 평지(슈퍼플랫) 월드의 층 구성 — 웹 전용 옵션의 공유 코어.
// 웹 UI(WorldCreateModal)와 서버측 검증(worldManage.createBasicCore)이 같은 파일을 쓴다.
//
// ⚠ 서버는 마크 클라이언트의 "슈퍼플랫 코드" 문자열(minecraft:bedrock,2*minecraft:dirt,...;minecraft:plains)을
//   파싱하지 못한다 — 그 파서는 클라이언트 전용이다. 서버(CraftServer.createWorld)가 받는 건 JSON 뿐:
//     WorldCreator.generatorSettings(json) → GsonHelper.parse → FlatLevelGeneratorSettings.CODEC
//   그래서 유저에게 익숙한 코드 문자열은 여기서 우리가 JSON 으로 옮긴다.
//
// ⚠ 실패가 조용하다: CODEC.parse(...).resultOrPartial(LOGGER::error).orElseGet(기본평지) 구조라
//   설정이 조금이라도 어긋나면 **에러 없이 평범한 기본 평지**가 생성되고 콘솔에 한 줄만 남는다.
//   게다가 블록 id 오타는 DefaultedRegistry 라 조용히 air(투명한 층)가 된다.
//   → 검증은 전부 여기(웹)에서 끝내고, 서버는 생성 직후 실제 기둥을 샘플링해 대조한다(WorldApi.handleWorldCreate).

/** 층 하나. 마인크래프트 자체 표기와 동일하게 **아래→위** 순서로 다룬다(첫 원소 = 맨 아래 = 기반암). */
export interface FlatLayer {
  block: string; // "minecraft:xxx" 정식 id
  height: number; // 1 이상
}

export interface FlatSpec {
  layers: FlatLayer[]; // 아래→위
  biome: string;
}

/** 오버월드 세계 높이 — y −64 ~ 319. 층은 맨 아래(min_y)부터 쌓이므로 총합이 이 값을 넘으면 잘린다. */
export const WORLD_MIN_Y = -64;
export const WORLD_HEIGHT = 384;

/**
 * 층 팔레트 — 목록에서 고르게 해서 블록 id 오타를 구조적으로 불가능하게 만든다(위 "조용한 실패" 방지).
 * color 는 미리보기 단면도용 근사색. 마크 텍스처 이미지를 쓰지 않으므로 에셋 배포 문제도 없다.
 */
export interface FlatBlockOption {
  id: string;
  label: string;
  color: string;
  group: string;
}

export const FLAT_BLOCKS: FlatBlockOption[] = [
  // 흙·자연
  { id: "minecraft:grass_block", label: "잔디 블록", color: "#7CB342", group: "자연" },
  { id: "minecraft:dirt", label: "흙", color: "#866043", group: "자연" },
  { id: "minecraft:coarse_dirt", label: "거친 흙", color: "#77553A", group: "자연" },
  { id: "minecraft:rooted_dirt", label: "뿌리 박힌 흙", color: "#90674C", group: "자연" },
  { id: "minecraft:podzol", label: "회백토", color: "#5B3D20", group: "자연" },
  { id: "minecraft:mycelium", label: "균사체", color: "#6F6265", group: "자연" },
  { id: "minecraft:moss_block", label: "이끼 블록", color: "#5A7A29", group: "자연" },
  { id: "minecraft:mud", label: "진흙", color: "#3C3A3E", group: "자연" },
  { id: "minecraft:clay", label: "점토", color: "#A0A7B4", group: "자연" },
  { id: "minecraft:gravel", label: "자갈", color: "#837E7D", group: "자연" },
  { id: "minecraft:farmland", label: "경작지", color: "#6C4524", group: "자연" },
  // 모래
  { id: "minecraft:sand", label: "모래", color: "#DBD3A0", group: "모래" },
  { id: "minecraft:red_sand", label: "붉은 모래", color: "#BE6720", group: "모래" },
  { id: "minecraft:sandstone", label: "사암", color: "#E0D8A8", group: "모래" },
  { id: "minecraft:red_sandstone", label: "붉은 사암", color: "#BA6337", group: "모래" },
  // 돌
  { id: "minecraft:stone", label: "돌", color: "#7F7F7F", group: "돌" },
  { id: "minecraft:cobblestone", label: "조약돌", color: "#7A7A7A", group: "돌" },
  { id: "minecraft:stone_bricks", label: "돌벽돌", color: "#797979", group: "돌" },
  { id: "minecraft:andesite", label: "안산암", color: "#888888", group: "돌" },
  { id: "minecraft:diorite", label: "섬록암", color: "#CDCDCD", group: "돌" },
  { id: "minecraft:granite", label: "화강암", color: "#96675A", group: "돌" },
  { id: "minecraft:deepslate", label: "심층암", color: "#4F4F53", group: "돌" },
  { id: "minecraft:tuff", label: "응회암", color: "#6C6E63", group: "돌" },
  { id: "minecraft:calcite", label: "방해석", color: "#DFDEDA", group: "돌" },
  { id: "minecraft:basalt", label: "현무암", color: "#4C4A50", group: "돌" },
  { id: "minecraft:blackstone", label: "흑암", color: "#2B2426", group: "돌" },
  { id: "minecraft:obsidian", label: "흑요석", color: "#14101F", group: "돌" },
  { id: "minecraft:bedrock", label: "기반암", color: "#565656", group: "돌" },
  // 눈·얼음·물
  { id: "minecraft:snow_block", label: "눈 블록", color: "#F0F5F5", group: "눈·물" },
  { id: "minecraft:ice", label: "얼음", color: "#7DAFF5", group: "눈·물" },
  { id: "minecraft:packed_ice", label: "꽁꽁 언 얼음", color: "#8CB1EC", group: "눈·물" },
  { id: "minecraft:blue_ice", label: "푸른 얼음", color: "#74A8F7", group: "눈·물" },
  { id: "minecraft:water", label: "물", color: "#3F76E4", group: "눈·물" },
  { id: "minecraft:lava", label: "용암", color: "#E25822", group: "눈·물" },
  // 건축 자재
  { id: "minecraft:oak_planks", label: "참나무 판자", color: "#B08C55", group: "건축" },
  { id: "minecraft:spruce_planks", label: "가문비 판자", color: "#6E5734", group: "건축" },
  { id: "minecraft:bricks", label: "벽돌", color: "#97584B", group: "건축" },
  { id: "minecraft:terracotta", label: "테라코타", color: "#965A45", group: "건축" },
  { id: "minecraft:white_concrete", label: "하얀 콘크리트", color: "#CFD5D6", group: "건축" },
  { id: "minecraft:black_concrete", label: "검은 콘크리트", color: "#080A0F", group: "건축" },
  { id: "minecraft:quartz_block", label: "석영 블록", color: "#ECE6DF", group: "건축" },
  { id: "minecraft:glass", label: "유리", color: "#C4E5EC", group: "건축" },
  { id: "minecraft:glowstone", label: "발광석", color: "#FFBC5E", group: "건축" },
  { id: "minecraft:sea_lantern", label: "바다 랜턴", color: "#ACC8C0", group: "건축" },
  // 기타 차원
  { id: "minecraft:netherrack", label: "네더랙", color: "#6F3634", group: "기타" },
  { id: "minecraft:soul_sand", label: "영혼 모래", color: "#514034", group: "기타" },
  { id: "minecraft:end_stone", label: "엔드 스톤", color: "#DDDBA4", group: "기타" },
  { id: "minecraft:air", label: "공기 (빈 층)", color: "transparent", group: "기타" },
];

export const FLAT_BLOCK_IDS = new Set(FLAT_BLOCKS.map((b) => b.id));

export function flatBlockOption(id: string): FlatBlockOption | null {
  return FLAT_BLOCKS.find((b) => b.id === id) ?? null;
}

/**
 * 바이옴 목록 — 1.21.11 서버 jar 에서 **그대로 뽑은 값**이다.
 *   id/색/온도 = data/minecraft/worldgen/biome/*.json, label = assets/minecraft/lang/en_us.json(공식 영문명).
 * 우리말 공식 번역어가 낯선 게 많아(예: badlands = "악지") 영문명을 앞에 세우고 알아보기 쉬운 우리말을 괄호에 둔다.
 * 65종 = 이 버전에 실존하는 바이옴 전부 — 붙여넣은 코드에 어떤 바이옴이 있어도 반려되지 않는다.
 *
 * ⚠ 평지에서 바이옴은 지형을 만들지 않는다. 눈에 보이는 차이는 날씨·하늘색·물색·잔디색뿐이라
 *   그 네 가지를 데이터에서 그대로 안내한다(flatBiomeNote).
 */
export interface FlatBiomeOption {
  id: string;
  label: string; // 게임 공식 영문명
  ko?: string; // 알아보기 쉬운 우리말(자주 쓰는 것만)
  temp: number; // 기온 — 눈/비 판정에 쓴다
  rain?: boolean; // has_precipitation
  sky?: string; // attributes["minecraft:visual/sky_color"]
  water?: string; // effects.water_color
  grass?: string; // effects.grass_color (지정된 바이옴만)
  tint?: string; // effects.grass_color_modifier — "swamp" | "dark_forest"
  common?: boolean; // 목록 위쪽 "자주 쓰는" 묶음
}

export const FLAT_BIOMES: FlatBiomeOption[] = [
  { id: "minecraft:plains", label: "Plains", ko: "평원", temp: 0.8, rain: true, sky: "#78a7ff", water: "#3f76e4", common: true },
  { id: "minecraft:forest", label: "Forest", ko: "숲", temp: 0.7, rain: true, sky: "#79a6ff", water: "#3f76e4", common: true },
  { id: "minecraft:birch_forest", label: "Birch Forest", ko: "자작나무 숲", temp: 0.6, rain: true, sky: "#7aa5ff", water: "#3f76e4", common: true },
  { id: "minecraft:dark_forest", label: "Dark Forest", ko: "어두운 숲", temp: 0.7, rain: true, sky: "#79a6ff", water: "#3f76e4", tint: "dark_forest", common: true },
  { id: "minecraft:pale_garden", label: "Pale Garden", ko: "창백한 정원", temp: 0.7, rain: true, sky: "#b9b9b9", water: "#76889d", grass: "#778272", common: true },
  { id: "minecraft:cherry_grove", label: "Cherry Grove", ko: "벚꽃 숲", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#5db7ef", grass: "#b6db61", common: true },
  { id: "minecraft:jungle", label: "Jungle", ko: "정글", temp: 0.95, rain: true, sky: "#77a8ff", water: "#3f76e4", common: true },
  { id: "minecraft:mushroom_fields", label: "Mushroom Fields", ko: "버섯 섬", temp: 0.9, rain: true, sky: "#77a8ff", water: "#3f76e4", common: true },
  { id: "minecraft:desert", label: "Desert", ko: "사막", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4", common: true },
  { id: "minecraft:savanna", label: "Savanna", ko: "사바나", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4", common: true },
  { id: "minecraft:badlands", label: "Badlands", ko: "메사", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4", grass: "#90814d", common: true },
  { id: "minecraft:taiga", label: "Taiga", ko: "침엽수림", temp: 0.25, rain: true, sky: "#7da3ff", water: "#3f76e4", common: true },
  { id: "minecraft:snowy_plains", label: "Snowy Plains", ko: "눈 평원", temp: 0.0, rain: true, sky: "#7fa1ff", water: "#3f76e4", common: true },
  { id: "minecraft:snowy_taiga", label: "Snowy Taiga", ko: "눈 침엽수림", temp: -0.5, rain: true, sky: "#839eff", water: "#3d57d6", common: true },
  { id: "minecraft:grove", label: "Grove", ko: "눈 덮인 숲", temp: -0.2, rain: true, sky: "#81a0ff", water: "#3f76e4", common: true },
  { id: "minecraft:swamp", label: "Swamp", ko: "늪", temp: 0.8, rain: true, sky: "#78a7ff", water: "#617b64", tint: "swamp", common: true },
  { id: "minecraft:mangrove_swamp", label: "Mangrove Swamp", ko: "맹그로브 늪", temp: 0.8, rain: true, sky: "#78a7ff", water: "#3a7a6a", tint: "swamp", common: true },
  { id: "minecraft:meadow", label: "Meadow", ko: "초원", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#0e4ecf", common: true },
  { id: "minecraft:warm_ocean", label: "Warm Ocean", ko: "따뜻한 바다", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#43d5ee", common: true },
  { id: "minecraft:the_void", label: "The Void", ko: "공허", temp: 0.5, sky: "#7ba4ff", water: "#3f76e4", common: true },
  { id: "minecraft:bamboo_jungle", label: "Bamboo Jungle", temp: 0.95, rain: true, sky: "#77a8ff", water: "#3f76e4" },
  { id: "minecraft:basalt_deltas", label: "Basalt Deltas", temp: 2.0, water: "#3f76e4" },
  { id: "minecraft:beach", label: "Beach", temp: 0.8, rain: true, sky: "#78a7ff", water: "#3f76e4" },
  { id: "minecraft:cold_ocean", label: "Cold Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3d57d6" },
  { id: "minecraft:crimson_forest", label: "Crimson Forest", temp: 2.0, water: "#3f76e4" },
  { id: "minecraft:deep_cold_ocean", label: "Deep Cold Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3d57d6" },
  { id: "minecraft:deep_dark", label: "Deep Dark", temp: 0.8, rain: true, sky: "#78a7ff", water: "#3f76e4" },
  { id: "minecraft:deep_frozen_ocean", label: "Deep Frozen Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3938c9" },
  { id: "minecraft:deep_lukewarm_ocean", label: "Deep Lukewarm Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#45adf2" },
  { id: "minecraft:deep_ocean", label: "Deep Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3f76e4" },
  { id: "minecraft:dripstone_caves", label: "Dripstone Caves", temp: 0.8, rain: true, sky: "#78a7ff", water: "#3f76e4" },
  { id: "minecraft:end_barrens", label: "End Barrens", temp: 0.5, water: "#3f76e4" },
  { id: "minecraft:end_highlands", label: "End Highlands", temp: 0.5, water: "#3f76e4" },
  { id: "minecraft:end_midlands", label: "End Midlands", temp: 0.5, water: "#3f76e4" },
  { id: "minecraft:eroded_badlands", label: "Eroded Badlands", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4", grass: "#90814d" },
  { id: "minecraft:flower_forest", label: "Flower Forest", temp: 0.7, rain: true, sky: "#79a6ff", water: "#3f76e4" },
  { id: "minecraft:frozen_ocean", label: "Frozen Ocean", temp: 0.0, rain: true, sky: "#7fa1ff", water: "#3938c9" },
  { id: "minecraft:frozen_peaks", label: "Frozen Peaks", temp: -0.7, rain: true, sky: "#859dff", water: "#3f76e4" },
  { id: "minecraft:frozen_river", label: "Frozen River", temp: 0.0, rain: true, sky: "#7fa1ff", water: "#3938c9" },
  { id: "minecraft:ice_spikes", label: "Ice Spikes", temp: 0.0, rain: true, sky: "#7fa1ff", water: "#3f76e4" },
  { id: "minecraft:jagged_peaks", label: "Jagged Peaks", temp: -0.7, rain: true, sky: "#859dff", water: "#3f76e4" },
  { id: "minecraft:lukewarm_ocean", label: "Lukewarm Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#45adf2" },
  { id: "minecraft:lush_caves", label: "Lush Caves", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3f76e4" },
  { id: "minecraft:nether_wastes", label: "Nether Wastes", temp: 2.0, water: "#3f76e4" },
  { id: "minecraft:ocean", label: "Ocean", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3f76e4" },
  { id: "minecraft:old_growth_birch_forest", label: "Old Growth Birch Forest", temp: 0.6, rain: true, sky: "#7aa5ff", water: "#3f76e4" },
  { id: "minecraft:old_growth_pine_taiga", label: "Old Growth Pine Taiga", temp: 0.3, rain: true, sky: "#7ca3ff", water: "#3f76e4" },
  { id: "minecraft:old_growth_spruce_taiga", label: "Old Growth Spruce Taiga", temp: 0.25, rain: true, sky: "#7da3ff", water: "#3f76e4" },
  { id: "minecraft:river", label: "River", temp: 0.5, rain: true, sky: "#7ba4ff", water: "#3f76e4" },
  { id: "minecraft:savanna_plateau", label: "Savanna Plateau", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4" },
  { id: "minecraft:small_end_islands", label: "Small End Islands", temp: 0.5, water: "#3f76e4" },
  { id: "minecraft:snowy_beach", label: "Snowy Beach", temp: 0.05, rain: true, sky: "#7fa1ff", water: "#3d57d6" },
  { id: "minecraft:snowy_slopes", label: "Snowy Slopes", temp: -0.3, rain: true, sky: "#829fff", water: "#3f76e4" },
  { id: "minecraft:soul_sand_valley", label: "Soul Sand Valley", temp: 2.0, water: "#3f76e4" },
  { id: "minecraft:sparse_jungle", label: "Sparse Jungle", temp: 0.95, rain: true, sky: "#77a8ff", water: "#3f76e4" },
  { id: "minecraft:stony_peaks", label: "Stony Peaks", temp: 1.0, rain: true, sky: "#76a8ff", water: "#3f76e4" },
  { id: "minecraft:stony_shore", label: "Stony Shore", temp: 0.2, rain: true, sky: "#7da2ff", water: "#3f76e4" },
  { id: "minecraft:sunflower_plains", label: "Sunflower Plains", temp: 0.8, rain: true, sky: "#78a7ff", water: "#3f76e4" },
  { id: "minecraft:the_end", label: "The End", temp: 0.5, water: "#3f76e4" },
  { id: "minecraft:warped_forest", label: "Warped Forest", temp: 2.0, water: "#3f76e4" },
  { id: "minecraft:windswept_forest", label: "Windswept Forest", temp: 0.2, rain: true, sky: "#7da2ff", water: "#3f76e4" },
  { id: "minecraft:windswept_gravelly_hills", label: "Windswept Gravelly Hills", temp: 0.2, rain: true, sky: "#7da2ff", water: "#3f76e4" },
  { id: "minecraft:windswept_hills", label: "Windswept Hills", temp: 0.2, rain: true, sky: "#7da2ff", water: "#3f76e4" },
  { id: "minecraft:windswept_savanna", label: "Windswept Savanna", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4" },
  { id: "minecraft:wooded_badlands", label: "Wooded Badlands", temp: 2.0, sky: "#6eb1ff", water: "#3f76e4", grass: "#90814d" },
];

export const FLAT_BIOME_IDS = new Set(FLAT_BIOMES.map((b) => b.id));

export function flatBiome(id: string): FlatBiomeOption | null {
  return FLAT_BIOMES.find((b) => b.id === id) ?? null;
}

/** 표시 이름 — "Badlands (메사)". 우리말이 없으면 영문만. */
export function flatBiomeLabel(id: string): string {
  const b = flatBiome(id);
  if (!b) return id.replace("minecraft:", "");
  return b.ko ? `${b.label} (${b.ko})` : b.label;
}

/**
 * 평지에서 실제로 달라지는 점. 날씨 기준은 바닐라 Biome.warmEnoughToRain 과 같은 **기온 0.15**
 * (paper-1.21.11 바이트코드 확인) — 그 미만이면 비 대신 눈이 내린다.
 */
export function flatBiomeNote(id: string): {
  weather: string;
  tint: string | null;
  sky?: string;
  water?: string;
  grass?: string;
} {
  const b = flatBiome(id);
  if (!b) return { weather: "", tint: null };
  const weather = !b.rain ? "비·눈 안 옴" : b.temp < 0.15 ? "눈 내림" : "비 내림";
  // 잔디 색이 지정된 바이옴은 색 칩으로 보여주고(말보다 빠르다), 색 대신 "보정"만 거는 둘은 말로 적는다.
  const tint = b.tint === "swamp" ? "잔디·물 탁함" : b.tint === "dark_forest" ? "잔디 어두움" : null;
  return { weather, tint, sky: b.sky, water: b.water, grass: b.grass };
}

/**
 * 0단 프리셋 — 대부분의 유저는 여기서 끝난다(코드 문자열을 볼 일이 없다).
 * `classic` 은 **지금의 기본 동작과 동일**해야 하므로 generator_settings 를 아예 안 보낸다(spec=null).
 */
export interface FlatPreset {
  id: string;
  label: string;
  desc: string;
  spec: FlatSpec | null; // null = 서버 기본 평지(현행과 완전히 동일한 경로)
  icon: string; // 인게임 GUI 아이콘(Material id) — 웹은 안 쓴다. 플러그인이 못 알아보면 잔디로 폴백.
}

/** 서버 기본 평지와 같은 층 구성 — 미리보기 그림·직접 꾸미기 시작값으로 쓴다(전송은 안 한다). */
export const CLASSIC_FLAT_SPEC: FlatSpec = {
  layers: [
    { block: "minecraft:bedrock", height: 1 },
    { block: "minecraft:dirt", height: 2 },
    { block: "minecraft:grass_block", height: 1 },
  ],
  biome: "minecraft:plains",
};

export const FLAT_PRESETS: FlatPreset[] = [
  {
    id: "classic",
    icon: "minecraft:grass_block",
    label: "기본 평지",
    desc: "잔디 · 흙 2 · 기반암. 지금까지와 똑같은 평지",
    spec: null,
  },
  {
    id: "high",
    icon: "minecraft:grass_block",
    label: "높은 평지",
    desc: "지표가 y=64 — 좌표가 익숙한 높이",
    spec: {
      layers: [
        { block: "minecraft:bedrock", height: 1 },
        { block: "minecraft:stone", height: 122 },
        { block: "minecraft:dirt", height: 4 },
        { block: "minecraft:grass_block", height: 1 },
      ],
      biome: "minecraft:plains",
    },
  },
  {
    id: "desert",
    icon: "minecraft:sand",
    label: "사막",
    desc: "모래 · 사암 지대. 낮에 밝고 그림자가 선명",
    spec: {
      layers: [
        { block: "minecraft:bedrock", height: 1 },
        { block: "minecraft:stone", height: 3 },
        { block: "minecraft:sandstone", height: 52 },
        { block: "minecraft:sand", height: 4 },
      ],
      biome: "minecraft:desert",
    },
  },
  {
    id: "snowy",
    icon: "minecraft:snow_block",
    label: "눈 벌판",
    desc: "눈 덮인 지면 + 눈 내리는 날씨",
    spec: {
      layers: [
        { block: "minecraft:bedrock", height: 1 },
        { block: "minecraft:stone", height: 3 },
        { block: "minecraft:dirt", height: 52 },
        { block: "minecraft:grass_block", height: 1 },
        { block: "minecraft:snow_block", height: 1 },
      ],
      biome: "minecraft:snowy_plains",
    },
  },
  {
    id: "stone",
    icon: "minecraft:stone",
    label: "돌 작업장",
    desc: "지표가 y=0 인 통짜 돌. 지하 파내기 좋음",
    spec: {
      layers: [
        { block: "minecraft:bedrock", height: 1 },
        { block: "minecraft:stone", height: 63 },
      ],
      biome: "minecraft:plains",
    },
  },
  {
    id: "void",
    icon: "minecraft:barrier",
    label: "공허",
    desc: "아무것도 없는 검은 하늘. 스폰에 발판만 놓아드려요",
    spec: {
      layers: [{ block: "minecraft:air", height: 1 }],
      biome: "minecraft:the_void",
    },
  },
];

export function flatPreset(id: string): FlatPreset | null {
  return FLAT_PRESETS.find((p) => p.id === id) ?? null;
}

/** 층이 전부 공기 = 공허 월드. 스폰 발판이 필요하고 구조물 오버라이드를 비운다. */
export function isVoidSpec(spec: FlatSpec): boolean {
  return spec.layers.every((l) => l.block === "minecraft:air" || l.height <= 0);
}

/** 총 두께(= 지표까지의 높이). 공허는 0. */
export function totalHeight(spec: FlatSpec): number {
  return spec.layers.reduce((n, l) => n + Math.max(0, l.height), 0);
}

/** 맨 위 블록의 y 좌표. 층은 min_y 부터 쌓이므로 −64 + 총두께 − 1. 공허면 null. */
export function surfaceY(spec: FlatSpec): number | null {
  const t = totalHeight(spec);
  if (t <= 0 || isVoidSpec(spec)) return null;
  return WORLD_MIN_Y + t - 1;
}

/** 검증 — 여기서 막지 못한 값은 서버에서 "조용히 기본 평지"가 되어 돌아온다. */
export function validateFlatSpec(spec: FlatSpec): { ok: true } | { ok: false; error: string } {
  if (!spec.layers.length) return { ok: false, error: "층을 하나 이상 추가해 주세요." };
  if (spec.layers.length > 32) return { ok: false, error: "층은 최대 32개까지 만들 수 있습니다." };
  for (const l of spec.layers) {
    if (!FLAT_BLOCK_IDS.has(l.block)) return { ok: false, error: `쓸 수 없는 블록입니다: ${l.block}` };
    if (!Number.isInteger(l.height) || l.height < 1 || l.height > WORLD_HEIGHT) {
      return { ok: false, error: "층 두께는 1 이상 384 이하의 정수여야 합니다." };
    }
  }
  const total = totalHeight(spec);
  if (total > WORLD_HEIGHT) {
    return { ok: false, error: `총 높이가 ${total}칸으로 세계 높이(384칸)를 넘습니다. 두께를 줄여주세요.` };
  }
  if (!FLAT_BIOME_IDS.has(spec.biome)) return { ok: false, error: `쓸 수 없는 바이옴입니다: ${spec.biome}` };
  return { ok: true };
}

/**
 * 마크 슈퍼플랫 화면의 코드 문자열 → FlatSpec.
 * 문법: `N*블록,블록,...;바이옴` — 층은 **아래→위**, `N*` 생략 시 1.
 */
export function parseFlatCode(code: string): { ok: true; spec: FlatSpec } | { ok: false; error: string } {
  const raw = (code || "").trim();
  if (!raw) return { ok: false, error: "코드가 비어 있습니다." };
  const semi = raw.indexOf(";");
  const layerPart = semi >= 0 ? raw.slice(0, semi) : raw;
  const biomePart = semi >= 0 ? raw.slice(semi + 1).trim() : "";

  const layers: FlatLayer[] = [];
  for (const chunk of layerPart.split(",")) {
    const piece = chunk.trim();
    if (!piece) continue;
    const star = piece.indexOf("*");
    const heightText = star >= 0 ? piece.slice(0, star).trim() : "1";
    const blockText = (star >= 0 ? piece.slice(star + 1) : piece).trim();
    const height = Number(heightText);
    if (!Number.isInteger(height) || height < 1) {
      return { ok: false, error: `층 두께를 읽을 수 없습니다: "${piece}"` };
    }
    const block = blockText.includes(":") ? blockText : `minecraft:${blockText}`;
    if (!FLAT_BLOCK_IDS.has(block)) {
      return { ok: false, error: `지원하지 않는 블록입니다: ${block}` };
    }
    layers.push({ block, height });
  }
  if (!layers.length) return { ok: false, error: "층을 읽을 수 없습니다." };

  const biome = biomePart ? (biomePart.includes(":") ? biomePart : `minecraft:${biomePart}`) : "minecraft:plains";
  if (!FLAT_BIOME_IDS.has(biome)) return { ok: false, error: `지원하지 않는 바이옴입니다: ${biome}` };

  const spec: FlatSpec = { layers, biome };
  const v = validateFlatSpec(spec);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, spec };
}

/**
 * 사람이 읽는 층 요약 — "잔디 블록 · 흙 2 · 기반암". 인게임 GUI lore 와 안내문에 쓴다.
 * 화면 순서(위→아래)로 적는다 — 마크 슈퍼플랫 화면과 같은 방향이어야 헷갈리지 않는다.
 */
export function describeLayers(spec: FlatSpec): string {
  return toDisplayOrder(spec.layers)
    .map((l) => {
      const name = flatBlockOption(l.block)?.label ?? l.block.replace("minecraft:", "");
      return l.height > 1 ? `${name} ${l.height}` : name;
    })
    .join(" · ");
}

/** FlatSpec → 마크 슈퍼플랫 코드 문자열(유저가 클라에 붙여넣어 확인할 수 있게). */
export function formatFlatCode(spec: FlatSpec): string {
  const layers = spec.layers.map((l) => (l.height > 1 ? `${l.height}*${l.block}` : l.block)).join(",");
  return `${layers};${spec.biome}`;
}

/**
 * FlatSpec → 서버가 실제로 먹는 JSON(FlatLevelGeneratorSettings 코덱 모양).
 * structure_overrides 는 현행 기본 평지와 같은 값으로 둔다 — 구조물 토글(WorldOptions.generateStructures)이
 * 여전히 상위 스위치라, 이 목록이 있어도 토글이 꺼져 있으면 아무것도 생성되지 않는다.
 * 단 공허 월드는 허공에 구조물이 떠버리므로 비운다(바닐라 The Void 프리셋과 동일).
 */
export function toGeneratorSettings(spec: FlatSpec): string {
  return JSON.stringify({
    layers: spec.layers.map((l) => ({ block: l.block, height: l.height })),
    biome: spec.biome,
    features: false,
    lakes: false,
    structure_overrides: isVoidSpec(spec) ? [] : ["minecraft:strongholds", "minecraft:villages"],
  });
}

/** UI 표시용(위→아래) ↔ 정본(아래→위) 뒤집기는 **오직 이 두 함수에서만** 한다. */
export function toDisplayOrder<T>(bottomUp: T[]): T[] {
  return [...bottomUp].reverse();
}
export function fromDisplayOrder<T>(topDown: T[]): T[] {
  return [...topDown].reverse();
}
