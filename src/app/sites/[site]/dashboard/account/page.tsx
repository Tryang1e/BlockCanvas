import { prisma } from '@/lib/prisma'
import { notFound } from 'next/navigation'
import Link from '@/components/dashboard/CreatorSiteLink'
import PasswordForm from '@/components/creator/PasswordForm'
import AccountDeletion from '@/components/creator/AccountDeletion'
import TwoFactorAuthSettings from '@/components/creator/TwoFactorAuthSettings'
import PrivacyConsentStatus from '@/components/creator/PrivacyConsentStatus'

export default async function DashboardAccountPage({
  params,
}: {
  params: Promise<{ site: string }>
}) {
  const { site } = await params
  const creator_name = site
  
  const profile = await prisma.profile.findUnique({
    where: { creator_name },
  })

  if (!profile) {
    notFound()
  }

  return (
    <div className="animate-in fade-in zoom-in-95 duration-500">
      <div className="mb-8">
        <h1 className="text-3xl font-black text-neutral-900 tracking-tight mb-2">계정 관리</h1>
        <p className="text-neutral-500 font-medium">로그인 정보와 보안, 계정 설정을 관리하세요.</p>
      </div>

      <div className="bg-white rounded-2xl shadow-[0_2px_10px_rgba(0,0,0,0.02)] border border-neutral-200 overflow-hidden p-5 sm:p-8 space-y-10">
        
        {/* Section: Account Info */}
        <section>
          <h2 className="text-lg font-bold border-b border-neutral-100 pb-3 mb-5">로그인 및 개인 정보</h2>
          <div className="space-y-6 max-w-lg">
            <div>
              <label htmlFor="account-email" className="block text-xs font-bold mb-1.5 text-neutral-600">로그인 이메일 · 읽기 전용</label>
              <input 
                id="account-email"
                aria-describedby="account-email-help"
                type="email" 
                defaultValue={profile.email || ''} 
                className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" 
                readOnly
              />
              <p id="account-email-help" className="text-xs text-neutral-600 mt-2 font-medium">
                {profile.email
                  ? '현재 이메일 변경 기능은 지원하지 않습니다. 고객센터로 문의해주세요.'
                  : '등록된 이메일이 없어요. 외부 계정 연동에서 추가할 수 있어요(선택).'}
              </p>
            </div>
            
            {profile.password ? (
              <div>
                <h3 className="text-sm font-bold mb-4 text-neutral-700">비밀번호 변경</h3>
                <PasswordForm creatorName={creator_name} />
              </div>
            ) : (
              // Discord 로 가입해 비밀번호가 없는 계정 — 바꿀 비밀번호가 없다.
              <p className="text-xs text-neutral-600 font-medium leading-relaxed">
                Discord로 가입해 비밀번호가 없는 계정이에요. 지금은 Discord로 로그인해요.
                <br />
                <Link href="/dashboard/connections" className="font-bold text-neutral-900 underline">
                  외부 계정 연동
                </Link>
                에서 이메일 로그인을 추가할 수 있어요(선택).
              </p>
            )}
          </div>
        </section>

        {/* Section: 2FA Settings */}
        <TwoFactorAuthSettings creatorName={creator_name} is2faEnabled={profile.two_factor_enabled} hasPassword={!!profile.password} />

        {/* Section: Privacy Consent Status */}
        <PrivacyConsentStatus
          privacyConsented={profile.privacy_consented}
          privacyConsentedAt={profile.privacy_consented_at}
        />

        {/* Section: Danger Zone (Account Deletion) */}
        <AccountDeletion
          creatorName={creator_name}
          is2faEnabled={profile.two_factor_enabled}
          hasPassword={!!profile.password}
        />

      </div>
    </div>
  )
}
