import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSystemInquiryReceiver, normalizeSystemInquiry } from '../../src/components/main/systemInquiryProtocol.ts'
import type { InquiryResult, SystemInquiry } from '../../src/components/main/systemInquiryProtocol.ts'

const valid = { name: 'Example', email: 'example@example.com', message: 'Question' }
const request = (requestId: string, payload: unknown = valid) => ({ type: 'blockcanvas-inquiry-submit', requestId, payload })

test('normalizes valid fields and rejects malformed or oversized contact data before submission', () => {
  assert.deepEqual(normalizeSystemInquiry({ name: ' Example ', email: ' example@example.com ', message: ' Question ' }), valid)
  for (const input of [null, {}, { ...valid, email: 'bad' }, { ...valid, message: ' ' }, { ...valid, name: 'x'.repeat(101) }, { ...valid, message: ' '.repeat(5001) }, { ...valid, email: 1 }]) {
    assert.equal(normalizeSystemInquiry(input), null)
  }
})

test('rejects invalid payloads and unrelated messages without invoking the server action', async () => {
  let calls = 0
  const output: InquiryResult[] = []
  const receive = createSystemInquiryReceiver(async () => { calls++; return { success: true } }, result => output.push(result))
  await receive({ ...request('valid-id'), type: 'unrelated' })
  await receive(request('bad id'))
  await receive(request('invalid-payload', { ...valid, message: '' }))
  assert.equal(calls, 0)
  assert.equal(output.length, 1)
  assert.equal(output[0].code, 'validation')
})

test('deduplicates in-flight and completed requests without retaining inquiry text', async () => {
  let finish!: (result: { success: boolean }) => void
  let calls = 0
  let submitted: SystemInquiry | undefined
  const output: InquiryResult[] = []
  const receive = createSystemInquiryReceiver(data => {
    calls++
    submitted = data
    return new Promise(resolve => { finish = resolve })
  }, result => output.push(result))
  const pending = receive(request('first'))
  await receive(request('first'))
  await receive(request('second'))
  assert.equal(calls, 1)
  assert.equal(output[0].code, 'busy')
  finish({ success: true })
  await pending
  await receive(request('first'))
  assert.equal(calls, 1)
  assert.deepEqual(submitted, valid)
  assert.deepEqual(output.map(item => item.code), ['busy', 'ok', 'ok'])
  assert.equal(JSON.stringify(output).includes(valid.email), false)
})

test('reports failure and throttling without claiming successful delivery', async () => {
  const results: InquiryResult[] = []
  const throttle = createSystemInquiryReceiver(async () => ({ success: false, error: '5분 후에 다시 시도해주세요.' }), result => results.push(result))
  const fail = createSystemInquiryReceiver(async () => { throw new Error('private diagnostics') }, result => results.push(result))
  await throttle(request('limited'))
  await fail(request('failed'))
  assert.deepEqual(results.map(item => [item.success, item.code]), [[false, 'rate_limit'], [false, 'unavailable']])
  assert.equal(JSON.stringify(results).includes('private diagnostics'), false)
})
