'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import AccountDialog from '@/components/dashboard/WorldActionDialog'
import styles from './TwoFactorAuthSettings.module.css'
import { generate2faSetupAction, enable2faAction, disable2faAction } from '@/app/actions/auth'

interface TwoFactorAuthSettingsProps {
  creatorName: string
  is2faEnabled: boolean
  /** 비밀번호가 있는 계정인지 — Discord 로 가입해 비밀번호가 없으면 해제 때 OTP 코드만 확인한다. */
  hasPassword: boolean
}

export default function TwoFactorAuthSettings({ creatorName, is2faEnabled, hasPassword }: TwoFactorAuthSettingsProps) {
  const id = useId()
  const requestRef = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [enabled, setEnabled] = useState(is2faEnabled)
  const [isSetupOpen, setIsSetupOpen] = useState(false)
  const [isDisableOpen, setIsDisableOpen] = useState(false)
  
  // Setup state
  const [secret, setSecret] = useState('')
  const [otpauthUrl, setOtpauthUrl] = useState('')
  const [code, setCode] = useState('')
  const [setupError, setSetupError] = useState('')
  const [setupSuccess, setSetupSuccess] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  // Disable state
  const [password, setPassword] = useState('')
  const [disableCode, setDisableCode] = useState('')
  const [disableError, setDisableError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current)
    if (copyTimer.current) clearTimeout(copyTimer.current)
  }, [])

  const closeSetup = () => {
    if (requestRef.current) return
    if (closeTimer.current) clearTimeout(closeTimer.current)
    if (copyTimer.current) clearTimeout(copyTimer.current)
    setIsSetupOpen(false)
    setSetupError('')
    setSetupSuccess('')
    setCode('')
    setSecret('')
    setOtpauthUrl('')
    setCopied(false)
  }
  const closeDisable = () => {
    if (requestRef.current) return
    setIsDisableOpen(false)
    setDisableError('')
    setPassword('')
    setDisableCode('')
  }

  // Copy secret helper
  const [copied, setCopied] = useState(false)
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(secret)
      setCopied(true)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
      setSetupError('등록 키를 복사하지 못했습니다. 키를 직접 선택해 복사해 주세요.')
    }
  }

  // Handle open setup modal
  const handleStartSetup = async () => {
    if (requestRef.current || enabled) return
    requestRef.current = true
    setIsLoading(true)
    setStatusMessage('')
    setSetupError('')
    setSetupSuccess('')
    setCode('')
    try {
      const res = await generate2faSetupAction(creatorName)
      if (res.error) {
        setSetupError(res.error)
      } else if (res.secret && res.otpauthUrl) {
        setSecret(res.secret)
        setOtpauthUrl(res.otpauthUrl)
        setIsSetupOpen(true)
      } else setSetupError('2FA 설정 정보를 준비하지 못했습니다. 다시 시도해 주세요.')
    } catch {
      setSetupError('2FA 정보를 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.')
    } finally {
      requestRef.current = false
      setIsLoading(false)
    }
  }

  // Handle verify & enable
  const handleEnable = async (e: FormEvent) => {
    e.preventDefault()
    if (requestRef.current || !isSetupOpen || enabled) return
    if (code.length !== 6 || isNaN(Number(code))) {
      setSetupError('6자리 숫자 코드를 정확히 입력하세요.')
      return
    }
    requestRef.current = true
    setIsLoading(true)
    setSetupError('')
    try {
      const res = await enable2faAction(creatorName, code, secret)
      if (res.error) {
        setSetupError(res.error)
      } else {
        setSetupSuccess('2단계 인증을 설정했습니다. 다음 로그인부터 인증 코드를 입력해 주세요.')
        setStatusMessage('2단계 인증이 활성화되었습니다.')
        setEnabled(true)
        closeTimer.current = setTimeout(closeSetup, 1500)
      }
    } catch {
      setSetupError('인증 결과를 확인하지 못했습니다. 연결을 확인한 뒤 계정 상태를 새로고침해 주세요.')
    } finally {
      requestRef.current = false
      setIsLoading(false)
    }
  }

  // Handle verify & disable
  const handleDisable = async (e: FormEvent) => {
    e.preventDefault()
    if (requestRef.current || !isDisableOpen || !enabled) return
    if ((hasPassword && !password) || disableCode.length !== 6) {
      setDisableError(hasPassword ? '현재 비밀번호와 6자리 인증 코드를 입력해 주세요.' : '6자리 인증 코드를 입력해 주세요.')
      return
    }
    requestRef.current = true
    setIsLoading(true)
    setDisableError('')
    try {
      const res = await disable2faAction(creatorName, hasPassword ? password : undefined, disableCode)
      if (res.error) {
        setDisableError(res.error)
      } else {
        setEnabled(false)
        setIsDisableOpen(false)
        setPassword('')
        setDisableCode('')
        setStatusMessage('2단계 인증이 해제되었습니다.')
      }
    } catch {
      setDisableError('해제 결과를 확인하지 못했습니다. 연결을 확인한 뒤 계정 상태를 새로고침해 주세요.')
    } finally {
      requestRef.current = false
      setIsLoading(false)
    }
  }

  return (
    <section className={styles.section}>
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h2 className={styles.title}>
            <span>2단계 인증</span>
            {enabled ? (
              <span className="text-[10px] bg-emerald-50 text-emerald-600 border border-emerald-200/50 px-2 py-0.5 rounded-full font-bold select-none">
                보안 활성화 중
              </span>
            ) : (
              <span className="text-[10px] bg-neutral-100 text-neutral-500 border border-neutral-200/50 px-2 py-0.5 rounded-full font-bold select-none">
                비활성 상태
              </span>
            )}
          </h2>
          <p className="text-sm text-neutral-500 mt-1 max-w-xl leading-relaxed">
            Google Authenticator 앱의 6자리 인증 코드를 로그인할 때 추가로 확인합니다.
          </p>
        </div>

        <div>
          {!enabled ? (
            <button
              type="button"
              onClick={handleStartSetup}
              disabled={isLoading}
              className={`${styles.button} ${styles.primary}`}
            >
              {isLoading ? '준비 중...' : '2FA 인증 설정'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => { setStatusMessage(''); setDisableError(''); setIsDisableOpen(true) }}
              disabled={isLoading}
              className={`${styles.button} ${styles.dangerOutline}`}
            >
              2FA 보안 해제
            </button>
          )}
        </div>
      </div>

      {setupError && !isSetupOpen && <p role="alert" className={styles.error}>{setupError}</p>}
      {statusMessage && !isSetupOpen && <p role="status" className={styles.success}>{statusMessage}</p>}

      {/* 🔮 2FA 활성화 설정 모달 (Modal) */}
      {isSetupOpen && (
        <AccountDialog title="2단계 인증 설정" onClose={closeSetup} busy={isLoading} wide>
          <div className={styles.dialogBody}>
            <div className={styles.dialogHeader}>
              <h3 tabIndex={-1} data-dialog-autofocus>
                <svg className="w-5 h-5 text-neutral-800" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                2단계 인증 설정
              </h3>
              <button
                type="button"
                aria-label="2단계 인증 설정 닫기"
                onClick={closeSetup}
                disabled={isLoading}
                className={styles.closeButton}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            {setupError && (
              <div role="alert" className={styles.error}>
                {setupError}
              </div>
            )}

            {setupSuccess && (
              <div role="status" className={styles.success}>
                {setupSuccess}
              </div>
            )}

            <div className="space-y-6">
              {/* Step 1: 안내 */}
              <div className="text-xs text-neutral-500 leading-relaxed bg-neutral-50 p-4 rounded-2xl border border-neutral-100">
                <p className="font-bold text-neutral-800 mb-1">💡 연동 안내:</p>
                1. 스마트폰에서 <strong>Google Authenticator</strong> 앱을 다운로드 및 설치합니다.<br />
                2. 아래의 QR 코드를 카메라로 스캔하거나, Secret Key를 직접 수동 등록합니다.
              </div>

              {/* Step 2: QR Code */}
              {otpauthUrl && (
                <div className="flex flex-col items-center justify-center p-4 border border-neutral-100 bg-neutral-50/50 rounded-2xl">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(otpauthUrl)}`}
                    alt="2FA QR Code"
                    width={180}
                    height={180}
                    className="bg-white p-2.5 rounded-xl border border-neutral-200 shadow-sm"
                  />
                  <span className="text-[10px] text-neutral-400 font-medium mt-2 select-none">스마트폰 OTP 앱으로 촬영하세요</span>
                </div>
              )}

              {/* Step 3: Key display */}
              <div>
                <label htmlFor={`${id}-secret`} className={styles.label}>
                  또는 직접 등록 키 (Secret Key)
                </label>
                <div className={styles.inputRow}>
                  <input
                    id={`${id}-secret`}
                    type="text"
                    value={secret}
                    readOnly
                    className={`${styles.input} ${styles.secret}`}
                  />
                  <button
                    type="button"
                    onClick={handleCopy}
                    className={styles.button}
                  >
                    {copied ? '복사 완료!' : '복사'}
                  </button>
                </div>
              </div>

              {/* Step 4: Verification Code Input */}
              <form onSubmit={handleEnable} className={styles.form} aria-busy={isLoading}>
                <label htmlFor={`${id}-setup-code`} className={styles.label}>
                  구글 OTP의 6자리 인증 번호 대조
                </label>
                <div className={styles.inputRow}>
                  <input
                    id={`${id}-setup-code`}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                    placeholder="000000"
                    maxLength={6}
                    required
                    disabled={isLoading || enabled}
                    className={`${styles.input} ${styles.otp}`}
                  />
                  <button
                    type="submit"
                    disabled={isLoading || enabled || code.length !== 6}
                    className={`${styles.button} ${styles.primary}`}
                  >
                    {isLoading ? '검증 중...' : enabled ? '설정 완료' : '검증 및 등록'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </AccountDialog>
      )}

      {/* ⚠️ 2FA 비활성화 해제 모달 (Disable Modal) */}
      {isDisableOpen && (
        <AccountDialog title="2단계 인증 해제" onClose={closeDisable} busy={isLoading} wide>
          <div className={styles.dialogBody}>
            <div className={styles.dialogHeader}>
              <h3 tabIndex={-1} data-dialog-autofocus>
                2단계 인증 해제
              </h3>
              <button
                type="button"
                aria-label="2단계 인증 해제 닫기"
                onClick={closeDisable}
                disabled={isLoading}
                className={styles.closeButton}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            {disableError && (
              <div role="alert" className={styles.error}>
                {disableError}
              </div>
            )}

            <p className="text-xs text-neutral-500 mb-5 leading-relaxed">
              {hasPassword ? (
                <>안전한 해제를 위해 크리에이터 <strong>본인 비밀번호</strong>와 <strong>구글 OTP 6자리 코드</strong>를 모두 검증해야 비활성화가 완료됩니다.</>
              ) : (
                <>안전한 해제를 위해 <strong>구글 OTP 6자리 코드</strong>를 검증해야 비활성화가 완료됩니다.</>
              )}
            </p>

            <form onSubmit={handleDisable} className="space-y-4" aria-busy={isLoading}>
              {hasPassword && (
                <div>
                  <label htmlFor={`${id}-password`} className={styles.label}>
                    계정 비밀번호
                  </label>
                  <input
                    id={`${id}-password`}
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="현재 비밀번호를 입력해 주세요"
                    required
                    disabled={isLoading}
                    className={styles.input}
                  />
                </div>
              )}

              <div>
                <label htmlFor={`${id}-disable-code`} className={styles.label}>
                  구글 OTP 6자리 번호
                </label>
                <input
                  id={`${id}-disable-code`}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                  placeholder="000000"
                  maxLength={6}
                  required
                  disabled={isLoading}
                  className={`${styles.input} ${styles.otp}`}
                />
              </div>

              <div className={styles.actions}>
                <button
                  type="submit"
                  disabled={isLoading || (hasPassword && !password) || disableCode.length !== 6}
                  className={`${styles.button} ${styles.danger}`}
                >
                  {isLoading ? '검증 해제 중...' : '보안 해제 실행'}
                </button>
                <button
                  type="button"
                  onClick={closeDisable}
                  disabled={isLoading}
                  className={styles.button}
                >
                  취소
                </button>
              </div>
            </form>
          </div>
        </AccountDialog>
      )}
    </section>
  )
}
