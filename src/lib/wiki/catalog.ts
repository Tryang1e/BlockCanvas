export type WikiCategoryId = 'getting-started' | 'building' | 'website' | 'account' | 'community' | 'reference'

export type WikiPage = {
  slug: string
  file: string
  title: string
  description: string
  category: WikiCategoryId
  keywords: string[]
}

export const WIKI_CATEGORIES: { id: WikiCategoryId; title: string; description: string }[] = [
  { id: 'getting-started', title: '처음 시작하기', description: '가입하고 계정을 연결해 첫 접속을 준비하세요.' },
  { id: 'building', title: '건축 공간', description: '플롯, 스키매틱, 개인 월드를 관리하세요.' },
  { id: 'website', title: '사이트 이용', description: '대시보드부터 작품 공개와 탐색까지 알아보세요.' },
  { id: 'account', title: '내 계정', description: '프로필과 계정 보안을 설정하세요.' },
  { id: 'community', title: '함께 이용하기', description: '코인, 이용 규칙, 문의 방법을 확인하세요.' },
  { id: 'reference', title: '명령어와 권한', description: '필요한 명령어와 등급별 기능을 찾아보세요.' },
]

export const WIKI_PAGES: WikiPage[] = [
  { slug: 'getting-started', file: 'getting-started/README.md', title: '처음 이용하는 분께', description: 'BlockCanvas에서 할 수 있는 일과 처음 시작하는 순서입니다.', category: 'getting-started', keywords: ['시작', '초보', '처음', '가입'] },
  { slug: 'getting-started/signup', file: 'getting-started/signup.md', title: '회원가입과 로그인', description: 'Discord나 이메일로 계정을 만들고 로그인합니다.', category: 'getting-started', keywords: ['Discord', '디스코드', '이메일', '인증', '회원가입', '로그인', '비밀번호'] },
  { slug: 'getting-started/account-linking', file: 'getting-started/account-linking.md', title: 'Minecraft·Discord 연결', description: '마인크래프트와 Discord 계정을 연결하고 상태를 확인합니다.', category: 'getting-started', keywords: ['마크', '마인크래프트', '마이크로소프트', '디스코드', '연동', '정품'] },
  { slug: 'getting-started/connecting', file: 'getting-started/connecting.md', title: '서버에 접속하기', description: '서버 주소를 확인하고 마인크래프트에서 접속합니다.', category: 'getting-started', keywords: ['서버주소', '접속', '버전', '자바'] },
  { slug: 'building', file: 'building/README.md', title: '건축 대시보드 사용법', description: '플롯·스키매틱·월드의 차이와 관리 화면을 알아봅니다.', category: 'building', keywords: ['대시보드', '탭', '공간', '건축', '지도'] },
  { slug: 'building/plots', file: 'building/plots.md', title: '플롯 관리', description: '건축 구역을 찾고 구매, 초대, 양도 등 관리 기능을 이용합니다.', category: 'building', keywords: ['플롯', '땅', '구매', '초대', '경매', '양도'] },
  { slug: 'building/schematics', file: 'building/schematics.md', title: '스키매틱 보관과 공유', description: '도면을 업로드하고 폴더로 정리하거나 다른 사람과 공유합니다.', category: 'building', keywords: ['스키매틱', '도면', 'schem', 'bp', '업로드', '폴더', '공유'] },
  { slug: 'building/world-cloud', file: 'building/world-cloud.md', title: '개인 월드 관리', description: '월드 생성, 입장, 백업, 멤버와 환경 설정을 안내합니다.', category: 'building', keywords: ['월드', '백업', '다운로드', '보더', '환경설정', '복제', '비활성화', '삭제'] },
  { slug: 'website/dashboard', file: 'website/dashboard.md', title: '내 대시보드', description: '내 활동과 계정 상태를 확인하고 필요한 메뉴로 이동합니다.', category: 'website', keywords: ['대시보드', '일반유저', '퀘스트', '계정메뉴', '알림'] },
  { slug: 'website/portfolio', file: 'website/portfolio.md', title: '포트폴리오와 작품 공개', description: '포트폴리오를 꾸미고 작품의 공개 상태를 관리합니다.', category: 'website', keywords: ['포트폴리오', '작품', '에디터', '게시', '공개', '크리에이터'] },
  { slug: 'website/explore', file: 'website/explore.md', title: '크리에이터 탐색', description: '크리에이터와 공개된 작품을 찾고 포트폴리오를 둘러봅니다.', category: 'website', keywords: ['탐색', '검색', '크리에이터', '작품', '커미션'] },
  { slug: 'website/blueprints', file: 'website/blueprints.md', title: '블루프린트 갤러리', description: '공개 도면을 찾고 다운로드하거나 내 도면을 게시합니다.', category: 'website', keywords: ['블루프린트', '갤러리', '도면', 'bp', 'schem', '다운로드', '게시'] },
  { slug: 'account/profile', file: 'account/profile.md', title: '프로필 및 설정', description: '내 정보를 수정하고 변경 사항을 저장합니다.', category: 'account', keywords: ['프로필', '설정', '저장', '이름', '소개', '테마'] },
  { slug: 'account/security', file: 'account/security.md', title: '계정과 보안', description: '비밀번호, 2단계 인증 등 계정 보안 기능을 알아봅니다.', category: 'account', keywords: ['보안', '2fa', 'OTP', '비밀번호', '탈퇴', '복구'] },
  { slug: 'community/coins', file: 'community/coins.md', title: '코인과 상점', description: '코인을 확인하고 활동 보상과 상점 기능을 이용합니다.', category: 'community', keywords: ['코인', '상점', '구독', '퀘스트', '추천', '송금'] },
  { slug: 'community/rules', file: 'community/rules.md', title: '이용 규칙', description: '서로의 작품과 계정을 존중하기 위한 이용 기준입니다.', category: 'community', keywords: ['규칙', '신고', '제재', '저작권', '매너'] },
  { slug: 'community/help', file: 'community/help.md', title: '문제 해결과 문의', description: '자주 겪는 문제를 확인하고 필요한 도움을 요청합니다.', category: 'community', keywords: ['오류', '문의', '도움', '연결실패', '버그', '지원'] },
  { slug: 'reference/commands', file: 'reference/commands.md', title: '인게임 명령어', description: '서버에서 자주 사용하는 명령어를 기능별로 찾습니다.', category: 'reference', keywords: ['명령어', '커맨드', '월드에딧', '친구', '차단', '탐방'] },
  { slug: 'reference/ranks', file: 'reference/ranks.md', title: '등급과 이용 권한', description: '계정 등급에 따라 달라지는 메뉴와 이용 범위를 확인합니다.', category: 'reference', keywords: ['등급', '권한', 'user', 'lite', 'creator', 'official', '용량'] },
]

export const wikiHref = (slug: string) => slug ? `/wiki/${slug}` : '/wiki'
export const findWikiPage = (slug: string) => WIKI_PAGES.find((page) => page.slug === slug)

export type WikiSearchEntry = Pick<WikiPage, 'slug' | 'title' | 'description' | 'category' | 'keywords'> & { text: string }

export function searchWiki(entries: WikiSearchEntry[], query: string): WikiSearchEntry[] {
  const terms = query.normalize('NFKC').toLocaleLowerCase('ko').trim().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []
  return entries.map((entry, order) => {
    const title = entry.title.normalize('NFKC').toLocaleLowerCase('ko')
    const keywords = entry.keywords.join(' ').normalize('NFKC').toLocaleLowerCase('ko')
    const body = `${entry.description} ${entry.text}`.normalize('NFKC').toLocaleLowerCase('ko')
    let score = 0
    for (const term of terms) {
      if (title.includes(term)) score += 12
      else if (keywords.includes(term)) score += 7
      else if (body.includes(term)) score += 1
      else return { entry, score: 0, order }
    }
    return { entry, score, order }
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.order - b.order).map(({ entry }) => entry)
}
