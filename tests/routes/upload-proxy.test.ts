import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { nativeMapEnabled } from '../../src/lib/map-provider.ts'

const require = createRequire(import.meta.url)
// Match the Node runtime globals installed by Next's server bootstrap.
const globals = globalThis as typeof globalThis & { AsyncLocalStorage?: typeof import('node:async_hooks').AsyncLocalStorage }
globals.AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage
const { NextRequest } = require('next/server')
const { unstable_doesMiddlewareMatch } = require('next/experimental/testing/server')
const compiled = ts.transpileModule(readFileSync(new URL('../../src/proxy.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
function loadProxy(env: Record<string, string | undefined> = {}) {
  const exports: { config?: { matcher: string[] }; proxy?: (request: Request) => Response } = {}
  let staleCalls = 0
  runInNewContext(compiled, {
    exports, URL, process: { env },
    require: (id: string) => {
      if (id === '@/lib/staleActionGuard') return { handleStaleServerAction: () => { staleCalls++; return null } }
      if (id === '@/lib/map-provider') return { nativeMapEnabled: () => nativeMapEnabled(env) }
      return require(id)
    },
  })
  return { exports, staleCalls: () => staleCalls }
}
const loaded = loadProxy(), { exports } = loaded
const matches = (url: string) => unstable_doesMiddlewareMatch({ config: exports.config, url })

test('only upload API paths bypass Proxy body cloning, with trailing slashes and queries', () => {
  for (const host of ['craftopia.work', 'alice.craftopia.work', 'auth.craftopia.work']) {
    for (const route of ['/api/upload', '/api/schematic/upload', '/api/gallery/upload', '/api/gallery/update', '/api/world/import']) {
      for (const suffix of ['', '/', '?source=cloud']) assert.equal(matches(`https://${host}${route}${suffix}`), false)
    }
    for (const route of ['/api/upload-extra', '/api/gallery/upload/extra', '/api/auth/viewer', '/editor', '/sites/alice/editor', '/auth']) {
      assert.equal(matches(`https://${host}${route}`), true)
    }
  }
})

test('creator routing, auth hub, gallery redirect and stale action guard remain active', () => {
  const request = (host: string, route: string) => new NextRequest(`https://${host}${route}`, { headers: { host } })
  assert.equal(exports.proxy!(request('alice.craftopia.work', '/editor')).headers.get('x-middleware-rewrite'), 'https://alice.craftopia.work/sites/alice/editor')
  assert.equal(exports.proxy!(request('auth.craftopia.work', '/')).headers.get('x-middleware-rewrite'), 'https://auth.craftopia.work/auth')
  assert.equal(exports.proxy!(request('alice.craftopia.work', '/gallery?sort=new')).headers.get('location'), 'https://craftopia.work/gallery?sort=new')
  assert.equal(loaded.staleCalls(), 3)
})

test('Dynmap controls are served from the public asset on creator subdomains', () => {
  for (const host of ['craftopia.work', 'tryangle.craftopia.work', 'alice.localhost']) {
    const response = exports.proxy!(new NextRequest(`https://${host}/dynmap-controls.js`, { headers: { host } }))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-middleware-rewrite'), null)
    assert.equal(response.headers.get('x-middleware-next'), '1')
  }
})

test('retired native map requests, including PNG resources and POSTs, stop before route work', async () => {
  for (const env of [{ MAP_PROVIDER: 'dynmap' }, { BLOCKCANVAS_NATIVE_MAP_ENABLED: '0' }]) {
    const disabled = loadProxy(env)
    for (const route of ['/api/map', '/api/map/worlds', '/api/map/world/blocks', '/api/map/world/batch', '/api/map/assets/atlas.png', '/api/map/tiles/world/0/0.png']) {
      for (const method of ['GET', 'POST']) {
        const url = `https://alice.craftopia.work${route}`
        assert.equal(matches(url), true, route)
        const response = disabled.exports.proxy!(new NextRequest(url, { method }))
        assert.equal(response.status, 410, route)
        assert.equal(response.headers.get('cache-control'), 'no-store')
        assert.match((await response.json()).error, /Dynmap/)
      }
    }
    assert.equal(disabled.staleCalls(), 0)
    for (const route of ['/map', '/dynmap-proxy/up/configuration', '/api/map-extra']) {
      const response = disabled.exports.proxy!(new NextRequest(`https://craftopia.work${route}`, { headers: { host: 'craftopia.work' } }))
      assert.equal(response.status, 200, route)
    }
  }
})

test('disabled Link rejects inbound and login/image APIs while the unset default remains enabled', () => {
  const disabled = loadProxy({ MINECRAFT_LINK_ENABLED: '0' })
  for (const route of ['/api/minecraft', '/api/minecraft/sync', '/api/minecraft/card.png', '/api/auth/minecraft', '/api/auth/minecraft/link']) {
    const url = `https://craftopia.work${route}`
    assert.equal(matches(url), true, route)
    assert.equal(disabled.exports.proxy!(new NextRequest(url)).status, 410, route)
    assert.equal(exports.proxy!(new NextRequest(url)).status, 200, route)
  }
  assert.equal(disabled.staleCalls(), 0)
  assert.equal(exports.proxy!(new NextRequest('https://craftopia.work/api/map/worlds')).status, 200)
})
