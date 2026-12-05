'use client'

import { useEffect, useRef, useState } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { ArrowUpRight, AtSign, Check, Copy, Mail } from 'lucide-react'
import CreatorFooter from '@/components/layout/CreatorFooter'
import { buildSnsLinks, type TemplateLayoutProps } from '../_shared/types'
import AtlasImage from './AtlasImage'

gsap.registerPlugin(useGSAP, ScrollTrigger)

type AtlasContactProps = Pick<TemplateLayoutProps,
  'creatorName' | 'profile' | 'profileData' | 'snsSettings' | 'footerTitle' | 'footerSubtitle' | 'recommendedCreators'
>

function publicUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

/** The closing frame uses existing public contact data and the shared site footer. */
export default function AtlasContact({
  creatorName, profile, profileData, snsSettings, footerTitle, footerSubtitle, recommendedCreators,
}: AtlasContactProps) {
  const displayName = profile.display_name || profile.creator_name
  const email = typeof profileData.contact_email === 'string' ? profileData.contact_email.trim() : ''
  const settings = snsSettings || profileData.sns_settings || {}
  const discord = settings.discord === true && typeof settings.discordHandle === 'string'
    ? settings.discordHandle.trim() : ''
  const socialLinks = buildSnsLinks(profileData, settings)
    .map(link => ({ ...link, href: publicUrl(link.href) }))
    .filter((link): link is typeof link & { href: string } => Boolean(link.href))
  const cardTitle = footerTitle?.trim() || 'BlockCanvas'
  const roles = [...new Set([footerSubtitle, profileData.headline]
    .map(value => typeof value === 'string' ? value.trim() : '')
    .filter(value => value && value !== displayName && value !== cardTitle))].join(' · ')
  const cardImage = profileData.banner_url || profile.avatar_url || '/default_banner.png'
  const hasContact = Boolean(email || discord || socialLinks.length)
  const stage = useRef<HTMLDivElement>(null)
  const [copyState, setCopyState] = useState<{ key: string; status: 'pending' | 'success' | 'error' } | null>(null)
  const copyRequest = useRef(0)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useGSAP(() => {
    const surface = stage.current
    const card = surface?.querySelector<HTMLElement>('.at-business-card')
    if (!surface || !card) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const section = surface.closest('.at-contact')
      const reveal = surface.querySelector('.at-contact-reveal')
      if (!section || !reveal) return
      // This nested sleeve is separate from the section handoff and pointer tilt.
      const entrance = gsap.timeline({ scrollTrigger: {
        // Start when the card itself is visible; the heading arrives earlier.
        id: 'atlas:contact-details', trigger: surface, start: 'top 92%', end: 'top 32%', scrub: .7,
        // The story rebuilds its upstream pins after this effect has mounted.
        // Measure the closing card after those pins restore their scroll spacing.
        refreshPriority: -1,
      }, defaults: { ease: 'power2.out' } })
      entrance.fromTo(reveal, { y: 18, rotation: -.45 }, { y: 0, rotation: 0, duration: 1.1 }, 0)
      const rule = section.querySelector('.at-contact-rule')
      if (rule) entrance.fromTo(rule, { scaleX: .08 }, { scaleX: 1, duration: 1 }, 0)
      entrance.fromTo(surface.querySelectorAll('.at-contact-brand, .at-contact-identity, .at-contact-row, .at-contact-socials, .at-contact-empty'),
        { y: 8, opacity: .76 }, { y: 0, opacity: 1, duration: .85, stagger: .055 }, .12)
      entrance.fromTo(surface.querySelector('.at-contact-portrait'), { y: 12 }, { y: 0, duration: 1.1 }, .08)
      entrance.fromTo(surface.querySelector('.at-contact-art-glint'), { xPercent: -110, opacity: 1 }, { xPercent: 110, duration: 1.4, ease: 'none' }, 0)
    })
    media.add('(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)', () => {
      // The scroll director owns the outer panel; only this inner card tilts.
      gsap.set(card, { transformPerspective: 1600, transformOrigin: '50% 50%' })
      const rotateX = gsap.quickTo(card, 'rotationX', { duration: .65, ease: 'power3.out' })
      const rotateY = gsap.quickTo(card, 'rotationY', { duration: .65, ease: 'power3.out' })
      const reset = () => { rotateX(0); rotateY(0); delete card.dataset.atHovered }
      const move = (event: PointerEvent) => {
        if (event.pointerType !== 'mouse' || surface.contains(document.activeElement)) return
        const rect = surface.getBoundingClientRect()
        if (!rect.width || !rect.height) return
        const x = gsap.utils.clamp(-1, 1, (event.clientX - rect.left) / rect.width * 2 - 1)
        const y = gsap.utils.clamp(-1, 1, (event.clientY - rect.top) / rect.height * 2 - 1)
        rotateX(-y * 2); rotateY(x * 2.5)
        card.dataset.atHovered = 'true'
      }
      surface.addEventListener('pointermove', move)
      surface.addEventListener('pointerleave', reset)
      surface.addEventListener('focusin', reset)
      return () => {
        surface.removeEventListener('pointermove', move)
        surface.removeEventListener('pointerleave', reset)
        surface.removeEventListener('focusin', reset)
        delete card.dataset.atHovered
      }
    })
    return () => media.revert()
  }, { scope: stage })

  useEffect(() => () => {
    copyRequest.current += 1
    if (resetTimer.current) clearTimeout(resetTimer.current)
  }, [])

  const copy = async (value: string, key: string) => {
    const request = ++copyRequest.current
    if (resetTimer.current) clearTimeout(resetTimer.current)
    setCopyState({ key, status: 'pending' })
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(value)
      if (request !== copyRequest.current) return
      setCopyState({ key, status: 'success' })
    } catch {
      if (request !== copyRequest.current) return
      setCopyState({ key, status: 'error' })
    }
    resetTimer.current = setTimeout(() => setCopyState(null), 4000)
  }

  const copyLabel = (key: string) => copyState?.key !== key ? '복사'
    : copyState.status === 'pending' ? '복사 중' : copyState.status === 'success' ? '복사됨' : '다시 복사'

  return (
    <>
      <section id="contact" className="at-contact" aria-labelledby="at-contact-heading">
        <div className="at-contact-heading">
          <h2 id="at-contact-heading">연락하기</h2>
          <span aria-hidden="true">CONTACT <ArrowUpRight size={16} /></span>
          <i className="at-contact-rule" aria-hidden="true" />
        </div>
        <div ref={stage} className="at-contact-panel" data-at-contact-surface>
          <div className="at-contact-reveal">
          <div className="at-business-card">
            <div className="at-contact-art">
              <AtlasImage src={cardImage} alt={`${displayName}의 명함 배너`} />
              <div className="at-contact-art-shade" aria-hidden="true" />
              <div className="at-contact-art-glint" aria-hidden="true" />
              <span className="at-contact-art-label" aria-hidden="true">PORTFOLIO</span>
              <div className="at-contact-portrait">
                {/* Same unrestricted user-upload policy as the portfolio profile. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={profile.avatar_url || '/default_avatar.png'} alt={`${displayName} 프로필`} width={88} height={88} loading="lazy" />
                <span>@{profile.creator_name}</span>
              </div>
              <span className="at-contact-art-corner" aria-hidden="true" />
            </div>
            <div className="at-contact-info">
              <div className="at-contact-brand">
                <span>{cardTitle}</span>
                <span className="at-contact-seal" aria-hidden="true">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/logo_icon.png" alt="" width={24} height={24} />
                </span>
              </div>
              <div className="at-contact-identity">
                <h3>{displayName}<span aria-hidden="true">.</span></h3>
                {roles && <p>{roles}</p>}
              </div>
              <div className="at-contact-details">
                {email && <div className="at-contact-row">
                  <span className="at-contact-channel-icon" aria-hidden="true"><Mail size={19} strokeWidth={1.5} /></span>
                  <div className="at-contact-field">
                    <span className="at-contact-label">이메일</span>
                    <div className="at-contact-value">
                      <a href={`mailto:${email}`} className="at-contact-email">{email}<ArrowUpRight size={17} aria-hidden="true" /></a>
                    </div>
                  </div>
                  <button type="button" className="at-contact-copy" onClick={() => void copy(email, 'email')} disabled={copyState?.status === 'pending'} aria-label="이메일 주소 복사">
                    {copyState?.key === 'email' && copyState.status === 'success' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{copyLabel('email')}
                  </button>
                </div>}
                {discord && <div className="at-contact-row">
                  <span className="at-contact-channel-icon" aria-hidden="true"><AtSign size={19} strokeWidth={1.5} /></span>
                  <div className="at-contact-field">
                    <span className="at-contact-label">Discord</span>
                    <span className="at-contact-handle">{discord}</span>
                  </div>
                  <button type="button" className="at-contact-copy" onClick={() => void copy(discord, 'discord')} disabled={copyState?.status === 'pending'} aria-label="Discord 아이디 복사">
                    {copyState?.key === 'discord' && copyState.status === 'success' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{copyLabel('discord')}
                  </button>
                </div>}
                {socialLinks.length > 0 && <nav className="at-contact-socials" aria-label="크리에이터 소셜 링크">
                  {socialLinks.map(link => <a key={link.key} href={link.href} target="_blank" rel="noopener noreferrer">{link.label}<ArrowUpRight size={14} aria-hidden="true" /></a>)}
                </nav>}
                {!hasContact && <p className="at-contact-empty">공개된 연락처가 아직 없습니다.</p>}
                <p className={`at-contact-feedback${copyState?.status === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">
                  {copyState?.status === 'error' ? '복사하지 못했습니다. 표시된 주소를 직접 선택해 복사해 주세요.'
                    : copyState?.status === 'success' ? `${copyState.key === 'email' ? '이메일 주소' : 'Discord 아이디'}를 복사했습니다.` : ''}
                </p>
              </div>
            </div>
            <span className="at-contact-sheen" aria-hidden="true" />
          </div>
          </div>
        </div>
      </section>
      <div className="at-contact-footer" data-at-has-email={Boolean(email)}>
        <CreatorFooter profileData={profileData} creatorName={creatorName} recommendedCreators={recommendedCreators} />
      </div>
    </>
  )
}
