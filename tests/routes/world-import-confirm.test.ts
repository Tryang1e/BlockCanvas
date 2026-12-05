import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {webImportHarness} from '../fixtures/world-import-web-harness.ts'

async function prepare(h:ReturnType<typeof webImportHarness>){
  const uploadId=randomUUID()
  const response=await h.raw(uploadId,Buffer.from('PKoriginal'))
  assert.equal(response.status,200)
  const inspection=(await response.json()).inspection
  return {uploadId,sourceId:'island',archiveSha256:inspection.archiveSha256,name:'내 섬',icon:'castle'}
}

test('선택한 월드 하나만 확정하고 선택과 ZIP 지문을 등록 액션에 전달한다',async()=>{
  const h=webImportHarness(),request=await prepare(h)
  assert.equal(h.imports.length,0)
  const response=await h.confirm(request)
  assert.equal(response.status,200)
  assert.equal((await response.json()).worldId,'registered-world')
  assert.equal(h.imports.length,1)
  assert.equal(h.imports[0].name,request.name)
  assert.equal(h.imports[0].selection!.sourceId,'island')
  assert.equal(h.imports[0].selection!.archiveSha256,request.archiveSha256)
  assert.equal(h.imports[0].importKey,request.uploadId)
  assert.equal(fs.existsSync(h.file(request.uploadId)),false)
  assert.equal((await(await h.inspect(request.uploadId)).json()).worldId,'registered-world')
})

test('후보 미선택·알 수 없는 후보·미지원 차원·데이터팩 누락·다른 지문은 등록하지 않는다',async()=>{
  const h=webImportHarness(),request=await prepare(h)
  for(const [patch,status,code] of [
    [{sourceId:undefined},400,undefined],
    [{sourceId:'unknown'},400,'invalid_import_selection'],
    [{sourceId:'nether'},400,'import_dimension_unsupported'],
    [{sourceId:'missing-pack'},400,'datapack_enabled_missing'],
    [{archiveSha256:'f'.repeat(64)},409,'import_archive_changed'],
  ] as const){
    const response=await h.confirm({...request,...patch})
    assert.equal(response.status,status)
    const result=await response.json()
    if(code)assert.equal(result.code,code)
    assert.equal(result.pending,false)
    assert.equal(h.imports.length,0)
  }
  assert.equal(h.done.size,0)
  assert.equal(fs.readFileSync(h.file(request.uploadId),'utf8'),'PKoriginal')
})

test('검사 후 실제 ZIP이 변경되면 후보가 같아도 서버 등록 전에 차단한다',async()=>{
  const h=webImportHarness(),request=await prepare(h)
  fs.writeFileSync(h.file(request.uploadId),'PKtampered')
  const response=await h.confirm(request)
  assert.equal(response.status,409)
  assert.equal((await response.json()).code,'import_archive_changed')
  assert.equal(h.imports.length,0)
  assert.equal(h.done.size,0)
})

test('동시 확정·완료 응답 재시도는 동일 월드만 반환하고 다른 후보 확정은 거부한다',async()=>{
  const h=webImportHarness(),request=await prepare(h)
  const responses=await Promise.all([h.confirm(request),h.confirm(request)])
  assert.deepEqual(await Promise.all(responses.map(async response=>(await response.json()).worldId)),['registered-world','registered-world'])
  assert.equal(h.imports.length,1)
  const replay=await h.confirm(request)
  assert.equal((await replay.json()).worldId,'registered-world')
  const other=await h.confirm({...request,sourceId:'castle'})
  assert.equal(other.status,409)
  assert.equal((await other.json()).code,'import_selection_conflict')
  assert.equal(h.imports.length,1)
})

test('미확정 등록은 선택·이름·아이콘을 고정하고 같은 확정으로만 재개한다',async()=>{
  const h=webImportHarness({import:call=>call===1?{success:false,pending:true,retryable:true,error:'진행 중'}:{success:true,worldId:'same-world'}})
  const request=await prepare(h)
  assert.equal((await h.confirm(request)).status,503)
  const resumed=await(await h.inspect(request.uploadId)).json()
  assert.equal(resumed.lockedSelection.sourceId,'island')
  assert.equal(resumed.lockedSelection.name,request.name)
  const uploadReplay=await(await h.raw(request.uploadId,Buffer.from('PKreplacement'))).json()
  assert.equal(uploadReplay.lockedSelection.sourceId,'island')
  assert.equal(h.imports.length,1)
  for(const patch of [{sourceId:'castle'},{name:'다른 이름'},{icon:'different'}]){
    const response=await h.confirm({...request,...patch})
    assert.equal(response.status,409)
    assert.equal((await response.json()).code,'import_selection_conflict')
  }
  assert.equal(h.imports.length,1)
  assert.equal(fs.readFileSync(h.file(request.uploadId),'utf8'),'PKoriginal')
  const retry=await h.confirm(request)
  assert.equal((await retry.json()).worldId,'same-world')
  assert.equal(h.imports.length,2)
  assert.equal(h.imports[0].importKey,h.imports[1].importKey)
  assert.deepEqual(h.imports[0].selection,h.imports[1].selection)
})

test('타 소유자는 다른 사용자의 검사 결과를 읽거나 확정할 수 없다',async()=>{
  const h=webImportHarness(),request=await prepare(h),original=h.file(request.uploadId)
  h.setOwner('other-owner')
  assert.equal((await h.inspect(request.uploadId)).status,410)
  assert.equal((await h.confirm(request)).status,410)
  assert.equal(h.imports.length,0)
  assert.equal(fs.readFileSync(original,'utf8'),'PKoriginal')
})

test('만료된 선택 대기는 거부하고 진행 중 예약은 TTL 뒤에도 재확인한다',async()=>{
  const h=webImportHarness(),request=await prepare(h),stageFile=h.file(request.uploadId)+'.json'
  const stage=JSON.parse(fs.readFileSync(stageFile,'utf8'));stage.updatedAt=Date.now()-31*60*1000
  fs.writeFileSync(stageFile,JSON.stringify(stage))
  assert.equal((await h.inspect(request.uploadId)).status,410)
  assert.equal((await h.confirm(request)).status,410)
  assert.equal(h.imports.length,0)
  const pending=webImportHarness({import:call=>call===1?{success:false,pending:true,retryable:true}:{success:true,worldId:'resumed'}})
  const request2=await prepare(pending)
  assert.equal((await pending.confirm(request2)).status,503)
  const pendingFile=pending.file(request2.uploadId)+'.json',saved=JSON.parse(fs.readFileSync(pendingFile,'utf8'))
  saved.updatedAt=Date.now()-31*60*1000;fs.writeFileSync(pendingFile,JSON.stringify(saved))
  assert.equal((await(await pending.confirm(request2)).json()).worldId,'resumed')
})

test('검사 재조회와 확정은 모두 로그인·계정 인증·쿼터 잠금을 검사한다',async()=>{
  for(const [gate,status] of [['setAuthenticated',401],['setTokenValid',401],['setUnverified',403],['setQuotaLocked',403]] as const){
    const h=webImportHarness(),request=await prepare(h)
    h[gate](gate==='setUnverified'||gate==='setQuotaLocked')
    assert.equal((await h.inspect(request.uploadId)).status,status,gate)
    assert.equal((await h.confirm(request)).status,status,gate)
    assert.equal(h.imports.length,0)
  }
})

test('확정 실패 후에는 같은 ZIP의 다른 후보를 새로 선택할 수 있다',async()=>{
  const h=webImportHarness({import:call=>call===1?{success:false,error:'불러오기 실패'}:{success:true,worldId:'second-choice'}})
  const request=await prepare(h)
  const failed=await h.confirm(request)
  assert.equal(failed.status,400)
  assert.equal((await failed.json()).pending,false)
  const inspection=await(await h.inspect(request.uploadId)).json()
  assert.equal(inspection.lockedSelection,undefined)
  assert.equal((await(await h.confirm({...request,sourceId:'castle'})).json()).worldId,'second-choice')
  assert.equal(h.imports.length,2)
})

test('완료 검사 journal이 정리되어도 DB의 기존 등록 결과를 조회한다',async()=>{
  const h=webImportHarness(),request=await prepare(h)
  assert.equal((await h.confirm(request)).status,200)
  fs.unlinkSync(h.file(request.uploadId)+'.json')
  const response=await h.inspect(request.uploadId)
  assert.equal(response.status,200)
  assert.equal((await response.json()).worldId,'registered-world')
  assert.equal(h.imports.length,1)
  assert.equal(h.inspections.length,1)
})

test('등록 중 DB 예약의 journal이 없으면 만료가 아닌 결과 미확정으로 안내한다',async()=>{
  const h=webImportHarness({import:()=>({success:false,pending:true,retryable:true})}),request=await prepare(h)
  assert.equal((await h.confirm(request)).status,503)
  fs.unlinkSync(h.file(request.uploadId)+'.json')
  const response=await h.inspect(request.uploadId)
  assert.equal(response.status,503)
  const result=await response.json()
  assert.equal(result.pending,true)
  assert.equal(result.retryable,true)
  assert.equal(result.inspection,undefined)
  const retry=await h.raw(request.uploadId,Buffer.from('PKreplacement'))
  assert.equal(retry.status,409)
  assert.equal((await retry.json()).pending,true)
  assert.equal(fs.readFileSync(h.file(request.uploadId),'utf8'),'PKoriginal')
  assert.equal(h.imports.length,1)
})
