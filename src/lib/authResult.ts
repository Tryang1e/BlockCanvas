// ── 서버 액션 인증 실패 결과(클라이언트 안전) ─────────────────────────────
// 서버 액션이 throw 하면 프로덕션 클라이언트는 digest 만 받는다(에러 메시지 소실) → UI 가
// "세션이 끊긴 것"인지 "남의 데이터라 거부된 것"인지 구분할 수 없어, 편집 화면엔 늘
// "저장에 실패했습니다" 같은 일반 문구만 떴다(원인도 해법도 안 보임).
// 그래서 인증 실패는 던지지 않고 이 형태로 돌려준다 — 클라이언트가 코드로 분기한다.
//
// ⚠ 이 파일은 클라이언트 컴포넌트도 import 한다. prisma/cookies 등 서버 전용 모듈을 넣지 말 것.

export type AuthFailureCode = 'SESSION_EXPIRED' | 'FORBIDDEN' | 'NOT_FOUND';

export type ActionAuthFailure = {
  success: false;
  code: AuthFailureCode;
  error: string;
};

export const SESSION_EXPIRED_MESSAGE = '세션이 만료되었습니다. 다시 로그인해 주세요.';

const MESSAGES: Record<AuthFailureCode, string> = {
  // 재로그인이면 해결되는 실패(쿠키 없음/서명·만료 무효/비밀번호 변경으로 token_version 상승)
  SESSION_EXPIRED: SESSION_EXPIRED_MESSAGE,
  // 세션은 멀쩡하지만 남의 크리에이터 데이터 — 재로그인으로 해결되지 않는다(안내 문구가 달라야 함)
  FORBIDDEN: '이 포트폴리오를 수정할 권한이 없습니다.',
  NOT_FOUND: '대상 크리에이터를 찾을 수 없습니다.',
};

export function authFailure(code: AuthFailureCode): ActionAuthFailure {
  return { success: false, code, error: MESSAGES[code] };
}

/** 액션 결과가 인증 실패({ success:false, code })인지. */
export function isAuthFailure(res: unknown): res is ActionAuthFailure {
  if (!res || typeof res !== 'object') return false;
  const r = res as { success?: unknown; code?: unknown };
  return r.success === false && typeof r.code === 'string' && r.code in MESSAGES;
}

/** 재로그인으로 해결되는 실패인지(= 편집 화면에서 재로그인을 유도해야 하는 경우). */
export function isSessionExpired(res: unknown): boolean {
  return isAuthFailure(res) && res.code === 'SESSION_EXPIRED';
}
