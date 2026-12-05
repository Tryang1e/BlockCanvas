import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { signSession, verifySession, verifySessionFull } from '../../src/lib/session.ts'
import * as roles from '../../src/lib/roles.ts'
import * as discordSignup from '../../src/lib/discordSignup.ts'
import * as privacyPolicy from '../../src/lib/privacy-policy.ts'

// Discord 로그인·가입의 보안 분기를 실제 코드로 돌린다(콜백 라우트·가입 마무리 액션·제재 판정).
// 바꾸는 것은 바깥 효과뿐: Discord API·DB·next/headers. .env·앱 DB·네트워크는 건드리지 않는다.
process.env.SESSION_SECRET = 'discord-auth-flow-test-key-at-least-32-characters'

const paths = {
  callback: '../../src/app/api/auth/discord/callback/route.ts',
  completion: '../../src/app/actions/discordSignup.ts',
  moderation: '../../src/lib/moderation.ts',
  actionOrigin: '../../src/lib/actionOrigin.ts',
}
const compiled = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  return [key, ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText]
}))) as Record<keyof typeof paths, string>

type Exports = Record<string, (...args: unknown[]) => Promise<unknown>>
function run(code: string, env: Record<string, string>, resolve: (specifier: string) => unknown): Exports {
  const exports: Exports = {}
  runInNewContext(code, {
    exports, URL, URLSearchParams, Headers, Date, Intl,
    process: { env: { NODE_ENV: 'test', ...env } },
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
const moderation = run(compiled.moderation, {}, (s) => (s === '@/lib/prisma' ? { prisma: {} } : undefined))

const DISCORD_ID = '100000000000000001'
const pending = { id: DISCORD_ID, username: 'tester', globalName: 'Tester', inGuild: true }
const signupCookie = (ttlMs = discordSignup.DISCORD_SIGNUP_TTL_MS) =>
  signSession(discordSignup.encodePendingDiscordSignup(pending), 0, ttlMs)

// ── 콜백: 비로그인 Discord 로그인·가입 분기 ──

type Owner = {
  id: string; creator_name: string; role: string; token_version: number
  status: string; suspended_until: Date | null; muted_until: Date | null; moderation_reason: string | null
  two_factor_enabled: boolean; two_factor_secret: string | null; discord_username: string | null
  email: string | null; password: string | null
}
const baseOwner: Owner = {
  id: 'profile-owner', creator_name: 'owner', role: 'user', token_version: 7,
  status: 'active', suspended_until: null, muted_until: null, moderation_reason: null,
  two_factor_enabled: false, two_factor_secret: null, discord_username: 'tester',
  email: 'owner@example.invalid', password: 'hash',
}

async function callback(o: {
  owner?: Partial<Owner> | null
  /** 같은 Discord 가 걸린 다른 계정들(discord_id 는 DB 에서 unique 가 아니다). */
  others?: Partial<Owner>[]
  ret: 'hub' | 'dashboard'
  gate?: 'off' | 'member' | 'nonmember'
  env?: Record<string, string>
}) {
  const cookiesSet: { name: string; value: string; options: Record<string, unknown> }[] = []
  const attempts: unknown[][] = []
  const owner = o.owner ? { ...baseOwner, ...o.owner } : null
  const jar = {
    get(name: string) {
      if (name === 'dc_oauth_state') return { value: 'valid-state' }
      if (name === discordSignup.DISCORD_RETURN_COOKIE) return { value: o.ret }
      return undefined
    },
  }
  const NextResponse = {
    redirect(url: string | URL) {
      return {
        status: 307, location: String(url),
        cookies: { set(name: string, value: string, options: Record<string, unknown>) { cookiesSet.push({ name, value, options }) } },
      }
    },
  }
  const mod = run(compiled.callback, o.env ?? {}, (s) => ({
    'next/server': { NextResponse },
    'next/headers': { cookies: async () => jar },
    '@/lib/prisma': {
      prisma: {
        profile: {
          findFirst: async () => owner,
          findMany: async ({ take }: { take?: number }) =>
            [owner, ...(o.others ?? []).map((p) => ({ ...baseOwner, ...p }))].filter(Boolean).slice(0, take ?? Infinity),
          update: async () => ({}),
        },
        creatorLog: { create: async () => ({}) },
      },
    },
    '@/lib/discordOAuth': {
      exchangeCodeForDiscordIdentity: async () => ({ id: DISCORD_ID, username: 'tester', globalName: 'Tester' }),
      isGuildGateEnabled: () => (o.gate ?? 'off') !== 'off',
      isDiscordGuildMember: async () => o.gate === 'member',
    },
    '@/lib/server-auth': { sessionProfile: async () => null },
    '@/lib/roleSync': { evaluateBuildAccess: async () => {} },
    '@/lib/publicUrl': {
      oauthRedirectUri: () => 'https://auth.example.invalid/api/auth/discord/callback',
      publicUrl: (_req: unknown, path: string) => new URL(path, 'https://auth.example.invalid'),
      mainSiteUrl: (_req: unknown, path: string) => new URL(path, 'https://example.invalid'),
      creatorUrl: (_req: unknown, name: string, path: string) => new URL(path, `https://${name}.example.invalid`),
      cookieDomain: () => '.example.invalid',
      getPublicOrigin: () => 'https://auth.example.invalid',
    },
    '@/lib/blocklist': { isIdentityBlockedStrict: async () => false },
    '@/lib/session': { signSession, verifySession, verifySessionFull },
    '@/lib/moderation': moderation,
    '@/lib/roles': roles,
    '@/lib/opsAudit': { recordLoginAttempt: async (...args: unknown[]) => { attempts.push(args) } },
    '@/lib/discordSignup': discordSignup,
  } as Record<string, unknown>)[s])
  const res = await mod.GET({
    url: 'https://auth.example.invalid/api/auth/discord/callback?code=test&state=valid-state',
    headers: new Headers({ 'cf-connecting-ip': '203.0.113.7' }),
  }) as { status: number; location: string }
  // 콜백은 항상 state·복귀 쿠키를 빈 값으로 지운다 — 값이 있는 쿠키만 '발급'으로 본다.
  const issued = new Map(cookiesSet.filter((c) => c.value !== '').map((c) => [c.name, c]))
  return { res, issued, attempts }
}

describe('Discord login (callback, signed out, account exists)', () => {
  test('a suspended account gets the suspension notice and no session or 2FA cookie', async () => {
    const { res, issued, attempts } = await callback({
      owner: { status: 'suspended', suspended_until: null, moderation_reason: '도배' }, ret: 'hub',
    })
    const url = new URL(res.location)
    assert.equal(url.origin + url.pathname, 'https://auth.example.invalid/auth')
    assert.match(url.searchParams.get('error') ?? '', /이용정지/)
    assert.deepEqual([...issued.keys()], [])
    assert.deepEqual(attempts.map((a) => [a[0], a[2], a[3]]), [[`discord:${DISCORD_ID}`, false, 'blocked']])
  })

  test('admin and manager without 2FA are refused; with 2FA they still go through the code screen', async () => {
    for (const role of ['admin', 'manager']) {
      const refused = await callback({ owner: { role }, ret: 'hub' })
      assert.equal(refused.res.location, 'https://auth.example.invalid/auth?error=staff_2fa_required', role)
      assert.deepEqual([...refused.issued.keys()], [], role)

      const withCode = await callback({ owner: { role, two_factor_enabled: true, two_factor_secret: 'secret' }, ret: 'hub' })
      assert.equal(withCode.res.location, 'https://example.invalid/login?step=2fa&auth=true', role)
      assert.deepEqual([...withCode.issued.keys()], [discordSignup.PENDING_2FA_COOKIE], role)
    }
  })

  test('a 2FA account never gets a session from Discord alone — only a short pending_2fa token', async () => {
    for (const [ret, location] of [
      ['hub', 'https://example.invalid/login?step=2fa&auth=true'],
      ['dashboard', 'https://example.invalid/login?step=2fa'],
    ] as const) {
      const { res, issued } = await callback({ owner: { two_factor_enabled: true, two_factor_secret: 'secret' }, ret })
      assert.equal(res.location, location)
      assert.equal(issued.has('session'), false)
      const handoff = issued.get(discordSignup.PENDING_2FA_COOKIE)!
      assert.equal(verifySession(handoff.value), 'owner:temp_2fa')
      assert.equal(handoff.options.httpOnly, true)
      assert.equal(handoff.options.domain, '.example.invalid')
      assert.equal(handoff.options.maxAge, discordSignup.PENDING_2FA_TTL_MS / 1000)
    }
  })

  test('a staff account with no email login is not told to sign in with email', async () => {
    const { res, issued } = await callback({ owner: { role: 'manager', email: null, password: null }, ret: 'hub' })
    assert.equal(res.location, 'https://auth.example.invalid/auth?error=staff_2fa_required_no_email')
    assert.equal(issued.size, 0)
  })

  test('a Discord account linked to two profiles signs in to neither (no arbitrary pick)', async () => {
    const { res, issued, attempts } = await callback({ owner: {}, others: [{ id: 'profile-other', creator_name: 'other' }], ret: 'hub' })
    assert.equal(res.location, 'https://auth.example.invalid/auth?error=discord_ambiguous')
    assert.equal(issued.size, 0)
    assert.deepEqual(attempts.map((a) => [a[0], a[2], a[3]]), [[`discord:${DISCORD_ID}`, false, 'discord_ambiguous']])
  })

  test('2FA enabled without a stored secret is treated as no 2FA (the flags are always written together)', async () => {
    const { res, issued } = await callback({ owner: { role: 'manager', two_factor_enabled: true, two_factor_secret: null }, ret: 'hub' })
    assert.equal(res.location, 'https://auth.example.invalid/auth?error=staff_2fa_required')
    assert.equal(issued.size, 0)
  })

  test('an ordinary account gets a session signed with its current token_version', async () => {
    for (const [ret, location] of [
      ['hub', 'https://auth.example.invalid/auth?connected=login'],
      ['dashboard', 'https://owner.example.invalid/dashboard'],
    ] as const) {
      const { res, issued, attempts } = await callback({ owner: {}, ret })
      assert.equal(res.location, location)
      assert.deepEqual([...issued.keys()], ['session'])
      assert.deepEqual(verifySessionFull(issued.get('session')!.value), { name: 'owner', version: 7 })
      assert.equal(issued.get('session')!.options.httpOnly, true)
      assert.deepEqual(attempts.map((a) => [a[2], a[3]]), [[true, 'discord']])
    }
  })
})

describe('Discord signup start (callback, signed out, no account)', () => {
  test('signup closed: no pending-signup cookie', async () => {
    const { res, issued } = await callback({ owner: null, ret: 'hub', gate: 'member', env: { ENABLE_SIGNUP: 'false' } })
    assert.equal(res.location, 'https://auth.example.invalid/auth?error=signup_closed')
    assert.equal(issued.size, 0)
  })

  test('not a member of the official server: refused, no pending-signup cookie', async () => {
    const { res, issued } = await callback({ owner: null, ret: 'hub', gate: 'nonmember' })
    assert.equal(res.location, 'https://auth.example.invalid/auth?error=not_guild_member')
    assert.equal(issued.size, 0)
  })

  test('production without the membership check configured: refused, no pending-signup cookie', async () => {
    const { res, issued } = await callback({ owner: null, ret: 'hub', gate: 'off', env: { NODE_ENV: 'production' } })
    assert.equal(res.location, 'https://auth.example.invalid/auth?error=guild_check_failed')
    assert.equal(issued.size, 0)
  })

  test('local development without the bot still reaches the completion form', async () => {
    const { res, issued } = await callback({ owner: null, ret: 'hub', gate: 'off' })
    assert.equal(res.location, 'https://auth.example.invalid/auth')
    const c = issued.get(discordSignup.DISCORD_SIGNUP_COOKIE)
    assert.ok(c !== undefined, 'pending-signup cookie issued')
    assert.equal(discordSignup.decodePendingDiscordSignup(verifySession(c.value))?.inGuild, true)
  })

  test('a member gets a signed, host-only, 15-minute pending-signup cookie and the completion form', async () => {
    const { res, issued } = await callback({ owner: null, ret: 'hub', gate: 'member' })
    assert.equal(res.location, 'https://auth.example.invalid/auth')
    assert.deepEqual([...issued.keys()], [discordSignup.DISCORD_SIGNUP_COOKIE])
    const c = issued.get(discordSignup.DISCORD_SIGNUP_COOKIE)!
    assert.equal(c.options.domain, undefined) // auth 호스트 전용
    assert.equal(c.options.httpOnly, true)
    assert.equal(c.options.maxAge, discordSignup.DISCORD_SIGNUP_TTL_MS / 1000)
    assert.deepEqual(discordSignup.decodePendingDiscordSignup(verifySession(c.value)), pending)
  })
})

// ── 가입 마무리 액션 ──

type Row = Record<string, unknown> & { id: string; creator_name: string; token_version: number; discord_id: string }

function completion(o: { me?: object | null; blocked?: boolean | 'error'; env?: Record<string, string> } = {}) {
  const profiles: Row[] = []
  const cookieOps: string[] = []
  const limits: string[] = []
  let sessionCookie: string | null = null
  let cookieValue: string | undefined
  let handles = 0
  // libsql 어댑터처럼 대화형 트랜잭션을 한 번에 하나씩만 돌린다.
  let chain: Promise<unknown> = Promise.resolve()
  const tx = {
    profile: {
      findFirst: async ({ where }: { where: { discord_id: string } }) => profiles.find((p) => p.discord_id === where.discord_id) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        await new Promise((r) => setTimeout(r, 5)) // 두 요청이 겹칠 틈
        const row = { id: `profile-${profiles.length + 1}`, token_version: 0, ...data } as Row
        profiles.push(row)
        return { id: row.id, creator_name: row.creator_name, token_version: row.token_version }
      },
    },
  }
  const prisma = {
    $transaction: (fn: (t: typeof tx) => Promise<unknown>) => {
      const result = chain.then(() => fn(tx))
      chain = result.catch(() => {})
      return result
    },
    creatorLog: { create: async () => ({}) },
  }
  const jar = {
    get: (name: string) => (name === discordSignup.DISCORD_SIGNUP_COOKIE && cookieValue ? { value: cookieValue } : undefined),
    set: (name: string, value: string) => { cookieOps.push(`set:${name}`); if (name === 'session') sessionCookie = value },
    delete: (arg: string | { name: string }) => { cookieOps.push(`delete:${typeof arg === 'string' ? arg : arg.name}`) },
  }
  const nextHeaders = {
    cookies: async () => jar,
    headers: async () => new Headers({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-proto': 'https', host: 'auth.craftopia.work' }),
  }
  const actionOrigin = run(compiled.actionOrigin, {}, (s) => (s === 'next/headers' ? nextHeaders : undefined))
  const mod = run(compiled.completion, o.env ?? {}, (s) => ({
    'next/headers': nextHeaders,
    '@/lib/prisma': { prisma },
    '@/lib/session': { signSession, verifySession, verifySessionFull },
    '@/lib/server-auth': { sessionProfile: async () => o.me ?? null },
    '@/lib/rate-limit': { rateLimit: (key: string) => { limits.push(key); return true } },
    '@/lib/blocklist': {
      isIdentityBlockedStrict: async () => { if (o.blocked === 'error') throw new Error('lookup failed'); return !!o.blocked },
    },
    '@/lib/handle': { generateUniqueHandle: async () => `tester${++handles}` },
    '@/lib/privacy-policy': privacyPolicy,
    '@/lib/roleSync': { evaluateBuildAccess: async () => {} },
    '@/lib/actionOrigin': actionOrigin,
    '@/lib/discordSignup': discordSignup,
  } as Record<string, unknown>)[s])
  return {
    profiles, cookieOps, limits,
    session: () => sessionCookie,
    withCookie(value: string | undefined) { cookieValue = value; return this },
    submit: (fields: Record<string, string>) => {
      const form = new FormData()
      for (const [k, v] of Object.entries(fields)) form.set(k, v)
      return mod.completeDiscordSignup(form) as Promise<{ error?: string; success?: true; redirectUrl?: string }>
    },
  }
}
const fullForm = { nickname: '테스터', age_consent: '1', privacy_consent: '1' }

describe('Discord signup completion (server action)', () => {
  test('a valid submission creates one user account with the Discord identity, age and consent evidence', async () => {
    const h = completion().withCookie(signupCookie())
    const result = await h.submit(fullForm)
    assert.equal(result.error, undefined)
    assert.equal(result.redirectUrl, 'https://auth.craftopia.work/?connected=signup')
    assert.equal(h.profiles.length, 1)
    const p = h.profiles[0]
    assert.deepEqual(
      [p.role, p.creator_name, p.display_name, p.discord_id, p.discord_username, p.discord_in_guild],
      ['user', 'tester1', '테스터', DISCORD_ID, 'tester', true],
    )
    assert.deepEqual([p.age_confirmed, p.privacy_consented, p.privacy_consent_version], [true, true, privacyPolicy.PRIVACY_POLICY_VERSION])
    assert.equal(p.email, undefined)
    assert.equal(p.password, undefined)
    assert.deepEqual(verifySessionFull(h.session() ?? undefined), { name: 'tester1', version: 0 })
    assert.ok(h.cookieOps.includes(`delete:${discordSignup.DISCORD_SIGNUP_COOKIE}`))
  })

  test('double submit with one pending cookie creates exactly one account', async () => {
    const h = completion().withCookie(signupCookie())
    const results = await Promise.all([h.submit(fullForm), h.submit(fullForm)])
    assert.equal(h.profiles.length, 1)
    assert.equal(results.filter((r) => r.success).length, 1)
    assert.deepEqual(results.filter((r) => r.error).map((r) => r.error), ['이미 가입된 Discord 계정이에요. Discord로 로그인해 주세요.'])
  })

  test('an expired or forged pending cookie creates nothing', async () => {
    const valid = signupCookie()
    const [name, ...rest] = valid.split('.')
    const forged = [name.replace(/31(222c22757365726e616d65)/, '32$1'), ...rest].join('.') // id …01 → …02, 서명은 그대로
    assert.notEqual(forged, valid)
    for (const value of [signupCookie(-1000), forged, undefined]) {
      const h = completion().withCookie(value)
      const result = await h.submit(fullForm)
      assert.equal(result.error, '가입 정보가 만료됐어요. Discord로 다시 시작해 주세요.')
      assert.equal(h.profiles.length, 0)
      assert.equal(h.session(), null)
    }
  })

  test('an expired pending cookie offers a fresh Discord start and does not use up the signup limit', async () => {
    const expired = completion().withCookie(signupCookie(-1000))
    const result = (await expired.submit(fullForm)) as { error?: string; restart?: boolean }
    assert.equal(result.restart, true)
    assert.deepEqual(expired.limits, [])

    const real = completion().withCookie(signupCookie())
    assert.equal(((await real.submit(fullForm)) as { restart?: boolean }).restart, undefined)
    assert.deepEqual(real.limits, ['dcsignup:203.0.113.9'])
  })

  test('a signed-in visitor cannot complete a Discord signup', async () => {
    const h = completion({ me: { id: 'someone' } }).withCookie(signupCookie())
    assert.match((await h.submit(fullForm)).error ?? '', /이미 로그인되어 있어요/)
    assert.equal(h.profiles.length, 0)
  })

  test('nickname, age (14+) and privacy consent are enforced on the server', async () => {
    for (const [fields, message] of [
      [{ ...fullForm, age_consent: '' }, /만 14세/],
      [{ ...fullForm, privacy_consent: '' }, /처리방침/],
      [{ ...fullForm, nickname: '가' }, /닉네임/],
    ] as const) {
      const h = completion().withCookie(signupCookie())
      assert.match((await h.submit(fields)).error ?? '', message)
      assert.equal(h.profiles.length, 0)
    }
  })

  test('signup closed, a blocklisted Discord, or a failing blocklist lookup creates nothing', async () => {
    for (const [options, message] of [
      [{ env: { ENABLE_SIGNUP: 'false' } }, /회원가입을 받고 있지 않습니다/],
      [{ blocked: true }, /이용이 제한/],
      [{ blocked: 'error' }, /일시적인 오류/],
    ] as const) {
      const h = completion(options).withCookie(signupCookie())
      assert.match((await h.submit(fullForm)).error ?? '', message)
      assert.equal(h.profiles.length, 0)
    }
  })
})
