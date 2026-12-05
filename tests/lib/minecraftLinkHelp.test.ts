import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeMinecraftLinkError,
  oauthErrorParamCode,
  minecraftLinkHelp,
  MINECRAFT_LINK_FAQ_CODES,
  type MinecraftLinkErrorCode,
} from '../../src/lib/minecraftLinkHelp.ts'

const ALL: MinecraftLinkErrorCode[] = [
  'cancelled', 'no_xbox_profile', 'kr_verification', 'child_account', 'xbox_region',
  'no_java', 'already_linked', 'blocked', 'oauth_not_configured', 'invalid_state', 'oauth_failed',
]

describe('연동 실패 코드 정규화', () => {
  test('알려진 코드는 그대로, 모르는 값은 oauth_failed', () => {
    assert.equal(normalizeMinecraftLinkError('kr_verification'), 'kr_verification')
    assert.equal(normalizeMinecraftLinkError('<script>'), 'oauth_failed')
    assert.equal(normalizeMinecraftLinkError(undefined), 'oauth_failed')
  })
  test('Microsoft 가 돌려준 access_denied 는 로그인 취소', () => {
    assert.equal(oauthErrorParamCode('access_denied'), 'cancelled')
    assert.equal(oauthErrorParamCode('server_error'), 'oauth_failed')
  })
})

describe('원인별 안내', () => {
  test('모든 코드에 제목이 있다', () => {
    for (const code of ALL) assert.ok(minecraftLinkHelp(code).title.length > 0, code)
  })
  test('한국 계정 인증 안내는 Xbox 계정 페이지로 보낸다', () => {
    assert.ok(minecraftLinkHelp('kr_verification').links.some((l) => l.href === 'https://account.xbox.com/'))
  })
  test('Xbox 프로필 없음 안내는 xbox.com 으로 보낸다', () => {
    assert.ok(minecraftLinkHelp('no_xbox_profile').links.some((l) => l.href.startsWith('https://www.xbox.com/')))
  })
  test('자녀 계정 안내는 Microsoft 가족 설정으로 보낸다', () => {
    assert.ok(minecraftLinkHelp('child_account').links.some((l) => l.href === 'https://family.microsoft.com/'))
  })
  test('자바 프로필 없음 안내는 세 가지 경우를 모두 짚는다', () => {
    assert.equal(minecraftLinkHelp('no_java').steps.length, 3)
  })
  test('이미 연결됨 안내는 Discord로 새 계정을 또 만든 경우의 정리 방법도 알려 준다', () => {
    const steps = minecraftLinkHelp('already_linked').steps.join(' ')
    assert.match(steps, /Discord로 새로 가입/)
    assert.match(steps, /탈퇴/)
    assert.match(steps, /Discord를 연결/)
  })
  test('자주 막히는 경우 목록은 알려진 코드만 담는다', () => {
    for (const code of MINECRAFT_LINK_FAQ_CODES) assert.ok(ALL.includes(code), code)
  })
})
