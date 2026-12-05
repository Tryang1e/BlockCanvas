import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { signSession, verifySession, verifySessionFull } from '../../src/lib/session.ts'
import * as roles from '../../src/lib/roles.ts'
// Pure helpers (no value imports): the real modules, so the routes run their real cookie names and codes.
import * as discordSignup from '../../src/lib/discordSignup.ts'
import * as minecraftLinkHelp from '../../src/lib/minecraftLinkHelp.ts'
import * as minecraftOAuth from '../../src/lib/minecraftOAuth.ts'

// Run the real session verifier, DAL and handlers with synthetic signing material.
// Only external effects are replaced: no .env, application database, or network access.
process.env.SESSION_SECRET = 'session-revocation-test-key-at-least-32-characters'
const paths = {
  dal: '../../src/lib/server-auth.ts',
  contact: '../../src/app/actions/contact.ts',
  notifications: '../../src/app/actions/notifications.ts',
  likes: '../../src/app/actions/projectLikes.ts',
  auth: '../../src/app/actions/auth.ts',
  minecraft: '../../src/app/api/auth/minecraft/callback/route.ts',
  discord: '../../src/app/api/auth/discord/callback/route.ts',
  patreon: '../../src/app/api/auth/patreon/callback/route.ts',
  metadata: '../../src/app/api/metadata/route.ts',
  adminLayout: '../../src/app/adminpage/layout.tsx',
  inquiriesPage: '../../src/app/adminpage/inquiries/page.tsx',
  dashboardLayout: '../../src/app/sites/[site]/dashboard/layout.tsx',
  dashboardPage: '../../src/app/sites/[site]/dashboard/page.tsx',
  settingsPage: '../../src/app/sites/[site]/settings/page.tsx',
}
const compiled = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  return [key, ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText]
})))

const sample = {
  id: 'profile-owner', creator_name: 'owner', role: 'user', token_version: 4,
  email: 'owner@example.invalid', password: null, minecraft_uuid: null, minecraft_nick: null,
}
type Profile = typeof sample
type Result = { success?: boolean; error?: string }
type Handler = (...args: unknown[]) => Promise<Result & { status?: number; headers?: Headers }>

function harness(options: { token?: string; profile?: Profile | null; targetProfile?: Profile; foreignResource?: boolean } = {}) {
  const profile = options.profile === undefined ? sample : options.profile
  const writes: { model: string; operation: string; query: unknown }[] = []
  const reads: string[] = []
  const effects: string[] = []
  const resourceOwner = options.foreignResource ? 'someone-else' : sample.id
  const cookieJar = {
    get(name: string) {
      const value = name === 'session' ? options.token : name.endsWith('_oauth_state') ? 'valid-state' : undefined
      return value === undefined ? undefined : { value }
    },
    set() {},
  }
  const prisma = new Proxy({}, {
    get(_target, model: string) {
      if (model === '$transaction') return (operations: Promise<unknown>[]) => Promise.all(operations)
      return new Proxy({}, { get(_model, operation: string) {
        return async (query: unknown) => {
          if (['create', 'update', 'delete', 'upsert', 'updateMany', 'deleteMany'].includes(operation)) {
            writes.push({ model, operation, query: structuredClone(query) })
            return { id: 'created', like_count: 1 }
          }
          reads.push(`${model}.${operation}`)
          if (model === 'profile' && operation === 'findUnique') {
            const where = (query as { where: { creator_name?: string; id?: string } }).where
            if (options.targetProfile && (where.creator_name === options.targetProfile.creator_name || where.id === options.targetProfile.id)) return options.targetProfile
            return profile
          }
          if (operation === 'findFirst') return null
          if (operation === 'findMany') return []
          if (operation === 'count') return 0
          if (model === 'contactMessage') return {
            id: 'message', creator_id: resourceOwner, sender_name: 'sender', email: 'sender@example.invalid',
          }
          if (model === 'notification') return { recipient_id: resourceOwner }
          if (model === 'project') return { id: 'project' }
          return null
        }
      } })
    },
  })
  const nextResponse = {
    redirect(url: string | URL) {
      return { status: 307, headers: new Headers({ location: String(url) }), cookies: { set() {} } }
    },
    json: Response.json,
  }
  const publicUrls = {
    publicUrl: (_req: unknown, path: string) => new URL(path, 'https://example.invalid'),
    mainSiteUrl: (_req: unknown, path: string) => new URL(path, 'https://example.invalid'),
    creatorUrl: (_req: unknown, name: string, path: string) => new URL(path, `https://${name}.example.invalid`),
    oauthRedirectUri: () => 'https://example.invalid/callback',
    getPublicOrigin: () => 'https://example.invalid',
    cookieDomain: () => undefined,
  }
  function load(key: keyof typeof paths): Record<string, Handler> {
    const exports: Record<string, Handler> = {}
    runInNewContext(compiled[key], {
      exports, URL, URLSearchParams, Headers, Response, Date, process: { env: { NODE_ENV: 'test' } },
      console: { error() {}, warn() {} },
      require(specifier: string) {
        if (specifier === 'next/headers') return { cookies: async () => cookieJar, headers: async () => new Headers() }
        if (specifier === 'next/server') return { NextResponse: nextResponse }
        if (specifier === '@/lib/prisma' || specifier === './prisma') return { prisma }
        if (specifier === '@/lib/session' || specifier === './session') return { signSession, verifySession, verifySessionFull }
        if (specifier === '@/lib/server-auth') return dal
        if (specifier === './roles' || specifier === '@/lib/roles') return roles
        if (specifier === './authResult') return { authFailure: () => ({ success: false }) }
        if (specifier === '@/lib/publicUrl') return publicUrls
        if (specifier === 'next/cache') return { revalidatePath() {} }
        if (specifier === 'next/navigation') return {
          redirect(path: string): never { throw new Error(`REDIRECT:${path}`) },
          notFound(): never { throw new Error('NOT_FOUND') },
        }
        if (specifier === 'react/jsx-runtime') return {
          jsx: (type: unknown, props: unknown) => ({ type, props }),
          jsxs: (type: unknown, props: unknown) => ({ type, props }),
        }
        if (specifier === '@/lib/moderation') return { checkMuted: async () => null, getModerationState: () => ({ isBlocked: false }) }
        if (specifier === '@/lib/subscription') return { subscriptionDaysLeft: () => 0 }
        if (specifier === '@/lib/dailyQuest') return { getQuestState: async () => ({ state: null }) }
        if (specifier === '@/lib/questActivity') return { recordDashboardVisit: async () => { effects.push('dashboard-visit') } }
        if (specifier === '@/lib/portfolioAnalytics') return { getPortfolioAnalytics: async () => ({ lifetime: { works: 0 } }) }
        if (specifier === '@/lib/rate-limit') return { rateLimit: () => true }
        if (specifier === '@/lib/minecraftOAuth') return {
          ...minecraftOAuth,
          exchangeCodeForIdentity: async () => ({ uuid: 'uuid', username: 'MinecraftOwner' }),
        }
        if (specifier === '@/lib/minecraftLinkHelp') return minecraftLinkHelp
        if (specifier === '@/lib/discordSignup') return discordSignup
        if (specifier === '@/lib/discordOAuth') return {
          exchangeCodeForDiscordIdentity: async () => ({ id: '100000000000000002', username: 'DiscordOwner', globalName: null }),
          isGuildGateEnabled: () => false,
        }
        if (specifier === '@/lib/patreonOAuth') return {
          exchangeCodeForPatreonMembership: async () => ({ userId: 'patreon-id', fullName: 'Patron', isActivePatron: false }),
          isPatreonOAuthConfigured: () => false,
        }
        if (specifier === '@/lib/roleSync') return { evaluateBuildAccess: async () => { effects.push('build-access') } }
        if (specifier === '@/lib/blocklist') return { isIdentityBlockedStrict: async () => false }
        if (specifier === '@/lib/minecraftIdentitySnapshots') return { refreshMinecraftIdentitySnapshots: async () => {} }
        if (specifier === '@/lib/minecraftUuid') return { minecraftUuidVariants: (uuid: string) => [uuid], sameMinecraftUuid: () => false }
        if (specifier === '@/lib/worldManage') return { pushWorldAccess: async () => { effects.push('world-access') } }
        if (specifier === 'undici') return { Agent: class {} }
        // CSS modules export a class-name map, unlike mocked React components.
        // Keep the real page handler and its authorization checks under test.
        if (specifier.endsWith('.module.css')) return {
          default: new Proxy({}, { get: (_target, name) => typeof name === 'string' ? name : undefined }),
        }
        if (specifier.startsWith('@/components/') || ['lucide-react', 'next/link', 'next/image',
          './AdminInquiriesClient', './SettingsForm', '@/lib/privacy-policy'].includes(specifier)) return {}
        // Imported but not used by the exercised unauthorized/validation branches.
        if (['@/lib/admin-auth', '@/lib/minecraft', '@/lib/economyConfig', '@/lib/hash', '@/lib/file-delete',
          '@/lib/totp', '@/lib/email', '@/lib/password-policy', '@/lib/opsAudit', '@/lib/patreonGrant',
          '@/lib/publicIp', '@/lib/actionOrigin', 'crypto', 'cheerio', 'dns/promises', 'net'].includes(specifier)) return {}
        throw new Error(`Unexpected dependency: ${specifier}`)
      },
      fetch() { throw new Error('Network access is forbidden in this test') },
    })
    return exports
  }
  const dal = load('dal')
  return { load, writes, reads, effects }
}

const contactOperations = [
  ['markMessageAsRead', ['message']], ['deleteContactMessage', ['message']],
  ['replyToContactMessage', ['message', 'reply']], ['markReplyAsRead', ['message']],
  ['deleteContactMessageReply', ['message']],
] as const

describe('session revocation at privileged action boundaries', () => {
  test('revoked, missing and deleted administrator sessions cannot modify inquiries', async () => {
    for (const [name, args] of contactOperations) {
      for (const creator_name of ['owner', 'admin']) {
        for (const mode of ['revoked', 'missing', 'deleted'] as const) {
          const h = harness({
            token: mode === 'missing' ? undefined : signSession(creator_name, mode === 'revoked' ? 3 : 4),
            profile: mode === 'deleted' ? null : { ...sample, creator_name, role: 'admin' },
          })
          const result = await h.load('contact')[name](...args)
          assert.equal(result.success, false, `${name}: ${creator_name}/${mode}`)
          assert.deepEqual(h.writes, [])
          assert.ok(h.reads.every(read => read === 'profile.findUnique'))
        }
      }
    }
  })

  test('current admin sessions retain inquiry operations; current owners retain their operations', async () => {
    for (const [name, args] of contactOperations) {
      const h = harness({ token: signSession('admin', 4), profile: { ...sample, creator_name: 'admin', role: 'admin' } })
      assert.equal((await h.load('contact')[name](...args)).success, true, name)
      assert.ok(h.writes.some(write => write.model === 'contactMessage'))
    }
    for (const name of ['markMessageAsRead', 'deleteContactMessage', 'markReplyAsRead']) {
      const h = harness({ token: signSession('owner', 4) })
      assert.equal((await h.load('contact')[name]('message')).success, true, name)
    }
  })

  test('current nonowners cannot change other inquiries or use admin reply operations', async () => {
    for (const [name, args] of contactOperations) {
      const h = harness({ token: signSession('owner', 4), foreignResource: true })
      assert.equal((await h.load('contact')[name](...args)).success, false, name)
      assert.deepEqual(h.writes, [])
    }
  })

  test('revoked sessions cannot mark notifications, like posts, or add account credentials', async () => {
    for (const [file, name, args] of [
      ['notifications', 'markNotificationReadAction', ['notification']],
      ['notifications', 'markAllNotificationsReadAction', []],
      ['likes', 'toggleProjectLike', ['project']],
      ['auth', 'addEmailToAccount', [new FormData()]],
    ] as const) {
      const h = harness({ token: signSession('owner', 3) })
      const result = await h.load(file)[name](...args)
      assert.ok(result.error, name)
      assert.deepEqual(h.writes, [])
      assert.ok(h.reads.every(read => read === 'profile.findUnique'))
    }
  })

  test('current sessions retain notification and like operations with ownership checks', async () => {
    for (const [file, name, args] of [
      ['notifications', 'markNotificationReadAction', ['notification']],
      ['notifications', 'markAllNotificationsReadAction', []],
      ['likes', 'toggleProjectLike', ['project']],
    ] as const) {
      const h = harness({ token: signSession('owner', 4) })
      assert.equal((await h.load(file)[name](...args)).success, true, name)
      assert.ok(h.writes.length > 0)
    }
    const h = harness({ token: signSession('owner', 4), foreignResource: true })
    assert.ok((await h.load('notifications').markNotificationReadAction('foreign')).error)
    assert.deepEqual(h.writes, [])
  })
})

describe('session revocation at route boundaries', () => {
  test('revoked OAuth sessions cannot link identities or change game access', async () => {
    for (const provider of ['minecraft', 'discord', 'patreon'] as const) {
      const h = harness({ token: signSession('owner', 3) })
      const response = await h.load(provider).GET({ url: 'https://example.invalid/callback?code=test&state=valid-state' })
      assert.equal(response.status, 307, provider)
      assert.doesNotMatch(response.headers!.get('location')!, /mc_linked=1|connected=/)
      assert.deepEqual(h.writes, [])
      assert.deepEqual(h.effects, [])
      // A revoked session is a signed-out visitor: with no account on this Discord ID,
      // the callback starts a new signup (completion form on the hub), never an error or a link.
      if (provider === 'discord') assert.equal(response.headers!.get('location'), 'https://example.invalid/auth')
    }
  })

  test('current OAuth sessions still link the authenticated profile', async () => {
    for (const provider of ['minecraft', 'discord', 'patreon'] as const) {
      const h = harness({ token: signSession('owner', 4) })
      const response = await h.load(provider).GET({ url: 'https://example.invalid/callback?code=test&state=valid-state' })
      assert.equal(response.status, 307, provider)
      assert.match(response.headers!.get('location')!, /mc_linked=1|connected=/)
      assert.equal(h.writes.filter(write => write.model === 'profile' && write.operation === 'update').length, 1)
      assert.deepEqual((h.writes[0].query as { where: unknown }).where, { id: sample.id })
    }
  })

  test('revoked sessions cannot use the metadata fetcher', async () => {
    const h = harness({ token: signSession('owner', 3) })
    const response = await h.load('metadata').GET(new Request('https://example.invalid/api/metadata?url=https://example.org'))
    assert.equal(response.status, 401)
    assert.deepEqual(h.writes, [])
  })
})

describe('private page data boundaries', () => {
  test('revoked sessions are redirected before inquiry reads or dashboard effects', async () => {
    for (const page of ['adminLayout', 'inquiriesPage', 'dashboardLayout', 'dashboardPage', 'settingsPage'] as const) {
      const h = harness({ token: signSession('owner', 3), profile: { ...sample, role: 'admin' } })
      await assert.rejects(h.load(page).default({ params: Promise.resolve({ site: 'owner' }), children: null }), /REDIRECT:/, page)
      assert.deepEqual(h.reads, ['profile.findUnique'], page)
      assert.deepEqual(h.writes, [])
      assert.deepEqual(h.effects, [])
    }
  })

  test('current ordinary accounts cannot read admin inquiries or another private dashboard', async () => {
    for (const page of ['adminLayout', 'inquiriesPage', 'dashboardLayout', 'dashboardPage', 'settingsPage'] as const) {
      const h = harness({ token: signSession('owner', 4) })
      await assert.rejects(h.load(page).default({ params: Promise.resolve({ site: 'other' }), children: null }), /REDIRECT:/, page)
      assert.deepEqual(h.reads, ['profile.findUnique'], page)
      assert.deepEqual(h.effects, [])
    }
  })

  test('admin and manager retain inquiry access, including the reserved admin account', async () => {
    for (const [creator_name, role] of [['staff', 'manager'], ['owner', 'admin'], ['admin', 'user']]) {
      const h = harness({ token: signSession(creator_name, 4), profile: { ...sample, creator_name, role } })
      await h.load('inquiriesPage').default({})
      assert.ok(h.reads.includes('contactMessage.findMany'))
      await h.load('adminLayout').default({ children: null })
    }
  })

  test('owner visits record quests, while admin and manager views stay read only', async () => {
    const owner = harness({ token: signSession('owner', 4) })
    await owner.load('dashboardPage').default({ params: Promise.resolve({ site: 'owner' }) })
    assert.deepEqual(owner.effects, ['dashboard-visit'])
    for (const role of ['admin', 'manager']) {
      const h = harness({
        token: signSession('staff', 4), profile: { ...sample, id: 'staff-id', creator_name: 'staff', role },
        targetProfile: sample,
      })
      await h.load('dashboardPage').default({ params: Promise.resolve({ site: 'owner' }) })
      await h.load('dashboardLayout').default({ params: Promise.resolve({ site: 'owner' }), children: null })
      assert.deepEqual(h.effects, [])
    }
    const settings = harness({ token: signSession('owner', 4), profile: { ...sample, role: 'creator' } })
    await settings.load('settingsPage').default({ params: Promise.resolve({ site: 'owner' }) })
    assert.ok(settings.reads.includes('profile.findMany'))
  })
})
