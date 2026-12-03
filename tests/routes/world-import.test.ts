import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {webImportHarness} from '../fixtures/world-import-web-harness.ts'

test('청크 업로드 완료는 복수 후보 검사만 반환하고 등록이나 DB 예약을 하지 않는다',async()=>{
  const h=webImportHarness(),id=randomUUID(),body=Buffer.from('PK01234567890123456789')
  const first=await h.post(id,body.subarray(0,16),body.length,0)
  assert.equal(first.status,200)
  assert.equal(h.inspections.length,0)
  const last=await h.post(id,body.subarray(16),body.length,1)
  assert.equal(last.status,200)
  const reply=await last.json()
  assert.equal(reply.success,true)
  assert.equal(reply.uploadId,id)
  assert.equal(reply.worldId,undefined)
  assert.equal(reply.inspection.candidates.length,4)
  assert.equal(reply.inspection.candidates[0].height.min_y,-2000)
  assert.equal(reply.inspection.candidates[3].selectable,false)
  assert.equal(h.imports.length,0)
  assert.equal(h.done.size,0)
  assert.deepEqual(fs.readFileSync(h.file(id)),body)
})

test('검사된 ZIP 재전송은 원본과 검사 결과를 보존하고 자동 등록하지 않는다',async()=>{
  const h=webImportHarness(),id=randomUUID(),original=Buffer.from('PKoriginal')
  const first=await(await h.post(id,original)).json()
  const retry=await(await h.post(id,Buffer.from('PKreplacement'))).json()
  assert.equal(retry.inspection.archiveSha256,first.inspection.archiveSha256)
  assert.deepEqual(fs.readFileSync(h.file(id)),original)
  assert.equal(h.inspections.length,1)
  assert.equal(h.imports.length,0)
})

test('raw 업로드도 검사를 거치며 X-Upload-Id 없이는 파일을 생성하지 않는다',async()=>{
  const h=webImportHarness(),id=randomUUID(),body=Buffer.from('PKzip')
  assert.equal((await h.raw(undefined,body)).status,400)
  assert.deepEqual(fs.readdirSync(h.dir),[])
  const first=await h.raw(id,body)
  assert.equal(first.status,200)
  assert.equal((await first.json()).inspection.candidates.length,4)
  await h.raw(id,Buffer.from('PKchanged'))
  assert.deepEqual(fs.readFileSync(h.file(id)),body)
  assert.equal(h.inspections.length,1)
  assert.equal(h.imports.length,0)
})

test('확정 검사 오류는 슬롯을 반환하고 검사 응답 유실은 동일 ZIP으로 재개한다',async()=>{
  const h=webImportHarness({inspect:()=>({success:false,status:400,code:'invalid_zip'})})
  for(let i=0;i<4;i++){
    assert.equal((await h.post(randomUUID(),Buffer.from('PKbad'))).status,400)
    assert.deepEqual(fs.readdirSync(h.dir),[])
  }
  const retry:ReturnType<typeof webImportHarness>=webImportHarness({inspect:(call,file)=>call===1?{success:false,status:503,code:'import_inspection_failed'}:{success:true,inspection:retry.makeInspection(file)}})
  const id=randomUUID(),original=Buffer.from('PKoriginal')
  assert.equal((await retry.post(id,original)).status,503)
  assert.equal((await retry.post(id,Buffer.from('PKchanged'))).status,200)
  assert.deepEqual(fs.readFileSync(retry.file(id)),original)
  assert.equal(retry.imports.length,0)
})

test('청크 초과는 정리하고 짧은 청크는 재전송을 위해 보존한다',async()=>{
  const h=webImportHarness()
  assert.equal((await h.post(randomUUID(),Buffer.from('PKtoolong'),4)).status,400)
  assert.deepEqual(fs.readdirSync(h.dir),[])
  const id=randomUUID()
  assert.equal((await h.post(id,Buffer.from('PK'),10)).status,503)
  assert.equal(fs.readFileSync(h.file(id),'utf8'),'PK')
  assert.equal(h.inspections.length,0)
})

test('완료된 uploadId 재전송은 새 파일과 새 월드를 만들지 않는다',async()=>{
  const h=webImportHarness(),id=randomUUID()
  h.done.set(`owner:${id}`,{id:'finished',name:'map',status:'active',owner_id:'owner'})
  fs.writeFileSync(h.file(id),'leftover')
  const response=await h.post(id,Buffer.from('PK01234567890123'),20)
  assert.equal((await response.json()).worldId,'finished')
  assert.equal(fs.existsSync(h.file(id)),false)
  assert.equal(h.inspections.length,0)
  assert.equal(h.imports.length,0)
})

test('인증·토큰 버전·계정 인증 게이트를 통과하지 못하면 검사와 저장을 하지 않는다',async()=>{
  for(const [gate,status] of [['setAuthenticated',401],['setTokenValid',401],['setUnverified',403],['setQuotaLocked',423]] as const){
    const h=webImportHarness()
    h[gate](gate==='setUnverified'||gate==='setQuotaLocked')
    assert.equal((await h.raw(randomUUID(),Buffer.from('PKzip'))).status,status,gate)
    assert.deepEqual(fs.readdirSync(h.dir),[])
    assert.equal(h.inspections.length,0)
  }
})

test('만료된 검사 대기는 업로드 재시작 전에 정리되어 같은 ID로 다시 검사할 수 있다',async()=>{
  const h=webImportHarness(),id=randomUUID()
  const first=await(await h.raw(id,Buffer.from('PKoriginal'))).json()
  const file=h.file(id),stageFile=file+'.json',stage=JSON.parse(fs.readFileSync(stageFile,'utf8'))
  const old=new Date(Date.now()-31*60*1000)
  stage.updatedAt=old.getTime();fs.writeFileSync(stageFile,JSON.stringify(stage))
  fs.utimesSync(file,old,old);fs.utimesSync(stageFile,old,old)
  assert.equal((await h.inspect(id)).status,410)
  const response=await h.raw(id,Buffer.from('PKreplacement'))
  assert.equal(response.status,200)
  const next=await response.json()
  assert.notEqual(next.inspection.archiveSha256,first.inspection.archiveSha256)
  assert.equal(fs.readFileSync(file,'utf8'),'PKreplacement')
  assert.equal(h.inspections.length,2)
  assert.equal(h.imports.length,0)
})
