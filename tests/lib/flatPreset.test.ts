import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

const {
  parseFlatCode,
  formatFlatCode,
  toGeneratorSettings,
  validateFlatSpec,
  flatBiomeLabel,
  flatBiomeNote,
  FLAT_BIOMES,
  surfaceY,
  totalHeight,
  isVoidSpec,
  toDisplayOrder,
  fromDisplayOrder,
  CLASSIC_FLAT_SPEC,
  FLAT_PRESETS,
  flatPreset,
  describeLayers,
} = await import('../../src/lib/flatPreset.ts')

describe('평지 층 구성(flatPreset)', () => {
  test('마크 슈퍼플랫 코드를 아래→위 순서로 읽는다', () => {
    const r = parseFlatCode('minecraft:bedrock,2*minecraft:dirt,minecraft:grass_block;minecraft:plains')
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.deepEqual(r.spec.layers, [
      { block: 'minecraft:bedrock', height: 1 },
      { block: 'minecraft:dirt', height: 2 },
      { block: 'minecraft:grass_block', height: 1 },
    ])
    assert.equal(r.spec.biome, 'minecraft:plains')
  })

  test('네임스페이스를 생략해도 읽고, 코드로 되돌리면 원본과 같아진다', () => {
    const r = parseFlatCode('bedrock,3*stone,116*sandstone;desert')
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(
      formatFlatCode(r.spec),
      'minecraft:bedrock,3*minecraft:stone,116*minecraft:sandstone;minecraft:desert'
    )
  })

  test('팔레트에 없는 블록·바이옴은 거부한다 (서버에 보내면 조용히 기본 평지가 된다)', () => {
    assert.equal(parseFlatCode('minecraft:bedrok;minecraft:plains').ok, false)
    assert.equal(parseFlatCode('minecraft:stone;minecraft:nowhere').ok, false)
  })

  test('총 높이가 세계 높이(384)를 넘으면 거부한다', () => {
    const v = validateFlatSpec({
      layers: [{ block: 'minecraft:stone', height: 384 }, { block: 'minecraft:dirt', height: 1 }],
      biome: 'minecraft:plains',
    })
    assert.equal(v.ok, false)
  })

  test('지표 y = −64 + 총두께 − 1 위에 선다', () => {
    // 사장님 스크린샷의 구성(사암 116 / 돌 3 / 기반암 1) = 지표 y=55, 서 있는 높이 y=56
    const r = parseFlatCode('minecraft:bedrock,3*minecraft:stone,116*minecraft:sandstone;minecraft:desert')
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(totalHeight(r.spec), 120)
    assert.equal(surfaceY(r.spec), 55)
  })

  test('기본 평지는 지표 y=−61 (바닐라 슈퍼플랫과 동일)', () => {
    assert.equal(surfaceY(CLASSIC_FLAT_SPEC), -61)
  })

  test('서버가 먹는 JSON 은 FlatLevelGeneratorSettings 코덱 모양이다', () => {
    const json = JSON.parse(toGeneratorSettings(CLASSIC_FLAT_SPEC))
    assert.deepEqual(json.layers, [
      { block: 'minecraft:bedrock', height: 1 },
      { block: 'minecraft:dirt', height: 2 },
      { block: 'minecraft:grass_block', height: 1 },
    ])
    assert.equal(json.biome, 'minecraft:plains')
    assert.equal(json.features, false)
    assert.equal(json.lakes, false)
    // 현행 기본 평지와 같은 오버라이드 — 구조물 토글(WorldOptions)이 여전히 상위 스위치다.
    assert.deepEqual(json.structure_overrides, ['minecraft:strongholds', 'minecraft:villages'])
  })

  test('공허 월드는 구조물 오버라이드를 비운다 (허공에 뜬 마을 방지)', () => {
    const spec = { layers: [{ block: 'minecraft:air', height: 1 }], biome: 'minecraft:the_void' }
    assert.equal(isVoidSpec(spec), true)
    assert.deepEqual(JSON.parse(toGeneratorSettings(spec)).structure_overrides, [])
  })

  test('표시 순서 뒤집기는 두 번 하면 제자리다 (위→아래 ↔ 아래→위)', () => {
    assert.deepEqual(fromDisplayOrder(toDisplayOrder(CLASSIC_FLAT_SPEC.layers)), CLASSIC_FLAT_SPEC.layers)
    // 표시 첫 줄 = 맨 위 층
    assert.equal(toDisplayOrder(CLASSIC_FLAT_SPEC.layers)[0].block, 'minecraft:grass_block')
  })

  test('모든 프리셋이 검증을 통과한다', () => {
    for (const p of FLAT_PRESETS) {
      if (!p.spec) continue // classic = 서버 기본(전송 안 함)
      assert.equal(validateFlatSpec(p.spec).ok, true, `${p.id} 프리셋이 검증에 걸림`)
    }
  })

  // 바이옴 표는 1.21.11 서버 jar(worldgen/biome/*.json + en_us.json)에서 뽑은 값이다.
  // 손으로 고치다 빠뜨리면 붙여넣은 코드가 반려되므로 개수와 대표값을 못 박아 둔다.
  test('바이옴 65종 = 그 버전에 실존하는 전부', () => {
    assert.equal(FLAT_BIOMES.length, 65)
    assert.equal(new Set(FLAT_BIOMES.map((b) => b.id)).size, 65)
    for (const b of FLAT_BIOMES) assert.match(b.id, /^minecraft:[a-z_]+$/)
  })

  test('표시 이름은 공식 영문명 + 알아보기 쉬운 우리말', () => {
    // 공식 한국어 번역("악지")은 아무도 못 알아봐서 영문을 앞세운다.
    assert.equal(flatBiomeLabel('minecraft:badlands'), 'Badlands (메사)')
    assert.equal(flatBiomeLabel('minecraft:plains'), 'Plains (평원)')
    assert.equal(flatBiomeLabel('minecraft:bamboo_jungle'), 'Bamboo Jungle') // 우리말 없으면 영문만
  })

  test('날씨는 바닐라와 같은 기준(has_precipitation + 기온 0.15)으로 유도한다', () => {
    assert.equal(flatBiomeNote('minecraft:desert').weather, '비·눈 안 옴') // has_precipitation=false
    assert.equal(flatBiomeNote('minecraft:snowy_plains').weather, '눈 내림') // temp 0.0 < 0.15
    assert.equal(flatBiomeNote('minecraft:plains').weather, '비 내림') // temp 0.8
  })

  test('색은 게임 데이터 그대로', () => {
    assert.equal(flatBiomeNote('minecraft:badlands').grass, '#90814d')
    assert.equal(flatBiomeNote('minecraft:pale_garden').sky, '#b9b9b9')
    assert.equal(flatBiomeNote('minecraft:swamp').water, '#617b64')
    assert.equal(flatBiomeNote('minecraft:plains').grass, undefined) // 잔디 색 미지정(콜러맵 유도)
    assert.equal(flatBiomeNote('minecraft:swamp').tint, '잔디·물 탁함')
  })

  // 인게임 지면 선택 GUI(FlatPresetMenu)가 이 값들을 그대로 그린다 — world-manage 의 flat-presets 응답 계약.
  test('프리셋마다 인게임 아이콘이 있다', () => {
    for (const p of FLAT_PRESETS) assert.match(p.icon, /^minecraft:[a-z_]+$/, `${p.id} 아이콘 없음`)
  })

  test('층 요약은 화면 순서(위→아래)로 적는다', () => {
    assert.equal(describeLayers(CLASSIC_FLAT_SPEC), '잔디 블록 · 흙 2 · 기반암')
  })

  test('모르는 프리셋 id 는 기본 평지로 떨어진다 (구 jar 호환)', () => {
    assert.equal(flatPreset('nope'), null)
    assert.equal(flatPreset('classic')?.spec, null) // classic = 서버 기본(전송 안 함)
  })

  test('"높은 평지" 프리셋은 이름대로 지표가 y=64 다', () => {
    const high = FLAT_PRESETS.find((p) => p.id === 'high')
    assert.ok(high?.spec)
    assert.equal(surfaceY(high.spec) + 1, 64)
  })
})
