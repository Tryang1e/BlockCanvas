'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUpRight, Check, Copy, X } from 'lucide-react'
import type { PublicMinecraftStatus } from '@/lib/minecraftPublicStatus'
import styles from './LandingServerDialog.module.css'

const SERVER_ADDRESS = 'mc.craftopia.work'
const DISCORD_URL = 'https://discord.gg/xbA5Y5QWf5'

type Props = {
  open: boolean
  onClose: () => void
}

type StatusState =
  | { phase: 'loading' }
  | { phase: 'ready'; data: PublicMinecraftStatus }
  | { phase: 'error' }

function ServerInformation() {
  const [status, setStatus] = useState<StatusState>({ phase: 'loading' })
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const mountedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    const controller = new AbortController()
    // Each opening mounts fresh information, so a previous visit never looks live.
    const timeout = window.setTimeout(() => {
      controller.abort()
      setStatus({ phase: 'error' })
    }, 10_000)

    async function loadStatus() {
      try {
        const response = await fetch('/api/minecraft/public-status', {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('Status unavailable')
        const data = await response.json() as PublicMinecraftStatus
        if (
          !data ||
          (data.status !== 'online' && data.status !== 'unknown') ||
          typeof data.supportedVersions?.range !== 'string' ||
          !['verified', 'unverified'].includes(data.supportedVersions.detection)
        ) throw new Error('Invalid status')
        if (!controller.signal.aborted) setStatus({ phase: 'ready', data })
      } catch {
        if (!controller.signal.aborted) setStatus({ phase: 'error' })
      } finally {
        window.clearTimeout(timeout)
      }
    }

    void loadStatus()
    return () => {
      mountedRef.current = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [])

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(SERVER_ADDRESS)
      if (mountedRef.current) setCopyState('copied')
    } catch {
      if (mountedRef.current) setCopyState('error')
    }
  }

  const observation = status.phase === 'ready' ? status.data : null
  const online = observation?.status === 'online'
  const playerCount = online && Number.isInteger(observation?.players?.online)
    ? observation?.players?.online
    : null
  const versions = observation?.supportedVersions
  const verifiedVersions = versions?.detection === 'verified' && versions.source === 'viaversion'

  return (
    <>
      <div className={styles.addressCard}>
        <div className={styles.addressTopline}>
          <span className={styles.edition}>JAVA EDITION</span>
          <span className={styles.status} data-online={online || undefined} role="status">
            <span className={styles.statusDot} aria-hidden="true" />
            {status.phase === 'loading'
              ? '서버 상태 확인 중'
              : online
                ? playerCount !== null ? `${playerCount}명 접속 중` : '서버 온라인'
                : '상태를 확인할 수 없어요'}
          </span>
        </div>
        <p className={styles.addressLabel}>서버 주소</p>
        <p className={styles.address}>{SERVER_ADDRESS}</p>
        <button type="button" className={styles.copyButton} onClick={copyAddress}>
          {copyState === 'copied' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          {copyState === 'copied' ? '주소를 복사했어요' : '서버 주소 복사'}
        </button>
        <p className={styles.copyFeedback} aria-live="polite">
          {copyState === 'error'
            ? '복사하지 못했어요. 위 주소를 선택해 직접 복사해 주세요.'
            : copyState === 'copied'
              ? '마인크래프트의 서버 주소 칸에 붙여 넣어 주세요.'
              : '마인크래프트 정품 자바 에디션으로 접속해 주세요.'}
        </p>
      </div>

      <div className={styles.versionRow}>
        <span>{verifiedVersions ? '확인된 지원 버전' : '지원 버전 안내'}</span>
        <span>{status.phase === 'loading' ? '확인 중…' : versions?.range || 'Discord 공지에서 확인'}</span>
      </div>
      {versions && !verifiedVersions && (
        <p className={styles.versionNote}>운영자 안내 기준이에요. 최신 지원 버전은 Discord 공지를 확인해 주세요.</p>
      )}

      <div className={styles.guide}>
        <h3>처음 오셨나요?</h3>
        <ol className={styles.steps}>
          <li><span>01</span><p>멀티플레이에서 <strong>서버 추가</strong>를 선택하세요.</p></li>
          <li><span>02</span><p>위 <strong>서버 주소</strong>를 입력하고 접속하세요.</p></li>
          <li><span>03</span><p><code>/웹연동</code>으로 웹 계정과 연결하세요.</p></li>
        </ol>
      </div>

      <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className={styles.helpLink}>
        최신 소식과 접속 도움말
        <span>Discord <ArrowUpRight size={15} aria-hidden="true" /></span>
      </a>
    </>
  )
}

export default function LandingServerDialog({ open, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const pointerStartedOutside = useRef(false)
  const controlledCloseEvents = useRef(0)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const closeControlledDialog = () => {
      if (!dialog.open) return
      // Native close events are queued. Do not mistake an effect cleanup (including
      // Strict Mode's setup/cleanup check) for a fresh user dismissal after reopening.
      controlledCloseEvents.current += 1
      dialog.close()
    }
    if (!open) {
      closeControlledDialog()
      return
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!dialog.open) dialog.showModal()
    return () => {
      closeControlledDialog()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      data-landing-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClose={() => {
        if (controlledCloseEvents.current > 0) {
          controlledCloseEvents.current -= 1
          return
        }
        if (open) onClose()
      }}
      onPointerDown={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        pointerStartedOutside.current = event.target === event.currentTarget && (
          event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom
        )
      }}
      onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const outside = event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom
        if (pointerStartedOutside.current && event.target === event.currentTarget && outside) onClose()
        pointerStartedOutside.current = false
      }}
    >
      <div className={styles.header}>
        <span className={styles.eyebrow}>BLOCK CANVAS / SERVER</span>
        <button type="button" className={styles.closeButton} onClick={onClose} aria-label="서버 안내 닫기" autoFocus>
          <X size={19} aria-hidden="true" />
        </button>
        <h2 id={titleId}>서버에서 만나요<span>.</span></h2>
        <p id={descriptionId}>블록 하나부터, 함께 만드는 우리들의 세계.</p>
      </div>
      <div className={styles.body}>{open && <ServerInformation />}</div>
    </dialog>
  )
}
