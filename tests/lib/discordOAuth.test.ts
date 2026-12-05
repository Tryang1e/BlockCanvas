import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDiscordAuthorizeUrl } from '../../src/lib/discordOAuth.ts'

// Discord 로그인·가입·연동이 모두 거치는 인증 주소(.env 는 읽지 않음 — 합성 client_id).
describe('Discord 인증 주소', () => {
  test('이미 승인한 사람에게 승인 화면을 다시 띄우지 않는다(prompt=none) — 나머지 값은 그대로', () => {
    process.env.DISCORD_CLIENT_ID = '123456789012345678'
    const redirect = 'https://auth.example.invalid/api/auth/discord/callback'
    const url = new URL(buildDiscordAuthorizeUrl('state-1', redirect))
    assert.equal(url.origin + url.pathname, 'https://discord.com/oauth2/authorize')
    assert.equal(url.searchParams.get('prompt'), 'none')
    assert.deepEqual(
      ['client_id', 'redirect_uri', 'response_type', 'scope', 'state'].map((k) => url.searchParams.get(k)),
      ['123456789012345678', redirect, 'code', 'identify', 'state-1'],
    )
  })
})
