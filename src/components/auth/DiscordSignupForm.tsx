'use client'

import { useState, useTransition } from 'react'
import { completeDiscordSignup, cancelDiscordSignup } from '@/app/actions/discordSignup'
import DiscordIcon from '@/components/auth/DiscordIcon'

const INPUT_CLASS =
  'w-full rounded-2xl px-4 py-3.5 bg-white border border-neutral-200 focus:border-black focus:ring-4 focus:ring-neutral-900/5 outline-none text-sm text-neutral-900 placeholder-neutral-400 transition-all shadow-sm'
const CHECK_CLASS = 'mt-0.5 h-4 w-4 rounded border-neutral-300 accent-black shrink-0'

/**
 * Discord 가입 마무리(허브, 비로그인 + 가입 대기 쿠키가 있을 때).
 * 닉네임·만 14세·처리방침 동의만 받는다. 계정은 '가입하기'를 눌러야 만들어진다.
 */
export default function DiscordSignupForm({
  discordUsername,
  suggestedNickname,
  emailLoginHref,
  privacyHref,
}: {
  discordUsername: string
  suggestedNickname: string
  emailLoginHref: string
  privacyHref: string
}) {
  const [error, setError] = useState<string | null>(null)
  // 가입 대기 신원이 만료(15분)됐으면 폼으로는 못 마친다 — Discord 를 다시 거쳐 새 신원을 받는다.
  const [restart, setRestart] = useState(false)
  const [busy, startTransition] = useTransition()

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    setError(null)
    setRestart(false)
    startTransition(async () => {
      const res = await completeDiscordSignup(formData)
      if ('error' in res) {
        setError(res.error)
        setRestart(!!res.restart)
        return
      }
      window.location.href = res.redirectUrl
    })
  }

  function onCancel() {
    startTransition(async () => {
      await cancelDiscordSignup()
      window.location.reload()
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div className="text-center">
        <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5865F2]">
          <DiscordIcon size={14} />
          {discordUsername}
        </p>
        <h2 className="mt-1 text-base font-extrabold text-neutral-900">이 Discord 계정으로 가입해요</h2>
      </div>

      {error && (
        <div className="p-3.5 text-xs font-semibold text-rose-600 bg-rose-50/50 border border-rose-100 rounded-2xl text-center">
          {error}
          {restart && (
            <a
              href="/api/auth/discord/start?return=hub"
              className="mt-2.5 flex items-center justify-center gap-1.5 w-full py-2.5 rounded-xl font-bold text-xs text-white bg-[#5865F2] hover:bg-[#4752C4] transition-colors"
            >
              <DiscordIcon size={14} />
              Discord로 다시 시작
            </a>
          )}
        </div>
      )}

      <div>
        <label className="block text-[10px] uppercase font-bold text-neutral-400 mb-1.5 tracking-wider" htmlFor="dc-nickname">
          닉네임
        </label>
        <input
          id="dc-nickname"
          name="nickname"
          type="text"
          defaultValue={suggestedNickname}
          placeholder="예: 블록마스터"
          required
          minLength={2}
          maxLength={20}
          className={INPUT_CLASS}
        />
      </div>

      <div className="flex flex-col gap-2.5">
        <label className="flex items-start gap-2.5 text-xs text-neutral-500 font-medium select-none cursor-pointer">
          <input type="checkbox" name="age_consent" value="1" required className={CHECK_CLASS} />
          <span>
            <b className="font-bold text-neutral-700">만 14세 이상</b>입니다. (만 14세 미만은 가입할 수 없습니다)
          </span>
        </label>
        <label className="flex items-start gap-2.5 text-xs text-neutral-500 font-medium select-none cursor-pointer">
          <input type="checkbox" name="privacy_consent" value="1" required className={CHECK_CLASS} />
          <span>
            <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="underline hover:text-black">
              개인정보 처리방침
            </a>
            에 동의합니다.
          </span>
        </label>
      </div>

      <button
        type="submit"
        disabled={busy}
        className="w-full py-3.5 rounded-2xl font-bold text-sm text-white bg-black hover:bg-neutral-800 active:scale-[0.99] transition-all disabled:opacity-50"
      >
        {busy ? '처리 중…' : '가입하기'}
      </button>

      <p className="text-[11px] text-neutral-400 text-center leading-relaxed">
        이메일 인증 없이 바로 가입돼요. 건축하려면 가입 후 마인크래프트 계정만 연결하면 돼요.
        <br />
        이미 이메일로 가입했다면{' '}
        <a href={emailLoginHref} className="underline font-semibold text-neutral-600 hover:text-black">
          이메일로 로그인
        </a>
        한 뒤 Discord를 연결하세요.
      </p>

      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        className="block mx-auto text-[11px] text-neutral-400 underline hover:text-black disabled:opacity-50"
      >
        취소
      </button>
    </form>
  )
}
