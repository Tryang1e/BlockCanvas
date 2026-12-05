'use client'

import { useState, useRef, useEffect, useId, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { X, Loader2, CheckCircle2, HelpCircle, MessageSquare } from 'lucide-react'
import { submitSystemSupport, submitSystemFeedback } from '@/app/actions/contact'
import styles from './UserSidebar.module.css'

export default function SupportFeedbackModal({ onClose, defaultName }: { onClose: () => void; defaultName: string }) {
  const [inquiryType, setInquiryType] = useState<'support' | 'feedback'>('support')
  const [name, setName] = useState(defaultName)
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const successRef = useRef<HTMLHeadingElement>(null)
  const fieldId = useId()
  const isSupport = inquiryType === 'support'

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const previousOverflow = document.body.style.overflow
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    document.body.style.overflow = 'hidden'
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
    return () => {
      dialog.close()
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (success) successRef.current?.focus({ preventScroll: true })
  }, [success])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (loading) return
    if (!name.trim() || !email.trim() || !message.trim()) {
      setError('모든 항목을 입력해주세요.')
      return
    }
    setError(null)
    setLoading(true)
    try {
      const result = inquiryType === 'support'
        ? await submitSystemSupport({ name, email, message })
        : await submitSystemFeedback({ name, email, message })
      if (result.success) setSuccess(true)
      else setError(result.error || '접수 중 오류가 발생했습니다.')
    } catch (error) {
      setError(error instanceof Error ? error.message : '네트워크 오류가 발생했습니다.')
    } finally {
      setLoading(false)
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className={styles.supportDialog}
      aria-labelledby={`${fieldId}-title`}
      data-lenis-prevent
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
      }}
    >
      <div className={styles.supportHeader}>
        <span className={styles.supportIcon} aria-hidden="true">{isSupport ? <HelpCircle size={20} /> : <MessageSquare size={20} />}</span>
        <div>
          <h2 id={`${fieldId}-title`}>고객지원 및 의견 제안</h2>
          <p>궁금한 점이나 개선할 점을 알려주세요.</p>
        </div>
        <button type="button" onClick={onClose} className={styles.iconButton} aria-label="문의 창 닫기"><X size={18} /></button>
      </div>

      {success ? (
        <div className={styles.successState}>
          <CheckCircle2 size={40} strokeWidth={1.5} aria-hidden="true" />
          <h3 ref={successRef} tabIndex={-1}>접수가 완료되었습니다</h3>
          <p>{isSupport
            ? '보내주신 소중한 문의 사항을 관리자가 신속하게 검토한 후 답변드리겠습니다.'
            : '보내주신 소중한 의견과 피드백을 수렴하여 더 나은 서비스를 만들어 가겠습니다.'}</p>
          <button type="button" onClick={onClose} className={styles.submitButton}>닫기</button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className={styles.supportForm} aria-busy={loading}>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <fieldset className={styles.inquiryTypes} disabled={loading}>
            <legend>문의 유형</legend>
            <div>
              <button type="button" onClick={() => setInquiryType('support')} aria-pressed={isSupport}>1:1 고객문의</button>
              <button type="button" onClick={() => setInquiryType('feedback')} aria-pressed={!isSupport}>의견 및 개선 제안</button>
            </div>
          </fieldset>

          <div className={styles.formField}>
            <label htmlFor={`${fieldId}-name`}>이름</label>
            <input id={`${fieldId}-name`} type="text" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="이름을 입력하세요" disabled={loading} />
          </div>
          <div className={styles.formField}>
            <label htmlFor={`${fieldId}-email`}>이메일</label>
            <input id={`${fieldId}-email`} type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="example@email.com" disabled={loading} />
          </div>
          <div className={styles.formField}>
            <label htmlFor={`${fieldId}-message`}>상세 내용</label>
            <textarea id={`${fieldId}-message`} value={message} onChange={(event) => setMessage(event.target.value)} placeholder={isSupport ? '문의하실 상세 내용을 적어주세요.' : '더 멋진 서비스를 만들기 위한 아이디어나 피드백을 자유롭게 들려주세요.'} rows={4} disabled={loading} />
          </div>
          <div className={styles.formActions}>
            <button type="button" onClick={onClose} disabled={loading} className={styles.cancelButton}>취소</button>
            <button type="submit" disabled={loading} className={styles.submitButton}>
              {loading && <Loader2 size={15} className={styles.spinner} aria-hidden="true" />}
              {loading ? '전송 중...' : isSupport ? '문의하기' : '의견 전송'}
            </button>
          </div>
        </form>
      )}
    </dialog>,
    document.body,
  )
}
