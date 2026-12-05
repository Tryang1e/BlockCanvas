import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import {
  extendSubscriptionUntil,
  extendLiteUntil,
  deferLiteAfterPremium,
  subscriptionUntilAtLeast,
} from '../../src/lib/subscription.ts'

const DAY = 24 * 60 * 60 * 1000
const days = (n: number) => new Date(Date.now() + n * DAY)
/** 날짜를 '지금부터 며칠'로 환산(부동소수 오차 흡수용 반올림). */
const inDays = (d: Date | null) => (d == null ? null : Math.round((d.getTime() - Date.now()) / DAY))

describe('두 클럭 직렬화 — 라이트는 프리미엄 뒤에 줄을 선다', () => {
  test('프리미엄이 살아있으면 라이트는 프리미엄 만료 뒤부터 시작한다', () => {
    // 프리미엄 20일 남음 + 라이트 30일 구매 → 20일 뒤부터 30일 = 50일
    assert.equal(inDays(extendLiteUntil(null, days(20), 30)), 50)
  })

  test('프리미엄이 없으면 지금부터 시작한다(기존 동작)', () => {
    assert.equal(inDays(extendLiteUntil(null, null, 30)), 30)
    assert.equal(inDays(extendLiteUntil(null, days(-5), 30)), 30) // 만료된 프리미엄은 무시
  })

  test('라이트끼리는 이어붙인다(합산)', () => {
    assert.equal(inDays(extendLiteUntil(days(10), null, 30)), 40)
  })

  test('라이트·프리미엄이 둘 다 있으면 더 먼 쪽 뒤에 붙는다', () => {
    assert.equal(inDays(extendLiteUntil(days(10), days(40), 30)), 70)
    assert.equal(inDays(extendLiteUntil(days(50), days(40), 30)), 80)
  })
})

describe('프리미엄 연장 시 라이트 잔여 보존(deferLiteAfterPremium)', () => {
  test('프리미엄 뒤에 대기 중인 라이트는 같은 일수만큼 밀린다', () => {
    // 프리미엄 20일 + 그 뒤 라이트 10일(=50일 시점 만료). 프리미엄 +30 → 라이트도 +30
    assert.equal(inDays(deferLiteAfterPremium(days(50), days(20), 30)), 80)
  })

  test('라이트 잔여가 없으면 건드리지 않는다', () => {
    assert.equal(deferLiteAfterPremium(null, days(20), 30), null)
    assert.equal(deferLiteAfterPremium(days(-1), days(20), 30), null)
  })

  test('프리미엄에 완전히 가려진 구 데이터는 소급해서 되살리지 않는다', () => {
    // 라이트 10일 < 프리미엄 20일 → 이미 가려진 잔여. null(변경 없음)
    assert.equal(deferLiteAfterPremium(days(10), days(20), 30), null)
  })

  test('프리미엄이 만료 상태면 라이트 잔여는 지금 기준으로 대기 중이므로 밀린다', () => {
    assert.equal(inDays(deferLiteAfterPremium(days(10), null, 30)), 40)
  })

  test('총 이용 가능일이 보존된다 — 프리미엄 연장이 라이트를 잡아먹지 않는다', () => {
    const premium = days(20)
    const lite = days(50) // 프리미엄 뒤 30일 대기
    const p2 = extendSubscriptionUntil(premium, 30)
    const l2 = deferLiteAfterPremium(lite, premium, 30)!
    // 프리미엄 50일 + 라이트 30일 = 80일. 라이트 30일이 그대로 살아있어야 한다.
    assert.equal(inDays(p2), 50)
    assert.equal(inDays(l2), 80)
    assert.equal(inDays(l2)! - inDays(p2)!, 30)
  })
})

describe('기존 동작 회귀 — 프리미엄 클럭 자체는 그대로', () => {
  test('extendSubscriptionUntil 은 잔여 위에 이어붙인다', () => {
    assert.equal(inDays(extendSubscriptionUntil(days(10), 30)), 40)
    assert.equal(inDays(extendSubscriptionUntil(null, 30)), 30)
    assert.equal(inDays(extendSubscriptionUntil(days(-10), 30)), 30)
  })

  test('subscriptionUntilAtLeast 는 보장선만 올린다(가산 아님)', () => {
    assert.equal(inDays(subscriptionUntilAtLeast(days(50), 30)), 50) // 이미 더 멀면 그대로
    assert.equal(inDays(subscriptionUntilAtLeast(days(10), 30)), 30) // 모자라면 끌어올림
  })
})
