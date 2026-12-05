import Link from './CreatorSiteLink'
import { ArrowUpRight, Boxes, FolderKanban, Globe, Link2, Mail, ShieldCheck } from 'lucide-react'
import { canManagePortfolio, roleLabel } from '@/lib/roles'
import styles from './DashboardOverview.module.css'

export default function DashboardOverviewIntro({ name, role, readOnly = false }: {
  name: string
  role: string
  readOnly?: boolean
}) {
  const creator = canManagePortfolio(role)
  const shortcuts = creator ? [
    { href: '/dashboard/projects', title: '게시물 관리', detail: '작품 등록과 수정', icon: FolderKanban },
    { href: '/dashboard/portfolio', title: '포트폴리오', detail: '내 페이지 구성', icon: Globe },
    { href: '/minecraft', title: '건축 서버', detail: '월드와 건축 관리', icon: Boxes },
    { href: '/dashboard/messages', title: '메시지', detail: '문의와 알림 확인', icon: Mail },
  ] : [
    { href: '/minecraft', title: '건축 서버', detail: '월드와 건축 관리', icon: Boxes },
    { href: '/dashboard/messages', title: '메시지', detail: '문의와 알림 확인', icon: Mail },
    { href: '/dashboard/connections', title: '계정 연동', detail: '마인크래프트 · Discord', icon: Link2 },
    { href: '/dashboard/account', title: '계정과 보안', detail: '로그인과 인증 관리', icon: ShieldCheck },
  ]

  return (
    <div className={styles.intro}>
      <div className={styles.welcome}>
        <div>
          <p className={styles.eyebrow}>MY WORKSPACE <span>/</span> {roleLabel(role)}</p>
          <h1>{readOnly ? `${name}님의 대시보드` : `반가워요, ${name}님`}<span>.</span></h1>
          <p className={styles.description}>{creator ? '작품과 포트폴리오, 오늘의 활동을 한곳에서 관리하세요.' : '오늘의 활동과 계정 상태를 확인하고, 하던 작업을 이어가세요.'}</p>
        </div>
        <span className={styles.workspaceTag}>{readOnly ? '다른 사용자 화면' : '나의 작업 공간'}</span>
      </div>
      <nav className={styles.shortcuts} aria-label="대시보드 바로가기">
        {shortcuts.map(({ href, title, detail, icon: Icon }) => (
          <Link href={href} key={href} className={styles.shortcut} prefetch={false}>
            <Icon size={20} strokeWidth={1.65} aria-hidden="true" />
            <span><strong>{title}</strong><small>{detail}</small></span>
            <ArrowUpRight size={15} className={styles.shortcutArrow} aria-hidden="true" />
          </Link>
        ))}
      </nav>
    </div>
  )
}
