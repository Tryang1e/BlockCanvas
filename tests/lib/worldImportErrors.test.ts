import test from 'node:test'
import assert from 'node:assert/strict'
import { friendlyImportError, minecraftImportFailure } from '../../src/lib/worldImportErrors.ts'
import { restoreImportRequestId } from '../../src/lib/worldImportRequest.ts'

test('확정 높이 오류와 재시도 가능한 미확정 응답을 구분한다', () => {
  const fatal = minecraftImportFailure(409, 'height_custom_import_profile_unsupported')
  assert.equal(fatal.pending, false)
  assert.equal(fatal.retryable, false)
  assert.match(fatal.error, /-2000~2015/)
  for (const [status, code] of [[503,'timeout'],[502,'invalid response'],[409,'import_in_progress'],[409,'import_interrupted']] as const) {
    const result = minecraftImportFailure(status, JSON.stringify({error:code}))
    assert.equal(result.pending, true, code)
    assert.equal(result.retryable, true, code)
    assert.match(result.error, /보관/)
  }
  assert.equal(minecraftImportFailure(409,'world_exists').pending, false)
  assert.equal(minecraftImportFailure(409,'height_or_conversion_busy').retryable, true)
})

test('높이·팩·버전·생성기·로드 오류에 기술 예외나 서버 경로를 노출하지 않는다', () => {
  for (const code of ['height_custom_import_profile_unsupported','source_blocks_outside_declared_height: section_y=-125',
    'Expected ":" at line 1 column 11 path $.invalid','unsupported_source_version','Overworld settings missing',
    'load_failed C:\\server\\world','height_unknown_error']) {
    const message = friendlyImportError(code)
    assert.match(message, /[가-힣]/)
    assert.equal(message.includes(code), false)
    assert.equal(message.includes('C:\\server'), false)
  }
})

test('복원 재시도 식별자는 같은 보관 상태에 안정적이고 다음 보관에서는 달라진다', () => {
  const first = restoreImportRequestId('world-id',new Date('2026-01-01'),'backup.zip')
  assert.equal(first,restoreImportRequestId('world-id',new Date('2026-01-01'),'backup.zip'))
  assert.notEqual(first,restoreImportRequestId('world-id',new Date('2026-01-02'),'backup.zip'))
  assert.match(first,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
})

test('버전 검증 실패는 지원 범위·스냅샷·버전 누락을 구분하고 확정 실패로 처리한다', () => {
  for (const code of ['unsupported_world_release: unknown-editor', 'unsupported_world_data_version: 5024']) {
    const result = minecraftImportFailure(400, JSON.stringify({error: code}))
    assert.match(result.error, /1\.21\.11.*26\.1~26\.3/)
    assert.equal(result.pending, false)
    assert.equal(result.retryable, false)
    assert.doesNotMatch(result.error, /unknown-editor|5024/)
  }
  assert.match(friendlyImportError('unsupported_world_snapshot'), /스냅샷.*정식/)
  for (const code of ['missing_world_data_version', 'invalid_world_data_version']) {
    assert.match(friendlyImportError(code), /저장 버전 정보.*WorldPainter/)
  }
})

test('새 데이터팩 검증 오류는 원인에 맞게 안내하고 단순 재압축으로 해결된다고 하지 않는다',()=>{
  assert.match(friendlyImportError('datapack_dimension_type_unregistered:custom:world'),/차원 정의.*관리자/)
  assert.match(friendlyImportError('datapack_dimension_type_height_mismatch'),/차원의 높이.*일치하지 않습니다.*관리자/)
  assert.match(friendlyImportError('datapack_unsupported_resource:worldgen/biome'),/현재 개인월드에서 지원하지 않습니다/)
  assert.doesNotMatch(friendlyImportError('datapack_unsupported_resource:function'),/다시 압축|함께 넣어/)
  assert.match(friendlyImportError('datapack_enabled_missing:file/custom'),/활성화한 데이터팩 파일/)
  assert.match(friendlyImportError('datapack_format_incompatible:999'),/저장 버전과 데이터팩 지원 버전/)
})

test('복수 후보·차원 제한·선택 충돌·검사 만료 안내가 사용자 조치를 구분한다',()=>{
  assert.match(friendlyImportError('multiple_world_candidates'),/월드 하나.*선택/)
  assert.match(friendlyImportError('import_selection_required'),/선택.*확인/)
  assert.match(friendlyImportError('import_dimension_unsupported'),/네더.*엔드.*가져오지/)
  assert.match(friendlyImportError('dimension_generation_missing'),/생성 설정.*원본 월드/)
  assert.match(friendlyImportError('import_selection_conflict'),/처음 선택한 월드/)
  assert.match(friendlyImportError('import_archive_changed'),/검사했던 ZIP.*일치하지/)
  assert.match(friendlyImportError('import_inspection_expired'),/만료.*다시.*30분/)
})
