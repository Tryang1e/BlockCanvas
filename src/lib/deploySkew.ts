"use client";

import { unstable_isUnrecognizedActionError } from "next/navigation";

/**
 * 배포 스큐(deploy skew) 자가복구 — "Failed to find Server Action ..." 무한 반복을 끊는다.
 *
 * 왜 필요한가:
 *   서버 액션 ID 는 빌드마다 새로 해시된다(같은 코드여도 값이 바뀜). 그래서 배포(빌드 교체+재시작) 직후
 *   **그 전에 열어둔 탭**은 사라진 옛 ID 로 POST 를 계속 쏘고, 서버는 매번
 *   `Failed to find Server Action "<옛 ID>"` 로 거절한다. 탭을 새로고침하기 전까지 영원히 낫지 않는다.
 *   건축 대시보드는 알트탭 복귀마다 재검증(useRevalidateOnFocus)하며 액션 ~11개를 한꺼번에 쏘므로,
 *   방치된 탭 하나가 서버 로그를 같은 에러로 도배한다(2026-08-14 실제 사례: 16:53 빌드 탭 → 18:10 빌드 서버).
 *
 * 왜 액션만 문제인가:
 *   페이지 이동(RSC 내비게이션)은 Next 가 BUILD_ID 불일치를 감지해 이미 하드 내비게이션으로 자가복구하고,
 *   정적 에셋은 해시 파일명이라 무해하다. 자동 복구가 없는 경로는 서버 액션 호출뿐이라 여기서만 처리한다.
 *
 * ⚠ 복구는 새로고침 1회 — 액션이 서버에 도달조차 못 한 상태라 부수효과가 없으므로 되돌릴 것이 없다.
 *   다만 무한 새로고침 루프(예: 프록시가 옛 HTML 을 캐싱해 새로고침해도 옛 ID 가 그대로인 경우)를 막기 위해
 *   쿨다운을 둔다. 쿨다운에 걸리면 새로고침하지 않고 false 를 돌려주므로 호출부의 기존 에러 UI 가 그대로 뜬다.
 */

const RELOAD_MARK = "bc-deploy-skew-reload";
const RELOAD_COOLDOWN_MS = 60_000;

/** 이 에러가 "서버가 모르는 액션 ID"(=배포 스큐)인가. */
export function isDeploySkewError(err: unknown): boolean {
  if (!err) return false;
  try {
    if (unstable_isUnrecognizedActionError(err)) return true;
  } catch {
    // unstable_ API 가 사라지거나 서버 번들에서 불린 경우 — 아래 문자열 판정으로 폴백
  }
  const e = err as { name?: unknown; message?: unknown };
  if (e.name === "UnrecognizedActionError") return true;
  const msg = typeof e.message === "string" ? e.message : "";
  return msg.includes("was not found on the server") || msg.includes("Failed to find Server Action");
}

/**
 * 배포 스큐면 새로고침으로 자가복구하고 true 를 돌려준다(=호출부는 에러를 더 처리할 필요 없음).
 * 스큐가 아니거나 쿨다운 중이면 false — 호출부의 기존 에러 처리를 그대로 태운다.
 */
export function recoverFromDeploySkew(err: unknown): boolean {
  if (typeof window === "undefined") return false;
  if (!isDeploySkewError(err)) return false;

  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOAD_MARK)) || 0;
  } catch {
    // 스토리지 차단 환경 — 쿨다운 없이 1회 새로고침은 허용(루프 위험보다 복구가 우선)
  }
  const now = Date.now();
  if (now - last < RELOAD_COOLDOWN_MS) return false; // 방금 새로고침했는데 또 났다 → 루프 방지, 에러 UI 로 넘김

  try {
    sessionStorage.setItem(RELOAD_MARK, String(now));
  } catch {
    /* ignore */
  }
  window.location.reload();
  return true;
}
