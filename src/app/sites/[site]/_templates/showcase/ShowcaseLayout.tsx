import type { CSSProperties } from 'react'
import AvatarUploadButton from '@/components/creator/AvatarUploadButton'
import BannerUploadButton from '@/components/creator/BannerUploadButton'
import DraggablePortfolio from '@/components/creator/DraggablePortfolio'
import { safeThemeColor, type TemplateLayoutProps } from '../_shared/types'
import { buildAtlasCollection } from '../atlas/atlasData'
import ShowcaseStory from './ShowcaseStory'
import ShowcaseIntroduction, { type ShowcaseIntroductionCopy } from './ShowcaseIntroduction'
import ShowcaseMotion, { ShowcaseDirector } from './ShowcaseMotion'
import ShowcaseOwnerTools from './ShowcaseOwnerTools'
import ShowcaseContact from './ShowcaseContact'
import ShowcaseBusinessCard from './ShowcaseBusinessCard'
import ShowcaseNav from './ShowcaseNav'
import { showcaseCss } from './showcaseStyles'

/** A creator's photographic essay. Only data and editing primitives are shared. */
export default function ShowcaseLayout(props: TemplateLayoutProps & { introduction?: ShowcaseIntroductionCopy }) {
  const { creatorName, isOwner, profile, profileData, snsSettings, sections, projects, wipLogs, designConfig } = props
  const name = profile.display_name || profile.creator_name
  const { featured, publishedCount } = buildAtlasCollection(projects, sections, Infinity)
  const headline = typeof profileData.headline === 'string' ? profileData.headline : ''
  const about = typeof profileData.about_text === 'string' ? profileData.about_text : ''
  const banner = profileData.banner_url || featured.find(project => project.image)?.image || null

  return (
    <ShowcaseMotion isOwner={isOwner}>
      <div className="sc-root" style={{
        '--bc-theme': safeThemeColor(profileData.theme_bg_color),
        '--card-corner-radius': designConfig.cardRound ? '12px' : '0px',
        '--section-corner-radius': designConfig.sectionRound ? '12px' : '0px',
        '--editor-image-corner-radius': designConfig.imageRound ? '12px' : '0px',
        '--grid-gap': `${designConfig.gridGap}px`,
      } as CSSProperties}>
        <style dangerouslySetInnerHTML={{ __html: showcaseCss }} />
        <a className="sc-skip" href="#portfolio-start">Skip to work</a>
        <ShowcaseNav creatorName={creatorName} isOwner={isOwner} session={props.session} profile={profile} viewerProfile={props.viewerProfile} />
        <ShowcaseStory name={name} headline={headline} banner={banner} />

        <ShowcaseDirector><div id="content-wrapper">
          {isOwner && <div id="sc-editor-tools" className="sc-editor-tools"><ShowcaseOwnerTools creatorName={creatorName} color={profileData.theme_bg_color || '#222222'} effect={props.themeBgEffect}><BannerUploadButton creatorName={creatorName} currentBanner={profileData.banner_url || ''} /></ShowcaseOwnerTools></div>}
          <main id="portfolio-start" className="sc-archive" aria-label={`${name} portfolio`}>
            <ShowcaseIntroduction name={name} headline={headline} avatar={profile.avatar_url}
              copy={props.introduction || { lead: about || headline || name }} />
            <DraggablePortfolio creatorId={profile.id} creatorName={creatorName} initialSections={sections} initialProjects={projects} initialWipLogs={wipLogs} isOwner={isOwner} showcase showcaseProjectCount={publishedCount} />
            {!publishedCount && !isOwner && <p className="sc-empty">New work is on the way.</p>}
          </main>
          <ShowcaseBusinessCard name={name} handle={profile.creator_name} headline={headline} about={about} email={typeof profileData.contact_email === 'string' ? profileData.contact_email.trim() : ''} avatar={isOwner ? <AvatarUploadButton creatorName={creatorName} currentAvatar={profile.avatar_url || ''} /> : (
                // Existing portfolio uploads can use arbitrary image hosts.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={profile.avatar_url || '/default_avatar.png'} alt={`${name} portrait`} width={88} height={88} />
              )} />
          <ShowcaseContact creatorName={creatorName} profileData={{
            contact_email: profileData.contact_email,
            youtube_url: snsSettings.youtube === true ? profileData.youtube_url : undefined,
            twitter_url: snsSettings.twitter === true ? profileData.twitter_url : undefined,
            instagram_url: snsSettings.instagram === true ? profileData.instagram_url : undefined,
            patreon_url: snsSettings.patreon === true ? profileData.patreon_url : undefined,
          }} snsSettings={{
            discord: snsSettings.discord === true,
            discordHandle: snsSettings.discord === true ? snsSettings.discordHandle : undefined,
            youtube: snsSettings.youtube === true,
            twitter: snsSettings.twitter === true,
            instagram: snsSettings.instagram === true,
            patreon: snsSettings.patreon === true,
          }} />
          <footer className="sc-colophon"><span>{name} — Portfolio</span><a href="#showcase-top">Back to top ↑</a></footer>
        </div></ShowcaseDirector>
      </div>
    </ShowcaseMotion>
  )
}
