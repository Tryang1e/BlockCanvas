# Cloudflare 원본 연결 점검

현재 운영 웹은 2026-11-10 **14:13:47(KST) 10,000×10,000 범위 축소 배포 후 BUILD_ID `C4mgNx3vRoMDCJFQL2ij_`, PID `46852`**다. `.next-map-zoom10k2-production-20261110`과 `scratch/map-zoom10k2-production-20261110/renderer-runtime`을 사용한다. 웹은 14:13:44.5699158에 시작했으며 지도와 파일 다운로드를 하나의 `127.0.0.1:3000` 프로세스에서 제공한다. 이전 웹 PID `91588`와 후보 3018은 종료했다. Minecraft PID `84120`의 시작 시각 `2026-11-02T15:22:34.4306259+09:00`은 유지됐고 Cloudflare 터널·DNS는 변경하지 않았다. 공유 역할별 총 4MiB/s, 단일 준비 작업·20% 작업 비율 목표·500ms 최소 간격 및 기존 지속 캐시 `scratch/map-production-20261102/candidate-cache`를 유지한다. 공개 HTTPS의 일반 smoke 11개·구역 검사 4개·사이트와 포트폴리오 11개 경로와 새 지도 테스트 557개 중 556개 통과·선택 검사 1개 제외, TypeScript·운영 빌드를 확인했다. 최신 기록은 `scratch/map-zoom10k2-production-20261110/`에 있다. 카메라 범위와 실제 로딩 한계는 [자체 지도 운영 상태](native-map.md#운영-전환-상태)에 구분한다.

최신 운영의 파일·지도 동시 전송은 8.279초 동안 파일 14,529,420바이트와 지도 13,878,804바이트를 합쳐 **3.2723MiB/s**로 공유 4MiB/s 상한 이하였다(`scratch/map-zoom10k2-production-20261110/bandwidth-result.json`). 인증된 운영 루프백 VOID 최대 축소는 **168.796초 `288/124221`**로 가운데 일부 지형만 작게 표시됐다. 전체 로딩 완료가 아니며 인터넷 최초 방문이나 FPS 개선을 확인한 결과도 아니다. 45도 회전에서 지형을 유지하고 2D에서 회전·추가 축소가 잠기는 것을 확인했으며 다시 확대하면 상세 지형과 `98/112`가 표시됐다. 결과와 화면은 같은 폴더의 `void-production-result.json` 및 `void-production-maximum.png`, `void-production-rotation.png`, `void-production-2d.png`, `void-production-detail.png`에 있다. 최종 프로세스 증거는 `final-process-result.json`이며, 공개 HTTPS 검사와 비공개 지형의 인증된 루프백 WebGL 확인은 구분한다. 통합 후처리 연구 시제품은 이번 운영에 적용하지 않았다.

직전 speed2 배포는 2026-11-10 13:30:42(KST)의 BUILD_ID `_Hgzn7cUiQTm2Xbe76MYI`, PID `91588`이었다. `.next-map-void-speed2-production-20261110`과 해당 고정 런타임에서 사전 생성·압축 캐시 개선을 적용했다. 시작 직후 구역 검사는 63.6초 안에 준비되지 않았고 이전 작업 뒤 재시도는 통과했다(`scratch/map-void-speed2-production-20261110/smoke-zones-public-startup-wait.json`). 당시 파일·지도 동시 전송은 8.952초 동안 합계 **3.0263MiB/s**였고, 인증된 루프백 VOID 최대 축소는 58.902초 `328/6072`, 147.611초 `336/6071`, 251.416초와 445.838초 모두 `372/6071`이었다. 마지막은 약 7분 25.8초의 부분 관찰이며 정확한 5분 측정은 아니다. 이 결과는 `scratch/map-void-speed2-production-20261110/`에 보관하며 더 넓은 카메라를 사용하는 최신 배포의 로딩 속도와 직접 비교하지 않는다.

이전 cliff 배포는 2026-11-03 18:19:30(KST)의 BUILD_ID `e8h2X4A_8LEaGn1o6z1xp`, 당시 PID `99768`이었다. 2026-11-08 13:52:38에 같은 빌드로 시작한 PID `93764`를 11월 10일 13:30 교체 대상으로 다시 식별했다. 상대 Next CLI 경로와 기본 포트 3000으로 시작된 실제 명령을 관리자 읽기 전용 검사로 확인하고 명령 전체 해시·실행 경로·PID·시작 시각·부모·리스너·이전 빌드가 모두 일치할 때만 교체했다.

이전 cliff 운영의 파일·지도 동시 전송 9.242초 표본은 합계 약 **2.931MiB/s**로 공유 4MiB/s 상한 이하였다(`scratch/map-cliff-recovery5-production-20261103/bandwidth-result.json`). 당시 로그인된 운영 루프백 cliff 대시보드에서 23.486초 관찰은 `55/110`, 회전과 축소 세 번 후 92.329초 관찰은 `332/2339`로 지형이 표시되고 추가로 준비됐다. 기존 캐시를 사용한 부분 로딩 확인이며 콜드 캐시 성능·정확한 첫 화면 표시 지연·전체 월드 완료·FPS는 측정하지 않았다. 화면의 약 8분은 남은 시간 예상값이다. 비공개 지형 WebGL 검사는 인증된 루프백 경로였고, 공개 HTTPS 검사는 별도 비로그인 HTTP 검사다(`cliff-production-result.json`).

직전 운영은 2026-11-03 16:29:51(KST) 최대 축소 대기열 보완 배포의 BUILD_ID `xgZdyiK41Dax7LzSAJeHp`, PID `93412`였다. `.next-map-overview2-production-20261103`과 해당 고정 런타임을 사용했고 공유 예산·캐시·터널과 Minecraft 프로세스를 유지했다. 당시 공개 HTTPS의 일반 smoke 11개·구역 검사 4개·사이트와 포트폴리오 11개 경로 및 별도 GitBook 연결을 확인했다. 시작 직후 신규 지형 준비에는 전체 용량 검사가 남았으며, 실제 32,768개 메타데이터 후보에서는 약 7분 40초~7분 50초가 걸렸다. 이는 기존 준비 지형의 읽기 시간이나 인터넷 전송 속도가 아니다. 당시 기록은 `scratch/map-overview2-production-20261103/`에 보관한다.

그 이전 운영 웹은 2026-11-03 13:32:03(KST) 저장 지도 우선 제공 배포의 BUILD_ID `t_1dN_QiRLxRT5PkgVC_1`, PID `68828`이었다. 필요한 저장 지도부터 읽고 전체 캐시 검사를 제한된 백그라운드 작업으로 수행하도록 바꿨으며, 기존 공유 예산·캐시·터널과 Minecraft 프로세스를 유지했다. 당시 공개 HTTPS의 구역 데이터 일치·접근 권한·지도 및 포트폴리오 경로 검증 기록은 `scratch/map-startup-production-20261103/`에 보관한다. 아래 2026-11-02 기록은 loopback 격리와 시작 명령을 보완한 선행 작업이다.

이전 overview2 운영 프로세스의 파일·지도 동시 전송 8.854초 표본은 합계 약 3.060MiB/s로 공유 4MiB/s 상한 이하였다(`scratch/map-overview2-production-20261103/bandwidth-result.json`). 이는 루프백에서 확인한 전송 예산 검증이며 Cloudflare를 경유한 다운로드 속도나 지도 FPS 측정은 아니다. 당시 로그인된 루프백 void 지도에서 기본 3D 지형과 45도 회전을 확인했지만, 최대 축소는 약 56초 `260/6072`에서 약 166초 `280/6077`로 부분 진행한 상태였다. 전체 범위 로딩 완료나 동일 조건의 전후 성능 비교로 해석하지 않는다.

## 확인한 실제 경로

`브라우저 → HTTPS → Cloudflare → 암호화된 QUIC 터널 → 같은 서버의 cloudflared → HTTP localhost:3000 → Next.js`

- 실행 중인 Windows `Cloudflared` 서비스는 cloudflared **2026.5.2**다. `127.0.0.1:20241/diag/tunnel`에서 연결된 QUIC 세션 4개를 확인했다.
- `127.0.0.1:20241/config`에서 확인한 유효 설정은 version 8이다. 웹 호스트의 원본은 `http://localhost:3000`이며 다른 컴퓨터의 LAN 주소를 경유하지 않는다.
- 원본 설정의 `noHappyEyeballs`는 false여서 IPv6 localhost 연결 실패 시 IPv4 loopback으로 전환할 수 있다. 원본 URL을 바꾸지 않은 상태로 실제 공개 HTTPS 연결이 정상임을 확인했다.
- 원본 설정의 `noTLSVerify`는 false지만, HTTP 원본을 HTTPS로 바꿔 주는 설정은 아니다. 이 마지막 구간에는 TLS를 추가하지 않았으며, 같은 컴퓨터 내부 HTTP로 한정했다.
- 운영 도메인의 HTTPS 응답, HTTP → HTTPS 301 전환, `Strict-Transport-Security: max-age=31536000; includeSubDomains`를 확인했다.

## 적용한 보완

변경 전 Next.js의 3000번 포트는 `::`에서 수신했다. 2026-11-02 14:07(KST)에 동일한 운영 빌드를 **`127.0.0.1:3000` 전용 리스너**로 재시작했다. 당시 `package.json`의 `start` 명령에는 `--hostname 127.0.0.1`을 추가했다. 후속 포트폴리오 서브도메인 검증에서 발견한 내부 rewrite 문제와 시작 명령 보완은 아래에 구분했다.

14:07 작업에서는 당시 운영 BUILD_ID `3J22MjN4W981WkZ0rNp7h`를 유지했으며 앱 재빌드·Cloudflare 터널 변경·Minecraft 재시작은 하지 않았다. 지도 미리보기 3015도 당시 기존 `127.0.0.1` 리스너를 유지했다. 지도 웹 소스 전체 배포와 미리보기 종료는 이후 15:19:58 운영 전환에서 수행했다.

선행 적용 스크립트는 기존 PID·시작 시각·포트 소유자·BUILD_ID·DB 상태를 검사한 뒤 원본 웹만 재시작했다. 로컬 및 공개 HTTPS 상태가 복구되지 않으면 이전 리스너 설정으로 복구하도록 구성했다. 실제 결과는 `applied`였으며 당시 새 PID는 `88800`이었다. 실행 기록과 로그는 `scratch/origin-transport-20261102/`에 있다. 터널 토큰이나 계정 자격증명은 이 기록에 포함하지 않았다.

이후 15:19:58 지도 통합 배포에서도 loopback 전용 수신을 유지했다. 이전 `.next`는 `.next-map-backup-20261102-151945-77460`에 보관했고, 당시 프로세스와 빌드는 [최초 배포 결과](../../scratch/map-production-20261102/production-result.json)에 기록했다. 지도·파일의 역할별 공유 4MiB/s 예산과 플러그인의 지도 목적지 3000 통합은 [자체 지도 운영 상태](native-map.md#운영-전환-상태)에 정리했다. Cloudflare 터널의 원본 주소나 TLS 정책은 이 배포에서 변경하지 않았다.

### 내부 rewrite와 시작 명령 보완 — 15:33:35 운영 적용 완료

포트폴리오 서브도메인의 내부 rewrite에서 `https://localhost:3000`으로 잘못 프록시해 `EPROTO`가 발생하는 것을 확인했다. 이 Next.js 버전은 rewrite URL의 `127.0.0.1`을 `localhost`로 정규화하지만, `--hostname 127.0.0.1`로 시작한 서버의 초기 원본 주소는 다르게 유지한다. 두 주소가 다르면 내부 rewrite를 외부 요청으로 취급하고 전달받은 HTTPS 프로토콜로 HTTP loopback 서버에 접속할 수 있다.

`package.json`의 `start`는 `node scripts/run-node.mjs --dns-result-order=ipv4first node_modules/next/dist/bin/next start --hostname localhost`로 보완했다. `localhost`로 초기 원본 주소와 rewrite 주소를 맞추고, Node의 IPv4 우선 DNS 설정으로 실제 리스너는 `127.0.0.1`에 한정한다. 운영 시작 진입점은 `npm run start`를 사용한다.

15:30:48(KST) 동일 빌드의 3016 후보에서 Cloudflare와 같은 Host 및 `X-Forwarded-Proto: https` 조건으로 프로젝트 URL의 200 응답, `127.0.0.1` 단일 리스너와 지도 4MiB/s 설정을 확인한 뒤 후보를 종료했다([후보 검증 기록](../../scratch/map-production-20261102/hostname-candidate-verification.json)).

15:33:35(KST) 동일 빌드의 운영 웹만 PID `94076`에서 `86584`로 재시작했다. 원본과 공개 HTTPS의 포트폴리오 페이지 200, 상태 API, 지도 한도 4,194,304바이트/초, `127.0.0.1:3000` 단독 리스너 검사를 모두 통과했다. [최종 적용 기록](../../scratch/map-production-20261102/origin-hostname-result.json)은 `state: applied`, `code: ALL_CHECKS_PASSED`다. `.env` 해시와 BUILD_ID를 유지했고 Minecraft 서버 PID `84120`은 재시작하지 않았다. 웹 재시작 후 플레이어 feed 사용 가능, 접속자 0명과 공개 월드 7개의 시간 수신도 다시 확인했다.

## 검증 결과와 경계

- 3000번 포트의 유일한 리스너가 `127.0.0.1`인 것을 확인했다.
- `http://localhost:3000/api/health`와 `https://craftopia.work/api/health`에서 `ok: true`, `db: true`를 확인했다.
- 서버 자신의 LAN IPv4 주소로 3000번 포트에 연결하는 검사는 실패했다. 다른 LAN 장치에서 별도 테스트한 것은 아니며, 외부 인터페이스에 리스너가 없다는 점도 함께 검증했다.
- 변경 후에도 QUIC 터널 연결 4개가 유지됐다.

15:21:39(KST) 운영 배포 후 다시 검사해 공개 `/api/health`, `/map`, `/api/map/worlds`, atlas manifest의 200 응답과 HSTS를 확인했다. HTTP는 HTTPS로 301 전환됐고, `127.0.0.1:3000`의 PID `94076`만 수신했으며 3015·3016 리스너는 없었다. QUIC 연결 4개와 새 BUILD_ID도 일치했다. [공개 검증 기록](../../scratch/map-production-20261102/public-verification.json)은 상태와 설정 요약만 포함하고 자격증명·원본 월드 경로를 포함하지 않는다.

인터넷을 통과하는 구간은 암호화된다. 남은 평문 HTTP는 loopback에 격리되므로 LAN/인터넷에서 해당 포트에 직접 접속할 수 없다. 이를 모든 구간의 TLS 또는 Cloudflare도 내용을 볼 수 없는 종단 간 암호화라고 표현해서는 안 된다. 서버나 사용자 기기 자체가 침해된 경우, 또는 열람 권한이 있는 사용자가 받은 지도 데이터를 저장하는 문제는 별도 보안 경계다.

원본을 추후 다른 서버의 LAN 주소로 옮긴다면 그 구간도 인증서를 검증하는 HTTPS로 전환해야 한다. `noTLSVerify: true`로 검증을 끄는 방식은 사용하지 않는다.

참고: [Cloudflare Tunnel 원본 HTTPS 설명](https://developers.cloudflare.com/tunnel/troubleshooting/https-origins/), [진단 문서](https://developers.cloudflare.com/tunnel/observability/), [2026.5.2 원본 연결 구현](https://github.com/cloudflare/cloudflared/blob/2026.5.2/ingress/origin_service.go#L342).
