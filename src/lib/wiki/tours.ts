import type { WikiTour } from '@/components/wiki/WikiScreenTour'

// Coordinates refer to the original screenshot, so the SVG stays aligned at every size.
const shot = (name: string, width: number, height: number, alt: string) => ({
  src: `/wiki/screenshots/guide-${name}.webp`, width, height, alt,
})
const area = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
const login = shot('login-form', 425, 390, '로그인 화면의 이메일·비밀번호 입력란과 로그인하기 버튼')
const signup = shot('signup-form', 425, 642, '회원가입 화면의 닉네임·이메일·비밀번호와 동의 항목')
const menu = shot('dashboard-menu', 220, 550, '대시보드의 작업 공간과 계정 및 서비스 메뉴')
const shortcuts = shot('dashboard-shortcuts', 965, 90, '게시물 관리, 포트폴리오, 건축 서버, 메시지 바로가기')
const files = shot('schematic-list', 1180, 280, '폴더와 스키매틱 파일 행, 왼쪽 이동 손잡이와 오른쪽 선택 버튼')
const selected = shot('schematic-selected', 1209, 264, '스키매틱 파일 두 개가 파란색으로 선택된 상태와 선택 작업 모음')
const upload = shot('schematic-upload', 1212, 203, '스키매틱 검색, 새 폴더, 파일 업로드 영역')
const sharing = shot('schematic-sharing', 556, 365, '스키매틱 공유 관리 창의 닉네임과 공유 권한 입력란')
const worldInfo = shot('world-overview', 905, 462, '월드 정보 탭의 백업·복제 버튼과 월드 정보')
const worldMembers = shot('world-members', 905, 310, '멤버 관리 탭의 닉네임 입력란과 편집 권한 선택')
const worldSettings = shot('world-settings', 905, 485, '환경 설정의 시간·날씨, 게임 방식, 크기·경계, 게임 규칙 분류')
const worldMap = shot('world-map-controls', 905, 205, '월드 지도 탭과 전체 지도, 시점·조명 조작 메뉴')
const explore = shot('explore', 1169, 254, 'Explore의 검색창과 최신 작품·진행 중·크리에이터 보기')
const gallery = shot('gallery', 1103, 332, '블루프린트 갤러리의 검색·북마크·정렬 메뉴와 작품 미리보기')

export const WIKI_TOURS: Record<string, WikiTour> = {
  signup: {
    id: 'signup', title: '가입 화면에서 확인할 것', description: '위에서부터 입력한 뒤 이메일 인증까지 마치면 계정을 사용할 수 있습니다.',
    steps: [
      { title: '계정 정보 입력', description: '닉네임과 실제로 메일을 받을 수 있는 이메일을 입력합니다. 아래에서 비밀번호를 정하고 한 번 더 입력하세요.', image: signup, target: area(23, 109, 379, 347), gesture: 'type' },
      { title: '가입 조건 확인', description: '나이 조건과 개인정보 처리방침을 읽고 해당 항목을 확인합니다. 필수 입력란과 동의 항목을 모두 확인하세요.', image: signup, target: area(23, 470, 379, 68), gesture: 'click' },
      { title: '인증 메일 받기', description: '인증 메일 받기를 누른 뒤 받은 메일의 링크를 엽니다. 인증이 끝나면 계정이 만들어지고 대시보드 또는 연동 화면으로 자동 이동합니다. 메일이 보이지 않으면 스팸함도 확인하세요.', image: signup, target: area(23, 568, 379, 54), gesture: 'click', href: '/login', linkLabel: '로그인·회원가입 화면 열기' },
    ],
  },
  login: {
    id: 'login', title: '이메일로 다시 로그인하기',
    steps: [
      { title: '이메일과 비밀번호', description: '가입할 때 사용한 이메일과 비밀번호를 입력합니다. 마인크래프트 닉네임을 넣는 칸은 아닙니다.', image: login, target: area(23, 110, 379, 143), gesture: 'type' },
      { title: '로그인하기', description: '로그인하기를 누릅니다. 계정 정보가 기억나지 않으면 버튼 아래의 아이디 찾기 또는 비밀번호 찾기를 이용하세요.', image: login, target: area(23, 283, 379, 54), gesture: 'click', href: '/login', linkLabel: '로그인 화면 열기' },
    ],
  },
  dashboard: {
    id: 'dashboard', title: '대시보드에서 필요한 메뉴 찾기', description: '이용 중인 역할에 따라 표시되는 메뉴는 달라질 수 있습니다.',
    steps: [
      { title: '자주 쓰는 작업', description: '대시보드의 바로가기에서 게시물, 포트폴리오, 건축 서버, 메시지로 이동할 수 있습니다. 크리에이터에게 제공되는 화면 예시입니다.', image: shortcuts, target: area(5, 5, 954, 78), gesture: 'click' },
      { title: '건축 서버 열기', description: '건축 서버를 누르면 플롯·스키매틱·월드를 관리하는 화면으로 이동합니다. 왼쪽 메뉴의 건축 서버 대시보드에서도 열 수 있습니다.', image: shortcuts, target: area(487, 5, 229, 78), gesture: 'click', href: '/wiki/building', linkLabel: '건축 대시보드 이용 순서' },
      { title: '프로필과 계정 관리', description: '소개와 디자인은 프로필 및 설정에서, Minecraft·Discord 연결은 외부 계정 연동에서 관리합니다.', image: menu, target: area(6, 320, 205, 138), gesture: 'click' },
    ],
  },
  connections: {
    id: 'connections', title: '계정 연동 메뉴로 이동하기',
    steps: [
      { title: '외부 계정 연동', description: '대시보드 왼쪽의 계정 및 서비스에서 외부 계정 연동을 엽니다. Minecraft와 Discord의 연결 상태를 각각 확인하세요.', image: menu, target: area(6, 404, 205, 46), gesture: 'click' },
      { title: '연결 후 건축 시작', description: '필요한 연동과 서버 참여를 마쳤다면 건축 서버 대시보드로 이동합니다. 연결이 안 된 항목은 아래의 안내를 따라 완료하세요.', image: menu, target: area(6, 494, 205, 46), gesture: 'click', href: '/wiki/building', linkLabel: '건축 공간 선택하기' },
    ],
  },
  workspaces: {
    id: 'workspaces', title: '관리하려는 대상에 맞춰 탭 고르기',
    steps: [
      { title: '플롯', description: '서버 안의 건축 구역을 찾고 초대 멤버를 관리합니다. 좌표가 적힌 플롯을 선택하면 지도와 오른쪽 정보가 함께 바뀝니다.', image: shot('workspace-plots', 950, 69, '갈색 아이콘과 밑줄로 선택 상태를 나타내는 플롯 탭'), target: area(4, 4, 310, 60), gesture: 'click', href: '/wiki/building/plots', linkLabel: '플롯 안내' },
      { title: '스키매틱', description: '도면 파일을 업로드하고 폴더별로 정리합니다. 여러 파일 선택, 이동, 변환, 공유를 여기서 처리합니다.', image: shot('workspace-schematic', 1209, 81, '파란색으로 선택된 스키매틱 탭'), target: area(406, 4, 396, 72), gesture: 'click', href: '/wiki/building/schematics', linkLabel: '스키매틱 안내' },
      { title: '월드', description: '개인 월드의 멤버, 환경, 지도와 백업을 관리합니다. 탭을 누르면 작업할 화면이 보이는 위치로 이동합니다.', image: shot('workspace-world', 1209, 81, '초록색으로 선택된 월드 탭'), target: area(808, 4, 396, 72), gesture: 'click', href: '/wiki/building/world-cloud', linkLabel: '월드 안내' },
    ],
  },
  plots: {
    id: 'plots', title: '플롯 선택부터 멤버 초대까지', tone: 'plots',
    steps: [
      { title: '좌표로 선택', description: '왼쪽 목록에서 내 플롯의 좌표를 누릅니다. 이름이나 좌표로 검색할 수 있고, 타일에 마우스를 올리면 추가 정보를 확인할 수 있습니다.', image: shot('plot-list', 200, 350, '플롯 검색창과 좌표가 적힌 작은 플롯 타일'), target: area(11, 164, 56, 76), gesture: 'click' },
      { title: '선택한 플롯 확인', description: '오른쪽 플롯 정보에서 좌표를 다시 확인합니다. 함께 건축할 사람을 관리하려면 멤버 초대 및 관리를 누르세요.', image: shot('plot-info', 200, 226, '선택한 플롯의 좌표와 멤버 초대 및 관리 버튼'), target: area(11, 98, 177, 54), gesture: 'click' },
      { title: '초대 창에서 닉네임 입력', description: '상대의 마인크래프트 닉네임을 입력하고 초대합니다. 초대된 멤버도 같은 창에서 확인할 수 있습니다.', image: shot('plot-invite', 760, 324, '플롯 멤버 초대 창의 닉네임 입력란'), target: area(23, 141, 633, 48), gesture: 'type' },
      { title: '지도 시점 조절', description: '위치를 보기 어렵다면 2D 평면 시점으로 바꿔보세요. 지형이 아직 표시되지 않아도 내 플롯은 왼쪽 좌표 목록에서 선택할 수 있습니다.', image: shot('plot-map-controls', 810, 90, '플롯 지도의 월드·확대·회전·시점 조절 메뉴'), target: area(373, 36, 79, 36), gesture: 'click' },
    ],
  },
  'schematic-upload': {
    id: 'schematic-upload', title: '파일을 올리는 두 가지 방법', tone: 'schematic',
    steps: [
      { title: '파일 선택', description: '업로드 영역 오른쪽의 파일 선택을 눌러 .schem, .schematic, .bp 파일을 고릅니다. 업로드가 끝나면 목록에서 확인하세요.', image: upload, target: area(1099, 104, 82, 49), gesture: 'click' },
      { title: '끌어 놓기', description: '컴퓨터의 파일을 업로드 영역 안에 놓아도 됩니다. 저장할 위치는 영역에 표시된 폴더 이름으로 확인하세요.', image: upload, target: area(4, 74, 1200, 109), gesture: 'drag', from: { x: 750, y: 38 }, to: { x: 675, y: 140 } },
    ],
  },
  'schematic-selection': {
    id: 'schematic-selection', title: '여러 파일을 골라 함께 정리하기', tone: 'schematic', description: '영역 선택과 폴더 이동은 시작하는 위치가 다릅니다.',
    steps: [
      { title: '행을 끌어 영역 선택', description: '파일 행의 빈 곳을 누른 채 끌면 사각형 안에 걸친 항목이 선택됩니다. 연속된 항목은 첫 항목을 선택한 뒤 Shift를 누르고 마지막 항목을 클릭해도 됩니다.', image: files, target: area(5, 114, 1171, 108), gesture: 'drag', dragMode: 'selection', from: { x: 500, y: 126 }, to: { x: 760, y: 205 } },
      { title: '선택 후 이동', description: '파란색으로 표시된 파일과 위쪽 선택 개수를 확인합니다. 선택 작업 모음에서 이동을 누르면 목적지 폴더를 고를 수 있습니다.', image: selected, target: area(934, 15, 82, 48), gesture: 'click' },
      { title: '손잡이로 폴더 이동', description: '드래그로 옮길 때는 파일 행 왼쪽의 점 모양 손잡이를 잡아 폴더에 놓으세요. 선택된 파일의 손잡이를 잡으면 선택한 항목을 함께 옮깁니다.', image: files, target: area(12, 114, 46, 52), gesture: 'drag', from: { x: 35, y: 140 }, to: { x: 170, y: 31 } },
    ],
  },
  'schematic-sharing': {
    id: 'schematic-sharing', title: '공유할 사람과 권한 정하기', tone: 'schematic',
    steps: [
      { title: '마인크래프트 닉네임', description: '공유 관리를 열어 상대의 닉네임을 입력합니다. 이 공유는 선택한 파일 하나가 아니라 내 스키매틱 저장소 전체에 적용됩니다. 나중에 올린 파일도 포함됩니다.', image: sharing, target: area(19, 216, 518, 48), gesture: 'type' },
      { title: '보기 또는 편집 권한', description: '파일을 받아가기만 한다면 보기·다운로드를 선택하세요. 업로드·삭제 등 파일 관리도 맡길 때만 편집 권한을 부여합니다.', image: sharing, target: area(19, 304, 399, 48), gesture: 'click' },
    ],
  },
  'world-navigation': {
    id: 'world-navigation', title: '월드를 고른 뒤 필요한 메뉴만 열기', tone: 'world',
    steps: [
      { title: '목록에서 월드 선택', description: '검색하거나 내 월드·초대 필터로 목록을 좁힌 뒤 월드를 누릅니다. 선택한 월드의 이름과 정보를 확인하세요.', image: shot('world-list', 280, 420, '월드 검색과 전체·내 월드·초대 필터, 선택된 월드'), target: area(13, 166, 244, 65), gesture: 'click' },
      { title: '월드 정보', description: '용량, 버전, 저장 시점을 확인하고 백업·복제를 시작하는 곳입니다. 메뉴를 누르면 내용이 보이는 위치로 스크롤됩니다.', image: worldInfo, target: area(4, 3, 220, 60), gesture: 'click' },
      { title: '멤버 관리', description: '초대할 닉네임을 입력합니다. 함께 건축한다면 편집 권한을 켜고, 구경만 허용한다면 끈 뒤 초대하세요.', image: worldMembers, target: area(229, 3, 220, 60), gesture: 'click' },
      { title: '환경 설정', description: '시간·날씨, 게임 방식, 크기·경계, 게임 규칙 중 필요한 분류를 고릅니다. 시간·날씨 버튼은 누르면 바로 적용됩니다.', image: worldSettings, target: area(454, 3, 220, 60), gesture: 'click' },
      { title: '지도', description: '선택한 월드의 위치를 살펴보는 메뉴입니다. 시점과 조명을 바꿀 수 있고 전체 지도로도 열 수 있습니다. 지형 표시는 서버의 지도 데이터가 준비되어야 합니다.', image: worldMap, target: area(679, 3, 220, 60), gesture: 'click' },
    ],
  },
  'world-backup': {
    id: 'world-backup', title: '백업 보관과 PC 다운로드 구분하기', tone: 'world',
    steps: [
      { title: '서버에 백업 보관', description: '월드 정보의 백업 만들기는 현재 월드를 ZIP으로 보관합니다. 확인 창에서 내용을 읽고 진행하세요. 월드마다 24시간에 한 번 만들 수 있습니다.', image: worldInfo, target: area(1, 87, 447, 83), gesture: 'click' },
      { title: 'PC로 파일 받기', description: '월드 상단의 다운로드는 파일을 PC로 받는 작업입니다. 준비 중에는 진행창을 확인하고, 닫았다면 다운로드 버튼으로 다시 열 수 있습니다.', image: shot('world-actions', 396, 64, '월드 상단의 인게임 입장, 친구 초대, 다운로드 버튼'), target: area(273, 7, 115, 49), gesture: 'click' },
    ],
  },
  'profile-save': {
    id: 'profile-save', title: '프로필을 수정하고 저장하기',
    steps: [
      { title: '내용 수정', description: '프로필 및 설정에서 소개나 표시할 내용을 바꿉니다. 내용을 입력하는 것만으로는 저장되지 않습니다.', image: { src: '/wiki/screenshots/profile-edit.webp', width: 645, height: 86, alt: '프로필 및 설정의 텍스트 입력란' }, target: area(2, 30, 628, 45), gesture: 'type' },
      { title: '변경사항 저장하기', description: '내용이 바뀌면 화면 오른쪽 아래에 저장 버튼이 나타납니다. 변경사항 저장하기를 누르고 완료 안내를 확인하세요.', image: { src: '/wiki/screenshots/profile-save.webp', width: 360, height: 70, alt: '수정 후 표시되는 변경사항 저장하기 버튼' }, target: area(191, 10, 155, 50), gesture: 'click' },
    ],
  },
  explore: {
    id: 'explore', title: '작품과 크리에이터를 찾아보기',
    steps: [
      { title: '검색어 입력', description: '크리에이터 이름이나 작품 이름을 검색창에 입력하세요. 보고 있는 보기의 결과가 검색어에 맞게 바뀝니다.', image: explore, target: area(609, 24, 560, 58), gesture: 'type' },
      { title: '보기 바꾸기', description: '완성된 작품은 최신 작품, 작업 과정은 진행 중(WIP), 사람을 찾을 때는 크리에이터를 고릅니다.', image: explore, target: area(0, 130, 330, 53), gesture: 'click' },
      { title: '결과 정렬', description: '작품 목록에서는 최신순 또는 인기순을 고를 수 있습니다. 관심 있는 작품을 눌러 상세 화면과 작가의 포트폴리오로 이동하세요.', image: explore, target: area(1048, 215, 120, 38), gesture: 'click', href: '/explore', linkLabel: 'Explore 열기' },
    ],
  },
  gallery: {
    id: 'gallery', title: '필요한 도면을 찾고 다시 꺼내보기', tone: 'schematic',
    steps: [
      { title: '제목·설명으로 검색', description: '검색창에 건축물 이름이나 찾는 소재를 입력합니다. 최신·인기 정렬을 바꾸어 자료를 살펴볼 수 있습니다.', image: gallery, target: area(685, 13, 280, 42), gesture: 'type' },
      { title: '북마크와 내 게시물', description: '북마크는 저장해 둔 게시물을 다시 찾는 곳입니다. 내 게시물에서는 직접 공유한 도면을 확인합니다. 두 메뉴는 로그인과 계정 연동 등 회원 기능 이용 조건을 마친 계정에 표시됩니다.', image: gallery, target: area(85, 14, 155, 40), gesture: 'click', href: '/gallery', linkLabel: '블루프린트 갤러리 열기' },
    ],
  },
}

export const WIKI_TOUR_PLACEMENTS: Record<string, Array<{ heading: string; tourId: string }>> = {
  'getting-started/signup': [{ heading: '이메일로 가입하기', tourId: 'signup' }, { heading: '다시 로그인하기', tourId: 'login' }],
  'getting-started/account-linking': [{ heading: '연동 화면 열기', tourId: 'connections' }],
  'website/dashboard': [{ heading: '공통 메뉴', tourId: 'dashboard' }],
  building: [{ heading: '어떤 탭을 사용하나요?', tourId: 'workspaces' }],
  'building/plots': [{ heading: '내 플롯 찾기', tourId: 'plots' }],
  'building/schematics': [{ heading: '파일 업로드하기', tourId: 'schematic-upload' }, { heading: '여러 항목 선택하기', tourId: 'schematic-selection' }, { heading: '다른 이용자에게 공유하기', tourId: 'schematic-sharing' }],
  'building/world-cloud': [{ heading: '월드 선택과 화면 구성', tourId: 'world-navigation' }, { heading: '백업과 다운로드', tourId: 'world-backup' }],
  'account/profile': [{ heading: '변경사항 저장하기', tourId: 'profile-save' }],
  'website/explore': [{ heading: '검색하고 정렬하기', tourId: 'explore' }],
  'website/blueprints': [{ heading: '블루프린트 찾기', tourId: 'gallery' }],
}
