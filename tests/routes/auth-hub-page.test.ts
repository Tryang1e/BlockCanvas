import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { signSession, verifySession, verifySessionFull } from '../../src/lib/session.ts'
import * as roles from '../../src/lib/roles.ts'
import * as discordSignup from '../../src/lib/discordSignup.ts'

// 계정 연동 허브(/auth, auth.craftopia.work) 페이지를 실제 코드로 그린다 — 세션 판정은 실제 DAL(server-auth).
// 바꾸는 것은 바깥 효과뿐: DB·next/headers·하위 컴포넌트(이름표만 남긴 가짜).
process.env.SESSION_SECRET = 'auth-hub-page-test-key-at-least-32-characters'

const paths = { hub: '../../src/app/auth/page.tsx', dal: '../../src/lib/server-auth.ts' }
const compiled = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  return [key, ts.transpileModule(source, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText]
}))) as Record<keyof typeof paths, string>

type Node = { type: unknown; props: Record<string, unknown> }
const jsx = (type: unknown, props: Record<string, unknown>): Node => ({ type, props })
const named = (name: string) => Object.assign(() => null, { displayName: name })
// 하위 컴포넌트 모듈: 어떤 export 를 읽어도 이름표 붙은 가짜 컴포넌트를 돌려준다.
const componentModule = (specifier: string) =>
  new Proxy({}, { get: (_t, key) => (key === '__esModule' ? true : named(`${specifier}#${String(key)}`)) })

function run(code: string, env: Record<string, string>, resolve: (specifier: string) => unknown) {
  const exports: Record<string, unknown> = {}
  runInNewContext(code, {
    exports, URL, URLSearchParams, Headers, Date,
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

const owner = {
  id: 'profile-owner', creator_name: 'owner', display_name: 'Owner', role: 'user', token_version: 4,
  discord_id: null, discord_username: null, discord_in_guild: false,
  minecraft_uuid: null, minecraft_nick: null, minecraft_username: null,
  email: 'owner@example.invalid', password: 'hash',
}

async function renderHub(o: { token?: string; env?: Record<string, string>; searchParams?: Record<string, string> } = {}) {
  const jar = { get: (name: string) => (name === 'session' && o.token ? { value: o.token } : undefined) }
  const nextHeaders = {
    cookies: async () => jar,
    headers: async () => new Headers({ host: 'auth.craftopia.work', 'x-forwarded-proto': 'https' }),
  }
  const prisma = {
    profile: { findUnique: async ({ where }: { where: { creator_name?: string } }) => (where.creator_name === owner.creator_name ? owner : null) },
  }
  const env = o.env ?? {}
  const session = { signSession, verifySession, verifySessionFull }
  const dal = run(compiled.dal, env, (s) => ({
    'next/headers': nextHeaders, './prisma': { prisma }, './session': session, './roles': roles,
    './authResult': { authFailure: () => ({ success: false }) },
  } as Record<string, unknown>)[s])
  const page = run(compiled.hub, env, (s) => {
    const known = ({
      'next/headers': nextHeaders,
      'next/image': componentModule('next/image'),
      '@/lib/prisma': { prisma },
      '@/lib/session': session,
      '@/lib/server-auth': dal,
      '@/lib/discordOAuth': { isDiscordOAuthConfigured: () => true },
      '@/lib/minecraftOAuth': { isOAuthConfigured: () => true },
      '@/lib/discordSignup': discordSignup,
      '@/lib/roles': roles,
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    } as Record<string, unknown>)[s]
    if (known) return known
    return s.startsWith('@/components/') ? componentModule(s) : undefined
  })
  return (page.default as (p: unknown) => Promise<unknown>)({ searchParams: Promise.resolve(o.searchParams ?? {}) })
}

function* walk(node: unknown): Generator<Node | string> {
  if (node == null || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') { yield String(node); return }
  if (Array.isArray(node)) { for (const n of node) yield* walk(n); return }
  const el = node as Node
  yield el
  yield* walk(el.props?.children)
}
const textOf = (tree: unknown) => [...walk(tree)].filter((n): n is string => typeof n === 'string').join('')
const elements = (tree: unknown) => [...walk(tree)].filter((n): n is Node => typeof n !== 'string')
const hubConnections = (tree: unknown) =>
  elements(tree).filter((n) => (n.type as { displayName?: string })?.displayName === '@/components/auth/HubConnections#default')
const discordStart = (tree: unknown) => elements(tree).filter((n) => n.props?.href === '/api/auth/discord/start?return=hub')

describe('account hub (/auth) page', () => {
  test('a current session sees its own connections', async () => {
    const tree = await renderHub({ token: signSession('owner', 4) })
    assert.deepEqual(hubConnections(tree).map((n) => n.props.creatorName), ['owner'])
    assert.equal(discordStart(tree).length, 0)
  })

  test('a revoked session (password changed elsewhere) sees the signed-out hub, not the old account', async () => {
    const tree = await renderHub({ token: signSession('owner', 3) })
    assert.equal(hubConnections(tree).length, 0)
    assert.equal(discordStart(tree).length, 1)
  })

  test('a suspension reason containing % is shown as-is (Next already decoded the query)', async () => {
    const reason = '계정이 이용정지되었습니다 (무기한 까지). 사유: 도배 100%'
    const tree = await renderHub({ searchParams: { error: reason } })
    assert.ok(textOf(tree).includes(reason), textOf(tree))
  })

  test('new callback refusals are explained in words, not shown as raw codes', async () => {
    for (const code of ['staff_2fa_required_no_email', 'discord_ambiguous']) {
      const text = textOf(await renderHub({ searchParams: { error: code } }))
      assert.ok(!text.includes(code), code)
      assert.ok(text.includes('운영진'), text)
    }
  })

  test('when signup is closed the hub offers login only', async () => {
    const tree = await renderHub({ env: { ENABLE_SIGNUP: 'false' } })
    const text = textOf(tree)
    assert.ok(text.includes('Discord로 로그인'), text)
    assert.ok(!text.includes('가입'), text)
    assert.equal(discordStart(tree).length, 1)
  })

  test('when signup is open the hub offers Discord login and signup', async () => {
    const text = textOf(await renderHub())
    assert.ok(text.includes('Discord로 로그인 / 가입'), text)
    assert.ok(text.includes('바로 가입할 수 있어요'), text)
  })
})
