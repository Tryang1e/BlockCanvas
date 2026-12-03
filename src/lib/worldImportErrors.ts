/** Import failures are kept separate from their user-facing text so cleanup never depends on a translation. */
export type WorldImportFailure = {
  success: false;
  status: number;
  code: string;
  error: string;
  retryable: boolean;
  pending: boolean;
};

export function friendlyImportError(raw: string): string {
  const s = raw || "";
  if (/import_selection_conflict/i.test(s)) return "이미 확인한 등록 대상과 다릅니다. 진행 중인 등록은 처음 선택한 월드로 결과를 확인해 주세요.";
  if (/import_archive_changed|archive_hash_(?:required|mismatch)/i.test(s)) return "검사했던 ZIP과 등록할 파일이 일치하지 않습니다. 파일을 새로 선택해 다시 검사해 주세요.";
  if (/import_inspection_expired/i.test(s)) return "업로드 검사 결과가 만료되었습니다. ZIP을 다시 올려 검사해 주세요. 등록 전 파일은 30분 동안 보관합니다.";
  if (/invalid_import_selection|invalid_source_selection|(?:import_)?selection_required|multiple_world_candidates/i.test(s)) return "ZIP 검사 결과에서 등록할 월드 하나를 선택한 뒤 확인해 주세요.";
  if (/import_dimension_unsupported|unsupported_dimension/i.test(s)) return "이 차원은 현재 개인월드로 가져올 수 없습니다. 오버월드 형식의 건축 월드를 선택해 주세요. 네더·엔드 연결은 가져오지 않습니다.";
  if (/dimension_generation_missing/i.test(s)) return "이 차원의 생성 설정이 없습니다. 차원 폴더만 따로 압축하지 말고 원본 월드의 설정과 데이터팩을 함께 포함해 주세요.";
  if (/archive_too_many_worlds/i.test(s)) return "ZIP에 월드 후보가 너무 많습니다. 필요한 월드만 포함한 파일로 다시 검사해 주세요.";
  if (/zip_duplicate_path|zip_path_unsafe|ambiguous_world_layout/i.test(s)) return "ZIP 안에 충돌하거나 안전하지 않은 경로가 있습니다. 가져올 월드의 원본 폴더를 새 ZIP으로 압축해 주세요.";
  if (/inspection_busy/i.test(s)) return "다른 월드 파일을 검사하고 있습니다. 잠시 후 같은 파일로 다시 시도해 주세요.";
  if (/invalid_import_stage|import_inspection_failed|inspection_unavailable/i.test(s)) return "월드 검사를 완료하지 못했습니다. 잠시 후 같은 파일로 다시 시도해 주세요. 계속되면 관리자에게 문의해 주세요.";
  if (/import_in_progress|import_interrupted|import_status_unknown|operation_pending/i.test(s)) return "서버가 월드 삽입 결과를 확인하고 있습니다. 파일과 진행 상태를 보관했으니 같은 파일로 잠시 후 다시 시도해 주세요.";
  if (/datapack_dimension_type_unregistered/i.test(s)) return "서버에 이 월드의 차원 정의가 준비되지 않았습니다. 관리자에게 해당 차원 데이터팩 등록 상태를 확인해 달라고 요청해 주세요.";
  if (/datapack_dimension_type_height_mismatch/i.test(s)) return "서버에 등록된 차원의 높이가 이 월드의 높이와 일치하지 않습니다. 관리자에게 서버 차원 데이터팩 설정을 확인해 달라고 요청해 주세요.";
  if (/datapack_unsupported_resource/i.test(s)) return "이 데이터팩의 함수·바이옴 등 일부 리소스는 현재 개인월드에서 지원하지 않습니다. 지원되는 리소스로 구성된 월드를 사용해 주세요.";
  if (/datapack_enabled_missing/i.test(s)) return "월드에서 활성화한 데이터팩 파일이 ZIP에 없습니다. 원본 월드의 활성 데이터팩을 함께 넣어 다시 올려주세요.";
  if (/datapack_format_incompatible/i.test(s)) return "월드 저장 버전과 데이터팩 지원 버전이 일치하지 않습니다. 해당 마인크래프트 버전에 맞는 데이터팩으로 정상 저장해 주세요.";
  if (/height_custom_import_profile_unsupported|height_custom_profile/i.test(s)) return "이 데이터팩의 높이는 현재 개인월드에서 지원하지 않습니다. 기본 높이(Y -64~319) 또는 확장 높이(Y -2000~2015)로 저장한 월드를 올려주세요.";
  if (/source_.*outside_declared_height|height_.*outside|height_manifest.*mismatch|height_metadata.*mismatch/i.test(s)) return "월드의 블록·엔티티와 데이터팩의 높이 정보가 일치하지 않습니다. 원본 월드에서 올바른 높이 데이터팩을 적용해 저장한 뒤 다시 올려주세요.";
  if (/height_pack_restart_required|height_type_not_registered/i.test(s)) return "서버에 확장 높이 설정이 아직 준비되지 않았습니다. 관리자에게 확장 높이 데이터팩 상태를 확인해 달라고 요청해 주세요.";
  if (/height_busy|height_or_conversion_busy|world_maintenance|world_busy|import_busy/i.test(s)) return "이 월드의 다른 작업이 진행 중입니다. 완료된 뒤 같은 파일로 다시 시도해 주세요.";
  if (/unsupported_world_snapshot/i.test(s)) return "스냅샷으로 저장한 월드는 지원하지 않습니다. 지원되는 정식 마인크래프트 버전으로 저장한 월드를 올려주세요.";
  if (/missing_world_data_version|invalid_world_data_version/i.test(s)) return "월드의 저장 버전 정보를 읽을 수 없습니다. 마인크래프트 또는 WorldPainter에서 지원되는 버전을 대상으로 다시 저장해 주세요.";
  if (/unsupported_world_release|unsupported.*(?:data_?version|version)|(?:data_?version|version).*unsupported|world_version_too_new/i.test(s)) return "이 월드의 저장 버전을 지원하지 않습니다. 현재 지원 범위는 Java 1.21.11 및 26.1~26.3이며, 서버보다 새로운 저장 형식은 등록할 수 없습니다.";
  if (/invalid.*(?:height|datapack)|(?:height|datapack).*invalid|malformed.json|JsonSyntax|Expected .* at line|height_definition|pack_metadata|pack_format/i.test(s)) return "높이 데이터팩의 JSON 또는 팩 정보가 올바르지 않습니다. 원본 월드에서 데이터팩 오류를 해결하고 다시 압축해 주세요.";
  if (/generator.*(?:missing|unsupported)|(?:missing|unsupported).*generator|Overworld settings missing|unresolved.*(?:resource|registry)|missing.*(?:resource|registry)|custom.*(?:noise|biome)/i.test(s)) return "월드 생성기에 필요한 데이터팩 자료가 없거나 지원되지 않습니다. 생성기·노이즈·바이옴을 포함한 원본 데이터팩을 함께 넣어 다시 올려주세요.";
  if (/invalid_world_gen/i.test(s)) return "월드 생성 정보가 없어 서버가 이 월드를 열 수 없습니다. 마인크래프트에서 한 번 열어 정상 저장된 월드인지 확인해 주세요.";
  if (/invalid_level_dat/i.test(s)) return "level.dat이 손상되어 월드를 읽을 수 없습니다. 압축이 중간에 끊기지 않았는지, 마인크래프트에서 정상 종료된 월드인지 확인해 주세요.";
  if (/level\.dat|invalid_world/i.test(s)) return "올바른 마인크래프트 월드가 아닙니다. level.dat이 포함된 월드 폴더를 압축한 ZIP을 올려주세요.";
  if (/zip_bomb/i.test(s)) return "압축을 풀었을 때 파일이 비정상적으로 커서 업로드를 중단했습니다. 정상적인 월드 ZIP인지 확인해 주세요.";
  if (/disk_full/i.test(s)) return "서버 저장 공간이 부족해 업로드를 완료하지 못했습니다. 잠시 후 다시 시도하거나 관리자에게 문의해 주세요.";
  if (/__scan_limit__/i.test(s)) return "월드가 너무 커서 모드 포함 여부를 확인하지 못했습니다. 더 작은 월드를 올리거나 관리자에게 문의해 주세요.";
  if (/__external_chunk__/i.test(s)) return "검사할 수 없는 외부 청크(.mcc)가 포함되어 업로드를 거부했습니다. 바닐라 클라이언트에서 만든 월드만 올려주세요.";
  if (/unzip_failed|invalid_zip/i.test(s)) return "압축 해제에 실패했습니다. 손상되지 않은 월드 ZIP인지 확인해 주세요.";
  if (/world_exists|import_request_conflict/i.test(s)) return "같은 월드 폴더가 이미 사용 중입니다. 기존 월드는 변경하지 않았습니다. 월드 목록을 확인해 주세요.";
  const mod = /modded_world:\s*([\w.\-]+)?/i.exec(s);
  if (mod) return `모드 전용 블록이 포함된 월드는 업로드할 수 없습니다.${mod[1] ? ` (감지된 모드: ${mod[1]})` : ""} 바닐라 클라이언트에서 만든 월드만 올려주세요.`;
  if (/zip not found|source_not_found|not_in_inbox/i.test(s)) return "업로드 원본 파일을 찾을 수 없습니다. 월드 ZIP을 다시 선택해 올려주세요.";
  if (/load_failed|world_load|duplicate.*metadata|duplicate.*world|move_failed/i.test(s)) return "서버가 이 월드를 정상적으로 열지 못해 삽입을 완료하지 않았습니다. 원본 월드와 데이터팩을 확인한 뒤 다시 시도해 주세요.";
  if (/height_/i.test(s)) return "월드의 높이 설정을 확인하지 못했습니다. 높이 데이터팩과 원본 월드를 함께 정상 저장한 뒤 다시 올려주세요.";
  return "월드를 삽입하지 못했습니다. 원본 ZIP과 데이터팩을 확인한 뒤 다시 시도해 주세요.";
}

export function minecraftImportFailure(status: number, raw: string): WorldImportFailure {
  let code = raw;
  try { const value = JSON.parse(raw); if (typeof value?.error === "string") code = value.error; } catch { /* plain response */ }
  // A lost response does not mean that the server stopped working. Preserve its reservation and input.
  const pending = status >= 500 || status === 202 || status === 408
    || /import_in_progress|import_interrupted|import_status_unknown|operation_pending/i.test(code);
  const retryable = pending || status === 429 || /height_busy|height_or_conversion_busy|world_maintenance|world_busy|import_busy/i.test(code);
  return { success: false, status, code, retryable, pending,
    error: friendlyImportError(pending ? "import_status_unknown" : code) };
}
