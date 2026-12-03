/** The maximum is exclusive, matching Minecraft's section-aligned dimension definition. */
export type WorldHeight = { min_y: number; max_y_exclusive: number };
export const NORMAL_WORLD_HEIGHT: WorldHeight = { min_y: -64, max_y_exclusive: 320 };
export const EXPANDED_WORLD_HEIGHT: WorldHeight = { min_y: -2000, max_y_exclusive: 2016 };

export function parseWorldHeight(value: unknown): WorldHeight | null {
  if (!value || typeof value !== "object") return null;
  const {min_y:min, max_y_exclusive:max} = value as Record<string, unknown>;
  if (typeof min !== "number" || typeof max !== "number" || !Number.isInteger(min) || !Number.isInteger(max)
    || min < -2032 || max > 2032 || max <= min || max-min > 4064 || min%16 || max%16) return null;
  return {min_y:min,max_y_exclusive:max};
}
export function expandedWorldHeight(height:WorldHeight) {
  return height.min_y !== NORMAL_WORLD_HEIGHT.min_y || height.max_y_exclusive !== NORMAL_WORLD_HEIGHT.max_y_exclusive;
}
export function sameWorldHeight(a:WorldHeight,b:WorldHeight) {
  return a.min_y === b.min_y && a.max_y_exclusive === b.max_y_exclusive;
}
export function formatWorldHeight(height:WorldHeight) {return `Y ${height.min_y} ~ ${height.max_y_exclusive-1}`;}
export function worldHeightError(error?:string) {
  if (error?.includes("height_shrink_has_")) return "기본 높이(-64~319) 밖에 블록·엔티티·POI 또는 오프라인 플레이어가 있어 축소하지 않았습니다. 데이터를 안전한 높이로 옮긴 후 다시 시도해 주세요.";
  if (error?.includes("height_world_has_players")) return "해당 개인월드에서 모든 플레이어가 나온 뒤 다시 시도해 주세요.";
  if (error?.includes("height_pack_restart_required")) return "확장 높이 데이터팩 설치와 메인 서버 재시작이 필요합니다. 아직 설정을 변경하지 않았습니다.";
  if (error?.includes("height_custom_profile_read_only")) return "이 월드는 별도의 사용자 지정 높이를 사용하고 있어 기본/확장 전환을 지원하지 않습니다. 현재 높이를 유지한 다운로드는 가능합니다.";
  if (error?.includes("height_changed_refresh_confirmation")) return "확인 후 월드 높이가 변경됐습니다. 높이 정보를 새로 확인하고 다운로드해 주세요.";
  if (error?.includes("height_busy") || error?.includes("height_or_conversion_busy")) return "월드 높이 변경 또는 다운로드 변환이 진행 중입니다. 완료 후 다시 시도해 주세요.";
  if (error?.includes("height_requires_26_3_world")) return "서버의 26.3 형식으로 등록된 개인월드만 높이를 변경할 수 있습니다.";
  if (error?.includes("height_backup_pending_registration")) return "이전 높이 변경의 자동 백업을 먼저 등록해야 합니다. 높이 새로 확인을 누른 뒤 다시 시도해 주세요.";
  if (error?.includes("height_shrink_generator_has_solid_layers")) return "축소 범위 밖에 평지 생성층이 있어 높이를 줄이지 않았습니다. 기존 생성 설정을 유지합니다.";
  return (error || "월드 높이를 확인하거나 변경하지 못했습니다.").replace(/[A-Za-z]:[\\/][^\s,;]+/g,"[서버 경로]").slice(0,800);
}
