const assert = require('node:assert/strict')
const { test, beforeEach } = require('node:test')
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), ts = require('typescript')
const cache = new Map()
function load(file) {
  const filename = path.resolve(file)
  if (cache.has(filename)) return cache.get(filename).exports
  const mod = new Module(filename, module); mod.filename = filename; mod.paths = module.paths; cache.set(filename, mod)
  mod.require = id => id.startsWith('.') ? load(path.resolve(path.dirname(filename), `${id}.ts`)) : require(id)
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename)
  return mod.exports
}
const { createWorldDownloadRequestId, readWorldDownloadResume, writeWorldDownloadResume, worldDownloadResumeStorageKey, worldDownloadResumeQuery, acknowledgeWorldDownloadResume, WORLD_DOWNLOAD_RESUME_TTL } = load('src/lib/worldDownloadResume.ts')
const jobs = load('src/lib/worldConversionJobs.ts')
const now = 1800000000000
const req = '11111111-1111-4111-8111-111111111111', jobId = '22222222-2222-4222-8222-222222222222'
const record = { schema: 1, scope: 'alice:uuid-a', requestId: req, jobId: null, worldId: 'world-a', worldName: '테스트 월드', startedAt: now, targetVersion: '26.3', expectedHeight: { min_y: -64, max_y_exclusive: 320 }, phase: 'preparing' }
const publicJob = { id: jobId, worldId: record.worldId, requestId: req, requestedAt: now, targetVersion: '26.3', expectedHeight: record.expectedHeight, createdAt: now + 1, status: 'running' }
beforeEach(() => globalThis.__bcWorldConversionJobsV1.clear())

test('request identities use cryptographic UUIDv4 even without randomUUID support', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: bytes => { bytes.fill(1); return bytes } } })
  try { assert.match(createWorldDownloadRequestId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) }
  finally { Object.defineProperty(globalThis, 'crypto', original) }
})

test('pre-ack request and completed phases round-trip without credentials or cached download URLs', () => {
  for (const phase of ['preparing', 'ready', 'review', 'error']) {
    const actual = readWorldDownloadResume(writeWorldDownloadResume({ ...record, phase, token: 'ignored', url: 'https://untrusted.invalid' }), record.scope, now)
    assert.deepEqual(actual, { ...record, phase })
  }
})
test('account namespaces and embedded scopes prevent cross-account restoration', () => {
  assert.notEqual(worldDownloadResumeStorageKey('alice:uuid-a'), worldDownloadResumeStorageKey('alice:uuid-b'))
  assert.equal(readWorldDownloadResume(JSON.stringify(record), 'bob:uuid-b', now), null)
})
test('malformed, expired, future, unknown version and path-like records are rejected', () => {
  for (const patch of [{ schema: 2 }, { requestId: 'invalid' }, { jobId: undefined }, { startedAt: now - WORLD_DOWNLOAD_RESUME_TTL - 1 }, { startedAt: now + 300001 }, { targetVersion: 'unknown' }, { worldId: '../world' }, { sourceTs: -1 }, { expectedHeight: { min_y: -1, max_y_exclusive: 320 } }]) {
    assert.equal(readWorldDownloadResume(JSON.stringify({ ...record, ...patch }), record.scope, now), null)
  }
  assert.equal(readWorldDownloadResume('{', record.scope, now), null)
  assert.equal(readWorldDownloadResume('x'.repeat(8193), record.scope, now), null)
})
test('strict query preserves original request time, source and confirmed server identity', () => {
  const query = new URLSearchParams(worldDownloadResumeQuery({ ...record, jobId, sourceTs: 456, jobCreatedAt: now + 1 }))
  assert.equal(query.get('resume'), '1'); assert.equal(query.get('request'), req); assert.equal(query.get('job'), jobId)
  assert.equal(query.get('since'), String(now)); assert.equal(query.get('sourceTs'), '456'); assert.equal(query.get('createdAt'), String(now + 1))
})
test('acknowledgement can only attach the exact original job parameters', () => {
  const attached = acknowledgeWorldDownloadResume(record, publicJob)
  assert.deepEqual(attached, { ...record, jobId, jobCreatedAt: now + 1 })
  for (const patch of [{ worldId: 'world-b' }, { requestId: '33333333-3333-4333-8333-333333333333' }, { requestedAt: now + 100 }, { targetVersion: '26.2' }, { sourceTs: 123 }, { expectedHeight: { min_y: -2000, max_y_exclusive: 2016 } }, { id: 'bad' }]) assert.equal(acknowledgeWorldDownloadResume(record, { ...publicJob, ...patch }), null)
  assert.equal(acknowledgeWorldDownloadResume(attached, { ...publicJob, createdAt: now + 2 }), null)
})
test('server resolves a lost POST acknowledgement by actor + world + requestId', () => {
  const options = { requestId: req, requestedAt: now, expectedHeight: record.expectedHeight }
  const first = jobs.createConversionJob('world-a', 'actor-a', '26.3', options)
  assert.equal(jobs.findConversionJobByRequest(req, 'world-a', 'actor-a'), first.job)
  assert.equal(jobs.findConversionJobByRequest(req, 'world-a', 'actor-b'), null)
  assert.equal(jobs.findConversionJobByRequest(req, 'world-b', 'actor-a'), null)
  assert.equal(jobs.publicConversionJob(first.job, req).requestedAt, now)
})
test('repeated request ids never execute a second job and cannot change the source', () => {
  const options = { requestId: req, requestedAt: now, sourceTs: 123, expectedHeight: record.expectedHeight }
  const first = jobs.createConversionJob('world-a', 'actor-a', '26.3', options)
  const second = jobs.createConversionJob('world-a', 'actor-a', '26.3', options)
  assert.equal(second.created, false); assert.equal(first.job.id, second.job.id)
  assert.throws(() => jobs.createConversionJob('world-a', 'actor-a', '26.3', { ...options, sourceTs: 124 }))
  assert.throws(() => jobs.createConversionJob('world-b', 'actor-a', '26.3', options))
})
test('a second matching request can observe the same running job without another execution', () => {
  const first = jobs.createConversionJob('world-a', 'actor-a', '26.3', { requestId: req, requestedAt: now, expectedHeight: record.expectedHeight })
  const anotherRequest = '33333333-3333-4333-8333-333333333333'
  const second = jobs.createConversionJob('world-a', 'actor-a', '26.3', { requestId: anotherRequest, requestedAt: now + 100, expectedHeight: record.expectedHeight })
  assert.equal(second.created, false); assert.equal(second.job.id, first.job.id)
  assert.equal(jobs.publicConversionJob(second.job, anotherRequest).requestedAt, now + 100)
  assert.equal(jobs.publicConversionJob(second.job, req).requestedAt, now)
})
test('completed requests remain identifiable; a lost server process yields no substitute job', async () => {
  const { job } = jobs.createConversionJob('world-a', 'actor-a', '26.3', { requestId: req, requestedAt: now, expectedHeight: record.expectedHeight })
  let executions = 0
  await jobs.runConversionJob(job, async () => { executions++; return { success: true, backup: { ts: 123, bytes: 10 } } })
  assert.equal(jobs.findConversionJobByRequest(req, 'world-a', 'actor-a').status, 'done'); assert.equal(executions, 1)
  globalThis.__bcWorldConversionJobsV1.clear()
  assert.equal(jobs.findConversionJobByRequest(req, 'world-a', 'actor-a'), null)
})
