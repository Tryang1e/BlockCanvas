'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import styles from './Wiki.module.css'

export default function WikiCopyButton({ text }: { text: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  return <button type="button" className={styles.copyButton} aria-live="polite" onClick={async () => {
    try { await navigator.clipboard.writeText(text.trimEnd()); setStatus('copied') } catch { setStatus('error') }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setStatus('idle'), 2400)
  }}>{status === 'copied' ? <Check size={14} /> : <Copy size={14} />}{status === 'copied' ? '복사했습니다' : status === 'error' ? '직접 선택해 복사해 주세요' : '복사'}</button>
}
