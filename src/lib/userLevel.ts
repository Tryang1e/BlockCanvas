/**
 * 일반 사용자 클라우드 레벨(Lv.1~4) 해금 규칙 — 순수 함수(import 없음, 클라이언트도 사용).
 * 레벨은 호출 측이 clampUserLevel 한 값을 넘긴다. 설정값은 economyConfig 에서 온다.
 */

export interface UserLevelConfig {
  userLevel2Price: number;
  userLevel3Price: number;
  userLevel4Price: number;
  userLevel2PlaytimeHours: number;
  userLevel3PlaytimeHours: number;
  userLevel4PlaytimeHours: number;
  userLevel2Blocks: number;
  userLevel3Blocks: number;
  userLevel4Blocks: number;
}

export const USER_LEVEL_DEFAULTS: UserLevelConfig = {
  userLevel2Price: 30000,
  userLevel3Price: 50000,
  userLevel4Price: 200000,
  userLevel2PlaytimeHours: 20,
  userLevel3PlaytimeHours: 50,
  userLevel4PlaytimeHours: 200,
  userLevel2Blocks: 10000,
  userLevel3Blocks: 30000,
  userLevel4Blocks: 100000,
};

export interface UserLevelRule {
  level: number;
  price: number;
  playtimeMinutes: number;
  blocks: number;
}

/** 해금 규칙. 정수 2·3·4 만 있고 나머지는 null. */
export function userLevelRule(cfg: UserLevelConfig, level: number): UserLevelRule | null {
  switch (level) {
    case 2:
      return { level: 2, price: cfg.userLevel2Price, playtimeMinutes: cfg.userLevel2PlaytimeHours * 60, blocks: cfg.userLevel2Blocks };
    case 3:
      return { level: 3, price: cfg.userLevel3Price, playtimeMinutes: cfg.userLevel3PlaytimeHours * 60, blocks: cfg.userLevel3Blocks };
    case 4:
      return { level: 4, price: cfg.userLevel4Price, playtimeMinutes: cfg.userLevel4PlaytimeHours * 60, blocks: cfg.userLevel4Blocks };
    default:
      return null;
  }
}

export interface UserLevelProgress {
  level: number; // 호출 측이 clampUserLevel 한 현재 레벨
  playtimeMinutes: number;
  blocks: number;
}

export interface NextUserLevelStatus {
  level: number;
  price: number;
  playtime: { haveMinutes: number; needMinutes: number; met: boolean };
  blocks: { have: number; need: number; met: boolean };
  eligible: boolean;
}

/** 다음(현재+1) 레벨의 해금 현황. 규칙이 없으면(최고 레벨) null. 기준은 '이상'이면 충족. */
export function nextUserLevelStatus(cfg: UserLevelConfig, p: UserLevelProgress): NextUserLevelStatus | null {
  const rule = userLevelRule(cfg, p.level + 1);
  if (!rule) return null;
  const playtimeMet = p.playtimeMinutes >= rule.playtimeMinutes;
  const blocksMet = p.blocks >= rule.blocks;
  return {
    level: rule.level,
    price: rule.price,
    playtime: { haveMinutes: p.playtimeMinutes, needMinutes: rule.playtimeMinutes, met: playtimeMet },
    blocks: { have: p.blocks, need: rule.blocks, met: blocksMet },
    eligible: playtimeMet && blocksMet,
  };
}

/** 상점 스냅샷의 레벨 블록(웹·인게임 공용). */
export interface UserLevelSnapshot {
  available: boolean; // 일반 사용자 레벨 상품 대상 여부(공식 크리에이터·운영진은 false)
  level: number;
  quotaBytes: number; // 현재 레벨 용량
  effectiveQuotaBytes: number | null; // 실제 적용 용량(역할과 레벨 중 큰 쪽). 무제한이면 null
  subscriptionOverrides: boolean; // 역할 용량이 레벨 용량보다 커서 레벨 효과가 가려짐
  levels: { level: number; quotaBytes: number }[];
  next: (NextUserLevelStatus & { quotaBytes: number }) | null;
}

const num = (n: number) => n.toLocaleString("ko-KR");

/** 모자란 조건만 " · " 로 잇는다. 다 채웠으면 "". */
export function missingRequirementsText(s: NextUserLevelStatus): string {
  const parts: string[] = [];
  if (!s.playtime.met) parts.push(`접속시간 ${num(Math.floor(s.playtime.haveMinutes / 60))}/${num(Math.floor(s.playtime.needMinutes / 60))}시간`);
  if (!s.blocks.met) parts.push(`블록 설치 ${num(s.blocks.have)}/${num(s.blocks.need)}개`);
  return parts.join(" · ");
}

/** 바이트 → "5GB"(정수 GB, 공백 없음). 무한대는 "무제한". */
export function gbLabel(bytes: number): string {
  if (!Number.isFinite(bytes)) return "무제한";
  return `${Math.round(bytes / 1024 ** 3)}GB`;
}

/** 웹 구매 버튼을 막는 이유(처음 걸리는 하나). 살 수 있으면 null. */
export function userLevelBuyBlocker(i: { linked: boolean; balance: number | null; next: NextUserLevelStatus | null }): string | null {
  if (!i.next) return "최고 레벨이에요";
  if (!i.linked) return "마인크래프트 연동이 필요해요";
  if (!i.next.eligible) return "조건을 채우면 살 수 있어요";
  if (i.next.price > 0) {
    if (i.balance == null) return "코인 잔액을 확인할 수 없어요";
    if (i.balance < i.next.price) return "코인이 부족해요";
  }
  return null;
}
