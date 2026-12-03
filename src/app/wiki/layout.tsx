import Image from 'next/image'
import Link from 'next/link'
import { ArrowUpRight, BookOpen } from 'lucide-react'
import WikiNavigation, { WikiNavLinks } from '@/components/wiki/WikiNavigation'
import WikiSearch from '@/components/wiki/WikiSearch'
import { getWikiSearchEntries } from '@/lib/wiki/content'
import styles from '@/components/wiki/Wiki.module.css'

export default async function WikiLayout({ children }: { children: React.ReactNode }) {
  const entries = await getWikiSearchEntries()
  return <div className={styles.wiki}>
    <a href="#wiki-content" className={styles.skipLink}>본문으로 바로가기</a>
    <header className={styles.header}>
      <div className={styles.brandGroup}><WikiNavigation /><Link href="/" className={styles.brand}><Image src="/logo_icon.png" alt="BlockCanvas" width={29} height={35} /><Image src="/logo_text.png" alt="BLOCK CANVAS" width={135} height={17} className={styles.wordmark} /></Link><Link href="/wiki" className={styles.brandLabel}>이용 가이드</Link></div>
      <WikiSearch entries={entries} />
      <nav className={styles.headerLinks} aria-label="사이트 바로가기"><Link href="/explore">크리에이터 탐색</Link><Link href="/gallery">블루프린트</Link><Link href="/">사이트 홈 <ArrowUpRight size={14} /></Link></nav>
    </header>
    <div className={styles.layout}>
      <aside className={styles.sidebar}><div className={styles.sidebarCaption}><BookOpen size={14} />BLOCKCANVAS WIKI</div><WikiNavLinks /></aside>
      <main className={styles.main}>{children}<footer className={styles.footer}><span>BlockCanvas 이용 가이드</span><div><Link href="/terms">이용약관</Link><Link href="/privacy">개인정보처리방침</Link></div></footer></main>
    </div>
  </div>
}
