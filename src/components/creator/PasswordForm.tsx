'use client'

import { useId, useState } from 'react'
import { changePasswordAction } from '@/app/actions/auth'
import { validatePassword, PASSWORD_POLICY_HINT } from '@/lib/password-policy'

export default function PasswordForm({ creatorName }: { creatorName: string }) {
  const fieldId = useId()
  const [currentPass, setCurrentPass] = useState('')
  const [newPass, setNewPass] = useState('')
  const [confirmPass, setConfirmPass] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setMessage('')
    setError('')

    const pwCheck = validatePassword(newPass)
    if (!pwCheck.ok) {
      setError(pwCheck.error || '비밀번호 형식을 확인해 주세요.')
      return
    }

    if (newPass !== confirmPass) {
      setError('새 비밀번호가 일치하지 않습니다.')
      return
    }

    setIsLoading(true)
    try {
      const res = await changePasswordAction(creatorName, currentPass, newPass)
      if (res.error) {
        setError(res.error)
      } else {
        setMessage('비밀번호가 성공적으로 변경되었습니다.')
        setCurrentPass('')
        setNewPass('')
        setConfirmPass('')
      }
    } catch {
      setError('서버 오류가 발생했습니다.')
    }
    setIsLoading(false)
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {error && <p role="alert" className="text-sm text-red-600 font-bold">{error}</p>}
      {message && <p role="status" className="text-sm text-green-600 font-bold">{message}</p>}
      <label htmlFor={`${fieldId}-current`} className="block text-xs font-semibold text-neutral-600">현재 비밀번호</label>
      <input 
        id={`${fieldId}-current`}
        autoComplete="current-password"
        type="password" 
        value={currentPass}
        onChange={(e) => setCurrentPass(e.target.value)}
        placeholder="현재 비밀번호 (기존 가입자는 비워두세요)" 
        className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" 
      />
      <label htmlFor={`${fieldId}-new`} className="block text-xs font-semibold text-neutral-600">새 비밀번호</label>
      <input
        id={`${fieldId}-new`}
        autoComplete="new-password"
        aria-describedby={`${fieldId}-policy`}
        type="password"
        value={newPass}
        onChange={(e) => setNewPass(e.target.value)}
        placeholder="새 비밀번호"
        required
        className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm"
      />
      <p id={`${fieldId}-policy`} className="text-xs text-neutral-600 font-medium -mt-1 pl-1">{PASSWORD_POLICY_HINT}</p>
      <label htmlFor={`${fieldId}-confirm`} className="block text-xs font-semibold text-neutral-600">새 비밀번호 확인</label>
      <input
        id={`${fieldId}-confirm`}
        autoComplete="new-password"
        type="password"
        value={confirmPass}
        onChange={(e) => setConfirmPass(e.target.value)}
        placeholder="새 비밀번호 확인" 
        required
        className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" 
      />
      <button 
        className="mt-2 min-h-[44px] bg-neutral-900 text-white px-5 py-2.5 rounded-lg text-sm font-bold shadow enabled:hover:bg-neutral-700 focus-visible:bg-neutral-700 transition-colors disabled:opacity-50 disabled:cursor-wait"
        type="submit"
        disabled={isLoading}
      >
        {isLoading ? '변경 중...' : '비밀번호 업데이트'}
      </button>
    </form>
  )
}
