import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

const { adminCreatorHref } = await import('../../src/lib/adminUserLinks.ts')

describe('admin creator links', () => {
  test('IP previews retain the session origin and the active port', () => {
    assert.equal(
      adminCreatorHref('Builder', 'dashboard', 'http://127.0.0.1:5348'),
      'http://127.0.0.1:5348/sites/builder/dashboard',
    )
    assert.equal(
      adminCreatorHref('Builder', 'portfolio', 'http://127.0.0.1:3101'),
      'http://127.0.0.1:3101/sites/builder',
    )
  })

  test('localhost previews do not move host-only cookies to another subdomain', () => {
    for (const origin of ['http://localhost:5348', 'https://localhost:8443', 'http://staff.localhost:3101']) {
      const href = new URL(adminCreatorHref('alice', 'dashboard', origin))
      assert.equal(href.origin, origin)
      assert.equal(href.pathname, '/sites/alice/dashboard')
    }
  })

  test('IPv6 and custom preview origins also stay on the current origin', () => {
    for (const origin of ['http://[::1]:5348', 'https://preview.example.test:8443']) {
      assert.equal(adminCreatorHref('alice', 'dashboard', origin), `${origin}/sites/alice/dashboard`)
    }
  })

  test('production root and tenant origins resolve to the requested tenant over HTTPS', () => {
    for (const origin of ['https://craftopia.work', 'https://www.craftopia.work', 'http://staff.craftopia.work']) {
      assert.equal(adminCreatorHref('Alice', 'dashboard', origin), 'https://alice.craftopia.work/dashboard')
      assert.equal(adminCreatorHref('Alice', 'portfolio', origin), 'https://alice.craftopia.work')
    }
  })

  test('a non-default production port is retained when selecting another tenant', () => {
    assert.equal(
      adminCreatorHref('alice', 'dashboard', 'https://staff.craftopia.work:8443'),
      'https://alice.craftopia.work:8443/dashboard',
    )
  })

  test('application subdomains use internal routes rather than unroutable tenant hosts', () => {
    for (const handle of ['admin', 'auth', 'wiki', 'www', 'api', 'dashboard']) {
      assert.equal(
        adminCreatorHref(handle.toUpperCase(), 'dashboard', 'https://craftopia.work'),
        `https://craftopia.work/sites/${handle}/dashboard`,
      )
      assert.equal(
        adminCreatorHref(handle, 'portfolio', 'http://localhost:5348'),
        `http://localhost:5348/sites/${handle}`,
      )
    }
  })

  test('SSR links name the target member before the browser origin is available', () => {
    assert.equal(adminCreatorHref('  Alice  ', 'dashboard'), '/sites/alice/dashboard')
    assert.equal(adminCreatorHref('Alice', 'portfolio'), '/sites/alice')
  })

  test('malformed and non-web origins fall back to a relative internal route', () => {
    for (const origin of ['not a URL', '//craftopia.work', 'http://', 'javascript:alert(1)', 'file:///tmp/site', 'data:text/plain,hello']) {
      assert.equal(adminCreatorHref('alice', 'dashboard', origin), '/sites/alice/dashboard')
    }
  })

  test('similar host names are not mistaken for the production domain', () => {
    for (const origin of ['https://notcraftopia.work', 'https://craftopia.work.example.test']) {
      assert.equal(adminCreatorHref('alice', 'dashboard', origin), `${origin}/sites/alice/dashboard`)
    }
  })

  test('handle characters cannot inject another host, path, query, or fragment', () => {
    for (const handle of ['alice/bob', 'alice?role=admin#fragment', 'alice@other.test', '../alice', '%2e%2e', 'alice\\bob', '한글 이름']) {
      const href = new URL(adminCreatorHref(handle, 'dashboard', 'https://craftopia.work'))
      assert.equal(href.origin, 'https://craftopia.work')
      assert.equal(href.search, '')
      assert.equal(href.hash, '')
      const segments = href.pathname.split('/')
      assert.equal(segments.length, 4)
      assert.equal(segments[1], 'sites')
      assert.equal(decodeURIComponent(segments[2]), handle.toLowerCase())
      assert.equal(segments[3], 'dashboard')
    }
  })

  test('legacy non-DNS handles remain addressable without building invalid subdomains', () => {
    for (const handle of ['try_angle', '-alice', 'alice-', 'a'.repeat(64)]) {
      const href = new URL(adminCreatorHref(handle, 'portfolio', 'https://craftopia.work'))
      assert.equal(href.origin, 'https://craftopia.work')
      assert.equal(decodeURIComponent(href.pathname), `/sites/${handle}`)
    }
    assert.equal(adminCreatorHref('alice-2', 'portfolio', 'https://craftopia.work'), 'https://alice-2.craftopia.work')
  })

  test('empty or dot-segment targets return to the member directory', () => {
    for (const handle of ['', '   ', '.', '..']) {
      assert.equal(adminCreatorHref(handle, 'dashboard', 'http://127.0.0.1:5348'), '/adminpage')
      assert.equal(adminCreatorHref(handle, 'portfolio'), '/adminpage')
    }
  })
})
