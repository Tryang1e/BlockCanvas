import { describe, test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { exchangeCodeForIdentity, xstsFailureCode, MinecraftOAuthError } from '../../src/lib/minecraftOAuth.ts'

// 외부(Microsoft·Xbox·Minecraft) 호출은 순서대로 응답하는 가짜 fetch 로 대신한다. 네트워크는 쓰지 않는다.
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})
function scriptFetch(responses: Array<[number, unknown]>) {
  let i = 0
  globalThis.fetch = (async () => {
    const next = responses[i++]
    if (!next) throw new Error('예상보다 많은 요청')
    const [status, body] = next
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}
const msOk: [number, unknown] = [200, { access_token: 'ms-token' }]
const xblOk: [number, unknown] = [200, { Token: 'xbl-token', DisplayClaims: { xui: [{ uhs: 'user-hash' }] } }]
const xstsOk: [number, unknown] = [200, { Token: 'xsts-token' }]
const mcOk: [number, unknown] = [200, { access_token: 'mc-token' }]

describe('XSTS 오류 번호 → 원인 코드', () => {
  test('알려진 XErr 번호', () => {
    assert.equal(xstsFailureCode(2148916233), 'no_xbox_profile')
    assert.equal(xstsFailureCode(2148916235), 'xbox_region')
    assert.equal(xstsFailureCode(2148916236), 'kr_verification')
    assert.equal(xstsFailureCode(2148916237), 'kr_verification')
    assert.equal(xstsFailureCode('2148916236'), 'kr_verification')
    assert.equal(xstsFailureCode(2148916238), 'child_account')
  })
  test('모르는 번호·값은 oauth_failed', () => {
    assert.equal(xstsFailureCode(123), 'oauth_failed')
    assert.equal(xstsFailureCode(undefined), 'oauth_failed')
  })
})

describe('exchangeCodeForIdentity 실패 원인', () => {
  test('한국 계정 성인 인증이 필요하면 kr_verification 으로 실패한다', async () => {
    scriptFetch([msOk, xblOk, [401, { XErr: 2148916236 }]])
    await assert.rejects(exchangeCodeForIdentity('code', 'https://auth.example/cb'), (e: unknown) => {
      assert.ok(e instanceof MinecraftOAuthError)
      assert.equal(e.code, 'kr_verification')
      return true
    })
  })
  test('자바 프로필이 없으면 no_java 로 실패한다', async () => {
    scriptFetch([msOk, xblOk, xstsOk, mcOk, [404, { error: 'NOT_FOUND' }]])
    await assert.rejects(exchangeCodeForIdentity('code', 'https://auth.example/cb'), (e: unknown) => {
      assert.ok(e instanceof MinecraftOAuthError)
      assert.equal(e.code, 'no_java')
      return true
    })
  })
  test('정상이면 대시가 들어간 UUID 와 이름을 돌려준다', async () => {
    scriptFetch([msOk, xblOk, xstsOk, mcOk, [200, { id: '0123456789abcdef0123456789abcdef', name: 'Steve' }]])
    assert.deepEqual(await exchangeCodeForIdentity('code', 'https://auth.example/cb'), {
      uuid: '01234567-89ab-cdef-0123-456789abcdef',
      username: 'Steve',
    })
  })
})
