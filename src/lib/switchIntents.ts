// 서버 이동 신호(switch-intent) 보관소 — 플러그인이 프록시 이동(Connect) 직전에 선통지한 UUID 를
// 짧은 창(INTENT_MS) 동안 기억한다. 소비처가 여럿(디스코드 입퇴장 억제 + 양 서버의 인게임 입퇴장 방송
// 게이트)이라 조회해도 소모하지 않고 만료로만 사라진다.
// 단일 인스턴스 배포 전제 인메모리(globalThis — HMR/모듈 재평가에도 유지).

const INTENT_MS = 12_000;
const g = globalThis as unknown as { __bcSwitchIntents?: Map<string, number> };

function intents(): Map<string, number> {
  if (!g.__bcSwitchIntents) g.__bcSwitchIntents = new Map();
  return g.__bcSwitchIntents;
}

function normalizeUuid(uuid: string): string {
  return uuid.replace(/-/g, "").toLowerCase();
}

/** 이동 신호 기록(system-event switch-intent 수신 시). */
export function markSwitchIntent(uuid: string): void {
  const map = intents();
  map.set(normalizeUuid(uuid), Date.now() + INTENT_MS);
  // 지연 정리 — 만료 항목 제거(메모리 바운드).
  if (map.size > 200) {
    const now = Date.now();
    for (const [k, exp] of map) if (exp < now) map.delete(k);
  }
}

/** 이 UUID 의 이동 신호가 아직 유효한지(비소모 조회). */
export function isSwitchIntentFresh(uuid: string): boolean {
  const exp = intents().get(normalizeUuid(uuid));
  if (exp === undefined) return false;
  if (exp < Date.now()) {
    intents().delete(normalizeUuid(uuid));
    return false;
  }
  return true;
}
