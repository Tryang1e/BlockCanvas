import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight, Blocks, BookOpen, Compass, Grid2X2, MessageCircle, ShieldCheck, Terminal } from 'lucide-react'
import { WIKI_CATEGORIES, WIKI_PAGES, findWikiPage, wikiHref } from '@/lib/wiki/catalog'
import { getWikiDocument } from '@/lib/wiki/content'
import WikiArticle from '@/components/wiki/WikiArticle'
import styles from '@/components/wiki/Wiki.module.css'

type Props = { params: Promise<{ slug?: string[] }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const slug = (await params).slug?.join('/') ?? ''
  const page = findWikiPage(slug)
  const title = page ? `${page.title} | BlockCanvas 위키` : 'BlockCanvas 위키 | 이용 가이드'
  const description = page?.description ?? '회원가입부터 건축 공간 관리, 작품 공개까지. BlockCanvas의 현재 화면에 맞춘 이용 가이드입니다.'
  return { title, description, alternates: { canonical: `https://craftopia.work${wikiHref(slug)}` }, openGraph: { title, description, url: `https://craftopia.work${wikiHref(slug)}` } }
}

const ICONS = { 'getting-started': Compass, building: Blocks, website: Grid2X2, account: ShieldCheck, community: MessageCircle, reference: Terminal }

const SCREEN_GUIDES = [
  { slug: 'getting-started/signup', tour: 'signup', title: '회원가입과 로그인', description: 'Discord·이메일 가입부터 내 계정 연결까지.', image: 'guide-login-form', width: 425, height: 390 },
  { slug: 'website/dashboard', tour: 'dashboard', title: '내 대시보드', description: '활동, 계정과 건축 관리 메뉴 찾기.', image: 'guide-dashboard-shortcuts', width: 965, height: 90 },
  { slug: 'building/plots', tour: 'plots', title: '플롯 찾기', description: '좌표를 고르고 위치와 멤버 확인하기.', image: 'guide-plot-list', width: 200, height: 350 },
  { slug: 'building/schematics', tour: 'schematic-selection', title: '스키매틱 정리', description: '파일 여러 개를 선택하고 폴더로 옮기기.', image: 'guide-schematic-selected', width: 1209, height: 264 },
  { slug: 'building/world-cloud', tour: 'world-navigation', title: '월드 관리', description: '친구 초대, 환경 설정과 백업 찾아가기.', image: 'guide-world-overview', width: 905, height: 462 },
  { slug: 'account/profile', tour: 'profile-save', title: '프로필 바꾸기', description: '소개와 디자인을 바꾸고 변경사항 저장하기.', image: 'profile-save', width: 360, height: 70 },
  { slug: 'website/explore', tour: 'explore', title: '크리에이터 탐색', description: '작품을 검색하고 포트폴리오 둘러보기.', image: 'guide-explore', width: 1169, height: 254 },
  { slug: 'website/blueprints', tour: 'gallery', title: '블루프린트 받기', description: '공개 도면을 찾아 다운로드하거나 보관하기.', image: 'guide-gallery', width: 1103, height: 332 },
] as const

export default async function WikiPage({ params }: Props) {
  const slug = (await params).slug?.join('/') ?? ''
  if (slug) {
    const document = await getWikiDocument(slug)
    if (!document) notFound()
    return <WikiArticle document={document} />
  }
  return <div id="wiki-content" className={styles.home}>
    <header className={styles.hero}><div><span className={styles.eyebrow}><BookOpen size={15} />이용 안내</span><h1>BlockCanvas 위키</h1><p>처음 접속하는 방법부터 월드 백업까지.<br />궁금한 기능을 검색하거나 아래에서 골라보세요.</p></div></header>
    <section className={styles.startSection} aria-labelledby="wiki-start-title"><div className={styles.sectionHeading}><h2 id="wiki-start-title">처음 오셨나요?</h2><Link href="/wiki/getting-started">시작 순서 보기 <ArrowRight size={14} /></Link></div>
      <div className={styles.startSteps}>{[
        { title: '계정 만들기', detail: 'Discord·이메일로 회원가입', href: '/wiki/getting-started/signup' },
        { title: '내 계정 연결하기', detail: 'Minecraft · Discord 연결', href: '/wiki/getting-started/account-linking' },
        { title: '건축 시작하기', detail: '내게 맞는 건축 공간 찾기', href: '/wiki/building' },
      ].map((step, index) => <Link key={step.href} href={step.href}><span className={styles.stepNumber}>0{index + 1}</span><span><strong>{step.title}</strong><small>{step.detail}</small></span><ArrowRight size={16} /></Link>)}</div>
    </section>
    <section className={styles.screenSection} aria-labelledby="wiki-screen-title">
      <div className={styles.sectionHeading}><h2 id="wiki-screen-title">화면으로 따라하기</h2></div>
      <p className={styles.screenIntro}>실제 사이트 화면에서 누를 곳을 확인하세요. 단계별 화면 안내와 짧은 애니메이션으로 작업 순서를 살펴볼 수 있습니다.</p>
      <ul className={styles.screenList}>
        {SCREEN_GUIDES.map((guide) => <li key={guide.slug}>
          <Link href={`${wikiHref(guide.slug)}#guide-${guide.tour}`} className={styles.screenLink}>
            <div className={styles.screenCopy}><h3>{guide.title}</h3><p>{guide.description}</p><ArrowRight size={17} aria-hidden="true" /></div>
            <span className={styles.screenPreview}>
              {/* eslint-disable-next-line @next/next/no-img-element -- Pre-sized local WebP previews use native lazy loading. */}
              <img src={`/wiki/screenshots/${guide.image}.webp`} alt="" width={guide.width} height={guide.height} loading="lazy" decoding="async" />
            </span>
          </Link>
        </li>)}
      </ul>
    </section>
    <section className={styles.quickSection} aria-labelledby="wiki-popular-title"><h2 id="wiki-popular-title">바로 찾는 이용 안내</h2><div>{['building/world-cloud', 'building/schematics', 'account/profile', 'community/help'].map((slug) => { const page = findWikiPage(slug)!; return <Link key={slug} href={wikiHref(slug)}>{page.title}<ArrowRight size={14} /></Link> })}</div></section>
    <section aria-labelledby="wiki-all-title"><div className={styles.sectionHeading}><h2 id="wiki-all-title">주제별 이용 가이드</h2><span>{WIKI_PAGES.length}개의 문서</span></div><div className={styles.categoryGrid}>{WIKI_CATEGORIES.map((category) => { const Icon = ICONS[category.id]; return <section key={category.id} className={styles.categoryCard}><div className={styles.categoryHeading}><Icon size={23} strokeWidth={1.5} /><h3>{category.title}</h3></div><p>{category.description}</p><ul>{WIKI_PAGES.filter((page) => page.category === category.id).map((page) => <li key={page.slug}><Link href={wikiHref(page.slug)}>{page.title}<ArrowRight size={13} /></Link></li>)}</ul></section> })}</div></section>
    <div className={styles.homeHelp}><MessageCircle size={22} /><div><h2>도움이 더 필요한가요?</h2><p>문제 해결 방법을 확인하고, 필요한 내용을 담아 문의해 주세요.</p></div><Link href="/wiki/community/help">문의 방법 보기 <ArrowRight size={16} /></Link></div>
  </div>
}
