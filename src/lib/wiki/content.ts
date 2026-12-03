import 'server-only'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { cache } from 'react'
import { findWikiPage, WIKI_PAGES, type WikiSearchEntry } from './catalog'

export type WikiHeading = { id: string; text: string; level: number; line: number }

export function extractWikiHeadings(markdown: string): WikiHeading[] {
  let fenced = false
  return markdown.split('\n').flatMap((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return [] }
    if (fenced) return []
    const match = /^(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line)
    if (!match) return []
    return [{ id: `section-${index + 1}`, text: match[2].replace(/[*`]/g, ''), level: match[1].length, line: index + 1 }]
  })
}

// Only catalog entries can become filesystem paths; route input is never joined to disk paths.
export const getWikiDocument = cache(async (slug: string) => {
  const page = findWikiPage(slug)
  if (!page) return null
  const source = await readFile(path.join(process.cwd(), 'docs', page.file), 'utf8')
  const markdown = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/^# .+\n+/, '')
  return { ...page, markdown, headings: extractWikiHeadings(markdown) }
})

export const getWikiSearchEntries = cache(async (): Promise<WikiSearchEntry[]> => {
  return Promise.all(WIKI_PAGES.map(async (page) => {
    const doc = await getWikiDocument(page.slug)
    return { slug: page.slug, title: page.title, description: page.description, category: page.category, keywords: page.keywords, text: (doc?.markdown ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[#*`>]/g, '').replace(/\s+/g, ' ') }
  }))
})
