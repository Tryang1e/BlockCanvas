import test from 'node:test'
import assert from 'node:assert/strict'
import { createUploadAdmission, readLimitedFormData, UploadRequestError } from '../../src/lib/upload-request.ts'

function raw(body: string, length?: string) {
  return new Request('https://example.test/upload', {
    method: 'POST', body,
    headers: { 'content-type': 'multipart/form-data; boundary=test', ...(length ? { 'content-length': length } : {}) },
  })
}

const multipart = '--test\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello\r\n--test--\r\n'
const tooLarge = (error: unknown) => error instanceof UploadRequestError && error.status === 413

test('exact body limit is accepted including multipart overhead', async () => {
  const form = await readLimitedFormData(raw(multipart), Buffer.byteLength(multipart))
  assert.equal(form.get('title'), 'hello')
})

test('actual stream bytes reject missing and understated Content-Length', async () => {
  for (const header of [undefined, '1']) {
    await assert.rejects(readLimitedFormData(raw(multipart, header), Buffer.byteLength(multipart) - 1), tooLarge)
  }
})

test('large declared Content-Length is rejected before body consumption', async () => {
  const request = raw(multipart, '999999')
  await assert.rejects(readLimitedFormData(request, 500), tooLarge)
  assert.equal(request.bodyUsed, false)
})

test('malformed multipart and invalid length are client errors', async () => {
  for (const request of [raw('incomplete'), raw(multipart, '-1')]) {
    await assert.rejects(readLimitedFormData(request, 500), error => error instanceof UploadRequestError && error.status === 400)
  }
})

test('overflow cancels the input instead of draining an unbounded request', async () => {
  let cancelled = false
  let reads = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) { reads++; controller.enqueue(new Uint8Array(128)) },
    cancel() { cancelled = true },
  })
  const request = new Request('https://example.test/upload', { method: 'POST', body, duplex: 'half', headers: { 'content-type': 'multipart/form-data; boundary=test' } } as RequestInit)
  await assert.rejects(readLimitedFormData(request, 64), tooLarge)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cancelled, true)
  assert.ok(reads < 5)
})

test('concurrency caps apply per owner and globally and release is idempotent', () => {
  const acquire = createUploadAdmission(3, 2)
  const a = acquire('a')!, a2 = acquire('a')!, b = acquire('b')!
  assert.equal(acquire('a'), null)
  assert.equal(acquire('c'), null)
  a(); a()
  const c = acquire('c')!
  assert.ok(c)
  assert.equal(acquire('d'), null)
  a2(); b(); c()
  assert.ok(acquire('a'))
})

test('separately evaluated module instances share the process admission pool', async () => {
  const moduleUrl = new URL('../../src/lib/upload-request.ts', import.meta.url).href
  const first = await import(moduleUrl + '?route-bundle=first')
  const second = await import(moduleUrl + '?route-bundle=second')
  assert.equal(first.acquireUploadSlot, second.acquireUploadSlot)
  const releases: (() => void)[] = []
  try {
    for (const [module, owner] of [[first, 'reload-owner-a'], [second, 'reload-owner-a'], [first, 'reload-owner-b'], [second, 'reload-owner-c']] as const) {
      const release = module.acquireUploadSlot(owner)
      assert.equal(typeof release, 'function')
      releases.push(release)
    }
    assert.equal(first.acquireUploadSlot('reload-owner-a'), null)
    assert.equal(second.acquireUploadSlot('reload-owner-d'), null)
    releases.pop()!()
    const reopened = first.acquireUploadSlot('reload-owner-d')
    assert.equal(typeof reopened, 'function')
    releases.push(reopened)
    assert.equal(second.acquireUploadSlot('reload-owner-e'), null)
  } finally {
    for (const release of releases) release()
  }
})
