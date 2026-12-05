'use client'

import { useHydrated } from '@/lib/client-state'
import Link from 'next/link'
import UserSidebar from '@/components/layout/UserSidebar'
import type { TemplateLayoutProps } from '../_shared/types'

type ShowcaseNavProps = Pick<TemplateLayoutProps, 'creatorName' | 'isOwner' | 'session' | 'profile' | 'viewerProfile'>

export default function ShowcaseNav({ creatorName, isOwner, session, profile, viewerProfile }: ShowcaseNavProps) {
  const name = profile.display_name || profile.creator_name
  const viewerIsCreator = session === creatorName
  const hydrated = useHydrated()
  const { hostname, port, protocol } = hydrated ? window.location : { hostname: '', port: '', protocol: 'https:' }
  const isLocal = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1'
  const localHostname = hostname === '127.0.0.1' ? hostname : 'localhost'
  const baseDomain = isLocal ? `${localHostname}${port ? `:${port}` : ''}` : 'craftopia.work'
  const loginUrl = hydrated ? `${protocol}//${baseDomain}/login` : '/login'

  return <>
    <nav className="sc-site-nav" aria-label="Portfolio navigation">
      <a className="sc-nav-name" href="#showcase-top"><span>{name}</span></a>
      <div className="sc-nav-links"><a href="#portfolio-start">Work</a><a href="#sc-about">About</a><a href="#contact">Contact</a>{isOwner && <a href="#sc-editor-tools">Edit</a>}</div>
    </nav>
    {/* Keep account colors outside the navigation's difference blend layer. */}
    <div className="sc-nav-account">
      {session ? <UserSidebar
        userName={viewerIsCreator ? name : viewerProfile?.display_name || session}
        userHandle={session}
        avatarUrl={(viewerIsCreator ? profile.avatar_url : viewerProfile?.avatar_url) || ''}
        isOwner={viewerIsCreator}
        userRole={viewerProfile?.role || 'user'}
      /> : <Link className="sc-nav-login" href={loginUrl}>Log in<span aria-hidden="true">↗</span></Link>}
    </div>
  </>
}
