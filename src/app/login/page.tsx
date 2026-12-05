'use client'

import React, { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useSearchParams } from 'next/navigation'
import { login, signup, verify2faLoginAction, takePendingTwoFactor } from '@/app/actions/auth'
import { validatePassword, PASSWORD_POLICY_HINT } from '@/lib/password-policy'
import { discordStartUrl } from '@/lib/discordSignup'
import DiscordIcon from '@/components/auth/DiscordIcon'

// 하우스 공통 인풋 — 흰 배경 + 뉴트럴 보더, 포커스 시 잉크 보더(라이트 고정)
const INPUT_CLASS =
  'w-full rounded-2xl px-4 py-3.5 bg-white border border-neutral-200 focus:border-black focus:ring-4 focus:ring-neutral-900/5 outline-none text-sm text-neutral-900 placeholder-neutral-400 transition-all shadow-sm'
const LABEL_CLASS = 'block text-[10px] uppercase font-bold text-neutral-400 mb-1.5 tracking-wider'

export default function LoginPage() {
  const searchParams = useSearchParams()
  const message = searchParams.get('message')
  // 연동 허브(auth.craftopia.work)에서 온 흐름 마킹 — 로그인/가입 완료 후 허브로 자동 복귀
  const fromAuth = searchParams.get('auth') === 'true'

  // 'login' | 'signup' 동적 반응형 모드 관리
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [isPending, setIsPending] = useState(false)
  const [messageState, setMessageState] = useState<{ source: string | null; value: string | null }>({ source: message, value: message })
  const errorMessage = messageState.source === message ? messageState.value : message
  const setErrorMessage = (value: string | null) => setMessageState({ source: message, value })
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  // 2FA 상태 관리
  const [requires2FA, setRequires2FA] = useState(false)
  const [tempToken, setTempToken] = useState('')
  const [otpCode, setOtpCode] = useState('')

  // Discord 로그인 후 2단계 인증: 콜백이 남긴 임시 토큰 쿠키를 한 번만 받아 코드 화면으로 넘어간다.
  // (ref 가드 — 개발 모드 StrictMode 의 이중 실행이 쿠키를 두 번 소모하지 않게)
  const step = searchParams.get('step')
  const tookPending = useRef(false)
  useEffect(() => {
    if (step !== '2fa' || tookPending.current) return
    tookPending.current = true
    takePendingTwoFactor().then((res) => {
      if ('tempToken' in res) {
        setRequires2FA(true)
        setTempToken(res.tempToken)
      } else {
        setMessageState({ source: message, value: res.error })
      }
    })
  }, [step, message])

  // Discord 로그인·가입 — Discord 에 등록된 콜백이 auth 호스트 하나라 항상 거기서 시작한다.
  const startDiscord = () => {
    window.location.href = discordStartUrl(window.location, fromAuth ? 'hub' : 'dashboard')
  }

  // 기존 ID/PW 로그인 또는 회원가입 핸들러
  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setIsPending(true)
    setErrorMessage(null)

    setSuccessMessage(null)
    const formData = new FormData(e.currentTarget)
    // 허브 발(?auth=true) 마커를 서버 액션까지 전달 (로그인=허브 복귀 / 가입=인증 메일 링크에 승계)
    if (fromAuth) formData.set('from_auth', '1')
    try {
      if (mode === 'login') {
        const res = await login(formData)
        if (res && res.error) {
          setErrorMessage(res.error)
        } else if (res && res.requires2FA) {
          setRequires2FA(true)
          setTempToken(res.tempToken)
        } else if (res && res.success && res.redirectUrl) {
          window.location.href = res.redirectUrl
        }
      } else {
        // 클라이언트 1차 검증(서버에서도 동일하게 재검증됨)
        const nickname = ((formData.get('nickname') as string) || '').trim()
        const pw = (formData.get('password') as string) || ''
        const pwConfirm = (formData.get('password_confirm') as string) || ''
        if (!formData.get('age_consent')) {
          setErrorMessage('만 14세 이상만 가입할 수 있습니다. 연령 확인에 동의해 주세요.')
          return
        }
        if (!nickname || nickname.length < 2 || nickname.length > 20) {
          setErrorMessage('닉네임을 2자 이상 20자 이하로 입력해 주세요.')
          return
        }
        const pc = validatePassword(pw)
        if (!pc.ok) {
          setErrorMessage(pc.error || '비밀번호 형식을 확인해 주세요.')
          return
        }
        if (pw !== pwConfirm) {
          setErrorMessage('비밀번호와 비밀번호 확인이 일치하지 않습니다.')
          return
        }
        const res = await signup(formData)
        if (res && res.error) {
          setErrorMessage(res.error)
        } else if (res && res.success) {
          setSuccessMessage(res.message)
        }
      }
    } catch (err) {
      setErrorMessage((err instanceof Error ? err.message : undefined) || '인증 과정 중 알 수 없는 오류가 발생했습니다.')
    } finally {
      setIsPending(false)
    }
  }

  // 2차 OTP 최종 대조 핸들러
  const handleOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (otpCode.length !== 6 || isNaN(Number(otpCode))) {
      setErrorMessage('6자리 숫자를 정확히 입력하세요.')
      return
    }
    setIsPending(true)
    setErrorMessage(null)

    try {
      const res = await verify2faLoginAction(tempToken, otpCode, fromAuth)
      if (res.error) {
        setErrorMessage(res.error)
      } else if (res.success && res.redirectUrl) {
        window.location.href = res.redirectUrl
      }
    } catch {
      setErrorMessage('2차 인증 대조 중 통신 에러가 발생했습니다.')
    } finally {
      setIsPending(false)
    }
  }

  return (
    // 하우스 디자인: 크림 캔버스(#FAF9F5) + CAD 그리드 — auth 허브와 동일 언어(라이트 고정)
    <div className="relative min-h-screen w-full flex items-center justify-center bg-[#FAF9F5] overflow-hidden px-6 py-20">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage:
            'linear-gradient(to right, #E2E2D933 1px, transparent 1px), linear-gradient(to bottom, #E2E2D933 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }}
      />

      {/* 좌측 상단 모노 텔레메트리 백 칩 */}
      <Link
        href="/"
        className="absolute left-6 top-6 sm:left-10 sm:top-10 z-50 flex items-center gap-2 text-[10px] font-mono font-bold tracking-widest uppercase text-neutral-500 hover:text-black py-2 px-4 rounded-full border border-neutral-200 bg-white hover:border-black transition-colors shadow-sm"
      >
        ← CRAFTOPIA.WORK
      </Link>

      {/* 크롭마크 시그니처 카드 — 호버/포커스 시 네 모서리에 도면 재단선 */}
      <div className="bc-cropmark w-full max-w-[460px] bg-white border border-neutral-200 rounded-[24px] p-8 sm:p-10 shadow-[0_24px_80px_rgba(30,32,34,0.06)] relative z-10">
        {!requires2FA ? (
          <div className="animate-in fade-in duration-500">
            {/* 브랜드 로고 및 웰컴 헤더 */}
            <div className="flex flex-col items-center text-center mb-8 select-none">
              <p className="text-[9px] font-mono font-bold tracking-[0.25em] text-neutral-400 uppercase mb-5">
                {mode === 'login' ? '[ AUTH // SIGN_IN ]' : '[ AUTH // SIGN_UP ]'}
              </p>
              <div className="flex items-center justify-center gap-2 mb-4">
                <Image
                  src="/logo_icon.png"
                  alt="BlockCanvas Icon"
                  width={40}
                  height={40}
                  className="h-10 w-auto object-contain"
                />
                <Image
                  src="/logo_text.png"
                  alt="BLOCK CANVAS"
                  width={140}
                  height={32}
                  className="h-6 w-auto object-contain"
                />
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-neutral-900 leading-tight">
                {mode === 'login' ? '환영합니다' : '새로운 여정의 시작'}
                <span className="text-[#FF424D]">.</span>
              </h1>
              <p className="text-xs text-neutral-400 mt-2 font-medium tracking-wide">
                {mode === 'login'
                  ? '당신의 창의성을 세상에 아름다운 포트폴리오로 보여주세요.'
                  : 'BlockCanvas의 크리에이터가 되어 당신만의 캔버스를 펼쳐보세요.'
                }
              </p>
            </div>

            {/* 연동 허브 발 안내 — 완료 후 자동 복귀를 미리 알려 이탈감을 줄인다 */}
            {fromAuth && (
              <div className="mb-6 p-3 text-[11px] font-semibold text-neutral-600 bg-[#F1EFE8] border border-neutral-200 rounded-2xl text-center">
                계정 연동 허브에서 이동해 왔습니다.
                <br />
                로그인/가입을 완료하면 자동으로 연동 페이지로 돌아갑니다.
              </div>
            )}

            {/* 미끄러지듯 전환되는 모드 토글러 — 웜 칩 배경 위 화이트 필 */}
            <div className="bg-[#F1EFE8] rounded-full p-1 flex relative mb-8 border border-neutral-200 select-none">
              {/* Active indicator pill background */}
              <div
                className="absolute top-1 bottom-1 rounded-full bg-white border border-neutral-200 shadow-sm transition-all duration-300 ease-out"
                style={{
                  left: mode === 'login' ? '4px' : 'calc(50% + 2px)',
                  width: 'calc(50% - 6px)'
                }}
              />
              <button
                type="button"
                onClick={() => { setMode('login'); setErrorMessage(null); setSuccessMessage(null) }}
                className={`flex-1 text-center py-2.5 text-xs font-bold rounded-full relative z-10 transition-colors ${mode === 'login' ? 'text-neutral-900' : 'text-neutral-400 hover:text-black'}`}
              >
                로그인
              </button>
              <button
                type="button"
                onClick={() => { setMode('signup'); setErrorMessage(null); setSuccessMessage(null) }}
                className={`flex-1 text-center py-2.5 text-xs font-bold rounded-full relative z-10 transition-colors ${mode === 'signup' ? 'text-neutral-900' : 'text-neutral-400 hover:text-black'}`}
              >
                회원가입
              </button>
            </div>

            {/* 인풋 리스트 폼 */}
            <form onSubmit={handleSubmit} className="flex flex-col gap-5">
              {/* 닉네임 — 회원가입 모드 전용(필수) */}
              {mode === 'signup' && (
                <div>
                  <label className={LABEL_CLASS} htmlFor="nickname">
                    닉네임
                  </label>
                  <div className="relative">
                    <input
                      id="nickname"
                      name="nickname"
                      type="text"
                      placeholder="예: 블록마스터"
                      required
                      minLength={2}
                      maxLength={20}
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>
              )}

              <div>
                <label className={LABEL_CLASS} htmlFor="email">
                  이메일 주소
                </label>
                <div className="relative">
                  <input
                    id="email"
                    name="email"
                    type="email"
                    placeholder="name@example.com"
                    required
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div>
                <label className={LABEL_CLASS} htmlFor="password">
                  비밀번호
                </label>
                <div className="relative">
                  <input
                    id="password"
                    name="password"
                    type="password"
                    placeholder="••••••••"
                    required
                    className={INPUT_CLASS}
                  />
                </div>
                {mode === 'signup' && (
                  <p className="mt-1.5 text-[11px] text-neutral-400 font-medium pl-1">
                    {PASSWORD_POLICY_HINT}
                  </p>
                )}
              </div>

              {/* 비밀번호 확인 — 회원가입 모드 전용 */}
              {mode === 'signup' && (
                <div>
                  <label className={LABEL_CLASS} htmlFor="password_confirm">
                    비밀번호 확인
                  </label>
                  <div className="relative">
                    <input
                      id="password_confirm"
                      name="password_confirm"
                      type="password"
                      placeholder="••••••••"
                      required
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>
              )}

              {/* 회원가입 모드 전용: 연령 확인 + 개인정보 동의 + 안내 */}
              {mode === 'signup' && (
                <div className="flex flex-col gap-2.5">
                  <label className="flex items-start gap-2.5 text-xs text-neutral-500 font-medium select-none cursor-pointer">
                    <input
                      type="checkbox"
                      name="age_consent"
                      value="1"
                      required
                      className="mt-0.5 h-4 w-4 rounded border-neutral-300 accent-black shrink-0"
                    />
                    <span>
                      <b className="font-bold text-neutral-700">만 14세 이상</b>입니다. (만 14세 미만은 가입할 수 없습니다)
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 text-xs text-neutral-500 font-medium select-none cursor-pointer">
                    <input
                      type="checkbox"
                      name="privacy_consent"
                      value="1"
                      required
                      className="mt-0.5 h-4 w-4 rounded border-neutral-300 accent-black shrink-0"
                    />
                    <span>
                      <Link href="/privacy" target="_blank" className="underline hover:text-black">개인정보 처리방침</Link>에 동의합니다.
                      가입 시 입력한 이메일로 인증 메일이 발송됩니다.
                    </span>
                  </label>
                </div>
              )}

              {/* 블랙 프라이머리 버튼 */}
              <button
                type="submit"
                disabled={isPending}
                className="w-full bg-black text-white border border-black rounded-2xl py-4 font-bold text-sm hover:bg-neutral-800 active:scale-[0.99] transition-all shadow-sm mt-3 flex items-center justify-center gap-2 select-none disabled:opacity-50 disabled:pointer-events-none"
              >
                {isPending ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-2 border-current border-t-transparent"></div>
                ) : mode === 'login' ? (
                  '로그인하기'
                ) : (
                  '인증 메일 받기'
                )}
              </button>

              {/* 성공 안내(가입 인증 메일 발송 등) */}
              {successMessage && (
                <div className="mt-4 p-3.5 text-xs font-semibold text-emerald-600 bg-emerald-50/50 border border-emerald-100 rounded-2xl text-center animate-in fade-in slide-in-from-top-4 duration-300">
                  {successMessage}
                </div>
              )}

              {/* 에러/안내 메시지 레이아웃 */}
              {errorMessage && (
                <div className="mt-4 p-3.5 text-xs font-semibold text-rose-600 bg-rose-50/50 border border-rose-100 rounded-2xl text-center animate-in fade-in slide-in-from-top-4 duration-300">
                  {errorMessage}
                </div>
              )}
            </form>

            {/* Discord 로그인 / 가입 */}
            <div className="mt-6">
              <div className="flex items-center gap-3 text-[10px] font-bold text-neutral-300 tracking-widest select-none">
                <span className="h-px flex-1 bg-neutral-200" />
                또는
                <span className="h-px flex-1 bg-neutral-200" />
              </div>
              <button
                type="button"
                onClick={startDiscord}
                className="mt-4 w-full flex items-center justify-center gap-2 py-3.5 rounded-2xl font-bold text-sm text-white bg-[#5865F2] hover:bg-[#4752C4] active:scale-[0.99] transition-all shadow-sm select-none"
              >
                <DiscordIcon />
                {mode === 'login' ? 'Discord로 로그인' : 'Discord로 가입'}
              </button>
              {mode === 'signup' && (
                <p className="mt-2 text-[11px] text-neutral-400 text-center">
                  이메일 인증 없이 바로 시작해요. 마인크래프트 계정만 연결하면 건축할 수 있어요.
                </p>
              )}
            </div>

            {/* 로그인 모드 전용: 계정 찾기 도움 링크 */}
            {mode === 'login' && (
              <div className="mt-6 flex items-center justify-center gap-3 text-[11px] font-semibold text-neutral-400 select-none">
                <Link href="/find-account" className="hover:text-black transition-colors">
                  아이디 찾기
                </Link>
                <span className="text-neutral-300">·</span>
                <Link href="/forgot-password" className="hover:text-black transition-colors">
                  비밀번호 찾기
                </Link>
              </div>
            )}
          </div>
        ) : (
          /* 2FA OTP 입력 인터페이스 */
          <form onSubmit={handleOtpSubmit} className="flex flex-col gap-5 animate-in fade-in slide-in-from-right-8 duration-500">
            <div className="flex flex-col items-center text-center select-none">
              <p className="text-[9px] font-mono font-bold tracking-[0.25em] text-neutral-400 uppercase mb-5">
                [ AUTH // 2FA_VERIFY ]
              </p>
              <div className="w-12 h-12 bg-[#F1EFE8] border border-neutral-200 rounded-full flex items-center justify-center mb-4">
                <svg className="w-6 h-6 text-neutral-800" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
              </div>
              <h2 className="text-xl font-extrabold text-neutral-900 mb-2 select-none">
                2단계 보안인증 (2FA)<span className="text-[#FF424D]">.</span>
              </h2>
              <p className="text-xs text-neutral-400 max-w-sm leading-relaxed select-none">
                계정 보안 강화를 위해 Google Authenticator 앱에서 실시간으로 생성되는 6자리 보안 인증 번호를 입력해 주세요.
              </p>
            </div>

            <div>
              <label className={`${LABEL_CLASS} text-center`} htmlFor="otpCode">
                보안 번호 6자리
              </label>
              <input
                id="otpCode"
                type="text"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                placeholder="000000"
                maxLength={6}
                required
                autoFocus
                className="w-full rounded-2xl px-4 py-3.5 bg-white border border-neutral-200 focus:border-black focus:ring-4 focus:ring-neutral-900/5 outline-none text-center text-2xl font-bold tracking-widest text-neutral-900 placeholder-neutral-400 transition-all shadow-sm"
              />
            </div>

            <div className="flex gap-3 mt-3">
              <button
                type="submit"
                disabled={isPending || otpCode.length !== 6}
                className="flex-1 bg-black text-white border border-black rounded-2xl py-4 font-bold text-sm hover:bg-neutral-800 active:scale-[0.99] transition-all shadow-sm flex items-center justify-center gap-2 select-none disabled:opacity-50"
              >
                {isPending ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-2 border-current border-t-transparent"></div>
                ) : (
                  '인증 완료'
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRequires2FA(false)
                  setTempToken('')
                  setOtpCode('')
                  setErrorMessage(null)
                }}
                className="flex-1 bg-white text-neutral-600 border border-neutral-200 rounded-2xl py-4 font-bold text-sm hover:border-black hover:text-black active:scale-[0.99] transition-all shadow-sm text-center select-none"
              >
                취소
              </button>
            </div>

            {errorMessage && (
              <div className="mt-2 p-3.5 text-xs font-semibold text-rose-600 bg-rose-50/50 border border-rose-100 rounded-2xl text-center animate-in fade-in slide-in-from-top-4 duration-300">
                {errorMessage}
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  )
}
