import BannerUploadButton from '@/components/creator/BannerUploadButton'
import AvatarUploadButton from '@/components/creator/AvatarUploadButton'
import DraggablePortfolio from '@/components/creator/DraggablePortfolio'
import TemplateShell from '../_shared/TemplateShell'
import { buildSnsLinks, type TemplateLayoutProps } from '../_shared/types'
import AtlasExperience from './AtlasExperience'
import AtlasOwnerBar from './AtlasOwnerBar'
import AtlasGridControls from './AtlasGridControls'
import AtlasBackdrop from './AtlasBackdrop'
import AtlasContact from './AtlasContact'
import { buildAtlasCollection } from './atlasData'
import { atlasCss } from './atlasStyles'

/** Atlas adds a presentation layer; editing, contact, permissions and storage stay shared. */
export default function AtlasLayout(props: TemplateLayoutProps & { initialColumns?: number }) {
  const { creatorName, isOwner, profile, profileData, snsSettings, sections, projects, wipLogs, themeBgEffect } = props
  const { featured, publishedCount } = buildAtlasCollection(projects, sections)
  const displayName = profile.display_name || profile.creator_name

  return (
    <main aria-label={`${displayName}의 포트폴리오`}>
      <TemplateShell
        scopeClass="at-root"
        props={props}
        css={atlasCss}
        radius="16px"
        sheetClass="at-sheet"
        director={<><AtlasBackdrop effect={props.designConfig.effect} /><div className="at-story-frame" aria-hidden="true"><i /><i /><i /><i /></div></>}
        contact={<AtlasContact {...props} />}
        bannerHeight={{ desktop: 0, mobile: 0 }}
        cover={
          <AtlasExperience
            displayName={displayName}
            headline={profileData.headline || ''}
            about={profileData.about_text || ''}
            banner={profileData.banner_url || featured.find(project => project.image)?.image || '/default_banner.png'}
            socialLinks={buildSnsLinks(profileData, snsSettings)}
            avatar={isOwner ? (
              <AvatarUploadButton creatorName={creatorName} currentAvatar={profile.avatar_url || ''} />
            ) : (
              // User-uploaded image hosts are unrestricted, as in the shared portfolio cards.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={profile.avatar_url || '/default_avatar.png'} alt={displayName} width={144} height={144} />
            )}
            ownerTools={isOwner ? (
              <AtlasOwnerBar creatorName={creatorName} color={profileData.theme_bg_color || '#222222'} effect={themeBgEffect}>
                <BannerUploadButton creatorName={creatorName} currentBanner={profileData.banner_url || ''} />
              </AtlasOwnerBar>
            ) : null}
          />
        }
      >
        <div id="portfolio-start" className="at-archive">
          <div className="at-archive-heading">
            <div>
              <h2>작품<span className="at-count">{publishedCount}</span></h2>
            </div>
          </div>
          <AtlasGridControls creatorName={creatorName} initialColumns={props.initialColumns} isOwner={isOwner}>
            <DraggablePortfolio
              creatorId={profile.id}
              creatorName={creatorName}
              initialSections={sections}
              initialProjects={projects}
              initialWipLogs={wipLogs}
              isOwner={isOwner}
              enhancedManagement
            />
          </AtlasGridControls>
          {!publishedCount && !isOwner && (
            <div className="at-empty">
              <p>새로운 세계를 준비하고 있습니다.</p>
              <a href="#contact" className="at-text-link">크리에이터에게 연락하기 ↗</a>
            </div>
          )}
        </div>
      </TemplateShell>
    </main>
  )
}
