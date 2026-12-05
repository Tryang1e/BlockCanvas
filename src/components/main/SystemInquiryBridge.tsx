'use client'

import { startTransition, useEffect } from 'react'
import { createSystemInquiryReceiver, type SystemInquiryAction } from './systemInquiryProtocol'

/** A same-origin host can connect its contact UI to the existing support action. */
export default function SystemInquiryBridge({ submitInquiryAction }: { submitInquiryAction: SystemInquiryAction }) {
  useEffect(() => {
    if (window.parent === window) return
    const parent = window.parent
    const origin = window.location.origin
    let active = true
    const receive = createSystemInquiryReceiver(submitInquiryAction, result => {
      if (active) parent.postMessage(result, origin)
    })
    const onMessage = (event: MessageEvent) => {
      if (!active || event.source !== parent || event.origin !== origin) return
      startTransition(async () => { await receive(event.data) })
    }
    window.addEventListener('message', onMessage)
    parent.postMessage({ type: 'blockcanvas-inquiry-ready' }, origin)
    return () => {
      active = false
      window.removeEventListener('message', onMessage)
    }
  }, [submitInquiryAction])
  return null
}
