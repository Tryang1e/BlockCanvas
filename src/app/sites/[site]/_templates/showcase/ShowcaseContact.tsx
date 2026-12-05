'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { submitContactMessage } from '@/app/actions/contact'
import { buildSnsLinks, type TemplateLayoutProps } from '../_shared/types'

export interface PublicContactSettings {
  discord?: boolean
  discordHandle?: unknown
  youtube?: boolean
  twitter?: boolean
  instagram?: boolean
  patreon?: boolean
}

export type ShowcaseContactProps = Pick<TemplateLayoutProps, 'creatorName'> & {
  /** Pass only these already-public fields; profile records are unnecessary here. */
  profileData: {
    contact_email?: unknown
    youtube_url?: unknown
    twitter_url?: unknown
    instagram_url?: unknown
    patreon_url?: unknown
    sns_settings?: PublicContactSettings | null
  }
  snsSettings?: PublicContactSettings | null
}

function publicUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

type CopyState = { key: 'email' | 'discord'; status: 'pending' | 'success' | 'error' } | null

/** Public contact rows and the existing message action, without a branded footer. */
export default function ShowcaseContact({ creatorName, profileData, snsSettings }: ShowcaseContactProps) {
  const email = typeof profileData.contact_email === 'string' ? profileData.contact_email.trim() : ''
  const settings = snsSettings || profileData.sns_settings || {}
  const discord = settings.discord === true && typeof settings.discordHandle === 'string'
    ? settings.discordHandle.trim() : ''
  const socialLinks = buildSnsLinks(profileData, settings)
    .map(link => ({ ...link, href: publicUrl(link.href) }))
    .filter((link): link is typeof link & { href: string } => Boolean(link.href))
  const hasContact = Boolean(email || discord || socialLinks.length)
  const [copyState, setCopyState] = useState<CopyState>(null)
  const copyRequest = useRef(0)
  const copyBusy = useRef(false)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [values, setValues] = useState({ name: '', email: '', message: '' })
  const [agreed, setAgreed] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [submitState, setSubmitState] = useState<{ status: 'success' | 'error'; message: string } | null>(null)
  const formId = useId()

  useEffect(() => () => {
    copyRequest.current += 1
    if (resetTimer.current) clearTimeout(resetTimer.current)
  }, [])

  const copy = async (value: string, key: 'email' | 'discord') => {
    if (copyBusy.current) return
    copyBusy.current = true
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
    } finally {
      copyBusy.current = false
    }
    resetTimer.current = setTimeout(() => {
      if (request === copyRequest.current) setCopyState(null)
    }, 4000)
  }

  const copyLabel = (key: 'email' | 'discord') => copyState?.key !== key ? 'Copy'
    : copyState.status === 'pending' ? 'Copying…' : copyState.status === 'success' ? 'Copied' : 'Try again'

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (sendingRef.current) return
    if (!agreed) {
      setSubmitState({ status: 'error', message: 'Please consent to the collection and use of your information.' })
      return
    }
    sendingRef.current = true
    setSending(true)
    setSubmitState(null)
    try {
      const result = await submitContactMessage(creatorName, {
        name: values.name.trim(), email: values.email.trim(), message: values.message.trim(),
      })
      if (!result.success) {
        setSubmitState({ status: 'error', message: result.error || 'Could not send your message. Please try again.' })
        return
      }
      setSubmitState({ status: 'success', message: 'Message sent.' })
      setValues({ name: '', email: '', message: '' })
      setAgreed(false)
    } catch {
      setSubmitState({ status: 'error', message: 'Could not send your message. Check your details and try again.' })
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return (
    <section id="contact" className="sc-contact" aria-labelledby="sc-contact-heading">
      <div className="sc-contact-heading"><span>03 / CONTACT</span><h2 id="sc-contact-heading" aria-label="Let’s talk."><span className="sc-contact-line"><span>Let’s</span></span><span className="sc-contact-line"><span>talk.</span></span></h2><div className="sc-contact-mark" aria-hidden="true">↗</div></div>
      <div className="sc-contact-channels">
        {email && <div className="sc-contact-row">
          <span className="sc-contact-label">Email</span>
          <a className="sc-contact-value" href={`mailto:${email}`}>{email}<span aria-hidden="true"> ↗</span></a>
          <button className="sc-contact-copy" type="button" onClick={() => void copy(email, 'email')} disabled={copyState?.status === 'pending'} aria-label="Copy email address">{copyLabel('email')}</button>
        </div>}
        {discord && <div className="sc-contact-row">
          <span className="sc-contact-label">Discord</span>
          <span className="sc-contact-value">{discord}</span>
          <button className="sc-contact-copy" type="button" onClick={() => void copy(discord, 'discord')} disabled={copyState?.status === 'pending'} aria-label="Copy Discord username">{copyLabel('discord')}</button>
        </div>}
        {socialLinks.length > 0 && <nav className="sc-contact-socials" aria-label="Creator social links">
          {socialLinks.map(link => <a key={link.key} href={link.href} target="_blank" rel="noopener noreferrer">{link.label}<span aria-hidden="true"> ↗</span></a>)}
        </nav>}
        {!hasContact && <p className="sc-contact-empty">No public contact details yet.</p>}
        <p className={`sc-contact-feedback${copyState?.status === 'error' ? ' is-error' : ''}`} role={copyState?.status === 'error' ? 'alert' : 'status'} aria-live="polite">
          {copyState?.status === 'error' ? 'Could not copy. Select the displayed text and copy it manually.'
            : copyState?.status === 'success' ? `${copyState.key === 'email' ? 'Email address' : 'Discord username'} copied.` : ''}
        </p>
      </div>
      <details className="sc-contact-message">
        <summary>Send a message <span aria-hidden="true">＋</span></summary>
        <form className="sc-contact-form" onSubmit={submit} aria-busy={sending}>
          <fieldset className="sc-contact-fields" disabled={sending}>
            <legend className="sr-only">Send a message to the creator</legend>
            <div className="sc-contact-field"><label htmlFor={`${formId}-name`}>Name</label><input id={`${formId}-name`} name="name" autoComplete="name" value={values.name} onChange={event => setValues(current => ({ ...current, name: event.target.value }))} maxLength={100} required /></div>
            <div className="sc-contact-field"><label htmlFor={`${formId}-email`}>Your email</label><input id={`${formId}-email`} name="email" type="email" autoComplete="email" value={values.email} onChange={event => setValues(current => ({ ...current, email: event.target.value }))} maxLength={254} required /></div>
            <div className="sc-contact-field"><label htmlFor={`${formId}-message`}>Message</label><textarea id={`${formId}-message`} name="message" rows={4} value={values.message} onChange={event => setValues(current => ({ ...current, message: event.target.value }))} maxLength={5000} required /></div>
            <label className="sc-contact-consent"><input name="consent" type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)} required /><span>I consent to my name, email and message being collected and shared with the creator to answer my inquiry. (Required)</span></label>
            <button className="sc-contact-submit" type="submit">{sending ? 'Sending…' : 'Send message ↗'}</button>
          </fieldset>
          <p className={`sc-contact-feedback${submitState?.status === 'error' ? ' is-error' : ''}`} role={submitState?.status === 'error' ? 'alert' : 'status'} aria-live="polite">{submitState?.message || ''}</p>
        </form>
      </details>
      <div className="sc-contact-footer"><span>@{creatorName}</span><a href="#showcase-top">Back to top ↑</a></div>
    </section>
  )
}
