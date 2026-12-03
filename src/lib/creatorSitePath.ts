export type CreatorSitePathOptions = { portfolioRoot?: boolean }

/** Preserve an explicitly addressed tenant without changing shared or rewritten routes. */
export function creatorSitePath(href: string, currentPathname: string, options: CreatorSitePathOptions = {}): string {
  const match = /^\/sites\/([^/?#]+)(?=\/|[?#]|$)/.exec(currentPathname)
  if (!match || !href.startsWith('/') || href.startsWith('//')) return href

  // A tenant is exactly one path segment; never propagate a malformed prefix.
  try {
    const site = decodeURIComponent(match[1])
    if (!site || site === '.' || site === '..' || /[\\/?#\u0000]/.test(site)) return href
  } catch {
    return href
  }

  const targetPath = href.split(/[?#]/, 1)[0]
  const isTenantPath = /^\/(dashboard|minecraft|project)(?:\/|$)/.test(targetPath)
  const isPortfolioRoot = options.portfolioRoot && targetPath === '/'
  if (!isTenantPath && !isPortfolioRoot) return href

  return `${match[0]}${isPortfolioRoot ? href.slice(1) : href}`
}
