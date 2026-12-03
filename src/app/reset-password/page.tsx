'use client'

import React, { useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useSearchParams } from 'next/navigation'
import { resetPassword } from '@/app/actions/auth'
import { validatePassword, PASSWORD_POLICY_HINT } from '@/lib/password-policy'

// 하우스 공통 인풋 — 흰 배경 + 뉴트럴 보더, 포커스 시 잉크 보더(라이트 고정)
const INPUT_CLASS =
  'w-full rounded-2xl px-4 py-3.5 bg-white border border-neutral-200 focus:border-black focus:ring-4 focus:ring-neutral-900/5 outline-none text-sm text-neutral-900 placeholder-neutral-400 transition-all shadow-sm'
const LABEL_CLASS = 'block text-[10px] uppercase font-bold text-neutral-400 mb-1.5 tracking-wider'

export default function ResetPasswordPage() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') || ''

  const [isPending, setIsPending] = useState(false)
  const [done, setDone] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setErrorMessage(null)
    setMessage(null)

    const fd = new FormData(e.currentTarget)
    const pw = (fd.get('password') as string) || ''
    const confirm = (fd.get('password_confirm') as string) || ''

    const pc = validatePassword(pw)
    if (!pc.ok) {
      setErrorMessage(pc.error || '비밀번호 형식을 확인해 주세요.')
      return
    }
    if (pw !== confirm) {
      setErrorMessage('비밀번호와 비밀번호 확인이 일치하지 않습니다.')
      return
    }

    setIsPending(true)
    try {
      const res = await resetPassword(token, pw, confirm)
      if ('error' in res) setErrorMessage(res.error || '재설정에 실패했습니다.')
      else {
        setDone(true)
        setMessage(res.message)
      }
    } catch {
      setErrorMessage('재설정 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')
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

      <Link
        href="/login"
        className="absolute left-6 top-6 sm:left-10 sm:top-10 z-50 flex items-center gap-2 text-[10px] font-mono font-bold tracking-widest uppercase text-neutral-500 hover:text-black py-2 px-4 rounded-full border border-neutral-200 bg-white hover:border-black transition-colors shadow-sm"
      >
        ← 로그인으로
      </Link>

      {/* 크롭마크 시그니처 카드 */}
      <div className="bc-cropmark w-full max-w-[460px] bg-white border border-neutral-200 rounded-[24px] p-8 sm:p-10 shadow-[0_24px_80px_rgba(30,32,34,0.06)] relative z-10">
        <div className="flex flex-col items-center text-center mb-8 select-none">
          <p className="text-[9px] font-mono font-bold tracking-[0.25em] text-neutral-400 uppercase mb-5">
            [ AUTH // NEW_PASSWORD ]
          </p>
          <div className="flex items-center justify-center gap-2 mb-4">
            <Image src="/logo_icon.png" alt="BlockCanvas Icon" width={40} height={40} className="h-10 w-auto object-contain" />
            <Image src="/logo_text.png" alt="BLOCK CANVAS" width={140} height={32} className="h-6 w-auto object-contain" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-neutral-900 leading-tight">
            비밀번호 재설정<span className="text-[#FF424D]">.</span>
          </h1>
          <p className="text-xs text-neutral-400 mt-2 font-medium tracking-wide">
            새로 사용하실 비밀번호를 입력해 주세요.
          </p>
        </div>

        {!token ? (
          <div className="p-3.5 text-xs font-semibold text-rose-600 bg-rose-50/50 border border-rose-100 rounded-2xl text-center">
            유효하지 않은 재설정 링크입니다. <Link href="/forgot-password" className="underline hover:text-black">다시 요청하기</Link>
          </div>
        ) : done ? (
          <div className="flex flex-col gap-4">
            <div className="p-3.5 text-xs font-semibold text-emerald-600 bg-emerald-50/50 border border-emerald-100 rounded-2xl text-center">
              {message}
            </div>
            <Link
              href="/login"
              className="w-full bg-black text-white border border-black rounded-2xl py-4 font-bold text-sm hover:bg-neutral-800 active:scale-[0.99] transition-all shadow-sm text-center select-none"
            >
              로그인하러 가기
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-5">
            <div>
              <label className={LABEL_CLASS} htmlFor="password">
                새 비밀번호
              </label>
              <input
                id="password"
                name="password"
                type="password"
                placeholder="••••••••"
                required
                className={INPUT_CLASS}
              />
              <p className="mt-1.5 text-[11px] text-neutral-400 font-medium pl-1">{PASSWORD_POLICY_HINT}</p>
            </div>

            <div>
              <label className={LABEL_CLASS} htmlFor="password_confirm">
                새 비밀번호 확인
              </label>
              <input
                id="password_confirm"
                name="password_confirm"
                type="password"
                placeholder="••••••••"
                required
                className={INPUT_CLASS}
              />
            </div>

            <button
              type="submit"
              disabled={isPending}
              className="w-full bg-black text-white border border-black rounded-2xl py-4 font-bold text-sm hover:bg-neutral-800 active:scale-[0.99] transition-all shadow-sm mt-1 flex items-center justify-center gap-2 select-none disabled:opacity-50 disabled:pointer-events-none"
            >
              {isPending ? <div className="animate-spin rounded-full h-4 w-4 border-2 border-current border-t-transparent" /> : '비밀번호 변경하기'}
            </button>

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
