# Discord 가입·로그인 + 마크 연동 안내 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** auth.craftopia.work 와 /login 에서 Discord로 가입·로그인하고, Microsoft(마크) 연동 실패 때 원인별 안내를 보여준다.

**Architecture:** Discord OAuth 콜백이 로그아웃 상태에서 "계정 있음=로그인 / 없음=가입 마무리"로 갈라진다. 가입 대기 신원은
DB 가 아니라 `signSession` 으로 서명한 15분 쿠키에 담고, 허브의 마무리 폼(서버 액션)이 Profile 을 만든다. MS 연동은
`minecraftOAuth` 가 실패 원인을 코드로 던지고, 공용 안내 모듈을 허브·대시보드가 같이 렌더한다.

**Tech Stack:** Next 16(App Router, `src/proxy.ts`), Prisma 7 + libsql(SQLite), node:test(`--experimental-transform-types`).

**Spec:** `dev_notes/2026-12-04-discord-signup-design.md`

## Global Constraints

- DB 구조 변경 없음(db push 금지), 플러그인 변경 없음. 커밋은 사장님 요청 시에만.
- 3종 인증 기준(`hasFullVerification`): 12-05 사장님 결정으로 Discord 가입 계정(이메일·비밀번호 없음)만 이메일 단계 생략(`isDiscordOnlyAccount`). 그 외 변경 금지.
- Discord OAuth 시작은 항상 auth 호스트(`auth.<base>`, localhost 는 같은 호스트) — 등록된 콜백 주소 1개 유지.
- 가입 경로는 모두 만 14세 확인·처리방침 동의를 서버에서 강제, `ENABLE_SIGNUP=false` 면 차단.
- 관리자·매니저(`isAdminPanelAccess`)는 2단계 인증을 켠 경우에만 Discord 로그인.
- 처리방침 버전 `PRIVACY_POLICY_VERSION` 은 `v5` 유지.
- 테스트 대상 순수 모듈은 **import 0개**(노드 테스트 러너가 확장자 없는 상대 경로를 못 푼다). 타입은 `import type` 만 허용.
- 사용자 대면 문구는 한국어.

## Review Focus

1. 이메일로 이미 가입한 사람이 "Discord로 가입"을 누름 → 마무리 화면에 "이메일로 로그인 후 연동" 링크가 보여야 함(중복 계정 방지).
2. 마무리 제출 때 쿠키가 만료·위조됨 → 계정 없이 "Discord로 다시 시작" 안내 (Task 1 디코드 테스트).
3. 마무리 폼 두 번 제출(더블클릭) → Profile 1개만 (Task 5: 트랜잭션 안에서 discord_id 재확인).
4. 이용정지 계정이 Discord로 로그인 → 세션 없이 정지 안내 (Task 4 콜백, 리뷰로 확인).
5. 2단계 인증 계정이 Discord로 로그인 → 코드 화면을 반드시 거침, 매니저는 2FA 없으면 거절 (Task 1 결정 함수 테스트).

---

### Task 1: Discord 가입·로그인 순수 헬퍼

**Files:**
- Create: `src/lib/discordSignup.ts` (import 없음)
- Test: `tests/lib/discordSignup.test.ts`

**Interfaces — Produces:**
```ts
export const DISCORD_SIGNUP_COOKIE = "dc_signup";      export const DISCORD_SIGNUP_TTL_MS = 15 * 60 * 1000;
export const DISCORD_RETURN_COOKIE = "dc_oauth_return"; export const PENDING_2FA_COOKIE = "pending_2fa";
export const PENDING_2FA_TTL_MS = 5 * 60 * 1000;
export interface PendingDiscordSignup { id: string; username: string; globalName: string | null; inGuild: boolean }
export function encodePendingDiscordSignup(p: PendingDiscordSignup): string        // "dcsignup:" + hex(JSON) — 전부 소문자(signSession 이 소문자화)
export function decodePendingDiscordSignup(name: string | null | undefined): PendingDiscordSignup | null
export function suggestDiscordNickname(p: { username: string; globalName: string | null }): string // globalName→username, 2~20자
export type DiscordLoginDecision = "ok" | "needs_2fa" | "staff_needs_2fa";
export function discordLoginDecision(p: { isStaff: boolean; twoFactorEnabled: boolean }): DiscordLoginDecision
export type AuthReturn = "hub" | "dashboard";
export function parseAuthReturn(v: string | null | undefined): AuthReturn          // 그 외 값 → "hub"
export function discordStartUrl(loc: { protocol: string; host: string }, ret: AuthReturn): string
```

- [ ] **Step 1: 실패하는 테스트** — `SESSION_SECRET` 을 import 전에 설정하고 `../../src/lib/session.ts` 와 함께 사용.
  - 왕복: `decodePendingDiscordSignup(verifySession(signSession(encode(p), 0, DISCORD_SIGNUP_TTL_MS))) ` deepEqual `p`
    (p = `{ id: "123456789012345678", username: "steve_01", globalName: "스티브", inGuild: true }`).
  - 서명 1글자 변조 → `verifySession` null → decode(null) === null.
  - `decode("steve")`(일반 세션 이름), `decode("dcsignup:zz")`, `decode("dcsignup:" + hex('{"id":"abc"}'))` → 전부 null.
  - `suggestDiscordNickname({ username: "steve_01", globalName: null })` === "steve_01";
    globalName "가" → "steve_01"; 25자 globalName → 앞 20자.
  - `discordLoginDecision`: `{isStaff:false,twoFactorEnabled:false}`→"ok", `{false,true}`→"needs_2fa",
    `{true,false}`→"staff_needs_2fa", `{true,true}`→"needs_2fa".
  - `parseAuthReturn("dashboard")`→"dashboard", `parseAuthReturn("evil")`→"hub", `parseAuthReturn(null)`→"hub".
  - `discordStartUrl({protocol:"https:",host:"craftopia.work"},"dashboard")` === "https://auth.craftopia.work/api/auth/discord/start?return=dashboard";
    host "steve.craftopia.work" → 같은 auth 주소; `{protocol:"http:",host:"localhost:3100"},"hub"` → "/api/auth/discord/start?return=hub".
- [ ] **Step 2:** `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/discordSignup.test.ts` → FAIL(모듈 없음)
- [ ] **Step 3:** 구현. decode 검증: 접두사 `dcsignup:`, 짝수 길이 소문자 hex ≤ 2000자, JSON, `id` `/^\d{15,22}$/`, `username` 1~64자 문자열,
  `globalName` ≤64자 문자열 또는 null, `inGuild` boolean.
- [ ] **Step 4:** 같은 명령 → PASS

### Task 2: Microsoft 연동 실패 원인 코드 + 안내 모듈

**Files:**
- Create: `src/lib/minecraftLinkHelp.ts` (import 없음)
- Modify: `src/lib/minecraftOAuth.ts` (XSTS 401·프로필 404 처리부)
- Test: `tests/lib/minecraftLinkHelp.test.ts`, `tests/lib/minecraftOAuth.test.ts`

**Interfaces — Produces:**
```ts
// minecraftLinkHelp.ts
export type MinecraftLinkErrorCode = "cancelled" | "no_xbox_profile" | "kr_verification" | "child_account" | "xbox_region"
  | "no_java" | "already_linked" | "blocked" | "oauth_not_configured" | "invalid_state" | "oauth_failed";
export function normalizeMinecraftLinkError(raw: string | null | undefined): MinecraftLinkErrorCode // 모르는 값 → "oauth_failed"
export function oauthErrorParamCode(param: string | null | undefined): MinecraftLinkErrorCode     // "access_denied" → "cancelled"
export interface MinecraftLinkHelp { title: string; steps: string[]; links: { label: string; href: string }[] }
export function minecraftLinkHelp(code: MinecraftLinkErrorCode): MinecraftLinkHelp
export const MINECRAFT_LINK_HINT = "마인크래프트 런처에 로그인하는 Microsoft 계정으로 로그인하세요.";
export const MINECRAFT_LINK_FAQ_CODES: MinecraftLinkErrorCode[] = ["no_java", "kr_verification", "no_xbox_profile", "child_account"];
// minecraftOAuth.ts (import type 만)
export function xstsFailureCode(xerr: unknown): MinecraftLinkErrorCode
export class MinecraftOAuthError extends Error { readonly code: MinecraftLinkErrorCode }
```

- [ ] **Step 1: 실패하는 테스트**
  - `xstsFailureCode(2148916233)`→"no_xbox_profile", `2148916235`→"xbox_region", `2148916236`·`2148916237`·`"2148916236"`→"kr_verification",
    `2148916238`→"child_account", `123`·`undefined`→"oauth_failed".
  - `normalizeMinecraftLinkError("kr_verification")` 그대로, `"<script>"`→"oauth_failed"; `oauthErrorParamCode("access_denied")`→"cancelled".
  - 모든 코드: `minecraftLinkHelp(c).title` 비어있지 않음. `kr_verification` 링크에 `https://account.xbox.com/` 포함,
    `no_xbox_profile` 에 `https://www.xbox.com/`, `child_account` 에 `https://family.microsoft.com/`.
  - `exchangeCodeForIdentity`: `globalThis.fetch` 를 순서대로 응답하는 스텁으로 바꿔
    ① MS 토큰 200 ② XBL 200(`Token`,`DisplayClaims.xui[0].uhs`) ③ XSTS 401 `{XErr:2148916236}` → `MinecraftOAuthError` code "kr_verification" 로 reject;
    같은 앞 4단계 성공 + 프로필 404 → code "no_java".
- [ ] **Step 2:** `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/minecraftLinkHelp.test.ts tests/lib/minecraftOAuth.test.ts` → FAIL
- [ ] **Step 3:** 구현. 안내 문구는 설계 문서 표 그대로(원인 → 할 일). `no_java` 는 세 갈래(다른 MS 계정 / 런처에서 자바 1회 실행·게임패스 포함 / 베드락 전용 불가).
- [ ] **Step 4:** 같은 명령 → PASS

### Task 3: 서버 액션 공용 오리진 + 2FA 이어받기 액션

**Files:**
- Create: `src/lib/actionOrigin.ts`
- Modify: `src/app/actions/auth.ts` (로컬 `getDynamicConfig`·`authHubUrl` 를 import 로 교체, `takePendingTwoFactor` 추가)

**Interfaces — Produces:**
```ts
export async function getActionOrigin(): Promise<{ isLocal: boolean; protocol: string; baseDomain: string; cookieDomain: string | undefined }>
export function authHubUrlFor(o: { protocol: string; baseDomain: string; isLocal: boolean }, query?: string): string // local: /auth?q, prod: auth.<base>/?q
export async function takePendingTwoFactor(): Promise<{ tempToken: string } | { error: string }> // PENDING_2FA_COOKIE 읽고 지움
```
- [ ] **Step 1:** 동작 동일하게 이동(기존 `getDynamicConfig` 본문 그대로). `takePendingTwoFactor` = 쿠키 → `verifySession` 이 `:temp_2fa` 로 끝나면 토큰 반환, 아니면 "다시 로그인" 오류. 쿠키 삭제는 `domain: cookieDomain`.
- [ ] **Step 2:** tsc(아래 Task 10 명령) 통과.

### Task 4: Discord 시작·콜백 — 로그인/가입 분기

**Files:** Modify `src/app/api/auth/discord/start/route.ts`, `src/app/api/auth/discord/callback/route.ts`

**Interfaces — Consumes:** Task 1 전부, `signSession`, `getModerationState`/`blockedMessage`, `isAdminPanelAccess`, `creatorUrl`/`mainSiteUrl`/`cookieDomain`(publicUrl).
**Produces (허브 쿼리):** `?connected=login`, `?error=signup_closed|staff_2fa_required|not_guild_member|guild_check_failed`, 가입 대기 시 `/auth`(쿠키로 판단).

- [ ] start: `return` 쿼리 → `parseAuthReturn` → `DISCORD_RETURN_COOKIE`(600초) 설정.
- [ ] 콜백 로그아웃 분기:
  - `discord_id` 로 Profile 조회 → 있으면: 정지면 `?error=<blockedMessage>`; `discordLoginDecision({ isStaff: isAdminPanelAccess(role), twoFactorEnabled: two_factor_enabled && !!two_factor_secret })`
    → `staff_needs_2fa` 거절 / `needs_2fa` 는 `PENDING_2FA_COOKIE` = `signSession(creator+":temp_2fa",0,PENDING_2FA_TTL_MS)`(domain=cookieDomain) 후
    `mainSiteUrl('/login?step=2fa' + (hub ? '&auth=true' : ''))` / `ok` 는 session 쿠키(30일, domain) + CreatorLog `LOGIN`("Discord 로그인") +
    `recordLoginAttempt("discord:"+id, ip, true, "discord")` → hub `?connected=login` 또는 `creatorUrl(creator, "/dashboard")`.
  - 없으면: `ENABLE_SIGNUP==="false"` → `signup_closed`; 길드 게이트(연동과 같은 코드 경로, 미참여면 거절);
    통과 → `DISCORD_SIGNUP_COOKIE` = `signSession(encodePendingDiscordSignup(...),0,TTL)`(host-only, httpOnly, lax) → `/auth`.
  - 로그인 상태 분기(연동)는 그대로. 모든 응답에서 state·return 쿠키 정리.
- [ ] tsc 통과.

### Task 5: 가입 마무리 액션·폼 + 허브 로그아웃 화면

**Files:**
- Create: `src/app/actions/discordSignup.ts`, `src/components/auth/DiscordSignupForm.tsx`, `src/components/auth/DiscordIcon.tsx`
- Modify: `src/app/auth/page.tsx`

**Interfaces — Produces:**
```ts
export async function completeDiscordSignup(formData: FormData): Promise<{ error: string } | { success: true; redirectUrl: string }>
export async function cancelDiscordSignup(): Promise<{ success: true }>
// DiscordSignupForm props: { discordUsername: string; suggestedNickname: string; emailLoginHref: string }
```
- [ ] 액션 검증 순서: 가입 중단 → IP 레이트리밋(`dcsignup:`+ip, 5회/15분) → 쿠키 디코드(없으면 "가입 정보가 만료됐어요. Discord로 다시 시작해 주세요.")
  → 닉네임 2~20자 → `age_consent` → `privacy_consent` → `isIdentityBlockedStrict("discord_id")`(throw 시 일시 오류)
  → `prisma.$transaction(async tx => { discord_id 재확인(있으면 "이미 가입된 Discord 계정이에요. Discord로 로그인해 주세요."); create })`.
- [ ] create 필드: role "user", `creator_name = generateUniqueHandle(nickname, username)`, display_name, discord_id/username/in_guild,
  privacy_consented(+at, version=PRIVACY_POLICY_VERSION), age_confirmed(+at). email·password 없음.
- [ ] 이후: 가입 쿠키 삭제, session 쿠키, CreatorLog `SIGNUP`("Discord 회원가입 (user)"), `evaluateBuildAccess` → `authHubUrlFor(o, "connected=signup")`.
- [ ] 허브 로그아웃 화면: 유효한 가입 쿠키면 `DiscordSignupForm`, 아니면 "Discord로 로그인 / 가입"(1순위, `/api/auth/discord/start?return=hub`, 미설정이면 숨김) + "이메일로 로그인 / 회원가입"(2순위).
  새 오류·완료 문구(`signup_closed`, `staff_2fa_required`, `connected=login|signup`). 기존 Discord SVG 는 `DiscordIcon` 으로 이동.
- [ ] tsc 통과.

### Task 6: /login — Discord 버튼 + 2FA 이어받기

**Files:** Modify `src/app/login/page.tsx`
- [ ] 폼 아래 "또는" 구분선 + 버튼: 로그인 탭 "Discord로 로그인", 가입 탭 "Discord로 가입"(+한 줄: "이메일 없이 시작해요. 건축 권한엔 나중에 이메일·비밀번호 추가가 필요해요.").
  클릭 → `window.location.href = discordStartUrl(window.location, fromAuth ? "hub" : "dashboard")`.
- [ ] `?step=2fa` 면 마운트 시 `takePendingTwoFactor().then(...)` 으로 `requires2FA`·`tempToken` 설정(effect 본문에서 직접 setState 금지 — lint), 이후 기존 `verify2faLoginAction` 그대로.
- [ ] tsc·eslint 통과.

### Task 7: MS 연동 — 돌아갈 곳 + 원인별 안내 UI

**Files:**
- Create: `src/components/auth/MinecraftLinkHelp.tsx` (훅 없음 — 서버·클라 공용)
- Modify: `src/app/api/auth/minecraft/start/route.ts`, `.../minecraft/callback/route.ts`, `src/components/auth/HubConnections.tsx`, `src/components/dashboard/MinecraftIntegration.tsx`, `src/app/auth/page.tsx`

**Interfaces — Produces:** `MinecraftLinkHelpCard({ code, retryHref })`, `MinecraftLinkFaq()`; 쿠키 `mc_oauth_return`; 허브 쿼리 `?mc_error=<code>|mc_linked=1`.
- [ ] start: `return=hub` 면 `mc_oauth_return=hub`(600초). callback: hub 면 `publicUrl(req, "/auth?..")`, 아니면 기존 대시보드. `oauthError` → `oauthErrorParamCode`,
  catch → `error instanceof MinecraftOAuthError ? error.code : "oauth_failed"`.
- [ ] 허브: `mc_error`/`mc_linked` 표시, Minecraft 연결 링크에 `?return=hub`, 미연결 카드 아래 `MINECRAFT_LINK_HINT`,
  **이메일 로그인 줄**(없으면 "추가(선택)" → 대시보드 `/dashboard/connections`), 일반 회원이 `hasFullVerification` 미완료면 남은 것 한 줄(12-05: Discord 가입은 이메일 제외).
- [ ] 대시보드 `MinecraftIntegration`: `mcErrorText` → `MinecraftLinkHelpCard`, 버튼 옆 힌트 + `MinecraftLinkFaq`.
- [ ] tsc·eslint 통과.

### Task 8: 비밀번호 없는 계정 화면

**Files:** Modify `src/components/creator/AccountDeletion.tsx`, `src/app/actions/auth.ts`(`deleteAccountAction`), `src/app/sites/[site]/dashboard/account/page.tsx`
- [ ] `AccountDeletion` prop `hasPassword`(기본 true). false 면 "본인 확인 — 아이디 입력"(placeholder = 핸들).
- [ ] `deleteAccountAction`: 비밀번호 없는 계정은 입력값(앞 `@` 제거·소문자)이 `creator_name` 과 같아야 통과("아이디가 일치하지 않습니다.").
- [ ] 계정 페이지: 비밀번호 없으면 `PasswordForm` 대신 "외부 계정 연동에서 이메일 로그인을 추가할 수 있어요(선택)" 링크.
- [ ] tsc 통과.

### Task 9: 처리방침·위키 문구

**Files:** Modify `src/app/privacy/page.tsx`, `src/components/dashboard/PrivacyConsentModal.tsx`, `src/components/creator/PrivacyConsentStatus.tsx`, `docs/getting-started/signup.md`, `docs/getting-started/account-linking.md`
- [ ] "Discord로는 신규 계정이 생성되지 않습니다" 제거 → "Discord로 가입·로그인하거나 계정에 연동할 때 수집". Discord 행 이름 "Discord 가입·로그인·연동".
  회원가입 행에 "Discord로 가입하면 이메일·비밀번호 없이 가입(이메일 인증 생략), 원하면 가입 후 추가". 국외이전 Discord 시점에 "가입·로그인" 추가. 버전 v5 유지.
- [ ] 위키: signup.md 에 "Discord로 가입하기"·"Discord로 로그인" 절, account-linking.md "Microsoft 인증에 실패했어요"를 원인별 안내로.

### Task 10: 검증

- [ ] 테스트: `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/discordSignup.test.ts tests/lib/minecraftLinkHelp.test.ts tests/lib/minecraftOAuth.test.ts tests/lib/roles-verification.test.ts tests/lib/session.test.ts tests/security/session-revocation.test.ts` → 전부 PASS
- [ ] 타입: `node scripts/run-node.mjs node_modules/typescript/bin/tsc --noEmit -p .` → 오류 0
- [ ] 린트(바꾼 파일만): `node scripts/run-node.mjs node_modules/eslint/bin/eslint.js <changed files>` → 신규 오류 0
- [ ] 브라우저(dev 3100, 읽기만 — **가입 제출 금지: dev 도 라이브 dev.db 를 씀**): `/auth` 로그아웃 화면 버튼, `/login` 두 탭 버튼,
  서명한 가입 쿠키로 `/auth` 마무리 폼 렌더, `/auth?mc_error=kr_verification`·`no_java` 안내 렌더, 콘솔 오류 없음.
