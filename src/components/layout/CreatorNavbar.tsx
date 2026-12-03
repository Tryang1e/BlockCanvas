'use client'

import { useEffect, useRef } from 'react'
import { useHydrated } from '@/lib/client-state'
import Link from 'next/link'
import Image from 'next/image'
import MagneticEffect from '@/components/ui/MagneticEffect'
import UserSidebar from './UserSidebar'

interface CreatorNavbarProps {
  userName: string
  userHandle: string
  avatarUrl: string
  viewerSession?: string
  viewerName?: string
  viewerAvatarUrl?: string
  viewerRole?: string
  /**
   * 배너 높이(px) — 로고 흑백 반전 클립의 기준선.
   * 미지정 시 classic 템플릿의 히어로 배너 높이(데스크톱 600 / 모바일 450)를 그대로 쓴다.
   * 배너 높이가 다른 템플릿은 반드시 자기 값을 넘겨야 반전 시점이 어긋나지 않는다.
   */
  bannerHeight?: { desktop: number; mobile: number }
}

export default function CreatorNavbar({ 
  userName, 
  userHandle, 
  avatarUrl, 
  viewerSession,
  viewerName,
  viewerAvatarUrl,
  viewerRole,
  bannerHeight = { desktop: 600, mobile: 450 }
}: CreatorNavbarProps) {
  const { desktop: bannerDesktop, mobile: bannerMobile } = bannerHeight
  const logoRef = useRef<HTMLAnchorElement>(null)
  const logoLayerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const logo = logoRef.current
    const layer = logoLayerRef.current
    if (!logo || !layer) return

    let frame: number | null = null
    let previousClip = ''
    const updateClip = () => {
      frame = null
      const h = window.innerWidth >= 768 ? bannerDesktop : bannerMobile
      // Actual bounds include responsive nav padding and magnetic movement.
      const bounds = layer.getBoundingClientRect()
      const clip = Math.min(bounds.height, Math.max(0, h - window.scrollY - bounds.top))
      const value = `${Math.round(clip * 100) / 100}px`
      if (value === previousClip) return
      previousClip = value
      logo.style.setProperty('--creator-logo-clip', value)
    }
    const scheduleClip = () => {
      if (frame === null) frame = window.requestAnimationFrame(updateClip)
    }

    window.addEventListener('scroll', scheduleClip, { passive: true })
    window.addEventListener('resize', scheduleClip, { passive: true })
    updateClip()

    return () => {
      window.removeEventListener('scroll', scheduleClip)
      window.removeEventListener('resize', scheduleClip)
      if (frame !== null) window.cancelAnimationFrame(frame)
      logo.style.removeProperty('--creator-logo-clip')
    }
    // 객체가 아닌 원시값에 의존 — 기본값 객체 리터럴이 매 렌더 새로 생기는 탓에 생기는 재구독 루프 방지
  }, [bannerDesktop, bannerMobile])

  // Match the initial server/client markup; measured clipping takes over on mount.
  const initialClipHeight = Math.min(36, Math.max(0, bannerDesktop - 28))

  // Calculate login URL based on environment to ensure it's always on the root domain
  const hydrated = useHydrated()
  let loginUrl = '/login'
  if (hydrated) {
    const { hostname, port, protocol } = window.location
    const isLocal = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1'
    const localHostname = hostname === '127.0.0.1' ? hostname : 'localhost'
    const baseDomain = isLocal ? `${localHostname}${port ? `:${port}` : ''}` : 'craftopia.work'
    loginUrl = `${protocol}//${baseDomain}/login`
  }

  return (
    <nav className="fixed top-0 left-0 w-full z-[9999] px-4 md:px-8 py-4 md:py-5 flex justify-between items-center pointer-events-none">
      <div className="flex items-center pointer-events-auto">
        <MagneticEffect strength={15}>
          <Link ref={logoRef} href="/" className="relative grid group/logo p-2">

            {/* Base Logo (Red/Colored) - Visible when white logo is clipped */}
            <div 
              ref={logoLayerRef}
              className="col-start-1 row-start-1 flex items-center gap-2"
              style={{
                clipPath: `inset(var(--creator-logo-clip, ${initialClipHeight}px) 0 0 0)`
              }}
            >
              <Image
                src="/logo_icon.png"
                alt="BlockCanvas Icon"
                width={40}
                height={40}
                className="h-9 w-auto object-contain group-hover/logo:scale-110 transition-transform duration-300"
              />
              <Image
                src="/logo_text.png"
                alt="BlockCanvas"
                width={120}
                height={32}
                className="h-6 w-auto object-contain hidden sm:block"
              />
            </div>

            {/* Top Logo (White) - Clipped to the banner area */}
            <div
              className="col-start-1 row-start-1 flex items-center gap-2 pointer-events-none"
              style={{
                clipPath: `inset(0 0 calc(100% - var(--creator-logo-clip, ${initialClipHeight}px)) 0)`
              }}
            >
              <Image
                src="/logo_icon_white.png"
                alt="BlockCanvas Icon"
                width={40}
                height={40}
                className="h-9 w-auto object-contain group-hover/logo:scale-110 transition-transform duration-300"
              />
              <Image
                src="/logo_text.png"
                alt="BlockCanvas"
                width={120}
                height={32}
                className="h-6 w-auto object-contain hidden sm:block brightness-0 invert"
              />
            </div>

          </Link>
        </MagneticEffect>
      </div>
      <div className="flex items-center gap-4 pointer-events-auto">
        {viewerSession ? (
          <UserSidebar
            userName={viewerSession === userHandle ? userName : (viewerName || viewerSession)}
            userHandle={viewerSession}
            avatarUrl={viewerSession === userHandle ? avatarUrl : (viewerAvatarUrl || '')}
            isOwner={viewerSession === userHandle}
            userRole={viewerRole}
          />
        ) : (
          <div className="flex items-center gap-2">
            <Link
              href={loginUrl}
              className="text-white font-bold text-sm px-4 py-2 hover:text-neutral-300 transition-colors"
            >
              로그인
            </Link>
            {/* <Link 
              href="/login" 
              className="bg-white text-black font-bold text-sm px-4 py-2 rounded-full hover:bg-neutral-200 transition-colors shadow-lg"
            >
              회원가입
            </Link> */}
          </div>
        )}
      </div>
    </nav>
  )
}
