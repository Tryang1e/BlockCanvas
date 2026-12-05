import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

// session.ts 는 호출 시점에 env 를 읽는다 — import 전에 합성 키를 넣어 둔다(실제 .env·DB 는 열지 않음).
process.env.SESSION_SECRET = 'discord-signup-test-key-with-at-least-32-chars'

import { signSession, verifySession } from '../../src/lib/session.ts'
import {
  DISCORD_SIGNUP_TTL_MS,
  encodePendingDiscordSignup,
  decodePendingDiscordSignup,
  suggestDiscordNickname,
  discordLoginDecision,
  parseAuthReturn,
  discordStartUrl,
  confirmsHandle,
} from '../../src/lib/discordSignup.ts'

const sample = { id: '123456789012345678', username: 'steve_01', globalName: '스티브', inGuild: true }
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex')

describe('가입 대기 Discord 신원 쿠키', () => {
  test('signSession 으로 서명한 뒤 되살리면 원래 신원이 그대로 나온다', () => {
    const token = signSession(encodePendingDiscordSignup(sample), 0, DISCORD_SIGNUP_TTL_MS)
    assert.deepEqual(decodePendingDiscordSignup(verifySession(token)), sample)
  })

  test('서명을 한 글자라도 바꾸면 신원을 돌려주지 않는다', () => {
    const token = signSession(encodePendingDiscordSignup(sample), 0, DISCORD_SIGNUP_TTL_MS)
    const last = token.slice(-1)
    const tampered = token.slice(0, -1) + (last === 'A' ? 'B' : 'A')
    assert.equal(decodePendingDiscordSignup(verifySession(tampered)), null)
  })

  test('일반 로그인 세션 이름·깨진 값·형식이 틀린 신원은 거절한다', () => {
    assert.equal(decodePendingDiscordSignup('steve'), null)
    assert.equal(decodePendingDiscordSignup('dcsignup:zz'), null)
    assert.equal(decodePendingDiscordSignup('dcsignup:' + hex('{"id":"abc"}')), null)
    assert.equal(decodePendingDiscordSignup(null), null)
  })
})

describe('가입 대기 신원 만들기(encode)', () => {
  test('긴 이름도 되살릴 수 있는 길이(64)로 줄여 담는다 — 이모지를 반으로 자르지 않는다', () => {
    const long = { id: sample.id, username: 'a'.repeat(100), globalName: '😀'.repeat(40), inGuild: true }
    const back = decodePendingDiscordSignup(encodePendingDiscordSignup(long))
    assert.equal(back?.username, 'a'.repeat(64))
    assert.equal(back?.globalName, '😀'.repeat(32))
  })

  test('빈 표시 이름은 없음(null)으로 담는다', () => {
    assert.equal(decodePendingDiscordSignup(encodePendingDiscordSignup({ ...sample, globalName: '' }))?.globalName, null)
  })

  test('되살릴 수 없는 신원(이상한 id·빈 아이디)은 만들지 않고 오류를 낸다', () => {
    assert.throws(() => encodePendingDiscordSignup({ ...sample, id: 'abc' }))
    assert.throws(() => encodePendingDiscordSignup({ ...sample, username: '' }))
  })
})

describe('닉네임 기본값', () => {
  test('표시 이름이 없으면 Discord 아이디를 쓴다', () => {
    assert.equal(suggestDiscordNickname({ username: 'steve_01', globalName: null }), 'steve_01')
  })
  test('표시 이름이 2자 미만이면 Discord 아이디를 쓴다', () => {
    assert.equal(suggestDiscordNickname({ username: 'steve_01', globalName: '가' }), 'steve_01')
  })
  test('표시 이름이 20자를 넘으면 앞 20자만 쓴다', () => {
    assert.equal(suggestDiscordNickname({ username: 'steve_01', globalName: 'abcdefghijklmnopqrstuvwxy' }), 'abcdefghijklmnopqrst')
  })
})

describe('Discord 로그인 판정', () => {
  test('일반 회원은 2단계 인증이 없으면 바로 로그인', () => {
    assert.equal(discordLoginDecision({ isStaff: false, twoFactorEnabled: false }), 'ok')
  })
  test('2단계 인증을 켠 계정은 코드 확인을 거친다', () => {
    assert.equal(discordLoginDecision({ isStaff: false, twoFactorEnabled: true }), 'needs_2fa')
    assert.equal(discordLoginDecision({ isStaff: true, twoFactorEnabled: true }), 'needs_2fa')
  })
  test('관리자·매니저는 2단계 인증이 없으면 Discord 로그인을 거절한다', () => {
    assert.equal(discordLoginDecision({ isStaff: true, twoFactorEnabled: false }), 'staff_needs_2fa')
  })
})

describe('돌아갈 곳·시작 주소', () => {
  test('return 값은 hub/dashboard 만 받고 나머지는 hub', () => {
    assert.equal(parseAuthReturn('dashboard'), 'dashboard')
    assert.equal(parseAuthReturn('evil'), 'hub')
    assert.equal(parseAuthReturn(null), 'hub')
  })
  test('메인·크리에이터 도메인에서는 auth 호스트로 보낸다', () => {
    const expected = 'https://auth.craftopia.work/api/auth/discord/start?return=dashboard'
    assert.equal(discordStartUrl({ protocol: 'https:', host: 'craftopia.work' }, 'dashboard'), expected)
    assert.equal(discordStartUrl({ protocol: 'https:', host: 'steve.craftopia.work' }, 'dashboard'), expected)
  })
  test('localhost 에서는 같은 호스트의 상대 경로', () => {
    assert.equal(discordStartUrl({ protocol: 'http:', host: 'localhost:3100' }, 'hub'), '/api/auth/discord/start?return=hub')
  })
})

describe('비밀번호 없는 계정의 탈퇴 확인(아이디 입력)', () => {
  test('앞의 @·대소문자·앞뒤 공백은 무시하고 아이디가 같으면 통과', () => {
    assert.equal(confirmsHandle('@SteveBuilds', 'stevebuilds'), true)
    assert.equal(confirmsHandle('  stevebuilds ', 'stevebuilds'), true)
  })
  test('다른 아이디·빈 입력은 거절', () => {
    assert.equal(confirmsHandle('someoneelse', 'stevebuilds'), false)
    assert.equal(confirmsHandle('', 'stevebuilds'), false)
    assert.equal(confirmsHandle('@', 'stevebuilds'), false)
    assert.equal(confirmsHandle('anything', ''), false)
  })
})
