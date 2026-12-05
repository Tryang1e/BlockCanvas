# 일반 사용자 클라우드 레벨(Lv.1~4) + 구독 용량 상향 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 일반 사용자가 상점(웹·인게임)에서 클라우드 레벨 Lv.2~4를 사서 저장 용량을 영구히 늘리고, 라이트 구독 10GB·일반 구독 20GB로 올린다.

**Architecture:** `Profile.user_level`(산 레벨)과 `Profile.playtime_minutes_total`(레벨 자격용 누적 접속분)을 역할과 별도 칸으로 둔다. 용량은 `worldQuota.ts` 의 `profileQuotaBytes({ role, user_level })` = max(역할 용량, 레벨 용량) 하나로만 구한다. 가격·자격 규칙은 import 없는 `userLevel.ts`, 스냅샷과 결제는 플롯 확장권과 같은 결제 사가를 쓰는 `userLevelPurchase.ts` 가 맡고, 웹 상점과 인게임 `/상점` 이 같은 스냅샷·같은 코어를 쓴다.

**Tech Stack:** Next.js 16(App Router·서버 액션) · React 19 · Prisma 7 + libsql(SQLite, 라이브 DB = 루트 `dev.db`) · node:test(`--experimental-transform-types`) · Paper 플러그인(Java 21, Gradle 8.8, JUnit 5).

**Spec:** `docs/superpowers/specs/2026-12-05-user-level-tiers-design.md`

## Global Constraints

- 레벨 표(스펙 §1): Lv.1 1GB / Lv.2 3GB·30,000코인·20시간·10,000블록 / Lv.3 5GB·50,000코인·50시간·30,000블록 / Lv.4 10GB·200,000코인·200시간·100,000블록. 한 칸씩만 오른다.
- 역할 용량: user 1GB · lite **10GB** · creator **20GB**(`pro` 도 20GB) · official 50GB · manager/admin 무제한. 월드 개수 한도(`getMaxWorlds`)는 그대로 둔다.
- 화면 이름은 **"레벨"**(Lv.N). 역할을 부르는 "등급"이라는 말을 레벨에 쓰지 않는다. 화폐는 "코인"("골드" 금지). 사용자에게 보이는 문구는 모두 한국어.
- 레벨 자격은 메인 서버 활동만 센다: `block_net_total`(손으로 놓은 순설치), `playtime_minutes_total`(잠수 제외 누적분). 플러그인의 활동 보고 코드는 바꾸지 않는다.
- 산 레벨은 유저 행동으로 내려가지 않는다. 역할·구독을 바꾸는 코드(스윕, 구독 구매, Patreon, 어드민 구독 조정)는 `user_level` 을 건드리지 않는다.
- 기존 접속 코인 보상(`playtime_minutes_paid` 워터마크)과 일퀘 진행도의 동작은 그대로다.
- 테스트가 직접 import 하는 `src/lib/userLevel.ts`·`src/lib/worldQuota.ts` 는 import 가 하나도 없어야 한다(노드 테스트는 `@/` 경로를 못 푼다). 서버 모듈은 `tests/lib/shop-nickname.test.ts` 의 VM 하네스(transpile → `runInNewContext` → `require` 스텁)로 시험한다.
- Next.js 코드(서버 액션·라우트 핸들러·클라이언트 컴포넌트)를 쓰기 전에 `node_modules/next/dist/docs/` 의 해당 안내를 읽는다(AGENTS.md).
- 테스트 한 파일 실행: `node scripts/run-node.mjs --experimental-transform-types --test <파일>`. 태스크마다 끝에 `npm run check` 와 `npm run lint` 를 통과시킨다.
- ⚠ 라이브 안전
  - 루트 `dev.db` 가 라이브 DB 다. 칼럼 추가는 태스크 1의 승인된 단계에서만 한다. `prisma db push`, 직접 SQL은 쓰지 않는다.
  - `npm run build`, 웹 서버 재시작, `git stash` 는 금지다. 라이브 `next start` 가 이 폴더에서 돈다.
  - 개발 서버로 화면을 볼 때는 보기만 한다. '해금하기' 같은 결제 버튼은 누르지 않는다. 라이브 DB와 라이브 코인이다.
  - 커밋·푸시는 사장님이 요청할 때만 한다. 그래서 각 태스크의 마지막 단계는 커밋 대신 "변경 파일 확인"이다.
  - 작업 트리에는 다른 작업의 미커밋 변경이 있다(`src/lib/map-tiles/*`, `src/lib/minecraft.ts`, `scripts/preview-ui.mjs`, `scripts/build-ui-poc-pack.mjs`, `tests/lib/map-*`, `docs/superpowers/` 의 다른 문서). 건드리지도, 스테이징하지도 않는다.
  - `MC_SER/Server/`(라이브 마크 서버 폴더)는 태스크 10의 배포 단계에서만 고친다.
- 플러그인 빌드는 하위 셸에서 돌린다. 메인 셸의 작업 폴더가 바뀌지 않게 하기 위해서다.
  `(cd /c/Github/BlockCanvas/MC_SER && JAVA_HOME="C:/Program Files/Java/jdk-21" ./.gradle-bin/gradle-8.8/bin/gradle --offline --no-daemon -g .gradle-user <태스크>)`

## Review Focus

1. **같은 화면에서 두 번 누르기(더블클릭·두 창)** — Lv.2→3 결제 뒤 Lv.3→4가 연달아 결제되면 안 된다. 두 번째 요청은 결제 전에 "화면이 오래됐어요"로 거절되고, 동시에 들어온 두 요청 중 늦은 쪽은 환불된다. → 태스크 6 테스트 "더블클릭"·"동시 구매".
2. **구독 만료 뒤 용량** — 만료 스윕은 역할만 `user` 로 바꾼다. 이때 Lv.3 유저는 1GB가 아니라 5GB를 유지해야 한다. → 태스크 2 테스트 "구독이 끝나 user 로 강등돼도".
3. **줄어드는 접속시간 보고** — 연동 마크 계정을 바꿨거나 잠수 판정이 1분 출렁일 수 있다. 저장된 합계는 줄지 않는다. → 태스크 4 테스트 "작은 보고는 합계를 낮추지 않는다".
4. **구 웹 + 신 jar** — 스냅샷에 `userLevel` 이 없으면 인게임 13번 칸을 그리지 않는다. 칸을 그리고 오작동하면 안 된다. → 태스크 9 테스트 `missingBlockHidesSlot`.
5. **어드민이 가격을 0으로 설정** — 결제 없이 해금된다. 코인 원장(spend)에는 아무것도 남지 않는다. → 태스크 3 테스트 "조건 0", 태스크 6 테스트 "가격 0".

---

### Task 1: 레벨 칼럼 2개 — 스키마 + 추가·백필 스크립트 + 라이브 적용

이 저장소는 칼럼을 `prisma db push` 대신 `scripts/add-*-columns.mjs` 의 `ALTER TABLE ... ADD COLUMN` 으로 추가해 왔다(`scripts/add-minecraft-identity-columns.mjs` 참고). 스펙 §4.2의 백필도 같은 스크립트가 한다.

**Files:**
- Create: `scripts/add-user-level-columns.mjs`
- Test: `tests/lib/user-level-columns.test.ts`
- Modify: `prisma/schema.prisma:64`(`playtime_minutes_paid` 줄 다음)

**Interfaces:**
- Produces: `addUserLevelColumns(client: import('@libsql/client').Client): Promise<{ added: string[]; backfilled: number }>`. CLI는 `node scripts/add-user-level-columns.mjs [--database path]` 이고, 기본값은 루트 `dev.db` 다.
- Produces: Prisma `Profile.user_level: number` 와 `Profile.playtime_minutes_total: number`. 이후 모든 태스크가 생성된 클라이언트 타입으로 쓴다.

- [ ] **Step 1: 실패하는 테스트 작성** — `tests/lib/minecraft-identity.test.ts` 의 스키마 테스트처럼 쓴다. `createClient({ url: "file::memory:?cache=shared" })` 를 쓰고, `describe(..., { concurrency: 1 })` 로 감싼다.

```ts
const { addUserLevelColumns } = await import("../../scripts/add-user-level-columns.mjs");

test("두 칸을 추가하고 접속 보상 워터마크로 합계를 채운다(재실행해도 같다)", async () => {
  // 준비: CREATE TABLE "Profile" ("id" TEXT PRIMARY KEY, "playtime_minutes_paid" INTEGER NOT NULL DEFAULT 0)
  //       행: ('a', 600), ('b', 0)
  assert.deepEqual(await addUserLevelColumns(client), { added: ["Profile.user_level", "Profile.playtime_minutes_total"], backfilled: 1 });
  // a → user_level 1, playtime_minutes_total 600 / b → 1, 0
  assert.deepEqual(await addUserLevelColumns(client), { added: [], backfilled: 0 });
});

test("이미 더 큰 합계는 덮어쓰지 않는다", async () => {
  // a 의 playtime_minutes_total 을 700 으로 올린 뒤 재실행 → 700 유지, backfilled 0
});

test("칼럼 정의는 Prisma Int @default 와 같다", async () => {
  // PRAGMA table_info("Profile"):
  //   user_level             → type "INTEGER", notnull 1, dflt_value "1"
  //   playtime_minutes_total → type "INTEGER", notnull 1, dflt_value "0"
});

test("Profile 표가 없으면 아무것도 바꾸지 않고 실패한다", async () => {
  await assert.rejects(addUserLevelColumns(emptyClient), /Profile table not found/);
});
```

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/user-level-columns.test.ts` → FAIL(모듈 없음).

- [ ] **Step 3: `scripts/add-user-level-columns.mjs` 구현** — `add-minecraft-identity-columns.mjs` 의 뼈대(쓰기 트랜잭션, `PRAGMA table_info`, 형이 다르면 throw, CLI `main()`)를 그대로 쓴다. DDL과 백필은 정확히 이렇다.

```sql
ALTER TABLE "Profile" ADD COLUMN "user_level" INTEGER NOT NULL DEFAULT 1
ALTER TABLE "Profile" ADD COLUMN "playtime_minutes_total" INTEGER NOT NULL DEFAULT 0
UPDATE "Profile" SET "playtime_minutes_total" = "playtime_minutes_paid" WHERE "playtime_minutes_total" < "playtime_minutes_paid"
```

  `backfilled` 는 UPDATE 의 `rowsAffected` 다. 머리 주석에 두 가지를 적는다. 하나는 "실행 전 백업 권장"이고, 다른 하나는 `playtime_minutes_paid` 가 실제보다 최대 한 보상 간격(60분) 적다는 점이다(스펙 §4.2).

- [ ] **Step 4: 실행해서 통과 확인** — 같은 명령 → PASS 4개.

- [ ] **Step 5: 스키마에 두 칸 추가** — `prisma/schema.prisma` 의 `playtime_minutes_paid` 줄 바로 다음에 넣는다. 주석은 기존 칸 수준으로 쓴다.

```prisma
  playtime_minutes_total    Int                 @default(0) // 레벨 자격용 누적 접속분(메인 서버·잠수 제외). 활동 보고의 누적값을 max 로만 따라간다(줄지 않음). 보상 워터마크(playtime_minutes_paid)와 별개.
  user_level                Int                 @default(1) // 상점에서 산 클라우드 레벨 1~4(영구, 역할·구독과 무관). 용량 = max(역할, 레벨) — worldQuota.profileQuotaBytes
```

- [ ] **Step 6: 사본에서 스키마 일치 확인** — 루트 `dev.db` 를 스크래치 폴더에 복사하고 스크립트를 `--database <사본>` 으로 돌린다. 그다음 PowerShell에서 `$env:DATABASE_URL="file:<사본 절대경로>"; npx prisma db pull --print` 를 실행한다. 출력의 `Profile` 에 `user_level Int @default(1)` 와 `playtime_minutes_total Int @default(0)` 가 보이면 된다. 사본만 쓰고, 루트 `dev.db` 는 건드리지 않는다.

- [ ] **Step 7: 라이브 적용 + 클라이언트 생성 — 컨트롤러가 직접 하고 사장님 승인이 필요하다(서브에이전트 금지)**
  왜 먼저 하는가: 라이브 `next start` 는 재시작될 때 `node_modules` 의 Prisma 클라이언트를 읽는다. 클라이언트가 라이브 DB에 없는 칸을 알면 재시작 순간 Profile 조회가 전부 실패한다. 칸이 먼저 있으면 지금 도는 구 빌드는 영향이 없다(구 클라이언트는 자기가 아는 칸만 조회하고, 새 칸에는 기본값이 있다).
  1. 백업: `$env:BC_BACKUP_DIR="backups/db-manual"; node scripts/backup-db.mjs`. 백업 폴더를 따로 쓰는 이유는 정기 백업 보존 개수를 건드리지 않기 위해서다.
  2. `node scripts/add-user-level-columns.mjs` → `Added Profile.user_level, Profile.playtime_minutes_total … backfilled N` 가 나오면 된다.
  3. `npx prisma generate` → 성공해야 한다. 파일 잠김(EPERM)으로 실패하면 멈추고 사장님께 보고한다. 라이브 서버를 끄지 않는다.
  승인이 없으면 이 단계 전체를 하지 않고 멈춘다. 이후 태스크는 생성된 클라이언트 없이는 타입 검사가 안 된다.

- [ ] **Step 8: 검증** — `npm run check` → 에러 0(아직 아무도 새 칸을 안 쓰므로 기존 상태 그대로). 변경 파일 확인: `git status --short -- prisma/schema.prisma scripts/add-user-level-columns.mjs tests/lib/user-level-columns.test.ts`.

---

### Task 2: 용량 단일 출처 — `worldQuota.ts` + 모든 호출부 + 구독 용량 상향

**Files:**
- Modify: `src/lib/worldQuota.ts`
- Test: `tests/lib/world-quota-levels.test.ts`
- Modify(호출부): `src/app/actions/worlds.ts:7,123,340` · `src/lib/worldQuotaEnforcement.ts:2,39-45,103-109`(+`OwnerProfile`) · `src/lib/minecraftStatus.ts:3,38` · `src/app/api/minecraft/world-register/route.ts:7,71` · `src/app/adminpage/users/[id]/page.tsx:7,85` · `src/app/adminpage/worlds/page.tsx:3,47,60` · `src/lib/shopPurchase.ts:23,159,169`
- Modify(옛 숫자 문구): `src/lib/roles.ts:27` · `src/lib/subscription.ts:8,10,134` · `src/lib/shopPurchase.ts:274,328` · `src/lib/patreonGrant.ts:15,22` · `src/app/api/shop/subscription/route.ts:10` · `src/app/actions/shop.ts:97` · `src/lib/economyConfig.ts:38` · `src/app/adminpage/economy/EconomyClient.tsx:62`

**Interfaces:**
- Consumes: 태스크 1의 `Profile.user_level`.
- Produces(전부 `src/lib/worldQuota.ts`, import 없음):
  - `roleQuotaBytes(role: string | null | undefined): number` — 지금의 `getWorldQuotaBytes` 를 이름만 바꾼 것이다(옛 이름은 남기지 않는다). 무제한은 `Infinity`.
  - `USER_LEVEL_MAX = 4`
  - `clampUserLevel(level: number | null | undefined): number` — 1~4 정수. 유한한 수가 아니면 1, 소수는 내림.
  - `levelQuotaBytes(level: number | null | undefined): number` — clamp 한 뒤 1·3·5·10GB.
  - `userLevelQuotaLadder(): { level: number; quotaBytes: number }[]` — Lv.1~4 순서.
  - `profileQuotaBytes(p: { role: string | null; user_level: number }): number` — `Math.max(roleQuotaBytes, levelQuotaBytes)`. 두 키가 모두 필수라서, `user_level` 을 select 하지 않은 객체를 넘기면 컴파일 에러가 난다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
import { roleQuotaBytes, clampUserLevel, levelQuotaBytes, userLevelQuotaLadder, profileQuotaBytes, getMaxWorlds } from "../../src/lib/worldQuota.ts";
const GB = 1024 ** 3;

test("역할 용량: user 1 · lite 10 · creator/pro 20 · official 50GB · 운영진 무제한", () => {
  assert.deepEqual(["user", "lite", "creator", "pro", "official"].map(roleQuotaBytes), [1, 10, 20, 20, 50].map((n) => n * GB));
  assert.equal(roleQuotaBytes("manager"), Infinity);
  assert.equal(roleQuotaBytes("admin"), Infinity);
  assert.equal(roleQuotaBytes("weird"), 1 * GB);
  assert.equal(roleQuotaBytes(null), 1 * GB);
});
test("레벨은 1~4 정수로 자른다", () => {
  assert.deepEqual([0, 5, NaN, null, undefined, 2.7, -3, Infinity].map(clampUserLevel), [1, 4, 1, 1, 1, 2, 1, 1]);
});
test("레벨 용량 1·3·5·10GB, 범위 밖은 자른 값", () => {
  assert.deepEqual([1, 2, 3, 4, 0, 9].map(levelQuotaBytes), [1, 3, 5, 10, 1, 10].map((n) => n * GB));
  assert.deepEqual(userLevelQuotaLadder(), [1, 3, 5, 10].map((n, i) => ({ level: i + 1, quotaBytes: n * GB })));
});
test("프로필 용량 = max(역할, 레벨)", () => {
  assert.equal(profileQuotaBytes({ role: "user", user_level: 3 }), 5 * GB);
  assert.equal(profileQuotaBytes({ role: "lite", user_level: 3 }), 10 * GB);
  assert.equal(profileQuotaBytes({ role: "lite", user_level: 4 }), 10 * GB);
  assert.equal(profileQuotaBytes({ role: "creator", user_level: 4 }), 20 * GB);
  assert.equal(profileQuotaBytes({ role: "admin", user_level: 1 }), Infinity);
});
test("구독이 끝나 user 로 강등돼도 산 레벨 용량이 남는다", () => {
  // 만료 스윕은 role 만 lite→user 로 바꾼다
  assert.equal(profileQuotaBytes({ role: "user", user_level: 3 }), 5 * GB);
  assert.equal(profileQuotaBytes({ role: "user", user_level: 1 }), 1 * GB);
});
test("월드 개수 한도는 레벨과 무관하게 그대로", () => {
  assert.deepEqual(["user", "lite", "creator"].map(getMaxWorlds), [7, 14, 14]);
});
```

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/world-quota-levels.test.ts` → FAIL(`roleQuotaBytes` 없음).

- [ ] **Step 3: `src/lib/worldQuota.ts` 구현** — 위 Interfaces 그대로 만든다. 머리 주석의 숫자도 새 구조로 고친다. 새 주석 내용: 역할 용량 user 1/lite 10/creator 20/official 50GB/admin 무제한. 일반 사용자는 산 레벨 용량(1·3·5·10GB)과 역할 용량 중 큰 쪽을 쓴다. "용량은 역할이 유일한 결정자" 문장은 "프로필 용량은 `profileQuotaBytes` 하나로만 구한다"로 바꾼다. 2026-12-05 상향(lite 5→10, creator 10→20) 이력 한 줄도 넣는다.

- [ ] **Step 4: 실행해서 통과 확인** — 같은 명령 → PASS.

- [ ] **Step 5: 호출부 이전** — 모든 `getWorldQuotaBytes(x.role)` 를 `profileQuotaBytes(x)` 로 바꾼다. 상점 구독 상품 설명만 `roleQuotaBytes("creator")` 와 `roleQuotaBytes("lite")` 를 쓴다.
  - `worldQuotaEnforcement.ts` 의 `evaluateQuota` 는 `as OwnerProfile | null` 캐스트 때문에 select 에서 `user_level` 이 빠져도 컴파일이 된다. 그러면 Lv.1 로 조용히 계산된다. 그래서 캐스트를 없앤다. select 를 상수 `OWNER_SELECT`(기존 칸 + `user_level`)로 빼고, `type OwnerProfile = Prisma.ProfileGetPayload<{ select: typeof OWNER_SELECT }>` 로 유도한다(`import type { Prisma } from "@prisma/client"`).
  - `getQuotaUsage` 의 select 에도 `user_level: true` 를 넣는다.
  - `adminpage/worlds/page.tsx` 의 select 에 `user_level: true` 를 넣는다.

- [ ] **Step 6: 옛 숫자 문구 정리** — Files 의 "옛 숫자 문구" 목록을 새 값(lite 10GB, 프리미엄·creator 20GB)으로 고친다. 어드민 라벨 문구는 정확히 `"라이트 구독 가격 (프리미엄과 동일 혜택 · 클라우드 10GB · 포트폴리오 없음)"`. 그다음 `grep -rnE "[0-9]+ ?GB|[0-9]+기가" src --include=*.ts --include=*.tsx | grep -v "map-tiles\|native-map"` 를 돌려 남은 줄을 하나씩 본다. 예시 문자열(`"5 GB"` 같은 타입 주석 예)만 남아야 한다.

- [ ] **Step 7: 검증**
  - `grep -rn "getWorldQuotaBytes" src tests` → 출력 없음.
  - `npm run check` → 에러 0. 빠진 select 가 있으면 여기서 잡힌다.
  - `npm run lint` → 경고 0.
  - 테스트 → `world-quota-levels.test.ts` 와 `subscription-clocks.test.ts` 가 PASS.
  - 변경 파일 확인: `git status --short` 로 이 태스크의 파일만 바뀌었는지 본다.

---

### Task 3: 레벨 규칙(`userLevel.ts`) + 경제 설정 9개 + 어드민 경제 설정 화면

**Files:**
- Create: `src/lib/userLevel.ts`(import 없음, 클라이언트도 import)
- Test: `tests/lib/user-level.test.ts`
- Modify: `src/lib/economyConfig.ts` · `src/app/adminpage/economy/EconomyClient.tsx`(그룹 + `SOURCE_LABEL`) · `src/app/adminpage/users/[id]/UserEconomyControls.tsx`(`SOURCE_LABEL`)

**Interfaces:**
- Produces(`src/lib/userLevel.ts`):
  - `interface UserLevelConfig { userLevel2Price; userLevel3Price; userLevel4Price; userLevel2PlaytimeHours; userLevel3PlaytimeHours; userLevel4PlaytimeHours; userLevel2Blocks; userLevel3Blocks; userLevel4Blocks: number }`
  - `const USER_LEVEL_DEFAULTS: UserLevelConfig` — 30000/50000/200000 · 20/50/200 · 10000/30000/100000
  - `interface UserLevelRule { level: number; price: number; playtimeMinutes: number; blocks: number }`
  - `userLevelRule(cfg: UserLevelConfig, level: number): UserLevelRule | null` — 정수 2·3·4만 규칙이 있고, 나머지는 null.
  - `interface UserLevelProgress { level: number; playtimeMinutes: number; blocks: number }` — `level` 은 호출 측이 `clampUserLevel` 한 현재 레벨.
  - `interface NextUserLevelStatus { level: number; price: number; playtime: { haveMinutes: number; needMinutes: number; met: boolean }; blocks: { have: number; need: number; met: boolean }; eligible: boolean }`
  - `nextUserLevelStatus(cfg: UserLevelConfig, p: UserLevelProgress): NextUserLevelStatus | null` — 다음 = `p.level + 1`. 규칙이 없으면(Lv.4) null. 기준은 "이상"이면 충족.
  - `missingRequirementsText(s: NextUserLevelStatus): string` — 모자란 조건만 `" · "` 로 잇는다. 시간은 `Math.floor(분/60)`, 숫자는 `toLocaleString("ko-KR")`. 다 채웠으면 `""`.
  - `gbLabel(bytes: number): string` — `"5GB"`(정수 GB, 공백 없음). 무한대는 `"무제한"`.
  - `userLevelBuyBlocker(i: { linked: boolean; balance: number | null; next: NextUserLevelStatus | null }): string | null` — 웹 버튼을 막는 이유를 돌려준다. 아래 순서로 처음 걸리는 것 하나만이다.
    1. `next` 가 null → `"최고 레벨이에요"`
    2. 미연동 → `"마인크래프트 연동이 필요해요"`
    3. 자격 미달 → `"조건을 채우면 살 수 있어요"`
    4. 가격 > 0 이고 잔액이 null → `"코인 잔액을 확인할 수 없어요"`
    5. 가격 > 0 이고 잔액 < 가격 → `"코인이 부족해요"`
    6. 다 통과 → `null`
- Produces(`economyConfig.ts`): `interface EconomyConfig extends UserLevelConfig`. 기본값은 `...USER_LEVEL_DEFAULTS`. 키 9개:
  - 가격: `shop_user_level2_price` · `shop_user_level3_price` · `shop_user_level4_price`
  - 접속시간: `user_level2_playtime_hours` · `user_level3_playtime_hours` · `user_level4_playtime_hours`
  - 블록: `user_level2_blocks` · `user_level3_blocks` · `user_level4_blocks`
  - `MIN_ONE`·`MAX_VALUE` 에는 넣지 않는다. 0을 허용한다(가격 0 = 무료 해금, 조건 0 = 조건 없음).

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
import { USER_LEVEL_DEFAULTS as cfg, userLevelRule, nextUserLevelStatus, missingRequirementsText, gbLabel, userLevelBuyBlocker } from "../../src/lib/userLevel.ts";

test("기본값은 사장님 표 그대로", () => {
  assert.deepEqual(userLevelRule(cfg, 2), { level: 2, price: 30000, playtimeMinutes: 1200, blocks: 10000 });
  assert.deepEqual(userLevelRule(cfg, 3), { level: 3, price: 50000, playtimeMinutes: 3000, blocks: 30000 });
  assert.deepEqual(userLevelRule(cfg, 4), { level: 4, price: 200000, playtimeMinutes: 12000, blocks: 100000 });
  for (const bad of [1, 5, 0, NaN, 2.5]) assert.equal(userLevelRule(cfg, bad), null);
});
test("자격 경계: 시간·블록 모두 '이상'이면 충족", () => {
  const at = (playtimeMinutes: number, blocks: number) => nextUserLevelStatus(cfg, { level: 1, playtimeMinutes, blocks })!;
  assert.equal(at(1199, 10000).eligible, false);
  assert.equal(at(1200, 9999).eligible, false);
  assert.deepEqual(at(1200, 10000), { level: 2, price: 30000, playtime: { haveMinutes: 1200, needMinutes: 1200, met: true }, blocks: { have: 10000, need: 10000, met: true }, eligible: true });
});
test("한 칸씩: Lv.2 는 Lv.3 조건을 보고, Lv.4 는 다음이 없다", () => {
  assert.equal(nextUserLevelStatus(cfg, { level: 2, playtimeMinutes: 99999, blocks: 999999 })!.level, 3);
  assert.equal(nextUserLevelStatus(cfg, { level: 4, playtimeMinutes: 99999, blocks: 999999 }), null);
});
test("조건 0 은 충족, 가격 0 은 무료 해금", () => {
  const free = { ...cfg, userLevel2Price: 0, userLevel2PlaytimeHours: 0, userLevel2Blocks: 0 };
  const s = nextUserLevelStatus(free, { level: 1, playtimeMinutes: 0, blocks: 0 })!;
  assert.equal(s.price, 0);
  assert.equal(s.eligible, true);
  assert.equal(userLevelBuyBlocker({ linked: true, balance: null, next: s }), null);
});
test("모자란 조건만 알려 준다", () => {
  const s = (m: number, b: number) => nextUserLevelStatus(cfg, { level: 1, playtimeMinutes: m, blocks: b })!;
  assert.equal(missingRequirementsText(s(1199, 9999)), "접속시간 19/20시간 · 블록 설치 9,999/10,000개");
  assert.equal(missingRequirementsText(s(1200, 9999)), "블록 설치 9,999/10,000개");
  assert.equal(missingRequirementsText(s(1200, 10000)), "");
});
test("GB 표기", () => {
  assert.equal(gbLabel(5 * 1024 ** 3), "5GB");
  assert.equal(gbLabel(Infinity), "무제한");
});
test("구매 버튼을 막는 이유는 순서대로 하나", () => {
  const ok = nextUserLevelStatus(cfg, { level: 1, playtimeMinutes: 1200, blocks: 10000 })!;
  const short = nextUserLevelStatus(cfg, { level: 1, playtimeMinutes: 0, blocks: 0 })!;
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 0, next: null }), "최고 레벨이에요");
  assert.equal(userLevelBuyBlocker({ linked: false, balance: 99999, next: ok }), "마인크래프트 연동이 필요해요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 99999, next: short }), "조건을 채우면 살 수 있어요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: null, next: ok }), "코인 잔액을 확인할 수 없어요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 29999, next: ok }), "코인이 부족해요");
  assert.equal(userLevelBuyBlocker({ linked: true, balance: 30000, next: ok }), null);
});
```

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/user-level.test.ts` → FAIL(모듈 없음).

- [ ] **Step 3: `src/lib/userLevel.ts` 구현** — 위 Interfaces 그대로. 이 태스크에서는 import 를 하나도 쓰지 않는다.

- [ ] **Step 4: 실행해서 통과 확인** — 같은 명령 → PASS.

- [ ] **Step 5: 경제 설정 연결** — `economyConfig.ts` 에 Produces 대로 넣는다(`import { USER_LEVEL_DEFAULTS, type UserLevelConfig } from "@/lib/userLevel"`). 키는 `ECONOMY_KEYS` 의 `Record<keyof EconomyConfig, string>` 이라, 빠뜨리면 컴파일 에러가 난다. 어드민 저장(`actions/economy.ts`)은 `ECONOMY_KEYS` 를 돌기 때문에 손댈 것이 없다.

- [ ] **Step 6: 어드민 경제 설정 그룹 + 원장 라벨** — `EconomyClient.tsx` 의 `GROUPS` 에서 `"상점 가격 (소비)"` 그룹 바로 다음에 넣는다.

```ts
{
  group: "일반 사용자 레벨 해금",
  note: "바꾼 값은 다음 구매부터 적용 · 이미 산 레벨은 유지 · 메인 서버 활동만 셈 · 블록은 손으로 놓은 것만(WorldEdit·Axiom 제외) · 접속시간은 잠수 제외 · 가격 0 = 조건만 채우면 무료 해금",
  items: [
    { key: "userLevel2Price", label: "Lv.2 해금 가격 (클라우드 3GB)", unit: "코인" },
    { key: "userLevel2PlaytimeHours", label: "Lv.2 필요 접속시간", unit: "시간" },
    { key: "userLevel2Blocks", label: "Lv.2 필요 블록 설치", unit: "개" },
    // Lv.3 (클라우드 5GB), Lv.4 (클라우드 10GB) 도 같은 모양으로
  ],
},
```

  `SOURCE_LABEL` 두 곳(`EconomyClient.tsx` 유출 구역, `UserEconomyControls.tsx`)에 `shop_user_level: "레벨 해금"` 을 넣는다.

- [ ] **Step 7: 검증** — `npm run check`, `npm run lint`, 테스트 PASS. 변경 파일 확인.

---

### Task 4: 레벨용 누적 접속시간 — `recordPlaytimeReward` 에서 합계 올리기

**Files:**
- Modify: `src/lib/activityReward.ts:76-82`
- Test: `tests/lib/activity-playtime-total.test.ts`

**Interfaces:**
- Consumes: 태스크 1의 `Profile.playtime_minutes_total`.
- Produces: 동작만 바뀐다. 활동 보고(`/api/minecraft/activity`)와 일퀘 조회(`/api/minecraft/quests`)가 `recordPlaytimeReward(uuid, minutes)` 를 부를 때마다 `playtime_minutes_total = max(저장값, floor(minutes))` 가 된다. 두 라우트는 고치지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성** — `activityReward.ts` 를 VM 하네스로 돌린다. 스텁은 이렇다.
  - `"@/lib/prisma"`
    - `profile.findFirst` → 메모리 행 `{ id: "p1", playtime_minutes_paid, playtime_minutes_total, subscription_until: null, lite_subscription_until: null }`.
    - `profile.updateMany({ where, data })` → 실제 조건 의미대로 행을 바꾸고 `{ count }` 를 돌려준다.
      - `data.playtime_minutes_total` 이 있으면 `행.total < where.playtime_minutes_total.lt` 일 때만 바꾼다. 옵션으로 throw 할 수 있다.
      - `data.playtime_minutes_paid` 가 있으면 `행.paid < where.playtime_minutes_paid.lt` 일 때만 바꾼다.
      - 모든 호출을 `calls` 에 남긴다.
    - `notification.create` → resolve.
  - `"@/lib/economyConfig"`: `getEconomyConfig` → `{ playtimeStep: 60, playtimeCoin: 20, subscriberBoostPercent: 100 }`(옵션으로 `playtimeCoin: 0`). `deliverCoins` → `calls.push(["deliver", amount])` 후 `{ awarded: amount }`.
  - `"@/lib/subscription"`: `boostedCoinAmount: (base) => base`.
  - `"@/lib/minecraftUuid"`: `minecraftUuidVariants: (u) => [u]`.

  테스트 이름과 단언:
  - "보고값이 크면 합계를 그 값으로 올린다" — total 100, 보고 160 → total 160
  - "작은 보고는 합계를 낮추지 않는다(잠수 판정 1분 출렁임·연동 계정 변경)" — total 160, 보고 159 → 160, 보고 30 → 160
  - "접속 보상이 꺼져 있거나 보상할 몫이 없어도 합계는 오른다" — `playtimeCoin: 0`, 보고 500 → total 500, paid 그대로, deliver 없음
  - "합계 갱신이 실패해도 접속 코인 보상은 그대로 지급된다" — total 쪽 updateMany throw, paid 0, 보고 60 → deliver 20, paid 60
  - "보상 워터마크는 기존대로 움직인다" — paid 0, 보고 125 → paid 120, deliver 40
  - "0·음수·숫자 아님 보고는 아무것도 쓰지 않는다" — 보고 0, -5, NaN → updateMany 호출 0회

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/activity-playtime-total.test.ts` → 합계 관련 테스트 FAIL.

- [ ] **Step 3: 구현** — `if (!profile) return;` 바로 다음, 보상 계산과 조기 반환보다 앞에 넣는다. 내용은 `prisma.profile.updateMany({ where: { id: profile.id, playtime_minutes_total: { lt: total } }, data: { playtime_minutes_total: total } })` 를 try/catch 로 감싼 것이다. catch 에서는 `console.error("[activity] playtime total update failed:", …)` 만 하고 계속 진행한다. `total = Math.floor(minutes)` 는 기존 변수를 앞으로 끌어올려 같이 쓴다. 함수 머리 주석에 한 줄을 더한다: "레벨 자격용 합계(playtime_minutes_total)를 max 로 따라간다 — 보상 워터마크와 별개".

- [ ] **Step 4: 실행해서 통과 확인** — 같은 명령 → PASS 6개. 이어서 `tests/lib/dailyQuest.test.ts` 도 PASS(일퀘 회귀 없음).

- [ ] **Step 5: 검증** — `npm run check`, `npm run lint`. 변경 파일 확인.

---

### Task 5: 상점 스냅샷의 `userLevel` 블록

**Files:**
- Create: `src/lib/userLevelPurchase.ts`(이 태스크에서는 스냅샷 함수만)
- Modify: `src/lib/userLevel.ts`(타입 `UserLevelSnapshot` 추가) · `src/lib/shopPurchase.ts:85-186` · `src/app/api/shop/info/route.ts:25`
- Test: `tests/lib/user-level-shop.test.ts`(태스크 6이 같은 파일에 이어 쓴다)

**Interfaces:**
- Consumes: 태스크 2의 `clampUserLevel`·`levelQuotaBytes`·`roleQuotaBytes`·`profileQuotaBytes`·`userLevelQuotaLadder`. 태스크 3의 `UserLevelConfig`·`nextUserLevelStatus`·`NextUserLevelStatus`. 그리고 `isOfficialOrAbove`(`@/lib/roles`).
- Produces:
  - `userLevel.ts` 의 `interface UserLevelSnapshot` (타입만, import 없음)

    ```ts
    {
      available: boolean;
      level: number;
      quotaBytes: number;
      effectiveQuotaBytes: number | null;
      subscriptionOverrides: boolean;
      levels: { level: number; quotaBytes: number }[];
      next: (NextUserLevelStatus & { quotaBytes: number }) | null;
    }
    ```

  - `userLevelPurchase.ts` 의 `type UserLevelProfile = { role: string; user_level: number; playtime_minutes_total: number; block_net_total: number }`
  - `buildUserLevelSnapshot(cfg: UserLevelConfig, p: UserLevelProfile): UserLevelSnapshot`. 각 칸의 값은 이렇다.
    - `available` = `!isOfficialOrAbove(role)`
    - `level` = clamp 한 현재 레벨
    - `quotaBytes` = 레벨 용량
    - `effectiveQuotaBytes` = `profileQuotaBytes`. 무한대면 `null`.
    - `subscriptionOverrides` = 역할 용량 > 레벨 용량
    - `next` = `available` 이 아니면 null, 그 외에는 `nextUserLevelStatus` 결과에 `quotaBytes: levelQuotaBytes(next.level)` 를 더한 것
  - `ShopSnapshot.userLevel: UserLevelSnapshot`. `buildShopSnapshot` 의 인자에 `user_level`, `playtime_minutes_total`, `block_net_total`(모두 number)을 더한다.

- [ ] **Step 1: 하네스 + 실패하는 테스트 작성** — `userLevelPurchase.ts` 를 transpile 해서 `runInNewContext` 로 돌린다(`shop-nickname.test.ts` 와 같은 방식). `require` 맵 중 세 개는 실제 모듈을 그대로 넘긴다: `"@/lib/worldQuota"`, `"@/lib/userLevel"`, `"@/lib/roles"`. 각각 `import * as … from "../../src/lib/….ts"` 로 가져온다. 나머지(`prisma`·`minecraft`·`economyConfig`·`shopChargeGuard`·`worldQuotaEnforcement`)는 태스크 6에서 쓸 기록용 스텁으로 둔다.

```ts
const GB = 1024 ** 3;
const snap = (p: Partial<{ role: string; user_level: number; playtime_minutes_total: number; block_net_total: number }>) =>
  exported.buildUserLevelSnapshot(USER_LEVEL_DEFAULTS, { role: "user", user_level: 1, playtime_minutes_total: 0, block_net_total: 0, ...p });

test("Lv.2 일반 사용자: 지금 3GB, 다음은 Lv.3 5GB·50,000코인", () => {
  const s = snap({ user_level: 2, playtime_minutes_total: 2280, block_net_total: 31204 });
  assert.equal(s.available, true);
  assert.equal(s.level, 2);
  assert.equal(s.quotaBytes, 3 * GB);
  assert.equal(s.effectiveQuotaBytes, 3 * GB);
  assert.equal(s.subscriptionOverrides, false);
  assert.deepEqual(s.levels.map((l) => l.quotaBytes), [1, 3, 5, 10].map((n) => n * GB));
  assert.deepEqual(s.next, { level: 3, price: 50000, quotaBytes: 5 * GB, playtime: { haveMinutes: 2280, needMinutes: 3000, met: false }, blocks: { have: 31204, need: 30000, met: true }, eligible: false });
});
test("라이트 구독 중 Lv.3: 실제 10GB, 레벨 효과는 가려져 있다", () => {
  const s = snap({ role: "lite", user_level: 3 });
  assert.equal(s.effectiveQuotaBytes, 10 * GB);
  assert.equal(s.subscriptionOverrides, true);
  assert.equal(s.next!.level, 4);
});
test("Lv.4 는 다음이 없다", () => assert.equal(snap({ user_level: 4 }).next, null));
test("공식 크리에이터·운영진은 숨김, 무제한은 null", () => {
  const o = snap({ role: "official", user_level: 1 });
  assert.equal(o.available, false);
  assert.equal(o.next, null);
  assert.equal(o.effectiveQuotaBytes, 50 * GB);
  assert.equal(snap({ role: "admin" }).effectiveQuotaBytes, null);
});
```

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/user-level-shop.test.ts` → FAIL(파일 없음).

- [ ] **Step 3: 구현** — `userLevel.ts` 에 타입을 더하고 `userLevelPurchase.ts` 를 만든다. `shopPurchase.ts` 에서는 세 가지를 바꾼다.
  - `ShopSnapshot` 에 `userLevel` 을 더한다.
  - `buildShopSnapshot` 이 `userLevel: buildUserLevelSnapshot(cfg, profile)` 를 넣는다.
  - 인자 타입을 넓힌다.

  `api/shop/info/route.ts:25` 의 select 에는 `user_level: true, playtime_minutes_total: true, block_net_total: true` 를 넣는다. 웹 `getMyShop` 은 세션 프로필 전체 행을 넘기므로 손댈 것이 없다.

- [ ] **Step 4: 실행해서 통과 확인** — 같은 명령 → PASS. `npm run check` → 에러 0. info 라우트 select 가 빠졌다면 여기서 잡힌다.

- [ ] **Step 5: 검증** — `npm run lint`. 변경 파일 확인.

---

### Task 6: 레벨 구매 코어 + 웹 액션 + 인게임 라우트

**Files:**
- Modify: `src/lib/userLevelPurchase.ts`(코어 추가)
- Modify: `src/app/actions/shop.ts`(액션 추가)
- Create: `src/app/api/shop/user-level/route.ts`
- Test: `tests/lib/user-level-shop.test.ts`(이어 쓰기)

**Interfaces:**
- Consumes: 태스크 2·3·5의 함수. 그리고 `chargeCoins`(`@/lib/minecraft`), `getEconomyConfig`·`logCoinSpend`(`@/lib/economyConfig`), `beginCharge`·`markCharged`·`resolveIntent`·`refundIntent`(`@/lib/shopChargeGuard`), `evaluateQuota`(`@/lib/worldQuotaEnforcement`).
- Produces:
  - `type UserLevelBuyer = UserLevelProfile & { id: string; creator_name: string; minecraft_uuid: string | null }`
  - `type UserLevelPurchaseResult = { success: true; message: string; level: number; quotaBytes: number; balance: number | null } | { success: false; error: string }`
  - `purchaseUserLevelForProfile(profile: UserLevelBuyer, targetLevel: number): Promise<UserLevelPurchaseResult>`
  - 웹: `purchaseUserLevel(targetLevel: number)` → `{ success: true, message, balance, level } | { success: false, error }`. `purchasePlotSlot` 과 같은 감싸기다.
  - 인게임: `POST /api/shop/user-level`, 본문 `{ uuid: string, target_level: number }`. 응답은 코어 결과이고 상태 코드는 200/400이다. `target_level` 이 정수가 아니면 400 `"Bad Request: target_level."` 이다. 미연동 404의 문구는 `plot-slot` 라우트와 같다.

**코어 순서와 문구(정확히 이대로).** 뼈대는 `purchasePlotSlotForProfile` 이다.
1. `minecraft_uuid` 없음 → `"먼저 마인크래프트 계정을 연동해주세요."`
2. `isOfficialOrAbove(role)` → `"이 계정은 이미 더 큰 클라우드 용량을 쓰고 있어 레벨을 살 수 없어요."`
3. `current = clampUserLevel(user_level)`. 4 이상 → `"이미 최고 레벨(Lv.4)이에요."`
4. `!Number.isInteger(targetLevel) || targetLevel !== current + 1` → `"화면이 오래됐어요. 상점을 다시 열어 주세요."` — **결제 전**에 걸러야 한다.
5. `getEconomyConfig()` → `nextUserLevelStatus`. 자격 미달 → `` `아직 조건이 모자라요 — ${missingRequirementsText(s)}` ``
6. 가격 > 0 이면 결제 사가를 탄다.
   - `beginCharge({ …, purpose: "shop_user_level" })` → `chargeCoins`
   - 결제 실패 → `resolveIntent` 후 오류를 돌려준다. 문구는 플롯 확장권과 같다: 402 `"코인이 부족합니다."`, 503 `"경제 시스템이 비활성 상태입니다. (관리자 문의)"`, 그 밖 `"결제에 실패했습니다."`.
   - 결제 성공 → `markCharged`
7. `prisma.profile.updateMany({ where: { id, user_level: current }, data: { user_level: current + 1 } })`. 결과가 1행이 아니거나 예외가 나면:
   - 가격 > 0 → `refundIntent(intentId, { minecraftUuid, amount: price, reason: "레벨 해금 결제 실패 환불" })` 후 `"구매 처리 중 오류가 발생했습니다. (코인 환불됨)"`
   - 가격 0 → `"다른 요청이 먼저 처리됐어요. 상점을 다시 열어 주세요."`
8. 가격 > 0 → `resolveIntent`
9. `creatorLog.create`:
   - `action: "SHOP_USER_LEVEL"`
   - `target_id: String(next)`
   - `` details: `-${price}코인 (Lv.${current} → Lv.${next}, 레벨 용량 ${gbLabel(levelQuotaBytes(next))})` ``
   - `.catch(() => {})`
10. 가격 > 0 → `logCoinSpend({ profileId, minecraftUuid, amount: price, source: "shop_user_level", reason: \`레벨 해금 Lv.${next}\` })`
11. `evaluateQuota(id)`. 실패는 무시한다.
12. 성공 문구는 `effective = profileQuotaBytes({ role, user_level: next })` 로 고른다.
    - `effective === levelQuotaBytes(next)` → `` `Lv.${next} 해금! 클라우드 용량이 ${gbLabel(level용량)}가 됐어요.` ``
    - 그 밖 → `` `Lv.${next} 해금! 지금은 더 큰 용량(${gbLabel(effective)})이 적용 중이고, 레벨 용량 ${gbLabel(level용량)}는 구독·역할이 바뀌어도 계속 남아요.` ``
    - `balance` 는 가격 > 0 이면 `charge.balance ?? null`, 가격 0 이면 `null` 이다.

- [ ] **Step 1: 실패하는 테스트 작성** — 태스크 5의 하네스에 기록용 스텁을 채운다. 각 스텁이 `calls` 에 남기는 모양은 이렇다.
  - `profile.updateMany` → `["level", where.id, where.user_level, data.user_level]`. 옵션 `updateCount`·`updateThrows` 를 받는다.
  - `creatorLog.create` → `["audit", data.action, data.target_id]`
  - `chargeCoins` → `["charge", price]`. 옵션 `chargeStatus`, 잔액은 7000.
  - `logCoinSpend` → `["spend", source, amount]`
  - `beginCharge`·`markCharged`·`resolveIntent`·`refundIntent` → `shop-nickname.test.ts` 와 같은 모양(`["intent", purpose]` 는 `"intent-1"` 을 돌려준다).
  - `evaluateQuota` → `["quota", id]`. 옵션 `quotaThrows`.
  - `getEconomyConfig` → 옵션 cfg(기본 `USER_LEVEL_DEFAULTS`).

  구매자 기본값은 `{ id: "p1", creator_name: "builder", role: "user", minecraft_uuid: "1111…5555", user_level: 2, playtime_minutes_total: 3000, block_net_total: 30000 }` 이다.

```ts
test("Lv.2 → Lv.3 성공: 결제 → 레벨 → 기록 순서", async () => {
  const h = harness();
  const r = await h.buy(buyer(), 3);
  assert.deepEqual(r, { success: true, message: "Lv.3 해금! 클라우드 용량이 5GB가 됐어요.", level: 3, quotaBytes: 5 * GB, balance: 7000 });
  assert.deepEqual(h.calls, [
    ["intent", "shop_user_level"], ["charge", 50000], ["charged", "intent-1"], ["level", "p1", 2, 3],
    ["resolve", "intent-1"], ["audit", "SHOP_USER_LEVEL", "3"], ["spend", "shop_user_level", 50000], ["quota", "p1"],
  ]);
});
test("코인 부족이면 레벨을 올리지 않는다", async () => {
  // chargeStatus 402 → error "코인이 부족합니다.", calls = [intent, charge 50000, resolve]
});
test("동시 구매로 레벨이 이미 바뀌었으면 환불한다", async () => {
  // updateCount 0 → error "구매 처리 중 오류가 발생했습니다. (코인 환불됨)"
  // calls 끝 = [["level","p1",2,3],["refund","intent-1",50000]], audit·spend 없음
});
test("더블클릭: 이미 Lv.3 인데 같은 화면(Lv.3 구매)으로 또 오면 결제 전에 거절", async () => {
  // buyer({ user_level: 3 }), target 3 → error "화면이 오래됐어요. 상점을 다시 열어 주세요.", calls = []
  // buyer({ user_level: 2 }), target 4 와 target "3"(문자열) → 같은 거절, calls = []
});
test("자격이 모자라면 결제 전에 무엇이 모자란지 알려 준다", async () => {
  // buyer({ user_level: 1, playtime_minutes_total: 1199, block_net_total: 10000 }), target 2
  // → error "아직 조건이 모자라요 — 접속시간 19/20시간", calls = []
});
test("미연동·Lv.4·공식 크리에이터 이상은 결제 없이 거절", async () => {
  // minecraft_uuid null → "먼저 마인크래프트 계정을 연동해주세요."
  // user_level 4, target 5 → "이미 최고 레벨(Lv.4)이에요."
  // role official / manager / admin → "이 계정은 이미 더 큰 클라우드 용량을 쓰고 있어 레벨을 살 수 없어요."
  // 모두 calls = []
});
test("가격 0 이면 결제·원장 없이 해금한다", async () => {
  // cfg userLevel2Price 0, buyer({ user_level: 1, playtime_minutes_total: 1200, block_net_total: 10000 }), target 2
  // → success, balance null
  // calls = [["level","p1",1,2],["audit","SHOP_USER_LEVEL","2"],["quota","p1"]]
});
test("구독 중이면 레벨이 구독 뒤에도 남는다고 알려 준다", async () => {
  // buyer({ role: "lite" }), target 3
  // → message "Lv.3 해금! 지금은 더 큰 용량(10GB)이 적용 중이고, 레벨 용량 5GB는 구독·역할이 바뀌어도 계속 남아요."
});
test("용량 재평가가 실패해도 구매는 성공으로 끝난다", async () => {
  // quotaThrows → success true
});
```

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/user-level-shop.test.ts` → 새 테스트 FAIL(`purchaseUserLevelForProfile` 없음).

- [ ] **Step 3: 코어 구현** — 위 순서·문구 그대로다.

- [ ] **Step 4: 실행해서 통과 확인** — 같은 명령 → 태스크 5 것까지 전부 PASS.

- [ ] **Step 5: 웹 액션 + 인게임 라우트** — `actions/shop.ts` 에 `purchaseUserLevel` 을 넣는다(Produces 모양). `api/shop/user-level/route.ts` 는 `api/shop/plot-slot/route.ts` 를 본뜬다. 다른 점은 두 가지다.
  - `target_level` 을 검사한다.
  - select `{ id, creator_name, role, minecraft_uuid, user_level, playtime_minutes_total, block_net_total }` 로 조회해 코어에 넘긴다.

  `actions/shop.ts:97` 의 구독 주석은 태스크 2에서 고쳤다.

- [ ] **Step 6: 검증** — `npm run check`, `npm run lint`, `tests/lib/shop-nickname.test.ts` 도 PASS(상점 회귀 없음). 변경 파일 확인.

---

### Task 7: 웹 상점 "클라우드 레벨" 카드 + 건축 대시보드 Lv 배지

**Files:**
- Create: `src/components/dashboard/UserLevelCard.tsx`(`'use client'`)
- Modify: `src/components/dashboard/ShopClient.tsx:15-51`(상태·적용) · `:112-123`(핸들러) · `:180-186`(배치)
- Modify: `src/app/actions/worlds.ts:136-142`(`quota.level`) · `src/components/dashboard/ServerDashboard.tsx:136-142`(`Quota`) · `:1165-1182`(배지·링크)

**Interfaces:**
- Consumes: 태스크 5의 `UserLevelSnapshot`(`import type` from `@/lib/userLevel`). 태스크 3의 `gbLabel`·`userLevelBuyBlocker`. 태스크 6의 `purchaseUserLevel`. 태스크 2의 `clampUserLevel`.
- Produces:
  - `UserLevelCard` props `{ info: UserLevelSnapshot; balance: number | null; linked: boolean; busy: boolean; onBuy: () => void }`
  - `getMyWorlds().quota.level: number | null` — 역할이 `user` 일 때만 숫자다.

- [ ] **Step 1: 카드 구현** — 스펙 §4.8의 그림 그대로 만든다. 기존 상점 카드의 시각 언어(`rounded-2xl border` 카드, 잉크·웜 칩 톤, `lucide-react` 아이콘)를 쓴다. 고정 문구는 이렇다.
  - 제목 `클라우드 레벨`
  - `지금 Lv.{level} · {gbLabel(quotaBytes)}`
  - 사다리 칩 `Lv.N {gb}`. 가진 레벨은 ✓를 붙이고, 현재 레벨은 강조한다.
  - `다음 레벨 Lv.{n} → 클라우드 {gb}`
  - 진행 막대 두 줄
    - `접속시간 {floor(have/60)} / {need/60}시간`
    - `블록 설치 {have} / {need}` (숫자는 `toLocaleString("ko-KR")`)
    - 충족한 줄은 ✓
  - 가격 `{price} 코인` 또는 `무료`. 버튼은 `해금하기` 다.
  - 버튼은 `userLevelBuyBlocker(...)` 가 문자열이면 비활성으로 두고, 그 문자열을 버튼 아래에 보인다.
  - 각주 `손으로 놓은 블록만 셉니다 (WorldEdit·Axiom 제외) · 접속시간은 메인 서버에서 잠수 시간을 빼고 셉니다`
  - `subscriptionOverrides` 면 `구독 중에는 더 큰 용량({gbLabel(effectiveQuotaBytes)})이 적용돼요. 산 레벨은 구독이 끝나도 남아요.`
  - `next` 가 null 이면 진행 영역 대신 `최고 레벨이에요 (Lv.4 · {gb})`

- [ ] **Step 2: ShopClient 연결** — 상태 `userLevel: UserLevelSnapshot | null` 을 두고, `applyShop` 에서 `setUserLevel(r.userLevel)` 한다. 핸들러 `buyUserLevel` 의 흐름은 이렇다.
  1. 화면에 보인 `userLevel.next` 로 확인 창을 띄운다(아래 문구). 취소하면 멈춘다.
  2. `purchaseUserLevel(next.level)` 을 부른다.
  3. 결과 메시지를 띄우고 `reload()`. 바쁨 표시는 기존 `setBusy('level')` 패턴이다.

  확인 창 문구(`window.confirm`):
  `` `Lv.${n} 해금 — ${price > 0 ? `${price.toLocaleString()} 코인이 차감돼요.` : "무료예요."}\n클라우드 레벨 용량이 ${gb}가 돼요. 진행할까요?` ``

  배치: `{msg && …}` 블록 바로 다음, `{/* BLOCKCANVAS 구독 */}` 카드 바로 앞에 `{userLevel?.available && <UserLevelCard … />}` 를 둔다.

- [ ] **Step 3: 대시보드 배지** — 세 군데를 고친다.
  - `getMyWorlds` 의 `quota` 에 `level: (profile.role || "").toLowerCase() === "user" ? clampUserLevel(profile.user_level) : null` 를 더한다.
  - `ServerDashboard` 의 `interface Quota` 에 `level?: number | null` 을 더한다.
  - 클라우드 칸의 `클라우드` 라벨 옆에 작은 `Lv.{level}` 칩을 단다. `!readOnly` 일 때는 값 아래에 `<CreatorSiteLink href="/dashboard/shop">용량 늘리기</CreatorSiteLink>` 를 둔다. 크기와 색은 기존 칸의 `text-[11px] font-bold text-neutral-500` 수준으로 맞춘다. `quota.level` 이 null 이면 아무것도 그리지 않는다.

- [ ] **Step 4: 정적 검증** — `npm run check`, `npm run lint` → 0.

- [ ] **Step 5: 화면 확인(컨트롤러, 보기만)** — 이 단계는 태스크 1 Step 7이 끝났을 때만 한다. 개발 서버 `dev` 를 띄운다(`.claude/launch.json`, 포트 3100, 라이브 `dev.db` 를 읽음). 다음 두 곳을 본다.
  - 상점: 카드 모양, 비활성 이유, 구독자 안내
  - 건축 대시보드: Lv 칩, 링크

  로그인이 필요하면 사장님께 브라우저 패널에서 로그인해 달라고 부탁한다. **'해금하기'는 누르지 않는다.** 스크린샷을 남긴다. 태스크 1 Step 7을 못 했으면 이 단계를 건너뛰고 그 사실을 보고한다.

- [ ] **Step 6: 변경 파일 확인.**

---

### Task 8: 어드민 회원 상세 — 레벨 표시 + 최종 관리자 레벨 변경

**Files:**
- Modify: `src/app/actions/adminEconomy.ts`(액션 추가)
- Create: `src/app/adminpage/users/[id]/UserLevelPanel.tsx`(`'use client'`)
- Modify: `src/app/adminpage/users/[id]/page.tsx:174-191`(`UserEconomyControls` 바로 다음에 패널 배치)
- Test: `tests/lib/admin-user-level.test.ts`

**Interfaces:**
- Consumes: `requireSuperAdmin`, `evaluateQuota`, 파일 안의 `audit(...)` 헬퍼. 태스크 2의 `levelQuotaBytes`, 태스크 3의 `gbLabel`.
- Produces:
  - `setUserLevelForUser(userId: string, level: number, reason?: string | null): Promise<{ success: true; message: string } | { error: string }>`
  - `UserLevelPanel` props `{ userId: string; canSuper: boolean; role: string; level: number; playtimeMinutesTotal: number; blockNetTotal: number }`

**액션 순서와 문구.**
1. `requireSuperAdmin()`. 실패하면 기존처럼 catch 해서 `{ error: e.message }` 를 돌려준다.
2. `!Number.isInteger(level) || level < 1 || level > 4` → `{ error: "레벨은 1~4 사이 정수여야 합니다." }`
3. 회원 없음 → `{ error: "대상 회원을 찾을 수 없습니다." }`. 같은 레벨이면 → `` { error: `이미 Lv.${level} 입니다.` } ``
4. `profile.update({ user_level: level })`
5. `evaluateQuota`. 실패는 무시한다.
6. `creatorLog.create({ action: "ADMIN_SET_USER_LEVEL", target_id: String(level), details: \`Lv.${old} → Lv.${level}${reason ? \` · ${reason}\` : ""}\` })`
7. `audit(admin, "SET_USER_LEVEL", id, \`${creator_name} Lv.${old} → Lv.${level}…\`)`
8. `revalidatePath(\`/adminpage/users/${userId}\`)`
9. `` { success: true, message: `Lv.${level}(으)로 바꿨습니다.` } ``

- [ ] **Step 1: 실패하는 테스트 작성** — `adminEconomy.ts` 를 VM 하네스로 돌린다. 스텁은 이렇다.
  - `"next/cache"`: `revalidatePath` → `["revalidate", path]`
  - `"@/lib/admin-auth"`: `requireSuperAdmin` → `"admin"`. 옵션으로 throw `"권한이 없습니다: 최종 관리자만 가능한 작업입니다."`.
  - `"@/lib/prisma"`
    - `profile.findUnique` → `{ id: "u1", creator_name: "builder", user_level: 3 }`
    - `profile.update` → `["update", where.id, data.user_level]`
    - `creatorLog.create` → `["log", action, target_id]`
    - `auditLog.create` → `["audit", action]`
  - `"@/lib/worldQuotaEnforcement"`: `evaluateQuota` → `["quota", id]`
  - 나머지 import → `{}`

```ts
test("Lv.3 → Lv.1 로 낮추면 용량을 다시 평가하고 기록을 남긴다", async () => {
  assert.deepEqual(await h.set("u1", 1, "CS 환불"), { success: true, message: "Lv.1(으)로 바꿨습니다." });
  assert.deepEqual(h.calls, [["update", "u1", 1], ["quota", "u1"], ["log", "ADMIN_SET_USER_LEVEL", "1"], ["audit", "SET_USER_LEVEL"], ["revalidate", "/adminpage/users/u1"]]);
});
test("1~4 정수가 아니면 아무것도 쓰지 않는다", async () => {
  // 0, 5, 2.5 → error "레벨은 1~4 사이 정수여야 합니다.", calls = []
});
test("같은 레벨·최종 관리자가 아님 → 쓰지 않는다", async () => {
  // set("u1", 3) → error "이미 Lv.3 입니다."
  // requireSuperAdmin throw → error 권한 문구
  // 둘 다 update 없음
});
```

- [ ] **Step 2: 실행해서 실패 확인** — `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/admin-user-level.test.ts` → FAIL.

- [ ] **Step 3: 액션 구현** → 같은 명령 → PASS.

- [ ] **Step 4: 패널 구현 + 페이지 배치** — 어드민 UI 키트(`Panel`·`PanelHeader`·`Button`·`Badge` from `@/components/admin/ui`)를 쓴다. 보여 줄 줄은 이렇다.
  - `클라우드 레벨 Lv.{level} · 레벨 용량 {gb}`
  - `레벨 기준 접속시간 {h}시간 {m}분 (메인 서버·잠수 제외, 저장된 합계)`
  - `블록 순설치 {n}개`
  - official 이상 역할이면 `이 역할은 레벨과 무관하게 더 큰 용량을 씁니다`

  `canSuper` 일 때는 1~4 선택, 사유 입력, `레벨 변경` 버튼을 둔다. 버튼을 누르면 확인 창을 띄운다.
  - 낮출 때: `레벨을 낮추면 용량이 줄어 월드가 자동으로 비활성화될 수 있어요. 계속할까요?`
  - 올릴 때: `코인 없이 Lv.{n} 을(를) 부여합니다. 계속할까요?`

  성공하면 `router.refresh()`. `page.tsx` 는 `profile.user_level`, `profile.playtime_minutes_total`, `profile.block_net_total`, `profile.role`, `canSuper` 를 넘긴다. `include` 쿼리라 전체 행이 이미 있다.

- [ ] **Step 5: 검증** — `npm run check`, `npm run lint`. 화면 확인은 태스크 7 Step 5와 같은 조건이다: 보기만 하고, 레벨 변경 버튼은 누르지 않는다. 변경 파일 확인.

---

### Task 9: 인게임 `/상점` 레벨 칸 (BlockCanvasLink 플러그인)

**Files:**
- Create: `MC_SER/src/main/java/work/craftopia/blockcanvaslink/gui/UserLevelOffer.java`(Gson만 쓰는 순수 클래스 — 테스트 가능)
- Test: `MC_SER/src/test/java/work/craftopia/blockcanvaslink/gui/UserLevelOfferTest.java`
- Modify: `MC_SER/src/main/java/work/craftopia/blockcanvaslink/gui/ShopMenu.java:32,40-47,91-107,147-214`
- Modify: `MC_SER/src/main/java/work/craftopia/blockcanvaslink/gui/ShopConfirmMenu.java`
- Modify: `MC_SER/src/main/java/work/craftopia/blockcanvaslink/listener/ShopMenuListener.java:140-175,195-212`

**Interfaces:**
- Consumes: 태스크 5의 스냅샷 JSON `userLevel` 블록. 태스크 6의 `POST /api/shop/user-level {uuid, target_level}`.
- Produces(`UserLevelOffer`):
  - `record UserLevelOffer(int level, long quotaBytes, boolean subscriptionOverrides, Next next)`
  - `record Next(int level, long price, long quotaBytes, int playtimeHaveMinutes, int playtimeNeedMinutes, boolean playtimeMet, long blocksHave, long blocksNeed, boolean blocksMet, boolean eligible)`
  - `static UserLevelOffer parse(JsonObject info)` — `userLevel` 이 없거나, 객체가 아니거나, `available=false` 면 `null` 이다. `null` 이면 칸을 그리지 않는다.
  - `String title()`, `List<String> lore()`, `String missingText()`, `static String gb(long bytes)`(→ `"5GB"`). 숫자는 `String.format(Locale.ROOT, "%,d", n)`, 시간은 `분/60`.

**문구(정확히).**
- `title()`:
  - 다음 레벨이 있으면 `"&b&l클라우드 레벨 해금 (Lv.2 → Lv.3)"`
  - 최고 레벨이면 `"&b&l클라우드 레벨 Lv.4"`
- `lore()`(다음 레벨 있음):
  1. `"&7지금: &fLv.2 · 3GB &7→ &aLv.3 · 5GB"`
  2. `"&7접속시간 &f38/50시간 " + (met ? "&a✔" : "&c✘")`
  3. `"&7블록 설치 &f31,204/30,000 " + (met ? "&a✔" : "&c✘")`
  4. 가격 > 0 이면 `"&e50,000 코인"`, 0 이면 `"&e무료"`
  5. 자격 충족이면 `"&a클릭해서 해금"`, 아니면 `"&7조건을 채우면 살 수 있어요"`
  6. `subscriptionOverrides` 면 `"&8구독 중엔 더 큰 용량이 적용돼요 · 레벨은 구독이 끝나도 남아요"`
- `lore()`(최고 레벨): `"&7지금: &fLv.4 · 10GB"`, `"&a최고 레벨이에요"`
- `missingText()`: 웹 `missingRequirementsText` 와 같은 모양이다. 예: `"접속시간 38/50시간 · 블록 설치 9,999/10,000개"`.

- [ ] **Step 1: 실패하는 테스트 작성(JUnit 5)** — 테스트용 JSON 은 태스크 5 테스트의 Lv.2 스냅샷과 같은 숫자로 만든다.
  - `missingBlockHidesSlot`: `{}`(구 웹), `{"userLevel":{"available":false}}`, `{"userLevel":"x"}` → 모두 `parse` 가 `null`
  - `parsesNextLevel`: Lv.2 스냅샷 → `title()` == `"&b&l클라우드 레벨 해금 (Lv.2 → Lv.3)"`. `lore()` 에 다음 세 줄이 들어 있다.
    - `"&7접속시간 &f38/50시간 &c✘"`
    - `"&7블록 설치 &f31,204/30,000 &a✔"`
    - `"&e50,000 코인"`
  - `topLevelHasNoNext`: `"next": null` → `next()` == null, `lore()` 에 `"&a최고 레벨이에요"`
  - `freeUnlockSaysFree`: price 0 → `"&e무료"`
  - `missingTextListsOnlyShortfalls`: playtime 미충족·blocks 충족 → `"접속시간 38/50시간"`

- [ ] **Step 2: 실행해서 실패 확인** — `(cd /c/Github/BlockCanvas/MC_SER && JAVA_HOME="C:/Program Files/Java/jdk-21" ./.gradle-bin/gradle-8.8/bin/gradle --offline --no-daemon -g .gradle-user test --tests 'work.craftopia.blockcanvaslink.gui.UserLevelOfferTest')` → 컴파일 실패(클래스 없음).

- [ ] **Step 3: `UserLevelOffer` 구현** → 같은 명령 → PASS.

- [ ] **Step 4: 메뉴·확인 창·리스너 연결**
  - `ShopMenu`
    - `USER_LEVEL_SLOT = 13`, `ActionType.USER_LEVEL` 을 둔다.
    - 생성자에서 `userLevel = UserLevelOffer.parse(info)`, 게터는 `getUserLevel()`.
    - `build()` 에서 `userLevel != null` 이면 `Gui.item(Material.ENDER_CHEST, title(), lore…)` 를 그린다. `next() != null` 일 때만 `actions.put(13, new SlotAction(ActionType.USER_LEVEL, null, next.price()))`.
    - 구독 용량 기본값: 95줄 `10L` → `20L`, 106줄 `5L` → `10L`.
  - `ShopConfirmMenu`
    - `Type.USER_LEVEL` 을 더하고, 정적 팩토리 `userLevel(long price, int targetLevel, String quotaLabel)` 과 `getTargetLevel()` 을 만든다.
    - 제목 `"&6&l레벨 해금 확인"`. 가운데 아이템은 `ENDER_CHEST`, 이름 `"&b&l클라우드 레벨 Lv.{n}"`, lore 는 아래 세 줄이다.
      - 가격 > 0 이면 `"&f{price} 코인으로 클라우드 레벨 용량을 {gb}로 늘려요"`, 0 이면 `"&f무료로 클라우드 레벨 용량을 {gb}로 늘려요"`
      - `"&7산 레벨은 영구예요"`
      - `"&7정말 구매할까요?"`
    - 확인 버튼 lore 는 가격 0 이면 `"&f코인이 차감되지 않습니다"`.
  - `ShopMenuListener`
    - switch 에 `case USER_LEVEL -> startUserLevel(player, menu)` 를 더한다.
    - `startUserLevel` 의 흐름은 이렇다.
      1. `offer`·`next` 가 null 이면 무시한다.
      2. 자격 미달이면 채팅으로 `ChatColor.RED + "[상점] " + ChatColor.RESET + "아직 조건이 모자라요 — " + offer.missingText()` 를 보내고 끝낸다.
      3. 가격 > 0 이고 잔액이 모자라면 기존 `insufficient(...)` 를 부른다.
      4. 그 밖에는 `ShopConfirmMenu.userLevel(...)` 을 연다.
    - `handleShopConfirmClick` 에 `USER_LEVEL` 분기를 더한다: `body.addProperty("target_level", confirm.getTargetLevel())`, 이어서 `purchase(player, "/api/shop/user-level", …, "레벨 해금")`. 기존 `inFlight` 잠금과, 성공 시 상점을 다시 여는 동작은 그대로 탄다.

- [ ] **Step 5: 남은 옛 용량 숫자 확인** — `grep -rn "GB" MC_SER/src/main/java --include=*.java | grep -i "quota\|용량"` → `ShopMenu` 기본값(20/10GB)과 새 코드만 남아야 한다.

- [ ] **Step 6: 전체 빌드** — `(cd /c/Github/BlockCanvas/MC_SER && JAVA_HOME="C:/Program Files/Java/jdk-21" ./.gradle-bin/gradle-8.8/bin/gradle --offline --no-daemon -g .gradle-user test shadowJar)` → `BUILD SUCCESSFUL`, 기존 테스트 포함 전부 PASS. 결과물은 `MC_SER/build/libs/BlockCanvasLink-1.0.0.jar` 다. jar 를 `MC_SER/Server/plugins/` 로 복사하지 않는다(배포 단계).

---

### Task 10: 위키 + 전체 검증 + 배포 안내

**Files:**
- Modify: `docs/reference/ranks.md:22-24`(일반 사용자) · `:50-56`(클라우드 용량과 보유 한도)
- Modify: `docs/community/coins.md:56-78`(상점에서 구매하기 — 새 `###` 항목)
- Modify: `docs/superpowers/specs/2026-12-05-user-level-tiers-design.md:4`(상태 줄)

- [ ] **Step 1: 위키** — 위키는 숫자를 적지 않는 방침이다("현재 화면의 값 기준" 문구가 이미 있다).
  - `ranks.md` "일반 사용자": 한 문장 — 상점에서 **클라우드 레벨**을 해금해 용량을 늘릴 수 있다.
  - `ranks.md` "클라우드 용량과 보유 한도": 한 단락에 다음을 담는다.
    - 레벨은 Lv.1~Lv.4이고 한 단계씩 오른다.
    - 다음 레벨은 메인 건축 서버의 누적 접속시간(잠수 제외)과 손으로 놓은 블록 수 조건을 채운 뒤 코인으로 해금한다.
    - 프로젝트 서버 활동은 셈하지 않는다.
    - 해금한 레벨은 영구다. 구독이 끝나도 유지되고, 구독 중에는 더 큰 쪽이 적용된다.
    - 용량·가격·조건은 상점 화면이 기준이다.
  - `coins.md`: `### 클라우드 레벨 해금` 항목을 3~4줄로 쓴다. 조건 확인은 상점 카드나 인게임 `/상점`, 결제 전 확인 창, 레벨은 되돌리거나 환불되지 않음.
  - 그다음 `node scripts/run-node.mjs --experimental-transform-types --test tests/lib/wiki.test.ts` → PASS.

- [ ] **Step 2: 스펙 상태 줄** — `- 상태: 승인됨 (2026-12-05, 사장님 "이대로 진행")` 로 바꾼다.

- [ ] **Step 3: 전체 검증**
  - `npm test` → 실패 0. 기존에 실패하던 테스트가 있으면 이번 변경과 무관한지 `git stash` 없이 확인한다. 바뀐 파일과 관련이 있는지를 본다.
  - `npm run check` → 0. `npm run lint` → 0.
  - `grep -rn "getWorldQuotaBytes" src tests` → 없음.
  - 플러그인 빌드(태스크 9 Step 6)가 성공한 상태.

- [ ] **Step 4: 최종 리뷰 요청** — 브랜치 전체 변경(이 계획의 파일들만)을 새 리뷰어에게 맡긴다. 특히 결제 순서, `OWNER_SELECT`, 접속시간 갱신 위치를 보게 한다.

- [ ] **Step 5: 배포 안내를 사장님께 보고(직접 배포하지 않는다)** — 순서는 스펙 §4.10이고, `db push` 대신 칼럼 스크립트를 쓴다.
  1. 칼럼: 태스크 1 Step 7을 했으면 끝이다. 안 했으면 백업 → `node scripts/add-user-level-columns.mjs` → `npx prisma generate`.
  2. 웹: `npm run build` → 재시작. 빌드 중에는 라이브가 깨지므로 평소 쓰는 `build:swap` 등을 쓴다.
  3. jar: `MC_SER/build/libs/BlockCanvasLink-1.0.0.jar` → 메인 서버 `plugins/` 교체 → 재시작. 프로젝트 서버는 선택이다.
  4. `MC_SER/Server/plugins/DeluxeMenus/gui_menus/bc_guide_world.yml` 241~247줄 → `/dm reload`. 바꿀 문구는 아래와 같다.
  5. Patreon 페이지 등급 설명(Lite 10GB, 정규 20GB)은 사장님이 고친다.
  6. 배포 뒤 인게임 확인: `/상점` 13번 칸 → 확인 창 → 결제 → 상점 다시 열기.

  4번 yml 의 새 lore:

```yaml
      - '&f클라우드 용량 한도:'
      - '&7• 일반 사용자 &f1GB &7(상점 레벨 해금 시 최대 10GB)'
      - '&7• 라이트 구독 &f10GB &7· BLOCKCANVAS 구독 &f20GB'
      - '&7• 공식 크리에이터 &f50GB'
      - ''
      - '&c용량 초과 시 월드가 잠깁니다.'
    left_click_commands:
      - '[message] &e&l[용량] &f일반 1GB(레벨 해금 최대 10GB) / 라이트 10GB / 구독 20GB / 공식 50GB. 초과 시 잠금!'
```

---

## 스펙과 다르게 정한 것(빌더 판단)

- **DB 칼럼 추가:** 스펙은 `prisma db push` 후 별도 백필이다. 이 계획은 이 저장소 관례대로 `scripts/add-user-level-columns.mjs`(ALTER TABLE + 백필, 재실행 안전)로 한다. 그리고 개발 시작 전에 라이브에 먼저 적용한다(사장님 승인 필요). 이유는 태스크 1 Step 7.
- **구매 코어 위치:** `shopPurchase.ts` 가 아니라 새 파일 `src/lib/userLevelPurchase.ts` 다. `shopPurchase.ts` 가 이미 522줄이고, 이렇게 해야 레벨 관련 서버 코드가 한 파일에서 시험된다. 뼈대는 `purchasePlotSlotForProfile` 그대로다.
- **구매 코어 검증:** 스펙은 라이브 DB 사본에서 돌리는 스크래치 하네스다. 이 계획은 `tests/` 의 VM 하네스(DB를 전혀 안 건드림)로 같은 경우들을 시험한다. 성공, 코인 부족, 동시 구매 환불, 자격 미달, 오래된 화면이 다 들어간다.
- **`pro`:** 역할 `pro`(옛 프리미엄 안전망)도 creator 처럼 20GB이고, 레벨을 살 수 있다(official 미만이라).
