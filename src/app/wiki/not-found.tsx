import Link from 'next/link'
import { BookOpen, ArrowRight } from 'lucide-react'
import styles from '@/components/wiki/Wiki.module.css'

export default function WikiNotFound() {
  return <div id="wiki-content" className={styles.notFound}><BookOpen size={32} strokeWidth={1.5} /><h1>문서를 찾을 수 없습니다.</h1><p>주소가 바뀌었거나 존재하지 않는 문서입니다.<br />위키 검색이나 주제별 메뉴에서 필요한 안내를 찾아보세요.</p><Link href="/wiki">위키 홈으로 <ArrowRight size={16} /></Link></div>
}
