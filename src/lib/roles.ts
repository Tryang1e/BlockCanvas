// 웹 역할 체계 + 인게임 LuckPerms 그룹 매핑 + 역할별 권한(capability)의 단일 출처(single source of truth).
// 역할 위계(낮→높): user(LP builder) < lite(LP creator) < creator(LP creator) < official(LP offcial) < admin(LP manager·admin).
//   LP default(미가입 MC 유저)는 웹 계정이 없어 해당 없음. 역할별 월드 쿼터는 worldQuota.ts.
//   lite = 라이트 구독 역할. 혜택은 creator 와 **완전히 동일**하고(용량·월드수·전송속도·코인부스트·인게임 Creator)
//   차이는 **웹 포트폴리오 페이지 해금 여부** 하나뿐이다. 구독 구매로만 부여된다(어드민 수동 지정 X).
//   ⚠ lite 와 creator 가 같은 LP 그룹(creator)을 쓰므로, 인게임 LP 를 그대로 웹에 반영하면 라이트가 creator 로
//   승격돼 포트폴리오가 열린다 — roleSync 가 '구독 활성 중에는 LP→웹 역할 반영 금지'로 이 에코를 막는다.
// 런타임 동기화: 인게임 접속/연동 시 플러그인이 LP 그룹을 push → lpGroupToRole 로 매핑 → roleSync.ts 가 Profile.role 갱신.

export type WebRole = "user" | "lite" | "creator" | "official" | "manager" | "admin";

// 위계(낮→높): user < lite(라이트 구독) < creator < official < manager(중간관리자/staff) < admin(최종관리자).
//
// manager 와 admin 은 둘 다 어드민 패널에 접근하지만, 경계는 **"되돌릴 수 있는가"** 하나로 정한다.
//   manager(staff) = 되돌릴 수 있는 조정 — 뮤트·정지·해제, 숨김/재공개, 아카이브/복구, 개인 메시지·문의 응대,
//                    접근차단 등록/해제, 프로젝트 서버 초대/추방, 열람(회원 상세·경제 통계·감사 로그).
//   admin(isSuperAdmin) 전용 = 되돌릴 수 없거나 구조를 바꾸는 것 —
//     ① 영구삭제 전부(회원·월드·게시물·블루프린트·WIP·스키매틱 파일·카테고리)
//     ② 계정 인수 경로(대행 로그인·비밀번호 강제 재설정)
//     ③ 가치 이동(코인/구독/플롯 지급, 정산·환불, 구매 무효화, 경제 설정 저장)
//     ④ 구조 변경(역할 변경·관리자 임명·사이트 설정·웹훅)
//     ⑤ 전 회원 대상 발송(공지·예약공지·회수)  ⑥ 영구 ban·DSAR 내보내기
//   ⚠ 스태프가 대상으로 삼을 수 없는 계정(상위·동급 관리자)은 admin-auth.assertCanActOn 이 판정한다.
//     "결과가 정지/삭제인 액션"을 새로 만들면 대상 조회 직후 반드시 그 가드를 호출할 것.
export const ROLE_RANK: Record<string, number> = {
  user: 1,
  lite: 2,   // 라이트 구독 — creator 와 동일 혜택(용량만 10GB), 포트폴리오만 없음
  creator: 3,
  official: 4,
  manager: 5, // 중간 관리자(staff) — 조정 권한
  admin: 6,   // 최종 관리자 — 전권
};

/**
 * LuckPerms 그룹명 → 웹 role.
 * 모르는 그룹/`default`(기본 미가입) 는 null → 런타임 동기화에서 "역할 변경 안 함".
 */
export function lpGroupToRole(group: string | null | undefined): WebRole | null {
  switch ((group || "").toLowerCase()) {
    case "admin":
      return "admin";
    case "manager":
      return "manager"; // 중간 관리자(staff) — 웹 manager 와 별개 위계로 분리
    case "offcial": // LP 그룹명 오타(=official). 정타도 함께 수용.
    case "official":
      return "official";
    case "creator":
      return "creator";
    case "builder":
      return "user";
    case "default": // 기본 그룹(웹 미가입 유저) → 웹 role 변경하지 않음
      return null;
    default:
      return null;
  }
}

/** 어드민 패널 접근 권한 — admin(최종) + manager(중간/staff). */
export function isAdminPanelAccess(role: string | null | undefined): boolean {
  const r = (role || "").toLowerCase();
  return r === "admin" || r === "manager";
}

/** 조정(moderation) 권한 — 뮤트·정지·숨김·개인 메시지·유저정보 열람. admin + manager. (전체 공지·지급·영구삭제는 제외 — isSuperAdmin) */
export function canModerate(role: string | null | undefined): boolean {
  return isAdminPanelAccess(role);
}

/** 최종 관리자 전용 — 영구삭제·계정 인수(대행 로그인/비번 재설정)·가치 이동·역할/설정 변경·전체 공지. admin 만. */
export function isSuperAdmin(role: string | null | undefined): boolean {
  return (role || "").toLowerCase() === "admin";
}

/**
 * @deprecated 의미가 모호하므로 신규 코드는 목적에 맞는 헬퍼를 쓸 것:
 *  - 패널 접근: isAdminPanelAccess, 조정: canModerate, 최종관리자 전용: isSuperAdmin.
 * 호환을 위해 admin|manager(패널 접근) 의미를 유지한다.
 */
export function isAdminRole(role: string | null | undefined): boolean {
  return isAdminPanelAccess(role);
}

/** 포트폴리오(크리에이터 기능) 사용 가능 — creator 이상. user·lite(라이트 구독) 는 제외. */
export function canManagePortfolio(role: string | null | undefined): boolean {
  return isCreatorOrAbove(role);
}

/** creator 이상(creator·official·manager·admin) — 포트폴리오 등 크리에이터 혜택 게이트. user/lite/미가입 제외. */
export function isCreatorOrAbove(role: string | null | undefined): boolean {
  return (ROLE_RANK[(role || "").toLowerCase()] ?? 0) >= ROLE_RANK.creator;
}

/** lite 이상(lite·creator·official·manager·admin) — 전송 속도 2배(qosPolicy) 게이트. user/미가입만 제외. */
export function isLiteOrAbove(role: string | null | undefined): boolean {
  return (ROLE_RANK[(role || "").toLowerCase()] ?? 0) >= ROLE_RANK.lite;
}

/** 공식 크리에이터 — 인증 뱃지 + explore 공식 섹션 노출 대상. */
export function isOfficialCreator(role: string | null | undefined): boolean {
  const r = (role || "").toLowerCase();
  return r === "official" || r === "admin";
}

/** official 이상(official·manager·admin) — 서버 월드 자체 로드/등록 등 고급 기능 게이트. isOfficialCreator 와 달리 manager(staff) 포함. */
export function isOfficialOrAbove(role: string | null | undefined): boolean {
  return (ROLE_RANK[(role || "").toLowerCase()] ?? 0) >= ROLE_RANK.official;
}

/** 한국어 역할 라벨. */
export function roleLabel(role: string | null | undefined): string {
  switch ((role || "").toLowerCase()) {
    case "admin":
      return "최종 관리자";
    case "manager":
      return "중간 관리자";
    case "official":
      return "공식 크리에이터";
    case "creator":
      return "일반 크리에이터";
    case "lite":
      return "라이트 구독";
    case "user":
      return "일반 사용자";
    default:
      return role || "-";
  }
}

/**
 * 웹 role → LuckPerms 그룹명 (웹→인게임 동기화: 어드민 패널 role 변경 시 인게임 그룹 set).
 * lpGroupToRole 의 역방향. 모르는 role 은 null(전송 안 함).
 */
export function roleToLpGroup(role: string | null | undefined): string | null {
  switch ((role || "").toLowerCase()) {
    case "admin":
      return "admin";
    case "manager":
      return "manager"; // 중간 관리자(staff) ↔ LP manager 그룹
    case "official":
      return "offcial"; // ⚠️ LP 그룹명 오타. 인게임에서 /lp rename offcial official 하면 여기도 'official' 로.
    case "lite": // 라이트 구독도 인게임에선 Creator — 두 티어의 차이는 웹 포트폴리오 해금뿐이다.
    case "creator":
      return "creator";
    case "user":
      return "builder";
    default:
      return null;
  }
}

type VerifiableProfile = {
  role?: string | null;
  discord_id?: string | null;
  // 현재 Discord 길드 멤버 여부. 필수 필드로 둬(옵셔널 아님) 이 게이트를 쓰는 모든 호출부가
  // 반드시 select 하도록 컴파일 타임에 강제한다(누락 시 조용히 미인증 처리되는 사고 방지).
  discord_in_guild: boolean | null;
  minecraft_uuid?: string | null;
  // email·password 도 필수 필드 — 빠뜨리면(undefined) Discord 가입 계정으로 잘못 읽혀 인증이 통과되므로
  // 모든 호출부가 select 하도록 컴파일 타임에 강제한다.
  email: string | null;
  password: string | null;
};

/**
 * Discord 로 가입해 이메일·비밀번호가 없는 계정 — 웹 로그인 수단이 Discord 자체다.
 * (이메일·비밀번호를 나중에 추가하면 일반 계정과 같아진다.)
 */
export function isDiscordOnlyAccount(p: { discord_id?: string | null; email: string | null; password: string | null }): boolean {
  return !!p.discord_id && !p.email && !p.password;
}

/**
 * 이메일로 로그인할 수 있는지 — 이메일과 비밀번호가 둘 다 있어야 한다. 없으면 Discord 가 유일한 로그인 수단이라
 * Discord 해제·(운영진의) 2단계 인증 해제처럼 그 길을 막는 일은 거절한다.
 */
export function hasEmailLogin(p: { email: string | null; password: string | null }): boolean {
  return !!(p.email && p.password);
}

/**
 * 3종 인증 완료 여부 — 디스코드(연동 + **현재 길드 멤버**) + 마인크래프트(정품) + 웹 가입.
 * 웹 가입 단계: 이메일 가입은 이메일·비밀번호(가입 때 이메일 인증을 거침), Discord 가입은 생략한다
 * (사장님 결정 2026-12-05 — Discord 로그인이 곧 웹 계정이라 이메일 인증을 따로 요구하지 않는다).
 * 인게임 건축 권한(LP builder, roleSync.evaluateBuildAccess) 과 웹 건축 대시보드 접근의 단일 기준.
 * Discord 서버를 이탈하면 discord_in_guild=false 가 되어 즉시 미인증으로 떨어진다(권한 자동 회수).
 */
export function hasFullVerification(p: VerifiableProfile): boolean {
  const web = !!(p.email && p.password) || isDiscordOnlyAccount(p);
  return !!(p.discord_id && p.discord_in_guild && p.minecraft_uuid && web);
}

/**
 * 건축 대시보드/플롯 사용 가능 여부.
 *  - 일반 사용자(user): 3종 인증(디스코드+마크+웹가입 — Discord 가입은 이메일 생략) 모두 완료해야 함.
 *  - 관리/유료 등급(lite/creator/official/manager/admin): 마인크래프트 연동만 있으면 됨(소비자 3종 게이트 면제 — evaluateBuildAccess 와 동일 철학).
 */
export function canUseBuildDashboard(p: VerifiableProfile): boolean {
  if (!p.minecraft_uuid) return false; // 대시보드는 마크 연동 전제(없으면 무의미)
  if ((p.role || "").toLowerCase() !== "user") return true; // 관리/유료 등급 면제
  return hasFullVerification(p);
}

export type VerificationStep = { key: "discord" | "guild" | "minecraft" | "email"; label: string; done: boolean };

/**
 * 건축 대시보드까지의 단계 목록 — /minecraft 잠금 화면 체크리스트와 허브 "건축하려면 남은 것"이 같이 쓴다.
 * 판정은 canUseBuildDashboard 와 같다: 전부 done ⇔ canUseBuildDashboard(테스트로 모든 조합 고정).
 * 관리/유료 등급은 마인크래프트 단계만, Discord 가입 계정에는 이메일 단계가 없다.
 */
export function verificationSteps(p: VerifiableProfile): VerificationStep[] {
  const minecraft: VerificationStep = { key: "minecraft", label: "마인크래프트(정품) 연결", done: !!p.minecraft_uuid };
  if ((p.role || "").toLowerCase() !== "user") return [minecraft];
  const steps: VerificationStep[] = [
    { key: "discord", label: "Discord 연결", done: !!p.discord_id },
    { key: "guild", label: "공식 Discord 서버 참여", done: !!(p.discord_id && p.discord_in_guild) },
    minecraft,
  ];
  if (!isDiscordOnlyAccount(p)) steps.push({ key: "email", label: "이메일 인증", done: !!(p.email && p.password) });
  return steps;
}
