import {
  LayoutDashboard,
  UserCheck,
  Ban,
  KeyRound,
  Coins,
  Gift,
  ReceiptText,
  Globe2,
  Gavel,
  Gauge,
  FileText,
  Tags,
  Blocks,
  LayoutGrid,
  LayoutTemplate,
  Megaphone,
  Inbox,
  Mail,
  ScrollText,
  Activity,
  Settings,
  FileCheck2,
  Webhook,
  Network,
  type LucideIcon,
} from 'lucide-react'

// 어드민 내비게이션 정보구조(IA)의 단일 출처. 사이드바(데스크톱/모바일)가 공유한다.
//   super=true 항목은 최종 관리자(admin)만 노출 — 매니저(staff)에겐 숨김.
//   접근 게이트 자체는 각 페이지 서버 가드가 재검증하므로 여기선 "표시 여부"만 담당한다.
//   ⚠ super=true 를 새로 달면 해당 page.tsx 에도 isSuperAdmin redirect 를 반드시 함께 넣을 것
//     (숨기기만 하면 URL 직접 입력으로 들어온다). 현재 super 항목 8개 모두 페이지 가드가 있다.

export type AdminNavItem = {
  href: string
  label: string
  icon: LucideIcon
  /** 최종 관리자 전용(매니저에게 숨김) */
  super?: boolean
}

export type AdminNavGroup = {
  label: string
  items: AdminNavItem[]
}

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    label: '회원 관리',
    items: [
      { href: '/adminpage', label: '대시보드 · 회원', icon: LayoutDashboard },
      { href: '/adminpage/members', label: '회원 현황 (인증·2FA)', icon: UserCheck },
      { href: '/adminpage/blocklist', label: '접근 차단 목록', icon: Ban },
      { href: '/adminpage/password-reset', label: '비밀번호 초기화', icon: KeyRound, super: true },
    ],
  },
  {
    label: '서버 · 경제',
    items: [
      { href: '/adminpage/economy', label: '경제 관리', icon: Coins },
      { href: '/adminpage/grants', label: '지급 · 선물', icon: Gift, super: true },
      { href: '/adminpage/settlements', label: '결제 정산', icon: ReceiptText, super: true },
      { href: '/adminpage/worlds', label: '월드 콘솔', icon: Globe2 },
      { href: '/adminpage/project-server', label: '프로젝트 서버 멤버', icon: Network },
      { href: '/adminpage/plots', label: '플롯 경매 감독', icon: Gavel },
      { href: '/adminpage/transfers', label: '전송 스로틀 모니터', icon: Gauge, super: true },
    ],
  },
  {
    label: '웹 · 콘텐츠 · 소통',
    items: [
      { href: '/adminpage/projects', label: '게시물 관리', icon: FileText },
      { href: '/adminpage/categories', label: '카테고리 마스터', icon: Tags, super: true },
      { href: '/adminpage/blueprints', label: '블루프린트 신고', icon: Blocks },
      { href: '/adminpage/blueprints/catalog', label: '블루프린트 카탈로그', icon: LayoutGrid },
      { href: '/adminpage/announcements', label: '공지 · 메시지', icon: Megaphone, super: true },
      { href: '/adminpage/inquiries', label: '고객 문의', icon: Inbox },
      { href: '/adminpage/content', label: '콘텐츠 모더레이션', icon: LayoutTemplate },
      { href: '/adminpage/emails', label: '이메일 발송 운영', icon: Mail },
    ],
  },
  {
    label: '시스템 · 로그',
    items: [
      { href: '/adminpage/compliance', label: '감사 · 컴플라이언스', icon: FileCheck2 },
      { href: '/adminpage/dsar', label: '개인정보 요청 (DSAR)', icon: FileText },
      { href: '/adminpage/audit-logs', label: '관리자 활동 로그', icon: ScrollText },
      { href: '/adminpage/creator-logs', label: '유저 활동 로그', icon: Activity },
      { href: '/adminpage/webhooks', label: 'Discord 웹훅', icon: Webhook, super: true },
      { href: '/adminpage/settings', label: '사이트 설정', icon: Settings, super: true },
    ],
  },
]

/** 현재 경로가 특정 내비 항목에 해당하는지 판정. 대시보드는 회원 상세(users/*)까지 포함. */
export function isNavItemActive(href: string, pathname: string): boolean {
  if (href === '/adminpage') {
    return pathname === '/adminpage' || pathname.startsWith('/adminpage/users')
  }
  return pathname === href || pathname.startsWith(href + '/')
}

/**
 * 현재 경로에 대해 "가장 구체적인(href가 가장 긴)" 매칭 항목의 href 를 반환.
 * 한 항목의 href 가 다른 항목의 접두어일 때(예: /adminpage/blueprints ⊂ /adminpage/blueprints/catalog)
 * 부모까지 함께 활성화되는 문제를 막는다.
 */
export function resolveActiveHref(pathname: string): string | null {
  let best: string | null = null
  for (const group of ADMIN_NAV) {
    for (const item of group.items) {
      if (isNavItemActive(item.href, pathname) && (!best || item.href.length > best.length)) {
        best = item.href
      }
    }
  }
  return best
}
