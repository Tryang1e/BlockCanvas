export type AdminCreatorDestination = 'dashboard' | 'portfolio'

// These hosts are handled as application routes rather than creator subdomains by proxy.ts.
const APPLICATION_SUBDOMAINS = new Set(['www', 'api', 'admin', 'dashboard', 'auth', 'wiki'])

/** Keep local previews on the current host so host-only session cookies remain available. */
export function adminCreatorHref(
  creatorName: string,
  destination: AdminCreatorDestination,
  origin = '',
): string {
  const handle = creatorName.trim().toLowerCase()
  if (!handle || handle === '.' || handle === '..') return '/adminpage'
  const pathname = destination === 'dashboard' ? '/dashboard' : ''
  const internalPath = `/sites/${encodeURIComponent(handle)}${pathname}`
  if (!origin) return internalPath

  try {
    const current = new URL(origin)
    if (current.protocol !== 'http:' && current.protocol !== 'https:') return internalPath
    const isProduction = current.hostname === 'craftopia.work' || current.hostname.endsWith('.craftopia.work')
    const canUseSubdomain = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(handle)
      && !APPLICATION_SUBDOMAINS.has(handle)

    if (isProduction && canUseSubdomain) {
      return `https://${handle}.craftopia.work${current.port ? `:${current.port}` : ''}${pathname}`
    }
    return `${current.origin}${internalPath}`
  } catch {
    return internalPath
  }
}
