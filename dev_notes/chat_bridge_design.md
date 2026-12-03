# 디스코드 ↔ 마인크래프트 채팅 브릿지 + 답장 가로채기 설계

> **작성일**: 2026-07-14
> **상태**: **Phase 1·2 배포·검증 완료(인게임→디코 라이브 확인)** · **Phase 3·4 구현완료(검증 그린, 미배포)**
> **범위**: 봇(`bot/`) + 플러그인(`MC_SER/`) + 웹(`src/`) 3자 신규 기능
> **근거**: 6-에이전트 코드 정밀 분석(bot / ingame-mention / plugin-chat-outbound / plugin-http-inbound / web-discord / identity-playerhead) 기반. 모든 file:line은 실제 확인값.

---

## 0. 목표 (사장님 요구 그대로)

1. **양방향 채팅 릴레이** — 인게임 채팅 ↔ 디스코드 채팅.
2. **디스코드 표시 = 플레이어 아이덴티티** — 프로필 사진은 **플레이어 머리(playerhead)**, 이름은 **현재 닉네임**. **닉변하면 닉변한 닉네임으로.**
3. **답장 가로채기(핵심)** — 봇이 인게임 유저 대신 올린 디스코드 메시지에 **디코 유저가 답장**하면, 그 답장이 **인게임 해당 유저에게 `@멘션`으로 배달**된다.
4. **중복 전송 방지** — 답장 메시지가 "일반 릴레이 1회 + 멘션 1회"로 두 번 나가지 않게, **답장은 멘션 분기로만 소비**하고 일반 릴레이는 건너뛴다. → 인게임 출력 **정확히 1회**.

### 확정된 정책 결정 (2026-07-14)

- **오프라인 답장 대상**: 배달하지 않고 **버림**. 대신 디코 원본 답장 메시지에 리액션/짧은 안내로 "오프라인" 표시.
- **답장 인게임 노출**: **공개 채팅 라인 + 대상에게만 pop**. (기존 인게임 `@멘션`과 동일한 방식 — 모두가 대화 흐름을 보되, 대상만 사운드/액션바.)

---

## 1. 핵심 통찰 — "두 번 전송"은 구조로 막는다

사장님이 걱정한 중복은 **두 개의 경쟁 시스템(일반 릴레이 + 멘션 리더)을 따로 만들면** 생긴다. 대신:

> **디스코드 인바운드 메시지를 처리하는 라우터를 하나만 두고, 그 안에서 `if 답장 → 멘션 / else → 일반 릴레이` 분기로 나눈다.**

답장 메시지는 멘션 분기가 "소비"하므로 일반 릴레이 경로로 절대 넘어가지 않는다. 별도 dedup 로직 불필요, **구조적으로 1회 보장**.

**두 번째 중복 축(에코 루프 방지):**
- 디스코드→MC 배달은 **`p.chat()`을 쓰지 않고** `sendMessage`/`playSound`로 **직접 배달**한다 → `AsyncChatEvent`가 안 터지므로 다시 디스코드로 튕겨나가지 않음.
- MC→디스코드 릴레이는 **웹훅**으로 올라가고, 봇의 `messageCreate` 리스너는 **webhook 메시지 + 봇 자신의 메시지를 무시**한다 → 되돌아오지 않음.

---

## 2. 아키텍처 — 이미 있는 배관 재사용

3자 모두 **동일한 HMAC 계약**(`HMAC-SHA256(secret, "{ts}.{body}")`, `X-Timestamp`/`X-Signature` 헤더, ±300초 윈도우)을 이미 사용 중 → **새 암호 로직 0**.

### 전송로 (모두 검증된 기존 경로)

| 방향 | 경로 | 재사용 자산 |
|---|---|---|
| MC → 웹 | 플러그인 `WebClient.signedPost` (async-safe, 채팅 스레드 OK) | `MC_SER/.../web/WebClient.java:41-61` |
| 웹 → MC | `sendToMinecraft` → 플러그인 Javalin HTTP(포트 25580) 인바운드 | `src/lib/minecraft.ts:132-161` |
| 봇 → 웹 | `postToWeb` (HMAC, `DISCORD_API_SECRET`) | `bot/src/index.ts:42-72` |
| 웹 인바운드 검증 | `verifyInboundSignature` (리플레이 캐시 포함) | `src/lib/minecraft.ts:61-91` |
| 웹 → 디스코드 웹훅 | `postToDiscordWebhook` (username/avatar_url 오버라이드, `?wait=true` → messageId 반환) | `src/lib/discord.ts:7-29, 101-143` |

### 데이터 흐름

**A. 인게임 → 디스코드 (릴레이)**
```
플레이어 채팅
  → [플러그인] 신규 ChatRelayListener (AsyncChatEvent, MONITOR+ignoreCancelled)
      · PlainTextComponentSerializer 로 평문화
      · JSON {uuid, name(=현재 CMI 닉), message}
      · WebClient.signedPost("/api/minecraft/chat", json)   ← async 스레드에서 바로
  → [웹] /api/minecraft/chat (verifyInboundSignature, MINECRAFT_API_SECRET)
      · username = name(현재 닉), avatar_url = https://minotar.net/avatar/{uuidNoDash}/64.png
      · postToDiscordWebhook(chat 웹훅, ?wait=true) → discordMessageId 획득
      · 매핑 저장: {discordMessageId → uuid}  (아래 4장)
```

**B. 디스코드 → 인게임 (일반 릴레이 + 답장 가로채기)**
```
디코 유저 메시지 (브릿지 채널)
  → [봇] messageCreate 리스너
      · 무시: 봇/webhook 메시지, 브릿지 채널 외
      · reference 있으면 message.reference.messageId 포함
      · postToWeb("/api/discord/chat-relay", {discord_id, username, content, reply_to_message_id?})
  → [웹] /api/discord/chat-relay (verifyInboundSignature, DISCORD_API_SECRET)
      ┌── 라우터 분기 ──────────────────────────────────────┐
      │ reply_to_message_id 있고 && 매핑에 uuid 존재?         │
      │   예 → 멘션 분기:                                    │
      │        sendToMinecraft("/api/chat/mention",         │
      │            {uuid, from:"디코닉", message})            │
      │   아니오 → 일반 릴레이 분기:                          │
      │        sendToMinecraft("/api/chat/broadcast",       │
      │            {from:"디코닉", message})                  │
      └────────────────────────────────────────────────────┘
  → [플러그인] 신규 ChatApi
      · /api/chat/mention  → deliverExternalMention(uuid, from, message)
          · 온라인이면: 공개 채팅 라인 브로드캐스트 + 대상에게 pop+액션바
          · 오프라인이면: {online:false} 반환 → 웹이 디코에 "오프라인" 표시
      · /api/chat/broadcast → Bukkit.broadcast(포맷된 라인)  (p.chat 아님)
```

---

## 3. 파일별 변경 목록 (구현 착수용)

### 3-1. 봇 (`bot/`)

- **인텐트 추가** `bot/src/index.ts:127-132`
  - `GatewayIntentBits.GuildMessages`, `GatewayIntentBits.MessageContent` 추가.
  - ⚠️ **MessageContent는 권한(privileged) 인텐트** — 디스코드 개발자 포털에서 봇 설정에 **수동 토글** 필요(아래 8장). 안 켜면 답장 텍스트를 못 읽음.
- **신규 `messageCreate` 리스너** (현재 없음)
  - 필터: `msg.author.bot` 또는 `msg.webhookId` → return (에코/자기메시지 무시), `msg.channelId !== BRIDGE_CHANNEL_ID` → return.
  - `reply_to_message_id = msg.reference?.messageId`.
  - `postToWeb("/api/discord/chat-relay", { discord_id: msg.author.id, username: msg.member?.displayName ?? msg.author.username, content: msg.content, reply_to_message_id })`.
  - 오프라인 응답을 받으면 원본 메시지에 `msg.react("❌")` 또는 짧은 안내(정책: 버리고 표시).
- **신규 env** `BRIDGE_CHANNEL_ID` (브릿지 채널). `bot/README.md`의 "메시지 내용 인텐트 불필요"(line 35) 기술을 갱신.

### 3-2. 플러그인 (`MC_SER/`)

- **신규 `listener/ChatRelayListener.java`** — `chat/MentionService.java:63-72`의 이중 리스너 패턴 복제.
  - `@EventHandler(priority=EventPriority.MONITOR, ignoreCancelled=true)` on `AsyncChatEvent` + legacy `AsyncPlayerChatEvent`(1.5s dedupe map로 CMI 이중발화 방지).
  - `MONITOR`+`ignoreCancelled` → `ShopMenuListener`(LOWEST에서 닉네임 입력 채팅 cancel, `:219-224`)를 자동 제외 → **닉 입력 유출 없음**.
  - 평문화: `PlainTextComponentSerializer.plainText().serialize(event.message())`.
  - **현재 닉 추출**: CMI 닉이 있으면 CMI 닉, 없으면 이름 (닉변 반영). `MentionService.cmiNickRaw()` 로직 재사용(공용 헬퍼로 추출 권장).
  - `WebClient.signedPost(plugin, "/api/minecraft/chat", json, cb)` — **async 스레드에서 바로** (Bukkit API 미접근이라 메인스레드 홉 불필요).
- **`chat/MentionService.java` — 공개 배달 API 추가**
  - 현재 `notify()`(`:111-121`)는 **private** + 인게임 핸들 하드코딩. 신규 `public void deliverExternalMention(UUID targetUuid, String senderLabel, String text)` 추가:
    - 메인스레드에서 실행(`Bukkit.getScheduler()`), 대상 `Bukkit.getPlayer(uuid)` 해석.
    - 온라인: **공개 라인 브로드캐스트**(`Bukkit.broadcast`, 예: `[디코] senderLabel → @nick: text`) + 대상에게 `playSound`+`sendActionBar`(notify 본문 재사용, senderLabel/text 파라미터화).
    - 오프라인: false 반환.
  - `store.isEnabled(target)`(멘션 on/off) 존중 여부는 선택 — 디코 답장은 존중 권장.
- **`BlockCanvasLink.java` — 배선**
  - `MentionService` 인스턴스를 **plugin 필드/게터로 승격**(현재 `:240` 로컬 변수 → 인바운드 라우트가 접근 불가).
  - `ChatRelayListener` 등록: `:229-235` 부근(`ChatToggleListener` 등록 다음).
  - 신규 라우트 배선: `:167-202` 블록에 `app.post("/api/chat/mention", chatApi::handleMention)` + `app.post("/api/chat/broadcast", chatApi::handleBroadcast)`.
- **신규 `http/ChatApi.java`** — `http/WorldApi.java:662-698`(`handleWorldNotify`) 템플릿 복제.
  - `HmacAuth.validate(ctx, secret)` 게이트(`http/HmacAuth.java:45-51`).
  - `handleMention`: `{uuid, from, message}` → `callSyncMethod`(응답에 online bool 필요) → `mentionService.deliverExternalMention(...)` → `{success, online}` 반환.
  - `handleBroadcast`: `{from, message}` → `enqueueTask`(fire-and-forget, `BlockCanvasLink.java:519-521`) → `Bukkit.broadcast`.
  - **대상별 쿨다운**(pop 스팸 방지): 간단한 `Map<UUID,Long>` 최근-멘션 타임스탬프.

### 3-3. 웹 (`src/`)

- **신규 `/api/minecraft/chat/route.ts`** (인바운드, MC→디스코드)
  - `src/app/api/minecraft/presence/route.ts` 형태 참고. `verifyInboundSignature(rawBody, ts, sig, MINECRAFT_API_SECRET)`.
  - `{uuid, name, message}` → 웹훅 payload 구성 → `postToDiscordWebhook` → messageId 저장(4장).
- **신규 `/api/discord/chat-relay/route.ts`** (인바운드, 디스코드→MC)
  - `src/app/api/discord/membership/route.ts:22-38` 템플릿 복제. `verifyInboundSignature(..., DISCORD_API_SECRET)`.
  - `{discord_id, username, content, reply_to_message_id?}` 파싱.
  - **라우터 분기**: `reply_to_message_id` → 매핑 조회 → uuid 있으면 `notifyMention(uuid, username, content)`, 없으면 `broadcast(username, content)`.
  - 멘션 분기 결과 `{online:false}`면 응답에 `offline:true` 실어 봇이 디코에 표시하게.
- **신규 웹→MC 래퍼** `src/lib/minecraft.ts`
  - `notifyMention(uuid, from, message)` → `sendToMinecraft("/api/chat/mention", {...})`
  - `broadcastToMinecraft(from, message)` → `sendToMinecraft("/api/chat/broadcast", {...})`
  - (`notifyMinecraftPlayer` `:640-652`가 참고 형태.)
- **신규 채팅 웹훅 sender** — `src/lib/discord.ts`의 웹훅 패턴 재사용. `src/lib/webhookConfig.ts`에 `'chat'` 키 추가(`resolveWebhookUrl('chat')`), env `DISCORD_CHAT_WEBHOOK_URL`.
- **플레이어 머리 URL 헬퍼 추출** — `src/lib/discordInfoCard.ts:263`의 minotar→mc-heads 폴백을 `playerHeadUrl(uuid)` 공용 함수로 분리(릴레이/기존 카드 일치).

---

## 4. 메시지↔플레이어 매핑 저장소 (신규)

디코 답장의 `reply_to_message_id` → 어느 플레이어였는지 역추적하려면 매핑이 필요(현재 없음).

**권장: 경량 Prisma 테이블** (웹 재시작에도 생존, 단일 인스턴스 self-host).
```prisma
model ChatRelayMessage {
  id                 String   @id @default(cuid())
  discord_message_id String   @unique   // postToDiscordWebhook(?wait=true) 반환값
  player_uuid        String              // 역추적 대상 (Profile.minecraft_uuid)
  player_name        String?             // 당시 표시 닉(로그/디버그용)
  created_at         DateTime @default(now())
  @@index([created_at])
}
```
- **키**: `discord_message_id` (@unique). **값**: `player_uuid`(안정 키).
- **TTL/정리**: 기존 `src/lib/dataRetention.ts` 스윕에 "N일 지난 행 삭제" 추가(예: 7일). 오래된 메시지에 답장해도 못 찾으면 → 일반 릴레이로 폴백(무해).
- **대안**: 인메모리 TTL 맵(`src/lib/presence.ts` 스타일). 더 가볍지만 웹 재시작 시 소실 → 재시작 직후 답장이 일반 릴레이로 폴백됨. **db push 회피가 우선이면 이쪽.**

> ⚠️ 테이블 채택 시 **프로덕션 `prisma db push` 필수**(안 하면 라우트 런타임 오류). 인메모리면 불필요.

---

## 5. 닉네임(닉변) · 플레이어 머리 처리

- **표시 이름**: DB `Profile.minecraft_username`은 **연동 시점에만 기록**되고 상점 닉변으로 갱신 안 됨(`src/lib/shopPurchase.ts:260`이 CMI 닉만 바꾸고 DB 미기록) → **낡음**. 그래서 릴레이 이름은 **플러그인이 채팅 이벤트에 실어 보내는 현재 CMI 닉**을 그대로 사용 → **닉변 자동 반영**.
- **아바타**: `https://minotar.net/avatar/{uuidNoDash}/64.png` — UUID 기반이라 닉과 무관하게 항상 정확. 디스코드가 `avatar_url`을 직접 fetch(웹훅 기능).
- **역추적 키**: `Profile.minecraft_uuid`(@unique, `prisma/schema.prisma:46`) = 안정 키. 이름이 아니라 **UUID로 저장/조회**(닉 충돌·닉변 무관).

---

## 6. 답장 시나리오 완주 예시

1. `Try_ang1e` 인게임: "집 구경 와" → 웹훅으로 디코에 **Try_ang1e(머리)** 이름으로 게시, `msgId=X → uuid` 저장.
2. 디코 유저 `Bob`이 그 메시지에 **네이티브 답장**: "곧 갈게".
3. 봇: `reference.messageId=X` 포함해 `/api/discord/chat-relay` 전송.
4. 웹 라우터: `X`→uuid 매핑 히트 → **멘션 분기** → `/api/chat/mention {uuid, from:"Bob", message:"곧 갈게"}`.
5. 플러그인: 온라인 → 공개 라인 `[디코] Bob → @Try_ang1e: 곧 갈게` 브로드캐스트 + Try_ang1e에게 pop+액션바. **일반 릴레이는 실행 안 됨 → 1회.**
6. (만약 Try_ang1e 오프라인이면 4에서 `{online:false}` → 봇이 Bob 답장에 ❌ + "오프라인" 안내.)

---

## 7. 보안 · 엣지케이스

- **에코 루프 방지**: (a) 봇은 webhook/봇 메시지 무시, (b) 디코→MC 배달은 `p.chat()` 금지·직접 배달.
- **멘션 핑 방지(@everyone/@here/@역할)**:
  - 인게임→디코: 웹훅 `allowed_mentions:{parse:[]}`(핑 하드 차단) + `defangMentions`로 `@everyone`/`@here` 텍스트 무력화(제로폭 공백). 인게임에선 역할 멘션 구문(`<@&id>`) 재현 불가라 @everyone/@here만 무력화.
  - 디코→인게임: 봇이 `msg.cleanContent`로 `<@&id>`→`@역할명`·`<@id>`→`@유저명` 치환(원시 id 안 보임). 인게임엔 핑 대상이 없어 아무도 안 불림(MentionService는 `Bukkit.broadcast`를 감지 안 함).
  - ⚠**코드로 못 막는 것**: 디스코드 유저가 브릿지 채널에 직접 `@everyone` 입력 → 디스코드 native 핑. 이건 **채널 권한**(채널 설정 → 권한 → `@everyone` 역할에 "@everyone, @here, 모든 역할 멘션" 거부)으로 막아야 함.
- **HMAC**: 3자 동일 계약 재사용. 봇→웹은 `DISCORD_API_SECRET`, 웹→플러그인은 `MINECRAFT_API_SECRET`. **봇이 플러그인을 직접 호출하지 않음**(항상 봇→웹→플러그인) → 시크릿이 서버측에만.
- **리플레이**: `verifyInboundSignature`의 600초 seen-cache가 채팅 고빈도에도 동작(같은 서명 재사용만 차단, 정상 메시지는 매번 다른 ts/body).
- **스팸/pop 연타**: `ChatApi`에 대상별 쿨다운. 필요시 채널 릴레이 자체에 초당 상한.
- **프라이버시**: 현재 "내 채팅 디코로 안 보내기" 옵트아웃 없음. 필요하면 `SettingsStore`에 토글 추가(후속).
- **오프라인**: 정책대로 **버림 + 디코 표시**. 우편함은 안 만듦.

---

## 8. 수동 설정 (사장님 작업 — 코드로 안 되는 것)

1. ⏳ **디스코드 개발자 포털** → 봇 → **Privileged Gateway Intents** → **Message Content Intent 켜기**. (필수. 안 켜면 답장 텍스트 못 읽음. **Phase 3부터 필요** — Phase 1·2에는 불필요.)
2. ✅ **브릿지 채널** ID `1526461896574898350` → `bot/.env`의 `BRIDGE_CHANNEL_ID` (완료, 2026-07-14).
3. ✅ 그 채널 **웹훅** → 웹 env `DISCORD_CHAT_WEBHOOK_URL` (완료·검증됨: 웹훅 channel_id == 브릿지 채널 ID 일치, guild 995652565842792468).
4. ✅ (기존) `DISCORD_API_SECRET`·`MINECRAFT_API_SECRET` 이미 공유됨 — 추가 없음.

## 9. 배포 체크리스트

- [ ] (매핑 테이블 채택 시) 프로덕션 `prisma db push` + `generate`
- [ ] 웹 재빌드(`npm run build` → `start`)
- [ ] 플러그인 jar 재빌드(shadowJar) + 교체 + 서버 재시작
- [ ] 봇 재시작(인텐트 반영)
- [ ] Message Content Intent 토글 확인
- [ ] `DISCORD_CHAT_WEBHOOK_URL`, `BRIDGE_CHANNEL_ID` 세팅
- [ ] 라이브 검증: 인게임→디코(머리/닉 확인) → 디코 일반 메시지→인게임 → 디코 답장→인게임 멘션 1회(중복 없음) → 오프라인 답장→디코 ❌

---

## 10. 권장 구현 순서 (단계별, 각 단계 독립 검증)

- ✅ **Phase 1 — MC→디스코드 릴레이** (구현완료 2026-07-14, tsc·eslint·gradle compileJava 그린):
  - 플러그인: `chat/ChatRelayListener.java`(채팅 캡처→`WebClient.signedPost`), `MentionService.currentDisplayName()` 공용 추출, `BlockCanvasLink` 등록, config `chat-bridge.*`.
  - 웹: `src/app/api/minecraft/chat/route.ts`(HMAC 검증→웹훅 게시, 머리+현재 닉, `allowed_mentions:{parse:[]}` 핑차단), `src/lib/chatBridge.ts`(playerHeadUrl), `src/lib/webhookConfig.ts` `chat` 종류. 웹훅 sender=기존 `postToDiscordWebhook` 재사용.
- ✅ **Phase 2 — 매핑 저장** (구현완료): Prisma `ChatRelayMessage` 모델 + `chatBridge.ts` `recordRelayMessage`/`lookupRelayTarget`. 웹훅 게시 성공 시 `{messageId→uuid}` 저장.
- ✅ **Phase 1·2 배포·검증 완료** — 인게임 채팅이 브릿지 채널에 머리+닉으로 게시됨(라이브 확인). ⚠원인 교훈: 플러그인만 배포하고 **웹 미빌드**면 `/api/minecraft/chat` 404 → 조용히 무동작(플러그인 콜백이 이제 non-2xx도 콘솔에 로깅).
- ✅ **Phase 3 — 디스코드→MC 일반 릴레이** (구현완료 2026-07-14, 봇 tsc·웹 tsc/eslint·gradle 그린):
  - 봇: `GuildMessages`+`MessageContent` 인텐트, `BRIDGE_CHANNEL_ID`, `messageCreate` 핸들러(봇/웹훅/시스템/타채널 무시, `reply.messageId` 동봉, offline→💤 리액션).
  - 웹: `src/app/api/discord/chat-relay/route.ts`(else 분기) + `minecraft.ts` `broadcastFromDiscord`. 플러그인: `http/ChatApi.handleBroadcast`(`Bukkit.broadcast`, `p.chat()` 아님=에코 없음).
- ✅ **Phase 4 — 답장 가로채기** (구현완료): 라우터 if 분기(`lookupRelayTarget` 히트→멘션/else→브로드캐스트, 단일 경로=중복 구조적 1회) + `minecraft.ts` `mentionFromDiscord` + 플러그인 `ChatApi.handleMention`→`MentionService.deliverExternalMention`(공개 라인 + 대상 pop, `/멘션` 끈 사람은 라인만) + 오프라인 시 `{offline:true}`→봇 💤.
  - 배선: `MentionService`/`ChatApi` 를 포트 오픈 전에 생성(라우트 등록이 참조), 라우트 `/api/chat/mention`·`/api/chat/broadcast` 추가.

### Phase 3·4 배포(잔여)
- [ ] **봇: Message Content Intent 켜기**(개발자 포털, privileged) — 안 켜면 content 빈 문자열=전달 0. + 봇 재시작(새 인텐트/코드).
- [ ] 프로덕션 `prisma db push`(ChatRelayMessage) — **답장 역추적에 필수**(안 하면 모든 답장이 일반 브로드캐스트로 폴백).
- [ ] 웹 재빌드+재시작(`/api/discord/chat-relay` 라우트) + 플러그인 jar 재빌드/교체/서버 재시작(`/api/chat/*` 라우트).
- [ ] 검증: ①디코 일반 메시지→인게임 `[디코] 이름: ms` ②디코가 릴레이된 플레이어 메시지에 **답장**→인게임 `[디코] 이름 → @플레이어: msg`+대상 pop **1회** ③오프라인 대상 답장→디코 💤.

---

## 부록 — 확인된 앵커 (file:line)

| 자산 | 위치 |
|---|---|
| 플러그인 아웃바운드 서명 POST | `MC_SER/.../web/WebClient.java:41-61` |
| 채팅 캡처 이중 리스너 패턴 | `MC_SER/.../chat/MentionService.java:63-72` |
| 멘션 배달 UX(pop+액션바+라인) | `MC_SER/.../chat/MentionService.java:111-121` |
| CMI 닉→온라인 Player 해석기 | `MC_SER/.../listener/WhisperBlockListener.java:67-75` |
| MentionService 로컬변수(승격 대상) | `MC_SER/.../BlockCanvasLink.java:240` |
| 인바운드 라우트 등록 블록 | `MC_SER/.../BlockCanvasLink.java:167-202` |
| HMAC 인바운드 검증 | `MC_SER/.../http/HmacAuth.java:45-51` |
| "온라인 플레이어에게 전달" 템플릿 | `MC_SER/.../http/WorldApi.java:662-698` |
| 메인스레드 홉(blocking/fire-forget) | `WorldApi.java:679-687` / `BlockCanvasLink.java:519-521` |
| 웹 인바운드 서명 검증 | `src/lib/minecraft.ts:61-91` |
| 웹→플러그인 아웃바운드 클라이언트 | `src/lib/minecraft.ts:132-161` |
| 단일 플레이어 알림 래퍼(참고) | `src/lib/minecraft.ts:640-652` |
| 디스코드 라우트 인증 템플릿 | `src/app/api/discord/membership/route.ts:22-38` |
| 웹훅 username/avatar 오버라이드 + messageId 반환 | `src/lib/discord.ts:101-143, 7-29` |
| 플레이어 머리 URL 폴백 | `src/lib/discordInfoCard.ts:263-266` |
| 봇 HMAC 서명/전송 | `bot/src/index.ts:42-72` |
| 봇 인텐트(수정 대상) | `bot/src/index.ts:127-132` |
| Profile 신원 필드(uuid/username) | `prisma/schema.prisma:46-47` |
| 닉변이 DB 미반영(주의) | `src/lib/shopPurchase.ts:260` |
