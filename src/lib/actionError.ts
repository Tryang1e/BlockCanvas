// 연동 상태 조회(서버 액션) 실패 → 사용자용 문구.
//
// ⚠ 인증 실패를 '미연결'로 표시하면 안 된다: 세션이 무효화된 사용자에게 카드가 "연동 안 됨"으로 보이면
//   실제로는 연동이 멀쩡한데도 사용자가 재연결을 무한 반복하게 된다(연결은 verifySession 만 쓰므로
//   매번 성공하고, 상태 조회는 sessionProfile(+token_version 대조)이라 매번 실패 → 영원히 진행 불가).

/** 서버 액션이 인증 실패로 거절했는지. */
function isAuthError(error?: string): boolean {
  const e = (error || "").toLowerCase();
  return e.includes("unauthorized") || e.includes("log in");
}

/** 연동 상태를 불러오지 못했을 때 카드에 띄울 문구. */
export function connectionStatusError(error?: string): string {
  if (isAuthError(error)) {
    return "세션이 만료되어 연동 상태를 불러오지 못했습니다. 로그아웃 후 다시 로그인해 주세요.";
  }
  return error || "연동 상태를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.";
}
