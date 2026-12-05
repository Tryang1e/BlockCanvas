# 2026-10-29 인게임 월드 사용일 운영 반영

2026-10-29 18:42:44 KST 운영 웹 서버에 반영 완료. 마인크래프트 서버·봇·개발 서버는 재시작하지 않았다.

## 변경

- 메인 서버의 서명된 presence 보고에서 소유자 또는 UUID로 등록된 초대 멤버가 실제 머무는 활성 월드의 `last_active_at`을 갱신한다.
- 같은 월드에 계속 머물러도 약 5분 간격으로 갱신한다. 다른 월드·프로젝트 서버·일반 탐방객의 접속은 해당 월드의 사용일을 연장하지 않는다.
- 이미 보관된 월드를 자동 복구하지 않으며, DB 오류는 다음 보고에서 재시도한다.
- 자동 정리는 후보 처리 시작과 백업 완료 후 최신 사용일·상태를 다시 확인한다. 이 확인은 외부 서버 삭제 호출과의 완전한 원자성을 보장하지는 않는다.
- 수동 비활성화와 용량 초과 처리는 기존 정책을 유지한다.

## 검증

- 관련 테스트 32건, 변경 파일 ESLint 통과.
- 운영 작업 폴더의 전체 타입 검사에는 기존 `backups/feature-release-20261025/next-before/types/validator.ts` 참조 오류가 있다. 백업을 제외한 검사는 통과했고, 별도 후보 폴더의 `tsc --noEmit --incremental false`도 통과했다.
- 후보 폴더에서 복제 DB로 프로덕션 빌드 및 HTTP 검증 완료. 서명된 테스트 접속 보고가 후보 DB에 사용일을 저장하는 것도 확인했다.
- 직전 보안 배포 소스와 비교한 기능 변경은 `presence/route.ts`, `worldActivity.ts`, `worldLifecycle.ts` 세 파일이며, 추가 차이는 생성 파일 `next-env.d.ts`뿐이다.
- 운영 `/`, `/login`, `/api/health`, `/api/auth/viewer`, `/opengraph-image` 모두 HTTP 200.
- 공개 `https://craftopia.work/api/health`: HTTP 200, `ok: true`, `db: true`.
- 실제 플러그인 보고로 `edf spawn`, `factory`, `2 10`의 사용일이 18:42:48.630 KST에 함께 갱신됐다. 운영에 시험용 presence를 전송하거나 사용일을 수동 수정하지 않았다.
- 확인 시 새 운영 stderr 로그는 비어 있었다.

## 실행 및 복구 정보

- 운영 Node: `tools/node-v24.22.1/node.exe`, 포트 3000, PID 79508.
- 현재 BUILD_ID: `6jl52fKc4ReU2A_lvpujw`.
- 직전 BUILD_ID: `hJXvnN2d4xoOloqU9p37J`.
- 실행 정보: `scratch/world-activity-web-current.json`.
- 배포 상태·로그·검증 결과: `scratch/world-activity-deploy-20261029/`.
- 직전 빌드 보존 위치: `scratch/world-activity-deploy-20261029/previous.next`.
- 되돌려야 한다면 먼저 현재 3000번 웹 프로세스를 확인·중지하고, 현재 `.next`를 별도 보존한 뒤 직전 빌드를 `.next`로 옮겨 같은 Node 실행 명령으로 시작한다. `NEXT_DIST_DIR`는 해제한다. 운영 DB·의존성·업로드는 교체 대상이 아니다.
- `deploy.ps1`은 이번 실행의 PID와 비어 있는 복구 경로를 검사하므로 재실행용 스크립트가 아니다.
