import type { Category, Portfolio, PortfolioSection, Profile, Project, ProjectWidget, WipLog } from '@prisma/client'
import type { CSSProperties } from 'react'

export type ThemeStyle = CSSProperties & { [key: `--${string}`]: string | number | undefined }

/** Public identity only. Never use the complete Profile model as a client prop. */
export type PublicProfile = Pick<Profile, 'creator_name' | 'display_name' | 'avatar_url'> &
  Partial<Pick<Profile, 'id' | 'role' | 'discord_id' | 'discord_username' | 'commission_open' | 'created_at'>> & {
    portfolios?: Partial<Portfolio> | null
  }

export type ViewerProfile = Pick<Profile, 'creator_name' | 'display_name' | 'avatar_url' | 'role'>
export type RecommendedCreator = { name: string; avatarUrl: string; creatorName: string }
export type SnsSettings = {
  discord?: boolean; youtube?: boolean; twitter?: boolean; instagram?: boolean; patreon?: boolean
  custom_cursor?: boolean; custom_scrollbar?: boolean
  recommended_creators?: string[]
  peers_badge_x?: number; peers_badge_y?: number
  discordHandle?: string
  [key: string]: unknown
}

/** Preserve extension settings while validating the public fields used by the UI. */
export function parseSnsSettings(input: unknown, defaults: SnsSettings = {}): SnsSettings {
  let value: unknown = input
  if (typeof value === 'string') {
    try { value = JSON.parse(value) as unknown } catch { return { ...defaults } }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...defaults }
  const record = value as Record<string, unknown>
  const result: SnsSettings = { ...defaults, ...record }
  for (const key of ['discord','youtube','twitter','instagram','patreon','custom_cursor','custom_scrollbar'] as const) {
    if (key in record) {
      if (typeof record[key] === 'boolean') result[key] = record[key]
      else delete result[key]
    }
  }
  if ('recommended_creators' in record) result.recommended_creators = Array.isArray(record.recommended_creators)
    ? record.recommended_creators.filter((name): name is string => typeof name === 'string') : []
  for (const key of ['peers_badge_x','peers_badge_y'] as const) {
    if (key in record) {
      if (typeof record[key] === 'number' && Number.isFinite(record[key])) result[key] = record[key]
      else delete result[key]
    }
  }
  if ('discordHandle' in record) {
    if (typeof record.discordHandle === 'string') result.discordHandle = record.discordHandle
    else delete result.discordHandle
  }
  return result
}

export type ProfileData = Pick<Profile, 'creator_name' | 'display_name'> & {
  discord_id?: string | null
  headline?: string; about_text?: string; contact_email?: string
  youtube_url?: string; twitter_url?: string; instagram_url?: string; patreon_url?: string
  banner_url?: string; theme_bg_color?: string; theme_bg_effect?: string
  footer_title?: string; footer_subtitle?: string
  sns_settings: SnsSettings
  portfolios?: Pick<Portfolio, 'is_published'> | null
}

export type PortfolioProject = Project & {
  category?: Pick<Category, 'name'> | null
  categories?: { category: Category }[]
  creator?: PublicProfile
  widgets?: ProjectWidget[]
  blur_data_url?: string | null
  likes_count?: number
}
export type PublicPortfolioSection = PortfolioSection
export type PortfolioWipLog = WipLog & { project?: Pick<Project, 'id' | 'title' | 'thumbnail_url' | 'category_id'> | null; profile?: PublicProfile }
export type EditorWidgetType = 'text' | 'image_grid' | 'video' | 'embed'
export type EditorWidget = {
  id: string
  type: EditorWidgetType
  content: string | string[] | { html?: string; url?: string }
  display?: 'grid' | 'slider'
}
export type EditorProject = Pick<Project, 'id' | 'title'> & Partial<Omit<Project, 'id' | 'title'>>
export type EditorCategory = Pick<Category, 'id' | 'name'>

/** Normalize both current widget JSON and the legacy text/image representations. */
export function parseEditorWidget(widget: Pick<ProjectWidget, 'id' | 'type' | 'content'>): EditorWidget | null {
  const type = widget.type === 'image' ? 'image_grid' : widget.type
  if (type !== 'text' && type !== 'image_grid' && type !== 'video' && type !== 'embed') return null
  const raw = widget.content || ''
  let value: unknown = raw
  if (raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
    try { value = JSON.parse(raw) as unknown } catch { value = raw }
  }
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
  if (type === 'image_grid') {
    const urls = record?.urls ?? value
    const content = (Array.isArray(urls) ? urls : [urls]).filter((url): url is string => typeof url === 'string' && url.length > 0)
    return { id: widget.id, type, content, display: record?.display === 'slider' ? 'slider' : undefined }
  }
  const content = (type === 'video' ? record?.url : record?.html) ?? value
  return { id: widget.id, type, content: typeof content === 'string' ? content : raw }
}
