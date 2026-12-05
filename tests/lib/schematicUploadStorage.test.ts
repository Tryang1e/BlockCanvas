import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { saveSchematicUploadFile, schematicUploadLockPath, SchematicUploadBusy, SchematicUploadConflict } from '../../src/lib/schematicUploadStorage.ts'
import { schematicVersionName } from '../../src/lib/schematicUpload.ts'

async function isolated(run: (file: string) => Promise<void>) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'schematic-upload-test-'))
  try { await run(path.join(directory, 'sample.schem')) }
  finally { await fs.rm(directory, { recursive: true, force: true }) }
}

test('ordinary upload creates a complete file and never silently replaces an existing file', async () => isolated(async file => {
  await saveSchematicUploadFile(file, Buffer.from('original'))
  await assert.rejects(saveSchematicUploadFile(file, Buffer.from('not written')), SchematicUploadConflict)
  assert.equal(await fs.readFile(file, 'utf8'), 'original')
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['sample.schem'])
}))
test('competing create requests cannot overwrite the winner', async () => isolated(async file => {
  const results = await Promise.allSettled(['first', 'second'].map(value => saveSchematicUploadFile(file, Buffer.from(value))))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const failure = results.find(result => result.status === 'rejected')
  assert.ok(failure?.status === 'rejected' && (failure.reason instanceof SchematicUploadBusy || failure.reason instanceof SchematicUploadConflict))
  const winner = results[0].status === 'fulfilled' ? 'first' : 'second'
  assert.equal(await fs.readFile(file, 'utf8'), winner)
}))
test('a legacy replacement argument cannot enable overwrite at the storage boundary', async () => isolated(async file => {
  await fs.writeFile(file, 'original')
  await assert.rejects(Reflect.apply(saveSchematicUploadFile, undefined, [file, Buffer.from('replacement'), 'a'.repeat(64)]), SchematicUploadConflict)
  assert.equal(await fs.readFile(file, 'utf8'), 'original')
}))
test('an in-game writer can keep its open original while the web publishes a separate version', async () => isolated(async file => {
  await fs.writeFile(file, 'original')
  const game = await fs.open(file, 'r+')
  const version = path.join(path.dirname(file), schematicVersionName(path.basename(file), crypto.randomUUID()))
  try {
    await Promise.all([
      saveSchematicUploadFile(version, Buffer.from('web version')),
      (async () => { await game.truncate(0); await game.write(Buffer.from('game version'), 0, 12, 0) })(),
    ])
    assert.equal(await fs.readFile(file, 'utf8'), 'game version')
    assert.equal(await fs.readFile(version, 'utf8'), 'web version')
    await game.write(Buffer.from('later game'), 0, 10, 0)
    await game.truncate(10)
    assert.equal(await fs.readFile(version, 'utf8'), 'web version', 'later in-place writes cannot mutate the separate web file')
  } finally { await game.close() }
}))
test('saving under a new name preserves the existing file', async () => isolated(async file => {
  await fs.writeFile(file, 'original')
  const renamed = path.join(path.dirname(file), 'sample-copy.schem')
  await saveSchematicUploadFile(renamed, Buffer.from('new'))
  assert.equal(await fs.readFile(file, 'utf8'), 'original')
  assert.equal(await fs.readFile(renamed, 'utf8'), 'new')
}))
test('a stale lock left by a terminated server is recovered without overwriting the destination', async () => isolated(async file => {
  const lockPath = schematicUploadLockPath(file)
  await fs.mkdir(lockPath, { recursive: true })
  const stale = new Date(Date.now() - 60_000)
  await fs.utimes(lockPath, stale, stale)
  await saveSchematicUploadFile(file, Buffer.from('recovered'))
  assert.equal(await fs.readFile(file, 'utf8'), 'recovered')
  await assert.rejects(fs.stat(lockPath), { code: 'ENOENT' })
}))
test('a live lock is not stolen and a later attempt works after its owner releases it', async () => isolated(async file => {
  const lockPath = schematicUploadLockPath(file)
  await fs.mkdir(lockPath, { recursive: true })
  await assert.rejects(saveSchematicUploadFile(file, Buffer.from('blocked')), SchematicUploadBusy)
  await fs.rmdir(lockPath)
  await saveSchematicUploadFile(file, Buffer.from('allowed'))
  assert.equal(await fs.readFile(file, 'utf8'), 'allowed')
}))
test('lock identity follows Windows case-insensitive file identity', () => {
  const first = schematicUploadLockPath(path.join(os.tmpdir(), 'Build', 'Sample.schem'))
  const second = schematicUploadLockPath(path.join(os.tmpdir(), 'build', 'sample.schem'))
  if (process.platform === 'win32') assert.equal(first, second)
  else assert.notEqual(first, second)
})
test('a compromised lock aborts creation before publishing bytes', async () => {
  const code = ts.transpileModule(readFileSync('src/lib/schematicUploadStorage.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  {
    let compromised: (error: Error) => void = () => {}
    let published = false, released = false
    const original = Buffer.from('original')
    const fileSystem = {
      mkdir: async () => {},
      lstat: async () => { throw new Error('Target must not be inspected for replacement') },
      readFile: async () => original,
      writeFile: async () => compromised(new Error('heartbeat lost')),
      link: async () => { published = true }, rename: async () => { published = true }, unlink: async () => {},
    }
    const storageExports: { saveSchematicUploadFile?: (file: string, data: Buffer, version?: string) => Promise<void> } = {}
    runInNewContext(code, { exports: storageExports, Buffer, process: { platform: process.platform },
      require(id: string) {
        if (id === 'node:fs') return { promises: fileSystem }
        if (id === 'node:path') return path
        if (id === 'node:os') return os
        if (id === 'node:crypto') return crypto
        if (id === 'proper-lockfile') return { lock: async (_file: string, options: { onCompromised: (error: Error) => void }) => { compromised = options.onCompromised; return async () => { released = true } } }
        throw new Error(id)
      },
    })
    await assert.rejects(storageExports.saveSchematicUploadFile!('/isolated/sample.schem', Buffer.from('new version')), /잠금이 해제/)
    assert.equal(published, false); assert.equal(released, true)
  }
})


test('a game-created target winning the publish race is never replaced or unlinked', async () => {
  const code = ts.transpileModule(readFileSync('src/lib/schematicUploadStorage.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const target = '/isolated/game.schem'
  const files = new Map<string, Buffer>()
  const unlinked: string[] = []
  const fileSystem = {
    mkdir: async () => {},
    writeFile: async (name: string, data: Buffer) => { assert.notEqual(name, target); files.set(name, data); files.set(target, Buffer.from('game wins')) },
    link: async (_from: string, to: string) => { assert.equal(to, target); throw Object.assign(new Error('exists'), { code: 'EEXIST' }) },
    rename: async () => assert.fail('No replacement rename is allowed'),
    unlink: async (name: string) => { assert.notEqual(name, target); unlinked.push(name); files.delete(name) },
  }
  const storageExports: { saveSchematicUploadFile?: (file: string, data: Buffer) => Promise<void> } = {}
  runInNewContext(code, { exports: storageExports, Buffer, process: { platform: process.platform },
    require(id: string) {
      if (id === 'node:fs') return { promises: fileSystem }
      if (id === 'node:path') return path
      if (id === 'node:os') return os
      if (id === 'node:crypto') return crypto
      if (id === 'proper-lockfile') return { lock: async () => async () => {} }
      throw new Error(id)
    },
  })
  await assert.rejects(storageExports.saveSchematicUploadFile!(target, Buffer.from('web upload')), /같은 이름/)
  assert.equal(files.get(target)?.toString(), 'game wins')
  assert.equal(unlinked.length, 1)
})
