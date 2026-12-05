import Link from 'next/link'
import Markdown from 'react-markdown'
import { Children, isValidElement, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ChevronRight, Hash, MessageCircle } from 'lucide-react'
import { WIKI_CATEGORIES, WIKI_PAGES, wikiHref } from '@/lib/wiki/catalog'
import type { getWikiDocument } from '@/lib/wiki/content'
import WikiCopyButton from './WikiCopyButton'
import WikiFigure from './WikiFigure'
import WikiScreenTour from './WikiScreenTour'
import { WIKI_TOURS, WIKI_TOUR_PLACEMENTS } from '@/lib/wiki/tours'
import styles from './Wiki.module.css'

function plainText(children: ReactNode): string {
  return Children.toArray(children).map((child) => typeof child === 'string' || typeof child === 'number' ? String(child) : isValidElement<{ children?: ReactNode }>(child) ? plainText(child.props.children) : '').join('')
}

export default function WikiArticle({ document }: { document: NonNullable<Awaited<ReturnType<typeof getWikiDocument>>> }) {
  const category = WIKI_CATEGORIES.find((item) => item.id === document.category)!
  const index = WIKI_PAGES.findIndex((item) => item.slug === document.slug)
  const previous = WIKI_PAGES[index - 1]
  const next = WIKI_PAGES[index + 1]
  const tours = WIKI_TOUR_PLACEMENTS[document.slug] ?? []
  const toc = <nav aria-label="이 문서의 목차">{document.headings.map((heading) => <a key={heading.id} href={`#${heading.id}`} data-level={heading.level}>{heading.text}</a>)}</nav>

  return <div className={styles.articleLayout}>
    <article id="wiki-content" className={styles.article}>
      <div className={styles.breadcrumb}><Link href="/wiki">이용 가이드</Link><ChevronRight size={13} /><span>{category.title}</span></div>
      <header className={styles.articleHeader}><h1>{document.title}</h1><p>{document.description}</p></header>
      {document.headings.length > 0 && <details className={styles.mobileToc}><summary>이 문서에서 다루는 내용</summary>{toc}</details>}
      <div className={styles.prose}>
        <Markdown skipHtml components={{
          a: ({ href, children }) => href?.startsWith('/') && !href.startsWith('//') ? <Link href={href}>{children}</Link> : <a href={href} rel={href?.startsWith('http') ? 'noopener noreferrer' : undefined}>{children}</a>,
          p: ({ node, children }) => {
            const content = node?.children.filter((child) => child.type !== 'text' || child.value.trim())
            const image = content?.length === 1 && content[0].type === 'element' && content[0].tagName === 'img' ? content[0] : null
            const src = image?.properties.src
            // A figure replaces its whole Markdown paragraph; inline images stay phrasing content.
            if (typeof src === 'string' && (src.startsWith('/wiki/screenshots/') || src.startsWith('/wiki/diagrams/'))) {
              return <WikiFigure src={src} alt={typeof image?.properties.alt === 'string' ? image.properties.alt : ''} title={typeof image?.properties.title === 'string' ? image.properties.title : undefined} />
            }
            return <p>{children}</p>
          },
          img: ({ src, alt, title }) => (
            // Markdown images have varying intrinsic sizes, so preserve their natural aspect ratios.
            // eslint-disable-next-line @next/next/no-img-element
            <img className={styles.inlineImage} src={typeof src === 'string' ? src : undefined} alt={alt || ''} title={title} loading="lazy" decoding="async" />
          ),
          h2: ({ node, children }) => <>
            <h2 id={`section-${node?.position?.start.line}`}><a href={`#section-${node?.position?.start.line}`}>{children}<Hash size={16} aria-hidden="true" /></a></h2>
            {tours.filter((placement) => placement.heading === plainText(children)).map(({ tourId }) => <WikiScreenTour key={tourId} tour={WIKI_TOURS[tourId]} />)}
          </>,
          h3: ({ node, children }) => <h3 id={`section-${node?.position?.start.line}`}>{children}</h3>,
          pre: ({ children }) => <div className={styles.codeBlock}><WikiCopyButton text={plainText(children)} /><pre>{children}</pre></div>,
        }}>{document.markdown}</Markdown>
      </div>
      <div className={styles.articleHelp}><MessageCircle size={19} /><div><strong>설명대로 진행해도 해결되지 않나요?</strong><p>문의할 때 함께 보내면 좋은 정보와 문의 방법을 안내합니다.</p></div><Link href="/wiki/community/help">도움 받기 <ArrowRight size={15} /></Link></div>
      <nav className={styles.pageNavigation} aria-label="이전 다음 문서">
        {previous ? <Link href={wikiHref(previous.slug)}><ArrowLeft size={17} /><span><small>이전 문서</small><strong>{previous.title}</strong></span></Link> : <span />}
        {next && <Link href={wikiHref(next.slug)}><span><small>다음 문서</small><strong>{next.title}</strong></span><ArrowRight size={17} /></Link>}
      </nav>
    </article>
    <aside className={styles.toc}><p>이 문서의 목차</p>{toc}<Link className={styles.tocHelp} href="/wiki/community/help">문제 해결과 문의 <ArrowUpRightIcon /></Link></aside>
  </div>
}

function ArrowUpRightIcon() { return <ArrowRight size={13} style={{ transform: 'rotate(-45deg)' }} /> }
