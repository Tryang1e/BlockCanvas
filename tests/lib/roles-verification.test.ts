import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasFullVerification, canUseBuildDashboard, isDiscordOnlyAccount, verificationSteps } from '../../src/lib/roles.ts'

// 3종 인증: Discord(연동+서버 참여) + 마인크래프트 + 웹 가입.
// 웹 가입 단계는 이메일 가입이면 이메일·비밀번호, Discord 가입(이메일·비밀번호 없음)이면 생략(사장님 결정 2026-12-05).

const discordOnly = {
  role: 'user',
  discord_id: '123456789012345678',
  discord_in_guild: true,
  minecraft_uuid: '00000000-0000-0000-0000-000000000001',
  email: null,
  password: null,
}
const emailUser = { ...discordOnly, email: 'a@example.com', password: 'hash' }

test('Discord 가입 계정은 이메일 없이 Discord·서버 참여·마인크래프트로 3종이 끝난다', () => {
  assert.equal(isDiscordOnlyAccount(discordOnly), true)
  assert.equal(hasFullVerification(discordOnly), true)
  assert.equal(canUseBuildDashboard(discordOnly), true)
})

test('Discord 가입 계정도 서버를 나가거나 마인크래프트가 없으면 미인증', () => {
  assert.equal(hasFullVerification({ ...discordOnly, discord_in_guild: false }), false)
  assert.equal(hasFullVerification({ ...discordOnly, minecraft_uuid: null }), false)
})

test('이메일 가입 계정은 지금처럼 이메일·비밀번호가 모두 있어야 한다', () => {
  assert.equal(isDiscordOnlyAccount(emailUser), false)
  assert.equal(hasFullVerification(emailUser), true)
  assert.equal(hasFullVerification({ ...emailUser, password: null }), false)
  assert.equal(hasFullVerification({ ...emailUser, email: null }), false)
})

test('Discord 연동이 없으면 이메일·비밀번호가 없어도 Discord 가입 계정으로 치지 않는다', () => {
  assert.equal(isDiscordOnlyAccount({ ...discordOnly, discord_id: null }), false)
  assert.equal(hasFullVerification({ ...discordOnly, discord_id: null }), false)
})

// 건축 대시보드 잠금 화면(/minecraft)과 허브 "건축하려면 남은 것"이 같이 쓰는 단계 목록.
const labels = (p: Parameters<typeof verificationSteps>[0]) => verificationSteps(p).map((s) => `${s.label}:${s.done ? 'O' : 'X'}`)

test('Discord 가입 계정의 단계 목록에는 이메일 단계가 없다', () => {
  assert.deepEqual(labels({ ...discordOnly, minecraft_uuid: null }), [
    'Discord 연결:O', '공식 Discord 서버 참여:O', '마인크래프트(정품) 연결:X',
  ])
})

test('Discord 는 연결돼 있어도 서버를 나갔으면 서버 참여 단계가 미완료로 보인다', () => {
  assert.deepEqual(labels({ ...emailUser, discord_in_guild: false }), [
    'Discord 연결:O', '공식 Discord 서버 참여:X', '마인크래프트(정품) 연결:O', '이메일 인증:O',
  ])
  assert.deepEqual(labels({ ...emailUser, discord_id: null }), [
    'Discord 연결:X', '공식 Discord 서버 참여:X', '마인크래프트(정품) 연결:O', '이메일 인증:O',
  ])
})

test('관리·유료 등급은 마인크래프트 단계만 본다(canUseBuildDashboard 면제와 같음)', () => {
  assert.deepEqual(labels({ ...discordOnly, role: 'creator', discord_id: null, minecraft_uuid: null }), ['마인크래프트(정품) 연결:X'])
})

test('모든 조합에서 "단계가 전부 완료" ⇔ canUseBuildDashboard — 잠금 화면이 판정과 어긋나지 않는다', () => {
  for (const role of ['user', 'creator', 'admin', null])
    for (const discord_id of [null, '123456789012345678'])
      for (const discord_in_guild of [false, true, null])
        for (const minecraft_uuid of [null, 'uuid'])
          for (const email of [null, 'a@example.com'])
            for (const password of [null, 'hash']) {
              const p = { role, discord_id, discord_in_guild, minecraft_uuid, email, password }
              assert.equal(verificationSteps(p).every((s) => s.done), canUseBuildDashboard(p), JSON.stringify(p))
            }
})
