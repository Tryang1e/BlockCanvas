export type SystemInquiry = { name: string; email: string; message: string }
export type SystemInquiryAction = (data: SystemInquiry) => Promise<{ success: boolean; error?: string }>
export type InquiryResult = {
  type: 'blockcanvas-inquiry-result'
  requestId: string
  success: boolean
  code: 'ok' | 'validation' | 'busy' | 'rate_limit' | 'unavailable'
  error?: string
}

export function normalizeSystemInquiry(value: unknown): SystemInquiry | null {
  if (!value || typeof value !== 'object') return null
  const input = value as Record<string, unknown>
  if (typeof input.name !== 'string' || typeof input.email !== 'string' || typeof input.message !== 'string') return null
  // Reject oversized payloads before trimming, including oversized whitespace.
  if (input.name.length > 100 || input.email.length > 254 || input.message.length > 5000) return null
  const data = { name: input.name.trim(), email: input.email.trim(), message: input.message.trim() }
  if (!data.name || !data.message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return null
  return data
}

/**
 * The caller must verify the MessageEvent source and origin before forwarding
 * data here. No inquiry text is retained after the action completes.
 */
export function createSystemInquiryReceiver(
  submitAction: SystemInquiryAction,
  sendResult: (result: InquiryResult) => void,
) {
  let pendingRequest: string | null = null
  const completed = new Map<string, InquiryResult>()

  return async (value: unknown): Promise<void> => {
    if (!value || typeof value !== 'object') return
    const request = value as Record<string, unknown>
    if (request.type !== 'blockcanvas-inquiry-submit' || typeof request.requestId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(request.requestId)) return
    const requestId = request.requestId
    const cached = completed.get(requestId)
    if (cached) {
      sendResult(cached)
      return
    }
    if (pendingRequest) {
      if (pendingRequest !== requestId) sendResult({ type: 'blockcanvas-inquiry-result', requestId, success: false, code: 'busy' })
      return
    }
    const data = normalizeSystemInquiry(request.payload)
    if (!data) {
      sendResult({ type: 'blockcanvas-inquiry-result', requestId, success: false, code: 'validation' })
      return
    }
    pendingRequest = requestId
    let result: InquiryResult
    try {
      const response = await submitAction(data)
      if (response.success === true) {
        result = { type: 'blockcanvas-inquiry-result', requestId, success: true, code: 'ok' }
      } else {
        const error = typeof response.error === 'string' ? response.error.slice(0, 200) : undefined
        const rateLimited = error && /너무|5분|잠시 후|방금|too many|rate.limit/i.test(error)
        result = { type: 'blockcanvas-inquiry-result', requestId, success: false, code: rateLimited ? 'rate_limit' : 'unavailable', error }
      }
    } catch {
      result = { type: 'blockcanvas-inquiry-result', requestId, success: false, code: 'unavailable' }
    } finally {
      pendingRequest = null
    }
    completed.set(requestId, result)
    if (completed.size > 20) completed.delete(completed.keys().next().value!)
    sendResult(result)
  }
}
