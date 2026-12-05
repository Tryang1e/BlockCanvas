/** Limits shared by multipart routes. Check bytes while reading, never trust Content-Length alone. */
export class UploadRequestError extends Error {
  readonly status: number

  constructor(message: string, status = 400) {
    super(message)
    this.name = 'UploadRequestError'
    this.status = status
  }
}

export const MULTIPART_OVERHEAD_BYTES = 64 * 1024

export function checkUploadRequest(request: Request, maxBytes: number): void {
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') || '')) {
    throw new UploadRequestError('multipart/form-data 형식으로 파일을 보내주세요.', 415)
  }
  const length = request.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) {
    throw new UploadRequestError('잘못된 요청 크기입니다.')
  }
  if (length !== null && Number(length) > maxBytes) {
    throw new UploadRequestError('업로드 요청이 허용 크기를 초과했습니다.', 413)
  }
  if (!request.body) throw new UploadRequestError('업로드할 파일이 없습니다.')
}

/** For modest, already bounded forms. Large media uses disk streaming instead. */
export async function readLimitedFormData(request: Request, maxBytes: number): Promise<FormData> {
  checkUploadRequest(request, maxBytes)
  let received = 0
  const bounded = request.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      if (received > maxBytes) {
        throw new UploadRequestError('업로드 요청이 허용 크기를 초과했습니다.', 413)
      }
      controller.enqueue(chunk)
    },
  }))
  try {
    return await new Response(bounded, { headers: { 'content-type': request.headers.get('content-type')! } }).formData()
  } catch (error) {
    if (error instanceof UploadRequestError) throw error
    throw new UploadRequestError('업로드 데이터가 잘못되었거나 전송이 중단되었습니다.')
  }
}

/** Self-hosted process admission: no queued bodies; release in finally after all processing. */
export function createUploadAdmission(maxTotal = 4, maxPerOwner = 2) {
  const owners = new Map<string, number>()
  let total = 0
  return (owner: string): (() => void) | null => {
    const active = owners.get(owner) || 0
    if (total >= maxTotal || active >= maxPerOwner) return null
    total++
    owners.set(owner, active + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      total--
      const remaining = (owners.get(owner) || 1) - 1
      if (remaining > 0) owners.set(owner, remaining)
      else owners.delete(owner)
    }
  }
}

// Route bundles and development reloads can evaluate this module more than once.
// Keep one admission pool on the process global rather than on each module instance.
const admissionKey = Symbol.for('blockcanvas.upload-admission.v1')
const uploadGlobals = globalThis as typeof globalThis & {
  [admissionKey]?: ReturnType<typeof createUploadAdmission>
}
export const acquireUploadSlot = uploadGlobals[admissionKey] ??= createUploadAdmission()
