# Minecraft 공개 상태·지원 버전 연동 준비

이 문서는 배포 담당자를 위한 준비 안내다. 이번 작업에서 운영 JAR 복사, 운영 설정 적용, 서버 재시작, DB 변경은 실행하지 않았다. 실제 배포와 재시작은 별도 승인된 작업 시간에 진행한다.

## 공개 API와 데이터 의미

`GET /api/minecraft/public-status`는 인증 없이 읽을 수 있다. 조회 대상은 `mc.craftopia.work`로 고정되며 요청 파라미터로 호스트나 포트를 바꿀 수 없다. Java 상태 조회는 SRV를 고려하며 DNS·TCP·내부 capability 조회 전체에 3초 제한을 적용한다.

- `status: online`: Java 상태 패킷을 정상 수신했다.
- `status: unknown`: 제한 시간, DNS, 연결, 응답 형식 등으로 확인하지 못했다. 오프라인 확정이 아니다.
- `advertisedVersion`, `protocol`: 공개 접속 주소가 광고한 버전·프로토콜이다. 전체 접속 지원 범위를 뜻하지 않는다.
- `players`: 현재/최대 접속 인원만 반환한다. 플레이어 목록·이름·UUID, MOTD, favicon은 반환하지 않는다.
- `supportedVersions.source: operator`, `detection: unverified`: `1.21.11–26.3`은 운영자가 제공한 안내다. `reason`으로 자동 검증이 안 된 이유를 구분한다.
- `supportedVersions.source: viaversion`, `detection: verified`: Paper ViaVersion 허용 목록과 Velocity 진입 허용 목록의 교집합이다. `versions` 전체 목록이 정확한 결과이며 `protocols`에 대응 프로토콜 번호가 있다.
- `operatorRange`는 자동 검증 결과와 별개로 기존 안내를 보존한다. 이 안내의 하한 `1.21.11`로 실제 허용 목록을 잘라내지 않는다.
- `range`는 짧은 목록일 때 쉼표로 나열한다. 목록이 길면 개수 안내를 반환하므로 UI는 `versions` 전체 목록을 제공해야 한다. 중간 버전이 빠진 목록을 단순 최솟값–최댓값 범위로 바꾸지 않는다.

60초 캐시는 웹 프로세스별로 공유하며 동시에 들어온 요청은 같은 조회를 기다린다. 유효 기간은 실제 Java 상태 확인 시각부터 계산한다. 만료 결과를 반환하면서 뒤에서 갱신하는 방식은 사용하지 않으며, 새 조회 실패를 이전 `online`으로 가리지 않는다. `cache.ageSeconds`, `cache.cached`, `cache.stale: false`와 `checkedAt`을 함께 제공한다. HTTP 응답은 `no-store`여서 중간 캐시가 유효 기간을 다시 연장하지 않는다.

## 웹 서버 환경

서버 전용 환경 변수만 사용한다. `NEXT_PUBLIC_` 변수를 만들거나 브라우저 코드에 비밀키를 전달하지 않는다.

```dotenv
# 기존 Paper BlockCanvasLink API 주소를 재사용한다.
MINECRAFT_API_URL=http://127.0.0.1:25580

# 신규 Velocity capability 리스너 주소. 기본 리스너는 비활성이다.
MINECRAFT_VELOCITY_API_URL=http://127.0.0.1:25596

# MINECRAFT_API_SECRET은 기존의 실제 비밀키를 안전한 운영 환경에서 재사용한다.
# 이 문서에 키 값을 적지 않는다.
```

위 URL은 웹·게임 프로세스가 같은 호스트일 때의 예시다. 다른 호스트를 사용한다면 루프백 주소를 그대로 복사하지 말고 승인된 내부 연결 구성을 사용한다. 두 URL은 endpoint 경로를 제외한 base URL이다.

`MINECRAFT_API_SECRET`은 웹과 Paper의 기존 `shared-secret`, Velocity 프로세스 환경에서 동일해야 한다. 신규 Velocity 리스너는 최소 32 UTF-8 바이트이며 공백만으로 구성되지 않은 키를 요구한다. 웹의 신규 조회도 이 조건을 확인한다. 키가 부족하다고 운영 키를 임의로 교체하지 말고 기존 연동 전체의 키 정합성을 먼저 확인한다.

이 작업에서는 `.env.example`과 실제 환경 파일을 변경하지 않았다. 미리보기 서버는 `scratch/atlas-preview/app/api/minecraft/public-status/route.ts`가 운영 handler를 그대로 재사용한다. 이 프로세스에 내부 연결 설정이 없으면 Java 공개 상태만 조회하고 지원 범위는 `operator/unverified`로 남는다.

## Paper 준비

- 빌드 산출물: `MC_SER/build/libs/BlockCanvasLink-1.0.0.jar`
- 확인된 현재 배포 대상: `MC_SER/Server/plugins/BlockCanvasLink-1.0.0.jar`
- 신규 API: `POST /api/server/capabilities`
- 기존 BlockCanvasLink의 API 포트, `shared-secret`, `server-id` 설정을 재사용한다. 새 Paper 설정 항목은 필요하지 않다.
- 이 웹 설정의 `MINECRAFT_API_URL`은 **메인 backend**, 즉 `serverId: main`을 반환하는 Paper를 가리켜야 한다. 프로젝트 서버의 capability를 메인 지원 범위로 쓰면 안 된다.
- ViaVersion/ViaBackwards가 준비되어야 한다. API는 준비되지 않은 상태에서 native Paper 버전 하나를 전체 호환 목록인 것처럼 반환하지 않고 503으로 처리한다.

배포 전 현재 JAR를 별도 백업하고, 승인된 유지보수 시간에 새 JAR 적용과 해당 Paper 재시작을 진행한다. 이 문서 작성 시 해당 작업은 실행하지 않았다.

## Velocity 준비

- 빌드 산출물: `MC_SER/group-proxy/build/libs/BlockCanvasGroupsProxy-1.0.0.jar`
- 확인된 현재 배포 대상: `MC_SER/velocity/plugins/BlockCanvasGroupsProxy-1.0.0.jar`
- 설정 예시: `MC_SER/group-proxy/capabilities.properties.example`
- 현재 데이터 디렉터리: `MC_SER/velocity/plugins/blockcanvasgroups`
- 신규 API: `POST /api/server/capabilities`
- 설정 파일이 없으면 리스너가 비활성이다.

승인된 배포 때 데이터 디렉터리의 `capabilities.properties`에 적용할 내용:

```properties
enabled=true
bind-address=127.0.0.1
port=25596
secret-env=MINECRAFT_API_SECRET
```

비밀키는 properties 파일에 쓰지 않고 Velocity 프로세스의 환경 변수로 공급한다. 새 플러그인과 설정을 적용하려면 승인된 프록시 재시작이 필요하다.

웹은 `mc.craftopia.work`의 forced-host 설정이 있으면 그 대상을, 없으면 기본 `entryServers`를 검사한다. 현재 확인한 구성은 `entryServers: ["main"]`, 빈 forced-hosts, modern forwarding이다. 진입 대상이 단일 서버가 아니거나 Paper `serverId`와 다르거나, 알 수 없는 forwarding/추가 proxy translator가 있으면 `unsupported_topology`로 자동 확인을 보류한다. 여러 backend를 허용하려면 각각의 실제 지원 목록을 함께 검증하도록 후속 확장이 필요하다.

## 내부 인증·응답 계약

웹은 두 내부 서비스에 다음 JSON을 각각 새로운 nonce로 POST한다.

```json
{"nonce":"새 UUID","purpose":"minecraft-public-status"}
```

- `X-Timestamp`: Unix 초 문자열
- `X-Signature`: `HMAC-SHA256(secret, timestamp + "." + rawBody)`의 소문자 hex
- `Content-Type: application/json`
- JSON 본문은 직렬화한 그대로 서명한다. 웹은 redirect를 따르지 않는다.
- nonce는 요청마다 새로 만든다. 기존 서명이나 nonce를 재전송하지 않는다.

공통 응답은 `success: true`, `schemaVersion: 1`, `checkedAt` ISO 문자열과 `versions: [{protocol, name, includedVersions: [...]}]`이다. Paper의 `source`는 `paper-via`이며 `serverId`, `minecraftVersion`을 포함한다. Velocity의 `source`는 `velocity`이며 `entryServers`, `forcedHosts`, `forwardingMode`, `translatorPresent`를 포함한다. 이 내부 주소·라우팅 정보·원문 응답은 공개 API에서 반환하지 않는다.

웹은 응답 크기(128 KiB), 형식, 중복 프로토콜, 시각 신선도, 진입 경로를 검증한 후 프로토콜과 실제 버전명의 교집합을 계산한다. 어느 한쪽이 실패하면 지원 범위는 안내용 fallback으로 내려간다. 단순 광고 버전 파싱이나 버전 번호 보정으로 `verified`를 만들지 않는다.

## 적용 후 확인과 롤백

Paper와 Velocity **둘 다** 새 API를 제공하고 웹 프로세스에 두 URL·공유 비밀키가 준비되어야 자동 검증이 활성화된다. 배포 담당자는 공개 GET에서 `source: viaversion`, `detection: verified`, `versions` 전체 목록이 반환되는지 확인한다. `not_configured`, `unavailable`, `timeout`, `invalid_response`, `unsupported_topology`, `no_common_protocols`이면 안내 범위 fallback 상태를 유지하며 원인을 점검한다. 브라우저에 내부 인증 헤더를 넣어 점검하지 않는다.

2026-10-20 개발 검증에서 공개 ping은 광고 문자열 `Velocity 1.7.2-26.3`, 프로토콜 `777`을 반환했다. 별도로 조사한 로컬 Velocity JAR의 최고 enum은 프로토콜 `776`/`26.2`였다. 이 둘은 서로 다른 관측값이며, 실제 배포 파일 또는 광고 설정을 확인하기 전 같은 버전으로 간주하지 않는다.

롤백은 승인된 유지보수 절차로 진행한다.

1. 웹의 `MINECRAFT_VELOCITY_API_URL`을 비활성화하고 웹 프로세스에 반영하면 지원 범위 자동 조회가 중지되고 공개 Java 상태 조회와 운영자 안내는 유지된다.
2. Velocity API만 끄려면 `enabled=false`로 바꾸고 승인된 프록시 재시작을 진행한다.
3. 플러그인까지 되돌려야 하면 중지 후 배포 전 백업 JAR를 각 원래 경로에 복원하고 해당 서버를 재시작한다. 신규 Velocity 설정은 제거하거나 비활성화한다.
4. 기존 JAR에는 신규 endpoint가 없으므로 404/조회 실패에 따라 공개 지원 범위가 `operator/unverified`로 내려가는 것이 정상이다. 이 변경에는 DB 마이그레이션이나 DB 롤백이 없다.
