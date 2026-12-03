import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as requestHelpers from '../../src/lib/upload-request.ts'
import * as validator from '../../src/lib/upload-validator.ts'

const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../../src/lib/media-upload.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
type Media = { path: string; name: string; size: number; mimeType: string; correctedExtension: string; cleanup: () => Promise<void> }
const exports: { receiveMediaUpload?: (request: Request, root: string) => Promise<Media> } = {}
runInNewContext(compiled, {
  exports, Buffer, Error, Promise, console, queueMicrotask,
  require: (id: string) => id === './upload-request' ? requestHelpers : id === './upload-validator'
    // Exercise the real parser/meter at small boundary sizes, avoiding a gigabyte fixture.
    ? { ...validator, MAX_IMAGE_UPLOAD_BYTES: 32, MAX_VIDEO_UPLOAD_BYTES: 64 }
    : require(id),
})
const receive = exports.receiveMediaUpload!
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
const mp4 = Buffer.from([0, 0, 0, 0, 102, 116, 121, 112, 0, 0, 0, 0])

function payload(header: Buffer, size: number) { return Buffer.concat([header, Buffer.alloc(size - header.length)]) }
function multipart(files: { field?: string; name: string; data: Buffer }[], field?: string) {
  const pieces: Buffer[] = []
  for (const file of files) pieces.push(Buffer.from(`--boundary\r\nContent-Disposition: form-data; name="${file.field || 'file'}"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.data, Buffer.from('\r\n'))
  if (field) pieces.push(Buffer.from(`--boundary\r\nContent-Disposition: form-data; name="title"\r\n\r\n${field}\r\n`))
  pieces.push(Buffer.from('--boundary--\r\n'))
  return Buffer.concat(pieces)
}
function request(bytes: Buffer, split = 7) {
  let offset = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.length) return controller.close()
      const end = Math.min(bytes.length, offset + split)
      controller.enqueue(bytes.subarray(offset, end)); offset = end
    },
  })
  return new Request('https://example.test/api/upload', { method: 'POST', body, duplex: 'half', headers: { 'content-type': 'multipart/form-data; boundary=boundary' } } as RequestInit)
}
async function fixture(fn: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'blockcanvas-upload-test-'))
  try { await fn(root) } finally { await fs.rm(root, { recursive: true, force: true }) }
}

test('image and video exact limits stream to disk with split headers, signature MIME and cleanup', async () => {
  await fixture(async root => {
    for (const [header, size, name, type] of [[png, 32, 'blob', 'image/png'], [mp4, 64, 'clip.mp4', 'video/mp4']] as const) {
      const bytes = payload(header, size)
      const media = await receive(request(multipart([{ name, data: bytes }])), root)
      assert.deepEqual(await fs.readFile(media.path), bytes)
      assert.equal(media.mimeType, type)
      assert.equal(media.size, size)
      assert.equal(media.correctedExtension, type === 'video/mp4' ? 'mp4' : 'png')
      await media.cleanup()
      assert.deepEqual(await fs.readdir(root), [])
    }
  })
})

test('byte overflow rejects even without Content-Length and removes partial files', async () => {
  await fixture(async root => {
    for (const [header, size, name] of [[png, 33, 'image.png'], [mp4, 65, 'clip.mp4']] as const) {
      await assert.rejects(receive(request(multipart([{ name, data: payload(header, size) }])), root), error => error instanceof requestHelpers.UploadRequestError && error.status === 413)
      assert.deepEqual(await fs.readdir(root), [])
    }
  })
})

test('duplicate files, unexpected fields and wrong file field reject without unhandled stream errors', async () => {
  await fixture(async root => {
    const file = { name: 'a.png', data: png }
    for (const bytes of [multipart([file, file]), multipart([file], 'unused'), multipart([{ ...file, field: 'unexpected' }]), multipart([{ name: 'fake.png', data: mp4 }])]) {
      await assert.rejects(receive(request(bytes), root), error => error instanceof requestHelpers.UploadRequestError && error.status === 400)
      assert.deepEqual(await fs.readdir(root), [])
    }
  })
})

test('truncated multipart and failed input stream clean up staging files', async () => {
  await fixture(async root => {
    const bytes = multipart([{ name: 'a.png', data: png }])
    await assert.rejects(receive(request(bytes.subarray(0, bytes.length - 20)), root))
    assert.deepEqual(await fs.readdir(root), [])
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error('connection closed'))
        else { sent = true; controller.enqueue(bytes.subarray(0, bytes.length - 20)) }
      },
    })
    const req = new Request('https://example.test/api/upload', { method: 'POST', body, duplex: 'half', headers: { 'content-type': 'multipart/form-data; boundary=boundary' } } as RequestInit)
    await assert.rejects(receive(req, root))
    assert.deepEqual(await fs.readdir(root), [])
  })
})
