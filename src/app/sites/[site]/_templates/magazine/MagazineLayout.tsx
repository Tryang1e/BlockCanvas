import Image from 'next/image'
import Link from 'next/link'
import BannerUploadButton from '@/components/creator/BannerUploadButton'
import AvatarUploadButton from '@/components/creator/AvatarUploadButton'
import DraggablePortfolio from '@/components/creator/DraggablePortfolio'
import DraggablePeersBadge from '@/components/creator/DraggablePeersBadge'
import ThemeColorEditor from '@/components/creator/ThemeColorEditor'
import ThemeEffectEditor from '@/components/creator/ThemeEffectEditor'
import { PreviewLinkCard } from '@/components/ui/preview-link-card'
import TemplateShell from '../_shared/TemplateShell'
import TemplateDirector from '../_shared/TemplateDirector'
import IndexRail from '../_shared/IndexRail'
import { buildGridCss, proseHeadingScale, HEADER_TITLELESS } from '../_shared/templateGrid'
import { buildSnsLinks, countPublished, safeThemeColor, visibleSectionList, type TemplateLayoutProps } from '../_shared/types'

/**
 * 매거진 — 좌측 고정 목차 + 촘촘한 작품, 기사처럼 읽는 판.
 *
 * 이 템플릿은 한 번 폐기됐다가 되살아났다. 폐기 사유는 "클래식과 그리드가 같아서 스킨으로만
 * 보인다"였고, 이번엔 **그리드까지 다르게 가져갈 수 있게 되어**(2026-08-12 사장님 허용)
 * 고를 이유가 생겼다: 넓은 화면에서 4열까지 촘촘해지고 왼쪽에 목차가 붙는다.
 *
 * ⚠ 열을 4로 올리는 건 **xxl(1536) 이상**에서만이다. 레일(1280~)과 4열을 같은 폭에서 켰더니
 *   1440 화면에서 카드가 266px 까지 떨어졌다(실측) — 무엇을 지었는지 안 읽히는 크기다.
 *   4열을 xxl 로 미루면 같은 화면이 3열 372px 가 된다. 예전에 레일이 반려된 사유가 정확히
 *   '카드가 작아진다'였으므로 이 선을 넘기지 말 것.
 * ⚠ 레일이 켜지는 폭에서는 우측 점 레일(ScrollSpyNav)을 반드시 숨긴다 — 안 그러면 섹션 이동
 *   수단이 두 줄로 선다. 반대로 그 아래 폭에서는 점 레일이 유일한 수단이라 살려 둔다.
 * ⚠ 4열이라 `[SIZE:3]` 스팬을 살려도 안전하다(3 ≤ 4). 크리에이터가 키워 둔 카드가 그대로 산다.
 */
export default function MagazineLayout(props: TemplateLayoutProps) {
  const {
    creatorName, isOwner, profile, profileData, snsSettings,
    themeBgEffect, sections, projects, wipLogs, recommendedCreators,
  } = props

  const displayName = profile.display_name || profile.creator_name
  const themeColor = safeThemeColor(profileData.theme_bg_color)
  const snsLinks = buildSnsLinks(profileData, snsSettings)
  const publishedCount = countPublished(projects)
  const railSections = visibleSectionList(sections, isOwner)

  const css = `
    /* ══ 성격: 인쇄물 ════════════════════════════════════════════════════════
       종이를 크림으로 눕히고 잉크를 순검정 대신 짙은 갈먹으로 쓴다 — 화면이 아니라
       '인쇄된 지면'으로 읽히게 하는 가장 싼 방법이다.
       ⚠ 세리프는 시스템 스택만 쓴다(자체 호스팅 세리프가 없고 Google Fonts 는 CSP 차단).
         한글에는 걸지 않는다 — 시스템 한글 세리프(바탕/궁서)는 폴백이 제각각이고 낡아 보인다.
         그래서 **장 번호·라벨 같은 라틴/숫자에만** 걸어 인쇄물의 냄새만 얹는다.

       ⚠ 다크 팔레트(:root.dark)는 두지 않는다 — 이 사이트는 라이트 전용이다(ThemeProvider 가
         마운트마다 'dark' 클래스를 제거한다). 예전 :root.dark 블록은 한 번도 실행된 적이 없다. */
    .mz-root {
      --mz-paper: #FBF9F4;
      --mz-ink: #1A1712;
      --mz-serif: Georgia, 'Iowan Old Style', 'Times New Roman', serif;
      --mz-soft: color-mix(in oklch, var(--mz-ink) 62%, var(--mz-paper));
      --mz-faint: color-mix(in oklch, var(--mz-ink) 42%, var(--mz-paper));
      --mz-hair: color-mix(in oklch, var(--mz-ink) 13%, var(--mz-paper));
      --mz-hair-strong: color-mix(in oklch, var(--mz-ink) 26%, var(--mz-paper));
      --mz-accent: var(--bc-theme-strong, #1E2022);
      /* ⚠ 틴트는 원색(--bc-theme)이 아니라 accent 에서 파생한다 — 원색으로 섞으면 테마가
         흰색·파스텔인 크리에이터에게 면이 종이와 구별되지 않아 장식이 통째로 사라진다. */
      --mz-tint: color-mix(in oklch, var(--mz-accent) 7%, var(--mz-paper));
      --mz-tint-strong: color-mix(in oklch, var(--mz-accent) 15%, var(--mz-paper));
    }
    .mz-sheet { background: var(--mz-paper); color: var(--mz-ink); box-shadow: 0 -10px 40px rgba(0,0,0,0.15); }
    .mz-strip { background: linear-gradient(to top, rgba(0,0,0,0.55), rgba(0,0,0,0.15)); backdrop-filter: blur(2px); }
    /* 라벨을 세리프 스몰캡스 느낌으로 — 인쇄물의 '난외 표기' */
    .mz-label {
      font-family: var(--mz-serif);
      font-size: 11px; font-weight: 700; font-style: italic;
      letter-spacing: 0.14em; text-transform: uppercase; color: var(--mz-faint);
    }
    .mz-name { font-size: clamp(1.7rem, 2.5vw, 2.5rem); font-weight: 800; letter-spacing: -0.03em; line-height: 1.08; }
    .mz-about { font-size: clamp(1rem, 1.25vw, 1.25rem); line-height: 1.7; letter-spacing: -0.012em; color: var(--mz-ink); white-space: pre-line; max-width: 58ch; }
    .mz-about-block { border-left: 3px solid var(--mz-accent); padding-left: 1.4rem; }

    /* ⚠ 소유자 아바타 크기 강제 — AvatarUploadButton 이 w-32/md:w-40(최대 160px)을 하드코딩해
       방문자(56px)와 소유자만 크기가 달라진다. 특이도 (0,2,0) 이라 !important 없이 이긴다.
       ⚠ 클래스 토큰 하나에 매이지 않도록 구조 셀렉터를 같이 건다(래퍼 div > 크기 div). */
    .mz-avatar [class~="w-32"],
    .mz-avatar > div > div { width: 56px; height: 56px; border-width: 2px; box-shadow: none; }

    /* 레일이 켜지는 폭에서만 우측 점 레일을 숨긴다.
       ⚠ 공유 컴포넌트에 표식을 심지 않기 위해 클래스 토큰 조합으로만 특정한다(ScrollSpyNav
         루트만 갖는 조합: 우측 고정 + z-100 + 세로 배치). */
    @media (min-width: 1280px) {
      .mz-root [class~="z-[100]"][class~="right-4"][class~="flex-col"] { display: none; }
    }

    /* 장(章) 조판 — 번호가 제목 앞 칩으로 붙고, 제목 오른쪽으로 괘선이 뻗는다.
       ⚠ 괘선은 헤더 래퍼의 ::after 를 두 번째 플렉스 아이템으로 쓰는 방식이다(래퍼가
         flex + justify-between 인데 자식이 하나뿐이라 성립). 헤더에 자식이 하나 더 생기면 깨진다. */
    #portfolio-start { counter-reset: mz-section; }
    #portfolio-start [id^="section-"] { margin-top: 4rem; padding-top: 2rem; border-top: 1px solid var(--mz-hair); }
    #portfolio-start [id^="section-"]:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
    #portfolio-start [class~="group/header"] { margin-bottom: 1.75rem !important; }
    #portfolio-start [class~="group/header"]::after {
      content: ''; flex: 1 1 auto; min-width: 1.5rem; height: 1px;
      margin-left: 1.25rem; background: var(--mz-hair-strong);
    }
    /* 제목을 숨긴 섹션에서는 이 괘선이 '제목 없는 밑줄' 한 줄로 떠 버린다 — 장식만 남기지 않는다 */
    ${HEADER_TITLELESS} { margin-bottom: 0 !important; }
    ${HEADER_TITLELESS}::after { display: none; }
    #portfolio-start [class~="group/header"] h2 {
      font-size: 22px; font-weight: 700; letter-spacing: -0.02em; color: var(--mz-ink);
      line-height: 1.3; counter-increment: mz-section;
    }
    @media (min-width: 1280px) { #portfolio-start [class~="group/header"] h2 { font-size: 28px; } }
    /* ⚠ 카운터를 섹션이 아니라 '제목'에 건다 — 제목을 숨긴 섹션에서도 섹션 카운터는 증가해
       방문자 화면에 01, 03 처럼 번호가 튄다. 제목에 걸면 보이는 것만 세므로 항상 연속한다. */
    /* 장 번호 — 인쇄물의 챕터 넘버. 칩(둥근 배경) 대신 **세리프 이탤릭 숫자**로 세운다.
       칩은 웹앱 문법이고, 이 템플릿은 지면이라 숫자 자체가 장식이어야 한다. */
    #portfolio-start [class~="group/header"] h2::before {
      content: counter(mz-section, decimal-leading-zero);
      display: inline-block; margin-right: 0.5em;
      font-family: var(--mz-serif); font-style: italic;
      font-size: 0.72em; font-weight: 400; letter-spacing: 0;
      font-variant-numeric: tabular-nums; color: var(--mz-accent); opacity: 0.75;
    }
    #portfolio-start [class~="group/header"] h2 > span[aria-hidden] { display: none; }

    /* 액자 — 헤어라인. 카드가 촘촘해 그림자를 넣으면 지면이 지저분해진다.
       ⚠ transition-property 를 좁혀야 디렉터의 스크럽 transform 과 CSS 전환이 안 싸운다. */
    #portfolio-start div[style*="card-corner-radius"].overflow-hidden {
      border: 1px solid var(--mz-hair);
      transition-property: border-color, box-shadow; transition-duration: 0.35s;
    }
    #portfolio-start div[style*="card-corner-radius"].overflow-hidden:hover {
      border-color: var(--mz-hair-strong); box-shadow: 0 14px 32px -20px rgba(0,0,0,0.45);
    }

    ${buildGridCss({ cols: { base: 1, sm: 2, lg: 3, xxl: 4 }, neutralizeSpans: false })}

    /* 장 표제가 22~28px 로 이미 크다 — 유저 소제목은 그 바로 위 한 단까지만 */
    ${proseHeadingScale(36, 28, 22)}
  `

  const cover = (
    <header className="mz-cover relative w-full h-[34svh] min-h-[220px] md:h-[38svh] md:min-h-[280px] overflow-hidden group">
      <Image unoptimized fill sizes="100vw" src={profileData.banner_url || '/default_banner.png'} alt="" className="mz-cover-image absolute inset-0 w-full h-full object-cover" />
      <div className="absolute inset-0 z-10 pointer-events-none bg-gradient-to-t from-black/70 via-black/10 to-black/25" />

      {isOwner && (
        <div className="absolute top-24 right-5 md:right-8 z-30 flex flex-col gap-3 items-end">
          <Link href="/dashboard/settings" className="text-white/85 hover:text-white text-[10px] font-bold uppercase tracking-[0.2em] border-b border-white/30 hover:border-white pb-0.5 transition-colors">
            설정
          </Link>
          <div className="flex items-center gap-2">
            <ThemeEffectEditor creatorName={creatorName} currentEffect={themeBgEffect} />
            <ThemeColorEditor creatorName={creatorName} currentThemeColor={themeColor} currentThemeEffect={themeBgEffect} />
          </div>
          <div className="opacity-0 group-hover:opacity-100 transition-opacity">
            <BannerUploadButton creatorName={creatorName} currentBanner={profileData.banner_url || ''} />
          </div>
        </div>
      )}

      {/* ⚠ `hidden sm:block` 금지 — 모바일에서 Peers 가 사라지고, 숨겨진 배지가 자기 rect(0)를
          '히어로 밖'으로 오판해 소유자의 저장된 위치를 DB에서 지운다(_shared/types.ts 의 Peers 배지 규칙에 상세).
          여기서는 하단 발행정보 띠(h-11/12) 위로 올려 놓는다. */}
      {recommendedCreators?.length > 0 && (
        <div className="absolute left-4 bottom-14 z-20 sm:static sm:left-auto sm:bottom-auto sm:z-auto">
          <DraggablePeersBadge
            creatorName={creatorName} recommendedCreators={recommendedCreators} isOwner={isOwner}
            initialX={snsSettings.peers_badge_x || 0} initialY={snsSettings.peers_badge_y || 0}
          />
        </div>
      )}

      {/* 표지 하단 발행정보 띠 */}
      <div className="mz-strip absolute inset-x-0 bottom-0 z-20 border-t border-white/20">
        <div className="mx-auto max-w-[2000px] px-4 sm:px-6 lg:px-8 h-11 md:h-12 flex items-center gap-3">
          <span className="text-[10px] md:text-[11px] font-bold uppercase tracking-[0.22em] text-white/90 shrink-0">Portfolio</span>
          <span className="ml-auto flex items-center gap-3 md:gap-4 shrink-0">
            {publishedCount > 0 && (
              <>
                <span className="text-[10px] md:text-[11px] font-bold uppercase tracking-[0.18em] text-white/80 tabular-nums">{publishedCount} Works</span>
                <span className="w-px h-3 bg-white/25" aria-hidden />
              </>
            )}
            <span className="text-[10px] md:text-[11px] font-medium tracking-[0.14em] text-white/60">@{profile.creator_name}</span>
          </span>
        </div>
      </div>
    </header>
  )

  return (
    <TemplateShell
      scopeClass="mz-root"
      props={props}
      css={css}
      radius="10px"
      sheetClass="mz-sheet"
      bannerHeight={{ desktop: 300, mobile: 240 }}
      director={<TemplateDirector coverSelector=".mz-cover" coverImageSelector=".mz-cover-image" introSelectors={['.mz-intro']} />}
      cover={cover}
    >
      {/* ⚠ lg 에서만 여백을 80px 로 넓히고 xl 에서 다시 32px 로 되돌린다 — 우측 점 레일 때문이다.
          레일은 xl(1280) 이상에서만 꺼지므로(좌측 목차가 그 역할을 대신한다), 그 아래 1024~1279
          구간에서는 레일이 살아 있어 32px 여백으로는 작품 위에 얹힌다(실측 24px 겹침).
          xl 부터는 레일이 없으니 여백을 도로 좁혀 좌측 목차 + 작품에 폭을 다 준다. */}
      <div className="mx-auto w-full max-w-[2000px] px-4 sm:px-6 lg:px-20 xl:px-8">
        {/* 마스트헤드 — 겹줄 + 제호 + 판권 줄 */}
        <div className="pt-7 md:pt-9 pb-6 md:pb-8">
          <div className="relative" aria-hidden>
            <div className="h-px w-full" style={{ backgroundColor: 'var(--mz-hair)' }} />
            <div className="absolute left-0 -top-[1px] h-[3px] w-16 rounded-full" style={{ backgroundColor: 'var(--mz-accent)' }} />
          </div>

          <div className="mt-5 md:mt-6 grid grid-cols-1 lg:grid-cols-12 gap-x-10 xl:gap-x-14 gap-y-6 items-start">
            <div className={`mz-intro min-w-0 flex items-center gap-4 ${profileData.about_text ? 'lg:col-span-5' : 'lg:col-span-12'}`}>
              <div className="mz-avatar shrink-0">
                {isOwner ? (
                  <AvatarUploadButton creatorName={creatorName} currentAvatar={profile.avatar_url || ''} />
                ) : (
                  <div className="w-14 h-14 rounded-full overflow-hidden bg-neutral-200 border border-black/10 dark:border-white/15">
                    <Image unoptimized width={56} height={56} src={profile.avatar_url || '/default_avatar.png'} alt={displayName} className="w-full h-full object-cover" />
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <h1 className="mz-name break-keep">{displayName}</h1>
                <div className="mt-1.5 flex items-center gap-2.5 text-[13px] font-medium min-w-0" style={{ color: 'var(--mz-soft)' }}>
                  <span>@{profile.creator_name}</span>
                  <span className="w-[3px] h-[3px] rounded-full shrink-0" style={{ background: 'var(--mz-faint)' }} aria-hidden />
                  <span className="truncate">{profileData.headline || 'Minecraft Level Designer'}</span>
                </div>
              </div>
            </div>

            {profileData.about_text && (
              <div className="mz-intro lg:col-span-7 min-w-0">
                <div className="mz-label mb-2.5">About</div>
                <div className="mz-about-block">
                  <p className="mz-about">{profileData.about_text}</p>
                </div>
              </div>
            )}
          </div>

          {/* 판권 줄 — 균등 그리드로 폭 전체에 고루 편다.
              ⚠ flex + ml-auto 로 두면 항목이 왼쪽에 뭉치고 링크만 오른쪽 끝으로 날아가
                가운데에 거대한 구멍이 생긴다(2000px 에서 1475px 실측). */}
          <div className="mz-intro mt-6 md:mt-7 pt-4 border-t grid grid-cols-2 md:grid-cols-3 gap-x-8 gap-y-4" style={{ borderColor: 'var(--mz-hair)' }}>
            {profileData.contact_email && (
              <div className="min-w-0">
                <div className="mz-label">Contact</div>
                <div className="mt-1.5 text-[13px] font-semibold truncate">{profileData.contact_email}</div>
              </div>
            )}
            {(profile.discord_username || profile.discord_id) && (
              <div className="min-w-0">
                <div className="mz-label">Discord</div>
                <div className="mt-1.5 text-[13px] font-semibold truncate">{profile.discord_username || profile.discord_id}</div>
              </div>
            )}
            {snsLinks.length > 0 && (
              <div className="min-w-0 md:text-right">
                <div className="mz-label">Links</div>
                <ul className="mt-1.5 flex flex-wrap md:justify-end items-center gap-x-4 gap-y-2">
                  {snsLinks.map((s) => (
                    <li key={s.key}>
                      <PreviewLinkCard href={s.href} asChild>
                        <Link href={s.href} target="_blank" className="text-[11px] font-bold uppercase tracking-[0.14em] border-b transition-colors"
                          style={{ color: 'var(--mz-soft)', borderColor: 'var(--mz-hair-strong)' }}>
                          {s.label}
                        </Link>
                      </PreviewLinkCard>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>

        {/* 본문 — 좌측 목차 레일 + 작품.
            ⚠ main 에 min-w-0 이 반드시 있어야 한다. 그리드 자식의 기본 min-width 는 auto 라
              안쪽 그리드가 넓어지면 컬럼이 밀려 가로 스크롤이 생긴다. */}
        <div
          className="border-t grid grid-cols-1 xl:grid-cols-[13rem_minmax(0,1fr)] 2xl:grid-cols-[15rem_minmax(0,1fr)] xl:gap-x-10 2xl:gap-x-12"
          style={{ borderColor: 'var(--mz-hair)' }}
        >
          <aside className="hidden xl:block pt-10">
            <IndexRail
              name={displayName}
              handle={profile.creator_name}
              sections={railSections}
              vars={{ ink: '--mz-ink', soft: '--mz-soft', faint: '--mz-faint', hair: '--mz-hair', accent: '--mz-accent', tint: '--mz-tint' }}
            />
          </aside>

          <main id="portfolio-start" className="min-w-0 w-full pt-9 md:pt-10 pb-24 scroll-mt-28">
            <DraggablePortfolio
              creatorId={profile.id}
              creatorName={creatorName}
              initialSections={sections}
              initialProjects={projects}
              initialWipLogs={wipLogs}
              isOwner={isOwner}
            />
          </main>
        </div>
      </div>
    </TemplateShell>
  )
}
