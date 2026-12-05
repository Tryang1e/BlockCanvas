import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { signSession, verifySessionFull } from '../../src/lib/session.ts'
import { canManagePortfolio } from '../../src/lib/roles.ts'

// Synthetic signing material only. No environment files or database are opened.
process.env.SESSION_SECRET = 'viewer-route-test-key-with-at-least-32-characters'

async function compile(relative: string) {
  const source = await readFile(new URL(relative, import.meta.url), 'utf8')
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}
const productionSource = await compile('../../src/app/api/auth/viewer/route.ts')
// The preview bridge lives under scratch/, which git ignores. Test it only where that local preview exists,
// so a checkout without it still runs the production route tests instead of failing the whole file.
const previewPath = '../../scratch/atlas-preview/app/api/auth/viewer/route.ts'
const previewSource = existsSync(new URL(previewPath, import.meta.url)) ? await compile(previewPath) : null

type Profile = {
  creator_name: string
  display_name: string | null
  avatar_url: string | null
  role: string
  token_version: number
  email?: string
  password?: string
  two_factor_secret?: string
}
const sample: Profile = {
  creator_name: 'sample_creator',
  display_name: 'Sample Creator',
  avatar_url: '/test-avatar.png',
  role: 'creator',
  token_version: 3,
  email: 'private@example.invalid',
  password: 'private-password-hash',
  two_factor_secret: 'private-two-factor-value',
}

function loadProduction(options: {
  token?: string
  profile?: Profile | null
  databaseFailure?: boolean
  cookieFailure?: boolean
  verifierFailure?: boolean
} = {}) {
  const queries: unknown[] = []
  const logs: unknown[] = []
  let databaseImports = 0
  const exported: { GET?: () => Promise<Response> } = {}
  runInNewContext(productionSource, {
    exports: exported,
    Response,
    console: {
      log: (...args: unknown[]) => logs.push(args),
      warn: (...args: unknown[]) => logs.push(args),
      error: (...args: unknown[]) => logs.push(args),
    },
    require(specifier: string) {
      if (specifier === 'next/headers') return {
        async cookies() {
          if (options.cookieFailure) throw new Error('Sensitive request context')
          return { get: () => options.token === undefined ? undefined : { value: options.token } }
        },
      }
      if (specifier === '@/lib/session') return {
        verifySessionFull(token: string | undefined) {
          if (options.verifierFailure) throw new Error('Sensitive session configuration')
          return verifySessionFull(token)
        },
      }
      if (specifier === '@/lib/roles') return { canManagePortfolio }
      if (specifier === '@/lib/prisma') {
        databaseImports++
        return { prisma: { profile: {
          async findUnique(query: unknown) {
            queries.push(structuredClone(query))
            if (options.databaseFailure) throw new Error('Sensitive database detail')
            return options.profile === undefined ? sample : options.profile
          },
        } } }
      }
      throw new Error(`Unexpected route dependency: ${specifier}`)
    },
  })
  return { get: exported.GET!, queries, logs, databaseImports: () => databaseImports }
}

function privateResponse(response: Response) {
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(response.headers.get('vary'), 'Cookie')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  assert.equal(response.headers.get('access-control-allow-credentials'), null)
  assert.equal(response.headers.get('set-cookie'), null)
}

describe('GET /api/auth/viewer', () => {
  test('guests, malformed, forged, and expired sessions do not initialize the database', async () => {
    const valid = signSession(sample.creator_name, 3)
    const forged = valid.slice(0, -1) + (valid.endsWith('a') ? 'b' : 'a')
    for (const token of [undefined, '', 'invalid', forged, signSession(sample.creator_name, 3, -1000)]) {
      const route = loadProduction({ token })
      const response = await route.get()
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { viewer: null })
      privateResponse(response)
      assert.equal(route.databaseImports(), 0)
      assert.deepEqual(route.queries, [])
      assert.deepEqual(route.logs, [])
    }
  })

  test('current signed session exposes only its four presentation fields', async () => {
    const route = loadProduction({ token: signSession('SAMPLE_CREATOR', 3) })
    const response = await route.get()
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      viewer: { handle: 'sample_creator', name: 'Sample Creator', avatar: '/test-avatar.png', canManagePortfolio: true },
    })
    assert.deepEqual(route.queries, [{
      where: { creator_name: 'sample_creator' },
      select: { creator_name: true, display_name: true, avatar_url: true, role: true, token_version: true },
    }])
    privateResponse(response)
    assert.deepEqual(route.logs, [])
  })

  test('revoked sessions and deleted profiles are anonymous', async () => {
    for (const profile of [null, { ...sample, token_version: 4 }]) {
      const route = loadProduction({ token: signSession(sample.creator_name, 3), profile })
      const response = await route.get()
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { viewer: null })
      privateResponse(response)
    }
  })

  test('portfolio capability follows existing roles, with handle and avatar fallbacks', async () => {
    for (const [role, allowed] of [
      ['user', false], ['lite', false], ['creator', true], ['official', true],
      ['manager', true], ['admin', true], ['CREATOR', true], ['unknown', false],
    ] as const) {
      const route = loadProduction({
        token: signSession(sample.creator_name, 3),
        profile: { ...sample, role, display_name: null, avatar_url: null },
      })
      const response = await route.get()
      assert.deepEqual(await response.json(), {
        viewer: { handle: sample.creator_name, name: sample.creator_name, avatar: null, canManagePortfolio: allowed },
      })
    }
  })

  test('database, cookie, and verification failures return generic private 503 responses without logs', async () => {
    for (const failure of [{ databaseFailure: true }, { cookieFailure: true }, { verifierFailure: true }]) {
      const route = loadProduction({ token: signSession(sample.creator_name, 3), ...failure })
      const response = await route.get()
      assert.equal(response.status, 503)
      assert.deepEqual(await response.json(), { error: 'VIEWER_UNAVAILABLE' })
      privateResponse(response)
      assert.deepEqual(route.logs, [])
    }
  })
})

function loadPreview(token?: string, fail = false) {
  if (previewSource === null) throw new Error('scratch/atlas-preview is not present')
  let scopes = 0
  let calls = 0
  let inScope = false
  const exported: { GET?: () => Promise<Response> } = {}
  runInNewContext(previewSource, {
    exports: exported,
    Response,
    require(specifier: string) {
      if (specifier === 'next/headers') return {
        async cookies() { return { get: () => token === undefined ? undefined : { value: token } } },
      }
      if (specifier === '@/app/api/auth/viewer/route') return {
        async GET() {
          calls++
          assert.equal(inScope, Boolean(token))
          return Response.json({ viewer: null })
        },
      }
      if (specifier === '../../../../main-contact/database') return {
        async withMainInquiryDatabase(operation: () => Promise<Response>) {
          scopes++
          if (fail) throw new Error('Sensitive repository database detail')
          inScope = true
          try { return await operation() } finally { inScope = false }
        },
      }
      throw new Error(`Unexpected preview dependency: ${specifier}`)
    },
  })
  return { get: exported.GET!, scopes: () => scopes, calls: () => calls }
}

describe('preview viewer bridge', {
  skip: previewSource === null && 'scratch/atlas-preview is git-ignored and not on this machine',
}, () => {
  test('guests reuse the production handler without opening the main database scope', async () => {
    for (const token of [undefined, '']) {
      const route = loadPreview(token)
      assert.equal((await route.get()).status, 200)
      assert.equal(route.scopes(), 0)
      assert.equal(route.calls(), 1)
    }
  })
  test('a present session cookie uses the existing repository scope', async () => {
    const route = loadPreview('synthetic-session-cookie')
    assert.equal((await route.get()).status, 200)
    assert.equal(route.scopes(), 1)
    assert.equal(route.calls(), 1)
  })
  test('scope failure remains generic, private, and uncached', async () => {
    const route = loadPreview('synthetic-session-cookie', true)
    const response = await route.get()
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'VIEWER_UNAVAILABLE' })
    privateResponse(response)
    assert.equal(route.calls(), 0)
  })
})
