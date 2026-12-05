// 클라우드(월드) 저장 용량 — 프로필 용량의 단일 출처 (MyIdea §2-4).
// 웹 역할 ↔ 인게임 LuckPerms 그룹: user(=LP builder) / lite(라이트 구독, 웹 전용) / creator(=LP creator, 일반) / official(=LP offcial, 공식) / admin(=LP manager·admin).
//   역할 용량: user 1GB / lite 10GB / creator 20GB / official 50GB / admin 무제한. LP default(미가입 MC 유저)는 웹 계정 없음.
//   일반 사용자는 산 레벨 용량(Lv.1~4 = 1·3·5·10GB)과 역할 용량 중 큰 쪽을 쓴다.
//   ⚠ 프로필 용량은 `profileQuotaBytes` 하나로만 구한다(호출부가 역할만 넘기면 레벨 용량이 빠진다). 플랜 조정은 이 파일만 수정.
//   프리미엄 구독자=creator 20GB, 라이트 구독자=lite 10GB. (2026-08-03 상향: lite 3→5GB, creator 5→10GB. 2026-12-05 상향: lite 5→10GB, creator 10→20GB.)
// Infinity = 무제한(액션 경계에서 null 로 직렬화).
const GB = 1024 * 1024 * 1024;

export function roleQuotaBytes(role: string | null | undefined): number {
  switch ((role || "").toLowerCase()) {
    case "admin":
    case "manager": // LP manager = 웹 admin
      return Infinity;
    case "official":
      return 50 * GB; // 공식 크리에이터 (LP offcial)
    case "creator":
      return 20 * GB; // 일반 크리에이터 (LP creator)
    case "pro": // Premium 폐지 → creator 이관. 잔존 행 안전망(동일 20GB)
      return 20 * GB;
    case "lite":
      return 10 * GB; // 라이트 구독 — 10GB(프리미엄 20GB 대비 낮춘 유일한 수치 혜택. 나머지는 creator 와 동일)
    case "user":
      return 1 * GB; // 일반 사용자 (LP builder)
    default:
      return 1 * GB; // 알 수 없는 역할 → 보수적으로 1GB
  }
}

export const USER_LEVEL_MAX = 4;

/** 레벨을 1~USER_LEVEL_MAX 정수로 자른다. 유한한 수가 아니면 1, 소수는 내림. */
export function clampUserLevel(level: number | null | undefined): number {
  if (typeof level !== "number" || !Number.isFinite(level)) return 1;
  return Math.min(USER_LEVEL_MAX, Math.max(1, Math.floor(level)));
}

const LEVEL_QUOTA_GB = [1, 3, 5, 10] as const;

/** 레벨 용량(Lv.1~4 = 1·3·5·10GB). 범위 밖은 자른 값. */
export function levelQuotaBytes(level: number | null | undefined): number {
  return LEVEL_QUOTA_GB[clampUserLevel(level) - 1] * GB;
}

export function userLevelQuotaLadder(): { level: number; quotaBytes: number }[] {
  return LEVEL_QUOTA_GB.map((gb, i) => ({ level: i + 1, quotaBytes: gb * GB }));
}

/** 프로필 클라우드 용량 = max(역할 용량, 레벨 용량). user_level 을 select 하지 않으면 컴파일 에러. */
export function profileQuotaBytes(p: { role: string | null; user_level: number }): number {
  return Math.max(roleQuotaBytes(p.role), levelQuotaBytes(p.user_level));
}

/**
 * 역할별 월드 총 보유 한도(전체 한도 — 하루 레이트리밋이 아니라 동시 보유 상한).
 *  - user(LP builder) 7 / lite·creator 14 / official·manager·admin 무제한(Infinity).
 * "동시에 보유할 수 있는 (비보관) 월드 수"의 상한. 기존 MAX_WORLDS(20 고정)를 역할별로 대체한다.
 * roleQuotaBytes 와 같은 역할 매핑을 쓰며, 무제한(Infinity)은 액션 경계에서 검사를 생략한다(디스크 쿼터로만 제한).
 * 생성·삽입·등록·양도수락·복구 모든 경로에서 이 한도를 적용해 "N개 초과 보유 불가" 불변식을 유지한다. 조정은 이 함수만 수정.
 */
export function getMaxWorlds(role: string | null | undefined): number {
  switch ((role || "").toLowerCase()) {
    case "admin":
    case "manager": // LP manager = 웹 admin
    case "official": // 공식 크리에이터 — 무제한(디스크 쿼터로만 제한)
      return Infinity;
    case "creator":
    case "pro": // Premium 폐지 → creator 이관. 잔존 행 안전망(동일 14)
    case "lite": // 라이트 구독 — 혜택은 creator 와 동일(차이는 포트폴리오뿐)
      return 14; // 일반 크리에이터 (LP creator)
    case "user":
      return 7; // 일반 사용자 (LP builder)
    default:
      return 7; // 알 수 없는 역할 → 보수적으로 builder 한도
  }
}

// 쿼터 경고 임계치(90% 사용 = 10% 남음).
export const QUOTA_WARN_RATIO = 0.9;

/** 사용량/총량으로 쿼터 상태를 판정. admin(무제한)은 항상 ok. */
export function desiredQuotaState(usedBytes: number, totalBytes: number): "ok" | "warned" | "locked" {
  if (!Number.isFinite(totalBytes)) return "ok"; // 무제한
  if (usedBytes >= totalBytes) return "locked";
  if (usedBytes >= totalBytes * QUOTA_WARN_RATIO) return "warned";
  return "ok";
}

/** 바이트를 사람이 읽는 단위로 변환. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "∞";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}
