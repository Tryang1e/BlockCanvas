import assert from 'node:assert/strict'
import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const uuid = '00000000-0000-0000-0000-000000000001'
const schematic = Buffer.from([0x1f, 0x8b, 0x11, 0x22])
const original = Buffer.from('existing game save')
const compile = (relative: string) => ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText
const storageCode = compile('../../src/lib/schematics.ts')
const galleryCode = compile('../../src/app/actions/gallery.ts')
const convertCode = compile('../../src/app/actions/schematics.ts')

type Storage = {
  savePlayerSchematic: (uuid: string, rel: string, bytes: Buffer) => Promise<void>
  resolveSchemAbs: (uuid: string, rel: string) => string
  playerSchemDir: (uuid: string) => string
}
type Result = { success: boolean; error?: string; message?: string; name?: string }
type Options = {
  authenticated?: boolean
  canWrite?: boolean
  canAccess?: boolean
  quota?: number
  duringConvert?: () => Promise<void>
  conversionFailure?: boolean
  storage?: Partial<typeof fs>
}

// Only disposable temporary files are real. Authentication, conversion, DB, rewards and
// quota services are stubs; no application environment or live server configuration is loaded.
async function isolated(run: (directory: string) => Promise<void>) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'schematic-create-only-test-'))
  try { await run(directory) }
  finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('schematic-create-only-test-'))
    await fs.rm(directory, { recursive: true, force: true })
  }
}

function loadStorage(directory: string, overrides: Partial<typeof fs> = {}): Storage {
  const exports = {}
  runInNewContext(storageCode, {
    exports, Buffer, process: { env: { SCHEMATICS_DIR: path.join(directory, 'cloud') } },
    require(id: string) {
      if (id === 'path') return path
      if (id === 'fs') return { promises: { ...fs, ...overrides } }
      if (id === '@/lib/mcServerDir') return { MC_SERVER_DIR: '/not-used' }
      throw new Error(`Unexpected storage dependency: ${id}`)
    },
  })
  return exports as Storage
}

async function harness(directory: string, options: Options = {}) {
  const storage = loadStorage(directory, options.storage)
  const playerDir = storage.playerSchemDir(uuid)
  const temporaryDir = path.join(directory, 'conversion-temp')
  const galleryFile = path.join(directory, 'gallery-source.schem')
  await fs.mkdir(playerDir, { recursive: true })
  await fs.mkdir(temporaryDir)
  await fs.writeFile(galleryFile, schematic)
  await fs.writeFile(path.join(playerDir, 'house.bp'), Buffer.from([0x0a, 0xe5, 0xbb, 0x36]))
  const calls = { updates: 0, logs: 0, rewards: 0, converted: 0 }
  const profile = { id: 'owner', creator_name: 'builder', minecraft_uuid: uuid, role: 'user' }
  const exports: {
    addBlueprintToCloudAction?: (id: string) => Promise<Result>
    convertSchematicAction?: (rel: string, ownerId?: string) => Promise<Result>
  } = {}
  const context = {
    exports, Buffer,
    require(id: string) {
      if (id === 'path') return path
      if (id === 'fs') return { promises: fs }
      if (id === 'os') return { tmpdir: () => temporaryDir }
      if (id === 'crypto') return crypto
      if (id === '@/lib/schematics') return storage
      if (id === '@/lib/server-auth') return { sessionProfile: async () => options.authenticated === false ? null : profile }
      if (id === '@/lib/roles') return { canUseBuildDashboard: () => true }
      if (id === '@/lib/moderation') return { getModerationState: () => ({ isBlocked: false }) }
      if (id === '@/lib/prisma') return { prisma: {
        blueprintPost: { findUnique: async () => ({ id: 'post', title: 'castle', ext: '.schem', status: 'published', price: 0, author_id: 'author' }) },
        profile: { update: async () => { calls.updates++ } },
        creatorLog: { create: async () => { calls.logs++ } },
      } }
      if (id === '@/lib/blueprintGallery') return { galleryFileAbs: () => galleryFile, GALLERY_MAX_FILE_BYTES: 25 * 1024 * 1024 }
      if (id === '@/lib/blueprintPurchase') return { canAccessBlueprint: async () => options.canAccess !== false }
      if (id === '@/lib/blueprintPublish') return { recordDownloadAndReward: async () => { calls.rewards++ } }
      if (id === '@/lib/worldQuotaEnforcement') return { getQuotaUsage: async () => ({ usedBytes: 0, totalBytes: options.quota ?? null }), evaluateQuota: async () => {} }
      if (id === '@/lib/worldQuota') return { formatBytes: String }
      if (id === '@/lib/schematicShares') return { resolveSchemAccess: async () => ({ uuid, ownerId: 'owner', canWrite: options.canWrite !== false }) }
      if (id === '@/lib/schematicConvert') return {
        targetConvertExt: () => '.schem',
        runSchemConvert: async (_input: string, output: string) => {
          calls.converted++
          await fs.writeFile(output, schematic)
          await options.duringConvert?.()
          return options.conversionFailure ? { ok: false, error: 'conversion failed' } : { ok: true }
        },
      }
      if (['@/lib/admin-auth', '@/lib/economyConfig', '@/lib/discord', '@/lib/blurPlaceholder', '@/lib/minecraftResolve', '@/lib/schematicMove'].includes(id)) return {}
      throw new Error(`Unexpected action dependency: ${id}`)
    },
  }
  // Separate CommonJS scopes preserve each module's declarations.
  runInNewContext(galleryCode, context)
  runInNewContext(convertCode, { ...context, exports })
  return { storage, playerDir, temporaryDir, calls, copy: () => exports.addBlueprintToCloudAction!('post'), convert: () => exports.convertSchematicAction!('house.bp') }
}

test('the shared save helper publishes complete bytes and refuses to replace a file', async () => isolated(async directory => {
  const storage = loadStorage(directory)
  await storage.savePlayerSchematic(uuid, 'nested/house.schem', original)
  await assert.rejects(storage.savePlayerSchematic(uuid, 'nested/house.schem', schematic), { code: 'EEXIST' })
  const target = storage.resolveSchemAbs(uuid, 'nested/house.schem')
  assert.deepEqual(await fs.readFile(target), original)
  assert.deepEqual(await fs.readdir(path.dirname(target)), ['house.schem'])
}))

test('concurrent saves create exactly one intact winner without staging leftovers', async () => isolated(async directory => {
  const storage = loadStorage(directory)
  const payloads = [Buffer.alloc(65536, 1), Buffer.alloc(65536, 2)]
  const results = await Promise.allSettled(payloads.map(bytes => storage.savePlayerSchematic(uuid, 'race.schem', bytes)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.deepEqual(await fs.readFile(storage.resolveSchemAbs(uuid, 'race.schem')), payloads[winner])
  assert.equal((results[1 - winner] as PromiseRejectedResult).reason.code, 'EEXIST')
  assert.deepEqual(await fs.readdir(storage.playerSchemDir(uuid)), ['race.schem'])
}))

test('a writer winning immediately before publication keeps its original bytes', async () => isolated(async directory => {
  const storage = loadStorage(directory, { link: async (source, destination) => {
    await fs.writeFile(destination, original, { flag: 'wx' })
    return fs.link(source, destination)
  } })
  await assert.rejects(storage.savePlayerSchematic(uuid, 'race.schem', schematic), { code: 'EEXIST' })
  assert.deepEqual(await fs.readFile(storage.resolveSchemAbs(uuid, 'race.schem')), original)
  assert.deepEqual(await fs.readdir(storage.playerSchemDir(uuid)), ['race.schem'])
}))

test('partial staging writes and publication errors remove only their own staging files', async () => isolated(async directory => {
  for (const phase of ['write', 'link']) {
    const storage = loadStorage(directory, phase === 'write' ? { writeFile: async (file, data) => {
      await fs.writeFile(file, data)
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    } } : { link: async () => { throw Object.assign(new Error('publication failed'), { code: 'EACCES' }) } })
    await assert.rejects(storage.savePlayerSchematic(uuid, `${phase}.schem`, schematic), { code: phase === 'write' ? 'ENOSPC' : 'EACCES' })
    assert.deepEqual(await fs.readdir(storage.playerSchemDir(uuid)), [])
  }
}))

test('gallery copies preserve existing names and report the actual numbered filename', async () => isolated(async directory => {
  const h = await harness(directory)
  const folder = path.join(h.playerDir, '갤러리')
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, 'castle.schem'), original)
  const result = await h.copy()
  assert.equal(result.success, true)
  assert.match(result.message!, /castle-2\.schem/)
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle.schem')), original)
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle-2.schem')), schematic)
  assert.equal(h.calls.rewards, 1)
}))

test('gallery candidate exhaustion never overwrites the fiftieth file or records a download', async () => isolated(async directory => {
  const h = await harness(directory)
  const folder = path.join(h.playerDir, '갤러리')
  await fs.mkdir(folder)
  for (let n = 1; n <= 50; n++) await fs.writeFile(path.join(folder, `castle${n === 1 ? '' : `-${n}`}.schem`), original)
  const result = await h.copy()
  assert.equal(result.success, false)
  assert.match(result.error!, /같은 이름의 파일이 너무 많/)
  assert.equal((await fs.readdir(folder)).length, 50)
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle-50.schem')), original)
  assert.equal(h.calls.updates, 0)
  assert.equal(h.calls.rewards, 0)
}))

test('gallery retries an actual publication race using the next available filename', async () => isolated(async directory => {
  let once = true
  const h = await harness(directory, { storage: { link: async (source, destination) => {
    if (once) { once = false; await fs.writeFile(destination, original, { flag: 'wx' }) }
    return fs.link(source, destination)
  } } })
  assert.equal((await h.copy()).success, true)
  const folder = path.join(h.playerDir, '갤러리')
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle.schem')), original)
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle-2.schem')), schematic)
  assert.deepEqual((await fs.readdir(folder)).sort(), ['castle-2.schem', 'castle.schem'])
}))

test('simultaneous gallery copies both succeed under different names', async () => isolated(async directory => {
  const h = await harness(directory)
  assert.ok((await Promise.all([h.copy(), h.copy()])).every(result => result.success))
  const folder = path.join(h.playerDir, '갤러리')
  assert.deepEqual((await fs.readdir(folder)).sort(), ['castle-2.schem', 'castle.schem'])
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle.schem')), schematic)
  assert.deepEqual(await fs.readFile(path.join(folder, 'castle-2.schem')), schematic)
}))

test('conversion detects a destination created while the converter runs and preserves it', async () => isolated(async directory => {
  const target = path.join(directory, 'cloud', uuid, 'house.schem')
  const h = await harness(directory, { duringConvert: () => fs.writeFile(target, original, { flag: 'wx' }) })
  const result = await h.convert()
  assert.equal(result.success, false)
  assert.match(result.error!, /이미 house\.schem 파일/)
  assert.deepEqual(await fs.readFile(target), original)
  assert.deepEqual(await fs.readdir(h.temporaryDir), [])
  assert.equal(h.calls.logs, 0)
  assert.equal(h.calls.updates, 0)
}))

test('conversion succeeds without altering the input and removes its temporary result', async () => isolated(async directory => {
  const h = await harness(directory)
  const before = await fs.readFile(path.join(h.playerDir, 'house.bp'))
  const result = await h.convert()
  assert.equal(result.success, true)
  assert.equal(result.name, 'house.schem')
  assert.deepEqual(await fs.readFile(path.join(h.playerDir, 'house.bp')), before)
  assert.deepEqual(await fs.readFile(path.join(h.playerDir, 'house.schem')), schematic)
  assert.deepEqual(await fs.readdir(h.temporaryDir), [])
  assert.equal(h.calls.logs, 1)
}))

test('conversion rejects existing output before starting and cleans failed converter output', async () => isolated(async directory => {
  const h = await harness(directory, { conversionFailure: true })
  const output = path.join(h.playerDir, 'house.schem')
  await fs.writeFile(output, original)
  assert.equal((await h.convert()).success, false)
  assert.equal(h.calls.converted, 0)
  await fs.unlink(output)
  assert.match((await h.convert()).error!, /conversion failed/)
  assert.deepEqual(await fs.readdir(h.temporaryDir), [])
  assert.equal(h.calls.logs, 0)
}))

test('authorization and quota failures still prevent cloud writes', async () => {
  for (const options of [{ authenticated: false }, { canAccess: false }, { quota: 1 }]) await isolated(async directory => {
    const h = await harness(directory, options)
    assert.equal((await h.copy()).success, false)
    assert.deepEqual(await fs.readdir(h.playerDir), ['house.bp'])
    assert.equal(h.calls.rewards, 0)
  })
  await isolated(async directory => {
    const h = await harness(directory, { canWrite: false })
    assert.equal((await h.convert()).success, false)
    assert.equal(h.calls.converted, 0)
    assert.deepEqual(await fs.readdir(h.playerDir), ['house.bp'])
  })
})
