import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

const { creatorSitePath } = await import('../../src/lib/creatorSitePath.ts')

describe('explicit creator site navigation', () => {
  test('keeps the current tenant for dashboard, Minecraft and project destinations', () => {
    for (const current of ['/sites/alex/dashboard', '/sites/alex/minecraft', '/sites/alex']) {
      for (const href of ['/dashboard', '/dashboard/account', '/dashboard/projects/', '/minecraft', '/project/work-1']) {
        assert.equal(creatorSitePath(href, current), `/sites/alex${href}`)
      }
    }
  })

  test('preserves query strings, hashes and already explicit paths', () => {
    const current = '/sites/alex/dashboard/settings'
    assert.equal(creatorSitePath('/minecraft?v=world&w=a%2Fb#map', current), '/sites/alex/minecraft?v=world&w=a%2Fb#map')
    assert.equal(creatorSitePath('/dashboard/analytics?range=90#trend', current), '/sites/alex/dashboard/analytics?range=90#trend')
    for (const href of ['/sites/alex/dashboard', '/sites/sam/dashboard?view=1', '?range=7', '#section', 'projects']) {
      assert.equal(creatorSitePath(href, current), href)
    }
  })

  test('rewrites the portfolio root only when explicitly requested', () => {
    const current = '/sites/alex/dashboard/projects'
    assert.equal(creatorSitePath('/', current), '/')
    assert.equal(creatorSitePath('/', current, { portfolioRoot: true }), '/sites/alex')
    assert.equal(creatorSitePath('/?template=atlas#work', current, { portfolioRoot: true }), '/sites/alex?template=atlas#work')
  })

  test('does not change production rewritten paths or the SSR fallback', () => {
    for (const current of ['', '/', '/dashboard', '/dashboard/projects', '/minecraft']) {
      for (const href of ['/dashboard/account', '/minecraft', '/project/work-1', '/']) {
        assert.equal(creatorSitePath(href, current, { portfolioRoot: true }), href)
      }
    }
  })

  test('leaves shared public pages and external destinations untouched', () => {
    for (const href of ['/wiki/building', '/gallery?tag=house', '/explore', '/map?world=one', '/adminpage', '/api/auth/start', '/login', '/privacy', '/terms', '/dashboard-other', '/minecraft-help', '/projects', 'https://other.example/dashboard', '//other.example/dashboard', 'mailto:hello@example.test']) {
      assert.equal(creatorSitePath(href, '/sites/alex/dashboard'), href)
    }
  })

  test('accepts encoded tenant names without decoding their URL representation', () => {
    assert.equal(creatorSitePath('/dashboard', '/sites/%ED%95%9C%EA%B8%80/minecraft'), '/sites/%ED%95%9C%EA%B8%80/dashboard')
    assert.equal(creatorSitePath('/dashboard', '/sites/alex?preview=1'), '/sites/alex/dashboard')
  })

  test('does not propagate missing or malformed tenant segments', () => {
    for (const current of ['/sites', '/sites/', '/sites//dashboard', '/sites2/alex/dashboard', '/sites/../dashboard', '/sites/%2E/dashboard', '/sites/%2F/dashboard', '/sites/%5C/dashboard', '/sites/%00/dashboard', '/sites/%ZZ/dashboard']) {
      assert.equal(creatorSitePath('/dashboard', current), '/dashboard')
    }
  })
})
