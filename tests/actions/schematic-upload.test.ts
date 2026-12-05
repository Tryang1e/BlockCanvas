import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { SchematicUploadBusy, SchematicUploadConflict } from '../../src/lib/schematicUploadStorage.ts'
import { schematicVersionName } from '../../src/lib/schematicUpload.ts'

const code = ts.transpileModule(readFileSync('src/app/api/schematic/upload/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
function harness(options: { failure?: Error; failCount?: number; canWrite?: boolean; authenticated?: boolean; quota?: number; usedBytes?: number; fileCount?: number } = {}) {
  const saves: { path: string; bytes: number }[] = []
  let released = 0
  const form = new FormData()
  form.set('file', new File([new Uint8Array([0x1f, 0x8b, 1])], 'build.schem'))
  const routeExports: { POST?: (request: Request) => Promise<Response> } = {}
  runInNewContext(code, { exports: routeExports, Request, Response, File, FormData, Buffer, URL, console,
    require(id: string) {
      if (id === 'node:crypto') return { randomUUID }
      if (id === '@/lib/schematicUpload') return { schematicVersionName }
      if (id === 'next/server') return { NextResponse: Response }
      if (id === 'next/headers') return { cookies: async () => ({ get: () => ({ value: 'session' }) }) }
      if (id === '@/lib/session') return { verifySessionFull: () => options.authenticated === false ? null : { name: 'owner', version: 1 } }
      if (id === '@/lib/prisma') return { prisma: { profile: { findUnique: async () => ({ id: 'profile', minecraft_uuid: 'uuid', token_version: 1 }), update: async () => ({}) } } }
      if (id === '@/lib/schematicShares') return { resolveSchemAccess: async () => ({ uuid: 'uuid', ownerId: 'profile', canWrite: options.canWrite !== false }) }
      if (id === '@/lib/schematics') return {
        safeSchemName: (name: string) => { const base = name.replace(/\\/g, '/').split('/').pop()!; return /^[\w가-힣 .()-]+\.(schem|schematic|bp)$/i.test(base) ? base : null },
        safeRelFolder: (folder: string) => folder.includes('..') ? null : folder,
        resolveSchemAbs: (_uuid: string, rel: string) => `/isolated/${rel}`,
        walkSchematics: async () => Array.from({ length: options.fileCount ?? 0 }, (_value, index) => ({ path: index ? `${index}.schem` : 'build.schem', bytes: 3 })), hasValidMagic: () => true, MAX_FILE_BYTES: 1000, MAX_FILES: 200, ALLOWED_EXT: ['.schem', '.bp'],
      }
      if (id === '@/lib/schematicUploadStorage') return { SchematicUploadBusy, SchematicUploadConflict, saveSchematicUploadFile: async (file: string, bytes: Buffer) => { saves.push({ path: file, bytes: bytes.length }); if (options.failure && saves.length <= (options.failCount ?? Infinity)) throw options.failure } }
      if (id === '@/lib/worldQuotaEnforcement') return { getQuotaUsage: async () => ({ usedBytes: options.usedBytes ?? 0, totalBytes: options.quota ?? null }), evaluateQuota: async () => {} }
      if (id === '@/lib/worldQuota') return { formatBytes: String }
      if (id === '@/lib/upload-request') return { acquireUploadSlot: () => () => released++, readLimitedFormData: async () => form, MULTIPART_OVERHEAD_BYTES: 10, UploadRequestError: class extends Error {} }
      throw new Error(`Unexpected dependency: ${id}`)
    },
  })
  return { form, saves, released: () => released, post: (query = '') => routeExports.POST!(new Request(`http://localhost/api/schematic/upload${query}`, { method: 'POST' })) }
}
test('ordinary requests never opt into replacement and preserve the validated folder', async () => {
  const h = harness(); const response = await h.post('?path=Build')
  assert.equal(response.status, 200); assert.deepEqual(h.saves, [{ path: '/isolated/Build/build.schem', bytes: 3 }]); assert.equal(h.released(), 1)
})
test('a storage conflict offers preservation without returning an overwrite token', async () => {
  const h = harness({ failure: new SchematicUploadConflict() })
  const response = await h.post(); const body = await response.json()
  assert.equal(response.status, 409); assert.equal(body.code, 'FILE_EXISTS'); assert.equal(body.conflictVersion, undefined); assert.equal(h.released(), 1)
})
test('renaming is explicit, preserves extension, and cannot introduce a path', async () => {
  const h = harness(); h.form.set('name', 'build copy.schem')
  assert.equal((await h.post()).status, 200); assert.equal(h.saves[0].path, '/isolated/build copy.schem')
  for (const name of ['../other.schem', 'Build/other.schem', 'other.bp']) {
    const invalid = harness(); invalid.form.set('name', name)
    assert.equal((await invalid.post()).status, 400); assert.equal(invalid.saves.length, 0)
  }
})
test('all legacy replacement requests are rejected before writing even with a valid old token', async () => {
  for (const token of ['b'.repeat(64), 'true', '']) {
    const h = harness(); h.form.set('replaceVersion', token)
    const response = await h.post()
    assert.equal(response.status, 409); assert.equal((await response.json()).code, 'REPLACEMENT_DISABLED'); assert.equal(h.saves.length, 0)
  }
  const query = harness(); assert.equal((await query.post('?replaceVersion=old')).status, 409); assert.equal(query.saves.length, 0)
})
test('version mode creates a separate unique name in the same folder and returns its actual path', async () => {
  const h = harness(); h.form.set('saveMode', 'version')
  const response = await h.post('?path=Build'); const body = await response.json()
  assert.equal(response.status, 200); assert.equal(body.savedAsVersion, true)
  assert.match(body.name, /^build \(v-[a-f0-9]{12}\)\.schem$/)
  assert.equal(body.path, `Build/${body.name}`); assert.equal(h.saves[0].path, `/isolated/${body.path}`)
  assert.notEqual(h.saves[0].path, '/isolated/Build/build.schem')
})
test('version mode regenerates a colliding name and gives up safely after five collisions', async () => {
  const h = harness({ failure: new SchematicUploadConflict(), failCount: 1 }); h.form.set('saveMode', 'version')
  assert.equal((await h.post()).status, 200); assert.equal(h.saves.length, 2); assert.notEqual(h.saves[0].path, h.saves[1].path)
  const exhausted = harness({ failure: new SchematicUploadConflict() }); exhausted.form.set('saveMode', 'version')
  const response = await exhausted.post(); assert.equal(response.status, 409); assert.equal((await response.json()).code, 'VERSION_NAME_BUSY'); assert.equal(exhausted.saves.length, 5)
})
test('new versions consume a complete additional file and full byte quota', async () => {
  for (const options of [{ fileCount: 200 }, { fileCount: 1, usedBytes: 3, quota: 5 }]) {
    const h = harness(options); h.form.set('saveMode', 'version')
    assert.equal((await h.post()).status, options.quota ? 413 : 400); assert.equal(h.saves.length, 0)
  }
  const invalid = harness(); invalid.form.set('saveMode', 'overwrite'); assert.equal((await invalid.post()).status, 400); assert.equal(invalid.saves.length, 0)
})
test('authentication, read-only sharing and quota checks still reject before writes', async () => {
  for (const [options, status] of [[{ authenticated: false }, 401], [{ canWrite: false }, 403], [{ quota: 1 }, 413]] as const) {
    const h = harness(options); assert.equal((await h.post()).status, status); assert.equal(h.saves.length, 0)
  }
})
test('an occupied upload lock has a distinct retryable response', async () => {
  const h = harness({ failure: new SchematicUploadBusy() }); const response = await h.post()
  assert.equal(response.status, 409); assert.equal((await response.json()).code, 'UPLOAD_BUSY'); assert.equal(h.released(), 1)
})
