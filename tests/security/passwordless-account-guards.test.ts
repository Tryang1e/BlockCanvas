import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { signSession, verifySession, verifySessionFull } from '../../src/lib/session.ts'
import * as roles from '../../src/lib/roles.ts'
import * as passwordPolicy from '../../src/lib/password-policy.ts'
import * as discordSignup from '../../src/lib/discordSignup.ts'

// 비밀번호 없는 계정(Discord 가입)을 지키는 서버 경계: 비밀번호 변경 · Discord 연동 해제 · 2단계 인증 해제.
// 실제 액션·DAL·세션 검증을 돌리고, 바꾸는 것은 DB·해시·OTP·쿠키 같은 바깥 효과뿐이다.
process.env.SESSION_SECRET = 'passwordless-guards-test-key-at-least-32-characters'

const paths = {
  dal: '../../src/lib/server-auth.ts',
  auth: '../../src/app/actions/auth.ts',
  discord: '../../src/app/actions/discord.ts',
}
const compiled = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  return [key, ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText]
}))) as Record<keyof typeof paths, string>

type Profile = {
  id: string; creator_name: string; role: string; token_version: number
  email: string | null; password: string | null; discord_id: string | null; discord_username: string | null
  two_factor_enabled: boolean; two_factor_secret: string | null
}
type Result = { success?: boolean; error?: string }
type Action = (...args: unknown[]) => Promise<Result>

// 해시는 "hashed:" 접두로 흉내 — 맞는 비밀번호만 통과. OTP 는 비밀키 SECRET 에 코드 123456 만 통과.
const OLD = 'Old-password!1'
const discordOnly: Profile = {
  id: 'profile-steve', creator_name: 'steve', role: 'user', token_version: 2,
  email: null, password: null, discord_id: '123456789012345678', discord_username: 'steve',
  two_factor_enabled: false, two_factor_secret: null,
}
const withEmail: Profile = { ...discordOnly, email: 'steve@example.invalid', password: `hashed:${OLD}` }

function harness(profile: Profile) {
  const writes: { operation: string; data: Record<string, unknown> }[] = []
  const issued: string[] = []
  const jar = {
    get: (name: string) => (name === 'session' ? { value: signSession(profile.creator_name, profile.token_version) } : undefined),
    set: (name: string) => { issued.push(name) },
    delete() {},
  }
  const nextHeaders = { cookies: async () => jar, headers: async () => new Headers() }
  const prisma = {
    profile: {
      findUnique: async ({ where }: { where: { id?: string; creator_name?: string } }) =>
        where.id === profile.id || where.creator_name === profile.creator_name ? profile : null,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        writes.push({ operation: 'profile.update', data: structuredClone(data) })
        return { ...profile, token_version: profile.token_version + 1 }
      },
    },
  }
  const session = { signSession, verifySession, verifySessionFull }
  const load = (code: string, resolve: (specifier: string) => unknown) => {
    const exports: Record<string, Action> = {}
    runInNewContext(code, {
      exports, URL, URLSearchParams, Headers, Date,
      process: { env: { NODE_ENV: 'test' } },
      console: { error() {}, warn() {}, log() {} },
      require(specifier: string) {
        const found = resolve(specifier)
        if (found === undefined) throw new Error(`Unexpected dependency: ${specifier}`)
        return found
      },
      fetch() { throw new Error('Network access is forbidden in this test') },
    })
    return exports
  }
  const dal = load(compiled.dal, (s) => ({
    'next/headers': nextHeaders, './prisma': { prisma }, './session': session, './roles': roles,
    './authResult': { authFailure: () => ({ success: false }) },
  } as Record<string, unknown>)[s])
  const shared: Record<string, unknown> = {
    'next/headers': nextHeaders,
    '@/lib/prisma': { prisma },
    '@/lib/session': session,
    '@/lib/server-auth': dal,
    '@/lib/roles': roles,
  }
  const auth = load(compiled.auth, (s) => ({
    ...shared,
    crypto: {},
    'next/navigation': { redirect(path: string): never { throw new Error(`REDIRECT:${path}`) } },
    '@/lib/hash': {
      hashPassword: async (p: string) => `hashed:${p}`,
      verifyPassword: async (p: string, h: string) => h === `hashed:${p}`,
    },
    '@/lib/totp': {
      verifyTotpToken: (code: string, secret: string) => secret === 'SECRET' && code === '123456',
      generateTotpSecret: () => 'SECRET',
      getOtpauthUrl: () => 'otpauth://totp/test',
    },
    '@/lib/password-policy': passwordPolicy,
    '@/lib/discordSignup': discordSignup,
    '@/lib/actionOrigin': {
      getActionOrigin: async () => ({ protocol: 'https', cookieDomain: undefined, baseDomain: 'example.invalid', isLocal: false }),
      authHubUrlFor: () => 'https://auth.example.invalid',
    },
    '@/lib/moderation': { getModerationState: () => ({ isBlocked: false }), blockedMessage: () => '' },
    '@/lib/opsAudit': { recordLoginAttempt: async () => {} },
    '@/lib/rate-limit': { rateLimit: () => true },
    // 이 테스트가 부르지 않는 함수들만 쓰는 의존성.
    '@/lib/file-delete': {}, '@/lib/email': {}, '@/lib/admin-auth': {},
  } as Record<string, unknown>)[s])
  const discord = load(compiled.discord, (s) => ({
    ...shared,
    '@/lib/roleSync': { evaluateBuildAccess: async () => {} },
  } as Record<string, unknown>)[s])
  return { auth, discord, writes, issued }
}

describe('change password', () => {
  test('a Discord-signup account (no password) cannot set one here — it adds an email login instead', async () => {
    const h = harness(discordOnly)
    const result = await h.auth.changePasswordAction('steve', 'anything', 'New-password!1')
    assert.equal(result.success, undefined)
    assert.match(String(result.error), /이메일 로그인/)
    assert.deepEqual(h.writes, [])
    assert.deepEqual(h.issued, [])
  })

  test('an email account still changes its password with the right current password, and only with it', async () => {
    const wrong = harness(withEmail)
    assert.ok((await wrong.auth.changePasswordAction('steve', 'Wrong-password!1', 'New-password!1')).error)
    assert.deepEqual(wrong.writes, [])

    const right = harness(withEmail)
    assert.equal((await right.auth.changePasswordAction('steve', OLD, 'New-password!1')).success, true)
    assert.equal(right.writes.length, 1)
    assert.equal(right.writes[0].data.password, 'hashed:New-password!1')
  })
})

describe('Discord status for the dashboard card', () => {
  test('says whether Discord can be unlinked (only with a working email login)', async () => {
    for (const [profile, canUnlink] of [[discordOnly, false], [{ ...discordOnly, password: `hashed:${OLD}` }, false], [withEmail, true]] as const) {
      const status = (await harness(profile).discord.getDiscordStatus()) as { success?: boolean; linked?: boolean; canUnlink?: boolean }
      assert.deepEqual([status.success, status.linked, status.canUnlink], [true, true, canUnlink])
    }
  })
})

describe('unlink Discord', () => {
  test('is refused while there is no working email login (a password without an email cannot sign in)', async () => {
    const h = harness({ ...discordOnly, password: `hashed:${OLD}` })
    const result = await h.discord.unlinkDiscord()
    assert.equal(result.success, false)
    assert.deepEqual(h.writes, [])
  })

  test('is refused for a Discord-signup account', async () => {
    const h = harness(discordOnly)
    assert.equal((await h.discord.unlinkDiscord()).success, false)
    assert.deepEqual(h.writes, [])
  })

  test('works for an account that can still sign in with email', async () => {
    const h = harness(withEmail)
    assert.equal((await h.discord.unlinkDiscord()).success, true)
    assert.deepEqual(h.writes.map((w) => w.data.discord_id), [null])
  })
})

describe('turn off two-step verification', () => {
  const on = { two_factor_enabled: true, two_factor_secret: 'SECRET' }

  test('a Discord-signup account turns it off with its authenticator code alone', async () => {
    const h = harness({ ...discordOnly, ...on })
    const result = await h.auth.disable2faAction('steve', undefined, '123456')
    assert.equal(result.success, true, result.error)
    assert.deepEqual(h.writes.map((w) => w.data.two_factor_enabled), [false])
  })

  test('a Discord-signup account still needs the right code', async () => {
    for (const code of [undefined, '', '000000']) {
      const h = harness({ ...discordOnly, ...on })
      const result = await h.auth.disable2faAction('steve', 'typed-anything', code)
      assert.match(String(result.error), /코드/, String(code))
      assert.deepEqual(h.writes, [])
    }
  })

  test('a manager with no email login keeps 2FA on (Discord login needs it — turning it off locks them out)', async () => {
    const h = harness({ ...discordOnly, role: 'manager', ...on })
    const result = await h.auth.disable2faAction('steve', undefined, '123456')
    assert.match(String(result.error), /이메일 로그인/)
    assert.deepEqual(h.writes, [])

    const withLogin = harness({ ...withEmail, role: 'manager', ...on })
    assert.equal((await withLogin.auth.disable2faAction('steve', OLD, '123456')).success, true)
  })

  test('an email account still needs both its password and the code', async () => {
    for (const [password, code] of [[undefined, '123456'], ['Wrong-password!1', '123456'], [OLD, '000000']]) {
      const h = harness({ ...withEmail, ...on })
      assert.ok((await h.auth.disable2faAction('steve', password, code)).error, `${password}/${code}`)
      assert.deepEqual(h.writes, [])
    }
    const h = harness({ ...withEmail, ...on })
    assert.equal((await h.auth.disable2faAction('steve', OLD, '123456')).success, true)
  })
})
