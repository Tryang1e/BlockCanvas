import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

const {
  kstDayKey,
  dayKeyStart,
  dayKeyEnd,
  shiftDayKey,
  dayKeyDiff,
  kstWeekKey,
  weekKeyOfDay,
  weekDayKeys,
  planQuests,
  rerollPlan,
  questTitle,
  questHint,
  questIcon,
  questUnit,
  QUEST_DEFS,
  QUEST_SLOTS,
  computeStreak,
  freezeLeft,
} = await import('../../src/lib/questCatalog.ts')

type StreakState = {
  lastDay: string | null
  streak: number
  freezeWeek: string | null
  freezeUsed: number
}
const st = (o: Partial<StreakState>): StreakState => ({ lastDay: null, streak: 0, freezeWeek: null, freezeUsed: 0, ...o })

describe('일일 퀘스트 — KST 날짜 경계', () => {
  test('자정 경계는 UTC+9 로 끊는다', () => {
    // 2026-09-01 14:59:59Z = KST 09-01 23:59:59 → 아직 어제
    assert.equal(kstDayKey(Date.parse('2026-09-01T14:59:59Z')), '2026-09-01')
    // 2026-09-01 15:00:00Z = KST 09-02 00:00:00 → 날이 바뀐다
    assert.equal(kstDayKey(Date.parse('2026-09-01T15:00:00Z')), '2026-09-02')
  })

  test('dayKeyStart 는 그 날짜의 KST 자정 instant 다', () => {
    assert.equal(dayKeyStart('2026-09-02').toISOString(), '2026-09-01T15:00:00.000Z')
    assert.equal(dayKeyEnd('2026-09-02').toISOString(), '2026-09-02T15:00:00.000Z')
  })

  test('시작 instant 를 되읽으면 같은 키가 나온다(왕복)', () => {
    for (const k of ['2026-01-01', '2026-02-28', '2028-02-29', '2026-12-31']) {
      assert.equal(kstDayKey(dayKeyStart(k).getTime()), k)
    }
  })

  test('shiftDayKey 는 월·연·윤년 경계를 넘는다', () => {
    assert.equal(shiftDayKey('2026-09-01', -1), '2026-08-31')
    assert.equal(shiftDayKey('2026-01-01', -1), '2025-12-31')
    assert.equal(shiftDayKey('2028-02-28', 1), '2028-02-29') // 2028 은 윤년
    assert.equal(shiftDayKey('2026-02-28', 1), '2026-03-01')
  })

  test('dayKeyDiff 는 두 날짜의 일수 차이', () => {
    assert.equal(dayKeyDiff('2026-09-01', '2026-09-01'), 0)
    assert.equal(dayKeyDiff('2026-09-02', '2026-09-01'), 1)
    assert.equal(dayKeyDiff('2026-09-01', '2026-08-30'), 2)
    assert.equal(dayKeyDiff('2026-01-01', '2025-12-31'), 1)
  })
})

describe('일일 퀘스트 — 주 경계', () => {
  test('주는 월요일에 시작하고 7일을 돌려준다', () => {
    // 2026-09-01 은 화요일 → 그 주 월요일은 08-31
    const days = weekDayKeys(dayKeyStart('2026-09-01').getTime())
    assert.equal(days.length, 7)
    assert.equal(days[0], '2026-08-31')
    assert.equal(days[6], '2026-09-06')
    assert.ok(days.includes('2026-09-01'))
  })

  test('weekKeyOfDay 와 kstWeekKey 가 같은 주를 가리킨다', () => {
    const k = weekKeyOfDay('2026-09-01')
    assert.match(k, /^\d{4}-W\d{2}$/)
    assert.equal(k, kstWeekKey(dayKeyStart('2026-09-01').getTime()))
    // 같은 주 안의 다른 날도 같은 주 키
    assert.equal(weekKeyOfDay('2026-09-06'), k)
    // 일요일 다음날(월)은 다른 주
    assert.notEqual(weekKeyOfDay('2026-09-07'), k)
  })

  test('주 키로 되돌린 7일 목록이 그 주와 일치한다(왕복)', () => {
    const k = weekKeyOfDay('2026-09-01')
    const days = weekDayKeys(k)
    assert.equal(days[0], '2026-08-31')
    assert.ok(days.every((d: string) => weekKeyOfDay(d) === k))
  })
})

describe('일일 퀘스트 — 배정', () => {
  const BASE = 100

  test('같은 (유저, 날짜)면 몇 번을 뽑아도 같다', () => {
    const a = planQuests('user-a', '2026-09-01', BASE)
    const b = planQuests('user-a', '2026-09-01', BASE)
    assert.deepEqual(a, b)
  })

  test('슬롯 구성은 건축 → 탐방 → 커뮤니티 그룹으로 고정', () => {
    for (let i = 0; i < 200; i++) {
      const qs = planQuests(`u${i}`, shiftDayKey('2026-09-01', i), BASE)
      assert.equal(qs.length, QUEST_SLOTS)
      assert.deepEqual(qs.map((q: { slot: number }) => q.slot), [0, 1, 2])
      assert.equal(QUEST_DEFS[qs[0].metric].group, 'build')
      assert.equal(QUEST_DEFS[qs[1].metric].group, 'explore')
      assert.equal(QUEST_DEFS[qs[2].metric].group, 'community')
    }
  })

  test('진행도가 겹치는 지표가 같은 날 두 개 오지 않는다', () => {
    // ⚠⚠ recommend 는 '오늘 추천 수'를 종류 무관으로 센다 → 두 개면 추천 1건이 둘 다 완료시킨다.
    //   (recommend ⊂ community 는 허용 — community 목표가 2 이상이라 동시 완료가 안 된다.)
    for (let i = 0; i < 500; i++) {
      const qs = planQuests(`u${i}`, shiftDayKey('2026-09-01', i), BASE)
      const metrics = qs.map((q: { metric: string }) => q.metric)
      assert.ok(metrics.filter((m: string) => m === 'recommend').length <= 1, `추천 중복: ${metrics}`)
      assert.equal(new Set(metrics).size, metrics.length, `같은 지표 중복: ${metrics}`)
    }
  })

  test('슬롯마다 두 종류가 모두 나온다(풀이 죽지 않았는지)', () => {
    const seen: Set<string>[] = [new Set(), new Set(), new Set()]
    for (let i = 0; i < 300; i++) {
      const qs = planQuests(`u${i}`, shiftDayKey('2026-09-01', i), BASE)
      qs.forEach((q: { slot: number; metric: string }) => seen[q.slot].add(q.metric))
    }
    assert.deepEqual([...seen[0]].sort(), ['block_net', 'playtime'])
    assert.deepEqual([...seen[1]].sort(), ['recommend', 'visit'])
    assert.deepEqual([...seen[2]].sort(), ['community', 'dashboard'])
  })

  test('리롤은 같은 슬롯 안에서, 반드시 다른 것으로 바꾼다', () => {
    // 코인을 냈는데 똑같은 게 나오면 버그로 보인다 → (지표, 목표치)가 항상 달라야 한다.
    for (let i = 0; i < 200; i++) {
      const id = `u${i}`
      const qs = planQuests(id, '2026-09-01', BASE)
      for (const q of qs) {
        for (let seq = 0; seq < 3; seq++) {
          const next = rerollPlan(id, '2026-09-01', q.slot, seq, q, BASE)
          assert.equal(next.slot, q.slot)
          assert.equal(QUEST_DEFS[next.metric].group, QUEST_DEFS[q.metric].group, '슬롯 밖으로 나갔다')
          assert.ok(next.metric !== q.metric || next.target !== q.target, `안 바뀜: ${q.metric}/${q.target}`)
          assert.ok(QUEST_DEFS[next.metric].targets.includes(next.target))
          assert.equal(next.coin, Math.max(1, Math.round(BASE * QUEST_DEFS[next.metric].coinWeight)))
        }
      }
    }
  })

  test('같은 순번의 리롤은 결과가 재현된다(결정적)', () => {
    const q = planQuests('reroll-me', '2026-09-01', BASE)[0]
    const a = rerollPlan('reroll-me', '2026-09-01', 0, 0, q, BASE)
    const b = rerollPlan('reroll-me', '2026-09-01', 0, 0, q, BASE)
    assert.deepEqual(a, b)
  })

  test("'오늘의 블록'(material)은 배정도 정의도 남아 있지 않다", () => {
    // 2026-09-04 폐기. 라이브에 남아 있던 그날 배정분 8행은 스크립트로 옮겼고(전부 진행도 0),
    // 그 뒤로는 material 행이 생길 수 없으므로 정의를 지워도 막히는 사람이 없다.
    for (let i = 0; i < 200; i++) {
      const qs = planQuests(`u${i}`, shiftDayKey('2026-09-01', i), BASE)
      assert.ok(!qs.some((q: { metric: string }) => q.metric === 'material'))
    }
    assert.equal(QUEST_DEFS.material, undefined)
    assert.equal(questTitle({ metric: 'material', target: 40 }), '알 수 없는 퀘스트')
  })

  test('목표치는 그 지표의 후보 중 하나, 보상은 가중치 적용 스냅샷', () => {
    for (let i = 0; i < 30; i++) {
      for (const q of planQuests(`u${i}`, '2026-09-01', BASE)) {
        const def = QUEST_DEFS[q.metric]
        assert.ok(def.targets.includes(q.target), `${q.metric} 목표치 ${q.target} 가 후보 밖`)
        assert.equal(q.coin, Math.max(1, Math.round(BASE * def.coinWeight)))
      }
    }
  })

  test('사람마다 다른 퀘스트가 나온다(전원 동일이면 배정이 죽은 것)', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 40; i++) {
      const qs = planQuests(`user-${i}`, '2026-09-01', BASE)
      seen.add(`${qs[0].metric}:${qs[0].target}/${qs[2].metric}:${qs[2].target}`)
    }
    assert.ok(seen.size > 3, `40명이 ${seen.size}종 조합밖에 못 받았다`)
  })

  test('questCoin 이 0 이어도 보상은 최소 1(0 코인 퀘스트 방지)', () => {
    for (const q of planQuests('u', '2026-09-01', 0)) assert.ok(q.coin >= 1)
  })
})

describe('일일 퀘스트 — 연속(스트릭)', () => {
  const TODAY = '2026-09-03' // 목요일 — 2026-W36 안쪽이라 유예 주 판정이 today 와 같은 주다

  test('첫 완주는 연속 1일', () => {
    assert.deepEqual(computeStreak(st({}), TODAY, 1), { streak: 1, freezeSpent: 0 })
  })

  test('어제 완주했으면 그냥 +1 (유예 소모 없음)', () => {
    const r = computeStreak(st({ lastDay: '2026-09-02', streak: 7 }), TODAY, 1)
    assert.deepEqual(r, { streak: 8, freezeSpent: 0 })
  })

  test('하루 빠졌으면 유예 1개를 써서 연속을 잇는다', () => {
    const r = computeStreak(st({ lastDay: '2026-09-01', streak: 7 }), TODAY, 1)
    assert.deepEqual(r, { streak: 8, freezeSpent: 1 })
  })

  test('유예가 없으면 하루만 빠져도 1부터 다시', () => {
    const r = computeStreak(st({ lastDay: '2026-09-01', streak: 7 }), TODAY, 0)
    assert.deepEqual(r, { streak: 1, freezeSpent: 0 })
  })

  test('이번 주 유예를 이미 썼으면 다시 못 쓴다', () => {
    const week = weekKeyOfDay(TODAY)
    const r = computeStreak(st({ lastDay: '2026-09-01', streak: 7, freezeWeek: week, freezeUsed: 1 }), TODAY, 1)
    assert.deepEqual(r, { streak: 1, freezeSpent: 0 })
  })

  test('지난 주에 쓴 유예는 이번 주에 다시 찬다(충전 잡이 없다)', () => {
    const r = computeStreak(st({ lastDay: '2026-09-01', streak: 7, freezeWeek: '2026-W01', freezeUsed: 1 }), TODAY, 1)
    assert.deepEqual(r, { streak: 8, freezeSpent: 1 })
  })

  test('이틀 빠지면 유예 1개로는 못 메우고, 2개면 메운다', () => {
    const two = st({ lastDay: '2026-08-31', streak: 7 }) // 09-01·09-02 두 날 빠짐
    assert.deepEqual(computeStreak(two, TODAY, 1), { streak: 1, freezeSpent: 0 })
    assert.deepEqual(computeStreak(two, TODAY, 2), { streak: 8, freezeSpent: 2 })
  })

  test('오래 비웠으면(유예 범위 밖) 무조건 1부터', () => {
    const r = computeStreak(st({ lastDay: '2026-08-01', streak: 30 }), TODAY, 2)
    assert.deepEqual(r, { streak: 1, freezeSpent: 0 })
  })

  test('같은 날 두 번 불려도 연속이 두 번 오르지 않는다', () => {
    const r = computeStreak(st({ lastDay: TODAY, streak: 5 }), TODAY, 1)
    assert.deepEqual(r, { streak: 5, freezeSpent: 0 })
  })

  test('점검일은 빠진 날로 세지 않는다 — 유예도 쓰지 않는다', () => {
    // 하루 빠졌지만 그날이 서버 점검이었다 → 유저 책임이 아니므로 유예 없이 그냥 이어진다.
    const s = st({ lastDay: '2026-09-01', streak: 7 })
    assert.deepEqual(computeStreak(s, TODAY, 0, 1), { streak: 8, freezeSpent: 0 })
    // 유예가 있어도 점검일에는 쓰이지 않아야 한다(다음에 진짜 빠질 때 남아 있어야 함)
    assert.deepEqual(computeStreak(s, TODAY, 1, 1), { streak: 8, freezeSpent: 0 })
  })

  test('점검 이틀이면 유예 없이도 이어진다', () => {
    const s = st({ lastDay: '2026-08-31', streak: 7 }) // 09-01·09-02 두 날 빠짐
    assert.deepEqual(computeStreak(s, TODAY, 0, 2), { streak: 8, freezeSpent: 0 })
  })

  test('점검 하루 + 진짜 결석 하루면 유예 1장으로 메운다', () => {
    const s = st({ lastDay: '2026-08-31', streak: 7 })
    assert.deepEqual(computeStreak(s, TODAY, 1, 1), { streak: 8, freezeSpent: 1 })
    assert.deepEqual(computeStreak(s, TODAY, 0, 1), { streak: 1, freezeSpent: 0 }) // 유예가 없으면 끊긴다
  })

  test('점검일 수가 간격보다 커도 음수로 새지 않는다', () => {
    const s = st({ lastDay: '2026-09-02', streak: 7 }) // 빠진 날 0
    assert.deepEqual(computeStreak(s, TODAY, 0, 99), { streak: 8, freezeSpent: 0 })
  })

  test('점검일을 세지 않으면(0) 기존 동작 그대로다', () => {
    const s = st({ lastDay: '2026-09-01', streak: 7 })
    assert.deepEqual(computeStreak(s, TODAY, 1), computeStreak(s, TODAY, 1, 0))
  })

  test('freezeLeft 는 이번 주 소모분만 차감한다', () => {
    const week = weekKeyOfDay(TODAY)
    assert.equal(freezeLeft({ freezeWeek: null, freezeUsed: 0 }, week, 1), 1)
    assert.equal(freezeLeft({ freezeWeek: week, freezeUsed: 1 }, week, 1), 0)
    assert.equal(freezeLeft({ freezeWeek: '2026-W01', freezeUsed: 9 }, week, 1), 1) // 다른 주 소모분은 무시
    assert.equal(freezeLeft({ freezeWeek: null, freezeUsed: 0 }, week, 0), 0) // 기능 끔
  })
})

describe('일일 퀘스트 — 표시 문구', () => {
  test('제목에 목표치가 들어간다', () => {
    assert.equal(questTitle({ metric: 'block_net', target: 200 }), '블록 200개 놓기')
    assert.equal(questTitle({ metric: 'playtime', target: 45 }), '45분 접속하기')
    assert.equal(questTitle({ metric: 'recommend', target: 1 }), '다른 사람 건축물 1곳 추천하기')
  })

  test('모르는 지표도 죽지 않는다', () => {
    assert.equal(questTitle({ metric: 'nope', target: 1 }), '알 수 없는 퀘스트')
  })

  // ⚠ 회귀: DB 에 이미 배정된 행은 옛 이름(reaction)을 들고 있다. 표시 함수가 별칭을 안 태우면
  //   카드에 "알 수 없는 퀘스트"가 뜬다(2026-09-04 실제 발생 — 단위/아이콘만 별칭을 타고 있었다).
  test('구 metric(reaction)도 현재 문구로 표시된다', () => {
    const legacy = { metric: 'reaction', target: 3 }
    const current = { metric: 'community', target: 3 }
    assert.equal(questTitle(legacy), questTitle(current))
    assert.equal(questHint(legacy), questHint(current))
    assert.equal(questIcon('reaction'), questIcon('community'))
    assert.equal(questUnit('reaction'), questUnit('community'))
    assert.notEqual(questTitle(legacy), '알 수 없는 퀘스트')
  })
})
