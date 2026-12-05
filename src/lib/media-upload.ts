import busboy from 'busboy'
import { createWriteStream, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { checkUploadRequest, MULTIPART_OVERHEAD_BYTES, UploadRequestError } from './upload-request'
import { MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES, sniffMimeType, validateUploadHeader } from './upload-validator'

export interface ReceivedMedia {
  path: string
  name: string
  mimeType: string
  size: number
  correctedExtension: string
  cleanup: () => Promise<void>
}

/** One multipart file, backpressured to a private temporary file. No 1GB File/ArrayBuffer copies. */
export async function receiveMediaUpload(request: Request, stagingRoot = tmpdir()): Promise<ReceivedMedia> {
  const maxBody = MAX_VIDEO_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES
  checkUploadRequest(request, maxBody)
  let parser: ReturnType<typeof busboy>
  try {
    parser = busboy({
      headers: { 'content-type': request.headers.get('content-type')! },
      // +1 permits exactly 1GB; our meter rejects the first excess byte.
      limits: { files: 1, fields: 0, parts: 2, fileSize: MAX_VIDEO_UPLOAD_BYTES + 1, fieldNameSize: 100 },
      defParamCharset: 'utf8',
    })
  } catch {
    throw new UploadRequestError('업로드 요청의 파일 형식이 잘못되었습니다.')
  }

  const dir = await fs.mkdtemp(path.join(stagingRoot, 'blockcanvas-upload-'))
  const temporaryPath = path.join(dir, 'upload')
  const cleanup = () => fs.rm(dir, { recursive: true, force: true })
  let name = ''
  let mimeType: string | null = null
  let size = 0
  let received = 0
  let header = Buffer.alloc(0)
  let fileCount = 0
  let activeFile: Readable | undefined
  let failure: Error | undefined
  const writes: Promise<void>[] = []

  const fail = (error: Error) => {
    failure ??= error
    // Busboy may be inside its file-event callback; defer destruction until it returns.
    queueMicrotask(() => {
      activeFile?.destroy(error)
      parser.destroy(error)
    })
  }
  parser.on('filesLimit', () => fail(new UploadRequestError('파일은 한 번에 하나씩 업로드해주세요.')))
  parser.on('fieldsLimit', () => fail(new UploadRequestError('허용되지 않는 업로드 필드입니다.')))
  parser.on('partsLimit', () => fail(new UploadRequestError('업로드 항목이 너무 많습니다.')))
  parser.on('file', (field, file, info) => {
    fileCount++
    activeFile = file
    if (field !== 'file' || fileCount !== 1 || !info.filename) {
      // Rejected parts have no pipeline to attach its error handler.
      file.on('error', () => {})
      file.resume()
      fail(new UploadRequestError('업로드할 파일이 잘못되었습니다.'))
      return
    }
    name = info.filename
    file.on('limit', () => fail(new UploadRequestError('동영상 파일은 최대 1GB까지 업로드 가능합니다.', 413)))
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)])
        if (header.length === 12 && !mimeType) {
          const validation = validateUploadHeader(name, 0, header)
          if (!validation.success) return callback(new UploadRequestError(validation.error!))
          mimeType = sniffMimeType(header)
        }
        const limit = mimeType === 'video/mp4' ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES
        if (size > limit) return callback(new UploadRequestError(mimeType === 'video/mp4' ? '동영상 파일은 최대 1GB까지 업로드 가능합니다.' : '이미지 파일은 최대 50MB까지 업로드 가능합니다.', 413))
        callback(null, chunk)
      },
    })
    writes.push(pipeline(file, meter, createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 })).catch(error => {
      fail(error instanceof Error ? error : new Error(String(error)))
    }))
  })
  const bodyMeter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      if (received > maxBody) return callback(new UploadRequestError('업로드 요청이 허용 크기를 초과했습니다.', 413))
      callback(null, chunk)
    },
  })

  try {
    const source = Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0])
    await pipeline(source, bodyMeter, parser)
    await Promise.all(writes)
    if (failure) throw failure
    const validation = validateUploadHeader(name, size, header)
    if (fileCount !== 1 || !validation.success || !mimeType) {
      throw new UploadRequestError(validation.error || '업로드할 파일이 없습니다.')
    }
    return { path: temporaryPath, name, mimeType, size, correctedExtension: validation.correctedExtension!, cleanup }
  } catch (error) {
    activeFile?.destroy()
    await Promise.all(writes)
    await cleanup()
    const reason = failure || error
    if (reason instanceof UploadRequestError) throw reason
    // Keep disk/stream internals out of client-facing responses.
    throw new UploadRequestError('업로드 데이터를 처리하지 못했거나 전송이 중단되었습니다.')
  }
}
