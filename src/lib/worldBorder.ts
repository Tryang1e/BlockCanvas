export const WORLD_BORDER_MIN = 64;
export const WORLD_BORDER_MAX = 10_000;
export const WORLD_BORDER_DEFAULT = 3_000;
// Paper/바닐라 월드보더 중심이 허용하는 절대 좌표 상한. 플러그인은 적용 시
// WorldBorder#getMaxCenterCoordinate()로 실행 서버의 실제 상한을 한 번 더 확인한다.
export const WORLD_BORDER_CENTER_MAX = 29_999_984;

export type WorldBorderValidation =
  | { ok: true; size: number }
  | { ok: false; error: string };

export type WorldBorderCenterValidation =
  | { ok: true; x: number; z: number }
  | { ok: false; error: string };

/**
 * 개인 월드 보더의 지름을 검증한다.
 * 서버의 생성/import 제한과 같은 64~10,000 범위를 단일 출처로 사용한다.
 */
export function validateWorldBorder(value: unknown): WorldBorderValidation {
  const size =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;

  if (!Number.isInteger(size) || size < WORLD_BORDER_MIN || size > WORLD_BORDER_MAX) {
    return {
      ok: false,
      error: `월드보더 크기는 ${WORLD_BORDER_MIN.toLocaleString("ko-KR")}~${WORLD_BORDER_MAX.toLocaleString("ko-KR")} 사이의 정수여야 합니다.`,
    };
  }

  return { ok: true, size };
}

function finiteCoordinate(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim().length > 0) return Number(value);
  return Number.NaN;
}

/**
 * 월드보더 중심 X/Z를 검증하고 소수점 둘째 자리로 정규화한다.
 * 플레이어 현재 위치도 같은 정밀도로 저장해 웹 입력/로그에 과도한 부동소수점 자릿수가 남지 않게 한다.
 */
export function validateWorldBorderCenter(xValue: unknown, zValue: unknown): WorldBorderCenterValidation {
  const x = finiteCoordinate(xValue);
  const z = finiteCoordinate(zValue);
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return { ok: false, error: "월드보더 중심 X/Z는 유효한 숫자여야 합니다." };
  }
  if (Math.abs(x) > WORLD_BORDER_CENTER_MAX || Math.abs(z) > WORLD_BORDER_CENTER_MAX) {
    return {
      ok: false,
      error: `월드보더 중심 X/Z는 -${WORLD_BORDER_CENTER_MAX.toLocaleString("ko-KR")}~${WORLD_BORDER_CENTER_MAX.toLocaleString("ko-KR")} 범위여야 합니다.`,
    };
  }

  const normalizedX = Math.round(x * 100) / 100;
  const normalizedZ = Math.round(z * 100) / 100;
  return {
    ok: true,
    x: Object.is(normalizedX, -0) ? 0 : normalizedX,
    z: Object.is(normalizedZ, -0) ? 0 : normalizedZ,
  };
}
