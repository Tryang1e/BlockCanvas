'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSyncExternalStore, type ComponentProps } from 'react'
import { creatorSitePath } from '@/lib/creatorSitePath'

const browserPathname = () => window.location.pathname
const serverPathname = () => ''
const subscribeToPathname = (onChange: () => void) => {
  window.addEventListener('popstate', onChange)
  return () => window.removeEventListener('popstate', onChange)
}

type Props = Omit<ComponentProps<typeof Link>, 'href'> & {
  href: string
  /** Only a link explicitly pointing to the portfolio should rewrite `/`. */
  portfolioRoot?: boolean
}

export default function CreatorSiteLink({ href, portfolioRoot = false, prefetch, ...props }: Props) {
  // Subscribe to Next navigations as well as browser history. Read the actual browser
  // path below: the server's /sites/... rewrite must not leak into production URLs.
  usePathname()
  const pathname = useSyncExternalStore(subscribeToPathname, browserPathname, serverPathname)

  return <Link
    {...props}
    href={creatorSitePath(href, pathname, { portfolioRoot })}
    prefetch={pathname ? prefetch : false}
  />
}
