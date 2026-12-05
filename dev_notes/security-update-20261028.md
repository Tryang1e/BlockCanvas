# 2026-10-28 보안 업데이트

현재 상태: **2026-10-29 18:29 KST 웹 운영 적용 완료.** 기존 `node_modules`/`.next`를
백업하고 검증 후보로 교체했으며, Next.js 16.4.3 / React 19.2.9 / Node.js 24.22.1로
:3000 서버를 재시작했다. 봇은 기존 실행 상태이며 봇 의존성 교체/재시작은 수행하지 않았다.

2026-10-29 교체 재시도: 사용자가 운영 교체를 승인했다. 후보와 현재 작업 디렉터리의
빌드 입력/정적 파일 578개 중 577개가 동일하며, 차이는 Next가 생성한 `next-env.d.ts`의
타입 참조 한 줄뿐이다. 패키지/잠금 파일 해시도 일치해 후보 재빌드는 필요하지 않다.
처음에는 :3000의 Node PID 76964 종료가 Windows `액세스 거부`로 막혔으나,
사용자가 관리자 콘솔에서 중지를 완료한 뒤 교체를 이어갔다.

주의: 루트의 `.next-build`는 기존 의존성에서 `busboy`를 찾지 못해 실패한 빌드다.
이 상태에서 `npm run build:swap`을 실행하지 않는다. 아래 보안 업데이트 스크립트는
검증된 `scratch/security-20261028/.next-build`와 대응하는 의존성을 함께 사용한다.
적용 후 해당 후보 의존성과 빌드는 각각 루트 `node_modules`와 `.next`로 이동한 상태다.

## 실제 운영 적용 확인

- 운영 PID 71848, `tools/node-v24.22.1/node.exe`로 :3000에서 백그라운드 실행.
- 운영 BUILD_ID: `hJXvnN2d4xoOloqU9p37J`.
- 실제 운영 HTTP: `/`, `/login`, `/api/health`, `/api/auth/viewer`, `/opengraph-image` 200.
  DB 검사도 성공. 비로그인 metadata GET / upload POST는 401.
- 공개 도메인 `https://craftopia.work/api/health`도 200, `ok: true`, `db: true` 확인.
- 확인 시 운영 stderr 로그는 비어 있었다. 실행 정보/로그 경로: `scratch/security-web-current.json`.
- 같은 의존성을 사용하던 개발 서버 :5348도 새 Node/Next로 재시작했다.
  빌드 위치는 `.next-dev`, 실행 정보는 `scratch/security-dev-current.json`이다.
- 기존 의존성/빌드/패키지 백업: `scratch/security-20261028-rollback`, 상태 `Applied`.
- 운영 DB, 업로드 파일, 소스 코드는 교체 스크립트의 이동 대상이 아니다.

교체 중 발견한 Windows 특성도 보완했다. 후보 Next 빌드의 절대경로 junction 4개는
실제 디렉터리로 바꾸고 복사 파일 1,052개의 SHA256을 대조했다. 기존 빌드의 junction은
정확한 4패키지·이름·대상 경로일 때만 순회 없이 허용한다. 이미 후보와 동일한 패키지 파일은
해시 검증 후 덮어쓰기를 생략해 Windows 메모리 매핑 잠금을 피한다. 관련 격리 테스트는
총 9개 시나리오를 통과했다. 잠금으로 실패했던 시도의 디렉터리 이동은 전부 자동 복구됐고,
그 기록은 `scratch/security-20261028-apply-failed-20261029-182759`에 보존했다.

## 변경 범위

- Next.js / eslint-config-next: 16.2.10 → 16.4.3
- React / React DOM: 19.2.7 → 19.2.9
- sharp: 0.34.5 → 0.35.5
- DOMPurify: 3.4.11 → 3.4.17
- Tiptap 계열: 3.27.2 → 3.32.0 (peer 버전 일치)
- undici: 7.28.0 → 7.30.1, 명시적 직접 의존성으로 선언
- Prisma CLI / Client / libsql 어댑터: 7.10.1로 일치. DB 스키마 마이그레이션 없음.
- Discord 봇: discord.js 14.27.0 / undici 6.29.1
- `@tailwindcss/typography`의 고정된 취약 CSS 파서는 호환 패치 6.1.5로 override.
- Node.js: 24.22.1. Windows 프로젝트 로컬 바이너리의 SHA256을 공식 SHASUMS256.txt와 대조.

`scripts/run-node.mjs`가 프로젝트 로컬 Windows Node를 우선 사용하고, 없으면 현재 Node가
`>=24.22.1 <25`인지 확인한다. 시스템 Node 및 다른 앱의 런타임은 변경하지 않는다.
새 체크아웃에서는 `.node-version`의 Node를 설치하거나 공식 Windows 바이너리를
`tools/node-v24.22.1/node.exe`에 검증 후 배치해야 한다. 바이너리는 Git 추적 대상이 아니다.

## 코드 보강

- 계정 연동, 문의/알림/좋아요 변경, 이메일 추가 및 확인한 관리자/개인 페이지에서
  서명·만료뿐 아니라 DB `token_version`을 비교해 폐기 세션을 거부한다.
- 링크 프리뷰의 주소 검증은 Node `BlockList`로 IPv4-mapped IPv6를 포함한 네트워크 주소를
  비교한다. 내부·예약·전환 주소를 거부하며 DNS 고정과 리다이렉트 재검증을 유지한다.
- Server Actions 4MB, Proxy 복제 버퍼 8MB. 별도 인증이 있는 업로드 API 5개만 Proxy의
  본문 복제에서 제외한다.
- 일반 미디어 업로드는 Busboy로 임시파일에 스트리밍한다. 이미지 50MB / MP4 1GB는 유지하고
  실제 바이트·파일 형식·파일 수를 검사한다. 실패/중단 임시파일은 삭제한다.
- 작은 갤러리/스키매틱 multipart도 `formData()` 전에 실제 수신 바이트를 제한한다.
  업로드 동시 처리 상한은 프로세스 4개 / 계정 2개다.

## 검증 및 적용

검증 후보는 `scratch/security-20261028`, 봇은 `scratch/security-20261028-bot`에 준비했다.
웹 검증에는 SQLite 온라인 백업으로 만든 복제 DB를 사용했다. 운영 DB는 교체하지 않는다.

- 웹/봇 전체 npm audit: 0건 (개발 의존성 포함).
- 전체 회귀 테스트 251개 통과, 웹/봇 타입 검사, 수정 파일 ESLint 오류 0개 및 프로덕션 빌드 확인.
- 교체 스크립트의 적용/롤백/중간 실패 복구/사용자 파일 보호를 격리 fixture로 검증.
- 빌드를 다른 위치의 `.next`로 옮겨 실행한 HTTP 검증: 메인·로그인·viewer·OG 이미지 200,
  미인증 metadata·upload 401. 운영 포트 대신 127.0.0.1:5349 사용 후 종료.
- 상세 로그: 검증 후보의 `audit-after.json`, `typecheck.log`, `tests.log`, `lint.log`, `build.log`.

최초 적용은 다음 절차를 사용했다. **이미 적용 완료했으므로 다시 실행하지 않는다.**
스크립트는 실행 중인 서버를 강제 종료하지 않으며 :3000이 열려 있으면 거부한다.
교체/복구 시에는 같은 의존성을 사용하는 개발 서버도 먼저 종료한다.

```powershell
Set-Location C:\Github\BlockCanvas
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/apply-security-update.ps1
$env:NEXT_DIST_DIR = $null
npm run start
```

교체는 기존 `node_modules`, `.next`, 패키지 파일을
`scratch/security-20261028-rollback`에 보존한다. 이동 실패 시 수행한 작업을 역순으로 복구한다.
배포 후 복구가 필요하면 서버를 종료한 뒤 같은 스크립트에 `-Rollback`을 전달한다.
사용자가 패키지 파일을 추가 편집한 경우 해시 검사가 덮어쓰기를 거부하므로 먼저 검토한다.
소스, 업로드, 운영 DB는 이 스크립트의 이동 대상이 아니다. 봇 의존성 교체/재시작은 별도로 수행한다.
백업 빌드의 기존 junction은 루트 의존성 경로를 사용하므로 백업 `.next`를 다른 위치에서
직접 실행하지 않는다. 복구는 `-Rollback`으로 원래 위치에 되돌린 뒤 실행한다.

## 근거

- https://nextjs.org/blog/nextjs-security-update-october-14-2026
- https://nextjs.org/blog/nextjs-security-update-september-22-2026
- https://nodejs.org/en/blog/release/v24.22.1
- https://nextjs.org/blog/upcoming-nextjs-security-release-november-2026

11월 3일 예고된 추가 보안 릴리스는 공개 후 영향 범위를 다시 확인한다.
