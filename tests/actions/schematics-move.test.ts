import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { planSchematicMove, MAX_SCHEMATIC_FOLDER_DEPTH } from '../../src/lib/schematicMove.ts'

type Item = { path: string; isFolder: boolean }
type MoveResult = { success: boolean; error?: string; moved?: number; errors?: string[] }
type Kind = 'directory' | 'file' | 'symlink'
const ownerUuid = '00000000-0000-0000-0000-000000000001'
const compile = (relative: string) => ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText
const actionCode = compile('../../src/app/actions/schematics.ts')
const storageCode = compile('../../src/lib/schematics.ts')

// All filesystem operations below use this in-memory tree. No application configuration,
// live player folder, database, or server action runtime is loaded by these tests.
function harness(fixture: Record<string, Kind> = {}, options: { authenticated?: boolean; linked?: boolean; unreadable?: string; failMove?: string } = {}) {
  const root = path.resolve('/schematic-move-fixture', ownerUuid)
  const nodes = new Map<string, Kind>([['', 'directory']])
  const moves: { from: string; to: string }[] = []
  const reads: string[] = []
  const updates: string[] = []
  const normalize = (value: string) => value.split(path.sep).join('/')
  function relative(abs: string) {
    const rel = normalize(path.relative(root, abs))
    assert.ok(rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel), `Access outside the authenticated player's fixture: ${abs}`)
    return rel
  }
  function add(rel: string, kind: Kind) {
    const parts = rel.split('/')
    for (let index = 1; index < parts.length; index++) nodes.set(parts.slice(0, index).join('/'), 'directory')
    nodes.set(rel, kind)
  }
  for (const [rel, kind] of Object.entries(fixture)) add(rel, kind)
  const fs = {
    async lstat(abs: string) {
      const rel = relative(abs)
      reads.push(rel)
      const kind = nodes.get(rel)
      if (!kind) throw new Error('ENOENT')
      return { isDirectory: () => kind === 'directory', isFile: () => kind === 'file', isSymbolicLink: () => kind === 'symlink' }
    },
    async readdir(abs: string) {
      const rel = relative(abs)
      reads.push(rel)
      if (rel === options.unreadable) throw new Error('EACCES')
      if (nodes.get(rel) !== 'directory') throw new Error('ENOENT')
      return [...nodes].filter(([entry]) => entry && (entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '') === rel)
        .map(([entry, kind]) => ({ name: entry.slice(entry.lastIndexOf('/') + 1), isDirectory: () => kind === 'directory', isFile: () => kind === 'file' }))
    },
    async access(abs: string) { if (!nodes.has(relative(abs))) throw new Error('ENOENT') },
    async mkdir(abs: string) { add(relative(abs), 'directory') },
    async rename(fromAbs: string, toAbs: string) {
      const from = relative(fromAbs)
      const to = relative(toAbs)
      if (from === options.failMove) throw new Error('EBUSY')
      assert.ok(!nodes.has(to), 'An existing destination must never be renamed over')
      const relocating = [...nodes].filter(([entry]) => entry === from || entry.startsWith(`${from}/`))
      if (!relocating.length) throw new Error('ENOENT')
      for (const [entry] of relocating) nodes.delete(entry)
      for (const [entry, kind] of relocating) nodes.set(`${to}${entry.slice(from.length)}`, kind)
      moves.push({ from, to })
    },
  }
  const storage: Record<string, unknown> = {}
  runInNewContext(storageCode, {
    exports: storage, process: { env: { SCHEMATICS_DIR: path.dirname(root) } }, Buffer,
    require(id: string) {
      if (id === 'path') return path
      if (id === 'fs') return { promises: fs }
      if (id === '@/lib/mcServerDir') return { MC_SERVER_DIR: '/unused' }
      throw new Error(`Unexpected storage dependency: ${id}`)
    },
  })
  const actions: { moveSchematicsAction?: (items: Item[], destination: string) => Promise<MoveResult> } = {}
  runInNewContext(actionCode, {
    exports: actions,
    require(id: string) {
      if (id === 'path') return path
      if (id === 'fs') return { promises: fs }
      if (id === 'os' || id === 'crypto') return {}
      if (id === '@/lib/schematics') return storage
      if (id === '@/lib/schematicMove') return { planSchematicMove, MAX_SCHEMATIC_FOLDER_DEPTH }
      if (id === '@/lib/server-auth') return { sessionProfile: async () => options.authenticated === false ? null : { id: 'owner-profile', creator_name: 'owner', minecraft_uuid: options.linked === false ? null : ownerUuid } }
      if (id === '@/lib/prisma') return { prisma: { profile: { update: async (query: { where: { id: string } }) => { updates.push(query.where.id) } } } }
      if (['@/lib/schematicShares', '@/lib/minecraftResolve', '@/lib/worldQuotaEnforcement', '@/lib/schematicConvert', '@/lib/worldQuota'].includes(id)) return {}
      throw new Error(`Unexpected action dependency: ${id}`)
    },
  })
  return { move: actions.moveSchematicsAction!, moves, reads, nodes, updates }
}

describe('schematic move planning', () => {
  test('selected parents absorb descendants regardless of selection order and path prefixes remain distinct', () => {
    const result = planSchematicMove([
      { path: 'build/a.schem', isFolder: false },
      { path: 'build/sub', isFolder: true },
      { path: 'building/b.schem', isFolder: false },
      { path: 'build', isFolder: true },
      { path: 'build', isFolder: true },
    ], 'archive')
    assert.equal(result.error, undefined)
    assert.deepEqual(result.items.map((item) => item.path), ['building/b.schem', 'build'])
  })

  test('same-parent items are excluded and an entirely unchanged move is rejected', () => {
    const existing = { path: 'archive/a.schem', isFolder: false }
    assert.deepEqual(planSchematicMove([existing, { path: 'b.schem', isFolder: false }], 'archive').items, [{ path: 'b.schem', isFolder: false }])
    assert.ok(planSchematicMove([existing], 'archive').error)
  })

  test('the UI tree rejects a descendant depth overflow before requesting a move', () => {
    const tree = ['build', 'build/nested', 'build/nested/deep']
    assert.ok(planSchematicMove([{ path: 'build', isFolder: true }], 'a/b/c/d/e/f', tree).error)
    assert.equal(planSchematicMove([{ path: 'build', isFolder: true }], 'a/b/c/d/e', tree).error, undefined)
    assert.equal(planSchematicMove([{ path: 'a.schem', isFolder: false }], 'a/b/c/d/e/f/g/h', tree).error, undefined)
  })
})

describe('moveSchematicsAction with real validators and in-memory storage', () => {
  test('unauthenticated or unlinked accounts cannot inspect or move any file', async () => {
    for (const options of [{ authenticated: false }, { linked: false }]) {
      const h = harness({ 'build.schem': 'file' }, options)
      assert.equal((await h.move([{ path: 'build.schem', isFolder: false }], 'archive')).success, false)
      assert.equal(h.reads.length, 0)
      assert.equal(h.moves.length, 0)
      assert.equal(h.updates.length, 0)
    }
  })

  test('a forged owner identifier cannot redirect the move out of the session owner storage', async () => {
    const h = harness({ 'build.schem': 'file' })
    const result = await h.move([{ path: 'build.schem', isFolder: false, ownerId: 'other-profile' } as Item], 'archive')
    assert.equal(result.success, true)
    assert.deepEqual(h.moves, [{ from: 'build.schem', to: 'archive/build.schem' }])
    assert.deepEqual(h.updates, ['owner-profile'])
  })

  test('traversal, invalid extensions and malformed selections do not reach storage', async () => {
    for (const item of [{ path: '../outside.schem', isFolder: false }, { path: 'note.txt', isFolder: false }, { path: '', isFolder: true }, { path: 'ok.schem', isFolder: 'false' }]) {
      const h = harness()
      assert.equal((await h.move([item as Item], 'archive')).success, false)
      assert.equal(h.moves.length, 0)
      assert.equal(h.reads.length, 0)
    }
    const h = harness({ 'ok.schem': 'file' })
    assert.equal((await h.move([{ path: 'ok.schem', isFolder: false }], '../outside')).success, false)
    assert.equal((await h.move(null as unknown as Item[], 'archive')).success, false)
    assert.equal(h.reads.length, 0)
  })

  test('self and descendant folder destinations reject the whole move', async () => {
    for (const destination of ['build', 'build/nested']) {
      const h = harness({ 'build/nested/a.schem': 'file', 'other.schem': 'file' })
      const result = await h.move([{ path: 'build', isFolder: true }, { path: 'other.schem', isFolder: false }], destination)
      assert.equal(result.success, false)
      assert.match(result.error!, /자기 자신|하위 폴더/)
      assert.equal(h.moves.length, 0)
    }
  })

  test('overlapping folder and child selections cause exactly one filesystem move', async () => {
    const h = harness({ 'build/sub/a.schem': 'file' })
    const result = await h.move([
      { path: 'build/sub/a.schem', isFolder: false },
      { path: 'build/sub', isFolder: true },
      { path: 'build', isFolder: true },
    ], 'archive')
    assert.equal(result.moved, 1)
    assert.deepEqual(h.moves, [{ from: 'build', to: 'archive/build' }])
    assert.equal(h.nodes.get('archive/build/sub/a.schem'), 'file')
    assert.equal(h.nodes.has('archive/sub'), false)
  })

  test('the actual subtree is rejected when descendants would exceed eight folders', async () => {
    const h = harness({ 'build/nested/deep/file.schem': 'file' })
    const result = await h.move([{ path: 'build', isFolder: true }], 'a/b/c/d/e/f')
    assert.equal(result.success, false)
    assert.match(result.error!, /8단계/)
    assert.equal(h.moves.length, 0)
    assert.equal(h.nodes.get('build/nested/deep/file.schem'), 'file')
  })

  test('moving descendants to exactly the eighth folder remains supported', async () => {
    const h = harness({ 'build/nested/deep/file.bp': 'file' })
    const result = await h.move([{ path: 'build', isFolder: true }], 'a/b/c/d/e')
    assert.equal(result.success, true)
    assert.equal(h.nodes.get('a/b/c/d/e/build/nested/deep/file.bp'), 'file')
  })

  test('files can move into an eighth-level folder without adding another folder depth', async () => {
    const h = harness({ 'file.schem': 'file' })
    assert.equal((await h.move([{ path: 'file.schem', isFolder: false }], 'a/b/c/d/e/f/g/h')).success, true)
    assert.equal(h.nodes.get('a/b/c/d/e/f/g/h/file.schem'), 'file')
  })

  test('unreadable subtrees, stale item kinds and symlink roots fail without moving', async () => {
    const cases = [
      { fixture: { 'build/sub/file.schem': 'file' as Kind }, item: { path: 'build', isFolder: true }, options: { unreadable: 'build/sub' } },
      { fixture: { 'build.schem': 'directory' as Kind }, item: { path: 'build.schem', isFolder: false }, options: {} },
      { fixture: { link: 'symlink' as Kind }, item: { path: 'link', isFolder: true }, options: {} },
    ]
    for (const { fixture, item, options } of cases) {
      const h = harness(fixture, options)
      assert.equal((await h.move([item], 'archive')).success, false)
      assert.equal(h.moves.length, 0)
    }
  })

  test('existing destinations are preserved while unrelated selected items can succeed', async () => {
    const h = harness({ 'first/a.schem': 'file', 'archive/a.schem': 'file', 'b.schem': 'file' })
    const result = await h.move([{ path: 'first/a.schem', isFolder: false }, { path: 'b.schem', isFolder: false }], 'archive')
    assert.equal(result.success, true)
    assert.equal(result.moved, 1)
    assert.equal(result.errors?.length, 1)
    assert.match(result.errors![0], /같은 이름/)
    assert.equal(h.nodes.get('first/a.schem'), 'file')
    assert.deepEqual(h.moves, [{ from: 'b.schem', to: 'archive/b.schem' }])
  })

  test('partial filesystem failure remains visible in the action result', async () => {
    const h = harness({ 'a.schem': 'file', 'b.schem': 'file' }, { failMove: 'a.schem' })
    const result = await h.move([{ path: 'a.schem', isFolder: false }, { path: 'b.schem', isFolder: false }], 'archive')
    assert.equal(result.success, true)
    assert.equal(result.moved, 1)
    assert.match(result.errors![0], /a\.schem: 이동 실패/)
    assert.equal(h.nodes.get('a.schem'), 'file')
    assert.equal(h.nodes.get('archive/b.schem'), 'file')
  })
})
