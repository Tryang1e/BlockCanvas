import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {createHash,randomUUID} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import * as inspectionTypes from '../../src/lib/worldImportInspection.ts'
import {friendlyImportError} from '../../src/lib/worldImportErrors.ts'

const require=createRequire(import.meta.url)
const scratch=fileURLToPath(new URL('../../scratch/world-import-selection-tests/staging/',import.meta.url))
fs.mkdirSync(scratch,{recursive:true})
const code=ts.transpileModule(fs.readFileSync(new URL('../../src/lib/worldImportStaging.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
const hash=(input:string|Buffer)=>createHash('sha256').update(input).digest('hex')
const ttl=30*60*1000
type Stage={schema:number;ownerId:string;uploadId:string;bytes:number;phase:string;updatedAt:number;inspection?:inspectionTypes.WorldImportInspection;selection?:inspectionTypes.WorldImportSelection&{name:string;icon?:string};result?:{success:true;worldId:string}}
type Api={
  inspectStagedUpload:(owner:string,id:string,bytes?:number)=>Promise<Stage>;
  readImportStage:(owner:string,id:string,pending?:boolean)=>Promise<Stage|null>;
  writeImportStage:(stage:Stage)=>Promise<void>;
  selectedCandidate:(stage:Stage,selection:inspectionTypes.WorldImportSelection)=>inspectionTypes.WorldImportCandidate;
  assertStagedSelection:(owner:string,id:string,file:string,selection:inspectionTypes.WorldImportSelection,requested?:{name:string;icon?:string})=>Promise<inspectionTypes.WorldImportCandidate>;
  inspectionResponse:(stage:Stage)=>Record<string,unknown>;
  archiveSha256:(file:string)=>Promise<string>;
}
function harness(replies:Array<Record<string,unknown>>=[]){
  const dir=fs.mkdtempSync(path.join(scratch,'case-'))
  const file=(owner:string,id:string)=>path.join(dir,`${owner}__${id}.zip`)
  const inspection={archiveSha256:hash('PKoriginal'),candidates:[
    {id:'first',label:'성',path:'castle/dimensions/minecraft/overworld',dimension:'minecraft:overworld',selectable:true,version:'26.3',height:{min_y:-2000,max_y_exclusive:2016},sizeBytes:100},
    {id:'second',label:'섬',path:'island',dimension:'minecraft:overworld',selectable:true,version:'26.1',sizeBytes:40},
    {id:'missing-pack',label:'높이팩 누락',path:'missing',dimension:'minecraft:overworld',selectable:false,error:'datapack_enabled_missing',sizeBytes:40},
  ]}
  const calls:string[]=[]
  const deps:Record<string,unknown>={
    '@/lib/importParts':{partPath:file,IMPORT_STAGE_TTL_MS:ttl},
    '@/lib/minecraft':{inspectMinecraftWorld:async(input:string)=>{calls.push(input);return replies.shift()??{success:true,inspection}}},
    '@/lib/worldImportErrors':{friendlyImportError},
    '@/lib/worldImportInspection':inspectionTypes,
  }
  const api={} as Api
  runInNewContext(code,{exports:api,require:(id:string)=>deps[id]??require(id),console,Date,Buffer,process})
  const id=randomUUID(),owner='owner-one'
  fs.writeFileSync(file(owner,id),'PKoriginal')
  return {api,id,owner,file,dir,calls,inspection}
}

test('복수 월드·확장 높이·데이터팩 누락 결과를 보존하고 재검사는 원본을 다시 처리하지 않는다',async()=>{
  const h=harness()
  const ready=await h.api.inspectStagedUpload(h.owner,h.id)
  assert.equal(ready.phase,'ready')
  assert.deepEqual(ready.inspection,h.inspection)
  assert.equal(ready.inspection!.candidates[0].height!.min_y,-2000)
  assert.equal(ready.inspection!.candidates[2].selectable,false)
  assert.equal(ready.selection,undefined)
  assert.equal(ready.result,undefined)
  assert.equal((await h.api.inspectStagedUpload(h.owner,h.id)).phase,'ready')
  assert.equal(h.calls.length,1)
  assert.equal(fs.readFileSync(h.file(h.owner,h.id),'utf8'),'PKoriginal')
  assert.equal((await h.api.archiveSha256(h.file(h.owner,h.id))),h.inspection.archiveSha256)
})

test('명시적 확정 전에는 서버 액션이 파일 경로와 선택을 가지고 등록할 수 없다',async()=>{
  const h=harness(),selection={sourceId:'first',archiveSha256:h.inspection.archiveSha256}
  const stage=await h.api.inspectStagedUpload(h.owner,h.id)
  await assert.rejects(h.api.assertStagedSelection(h.owner,h.id,h.file(h.owner,h.id),selection),{code:'import_selection_required'})
  stage.phase='committing';stage.selection={...selection,name:'확인한 이름'}
  await h.api.writeImportStage(stage)
  const requested={name:'확인한 이름'}
  assert.equal((await h.api.assertStagedSelection(h.owner,h.id,h.file(h.owner,h.id),selection,requested)).id,'first')
  await assert.rejects(h.api.assertStagedSelection(h.owner,h.id,path.join(h.dir,'different.zip'),selection,requested),{code:'invalid_import_selection'})
  await assert.rejects(h.api.assertStagedSelection('different-owner',h.id,h.file(h.owner,h.id),selection,requested),{code:'invalid_import_selection'})
  await assert.rejects(h.api.assertStagedSelection(h.owner,h.id,h.file(h.owner,h.id),selection,{name:'다른 이름'}),{code:'import_selection_conflict'})
  await assert.rejects(h.api.assertStagedSelection(h.owner,h.id,h.file(h.owner,h.id),selection,{...requested,icon:'different'}),{code:'import_selection_conflict'})
  await assert.rejects(h.api.assertStagedSelection(h.owner,h.id,h.file(h.owner,h.id),{...selection,archiveSha256:'f'.repeat(64)},requested),{code:'import_archive_changed'})
  await assert.rejects(h.api.assertStagedSelection(h.owner,h.id,h.file(h.owner,h.id),{...selection,sourceId:'second'},requested),{code:'import_selection_conflict'})
  assert.equal(fs.readFileSync(h.file(h.owner,h.id),'utf8'),'PKoriginal')
})

test('존재하지 않는 후보·데이터팩 누락 후보·다른 ZIP 지문은 확정 전에 거부한다',async()=>{
  const h=harness(),stage=await h.api.inspectStagedUpload(h.owner,h.id)
  assert.throws(()=>h.api.selectedCandidate(stage,{sourceId:'no-such-world',archiveSha256:h.inspection.archiveSha256}),{code:'invalid_import_selection'})
  assert.throws(()=>h.api.selectedCandidate(stage,{sourceId:'missing-pack',archiveSha256:h.inspection.archiveSha256}),{code:'datapack_enabled_missing'})
  assert.throws(()=>h.api.selectedCandidate(stage,{sourceId:'first',archiveSha256:hash('different zip')}),{code:'import_archive_changed'})
  assert.equal(stage.phase,'ready')
})

test('진행 중인 등록의 선택을 유지하며 다른 후보로 변경하지 못한다',async()=>{
  const h=harness(),stage=await h.api.inspectStagedUpload(h.owner,h.id)
  const selection={sourceId:'first',archiveSha256:h.inspection.archiveSha256}
  stage.phase='committing';stage.selection={...selection,name:'첫 이름'}
  await h.api.writeImportStage(stage)
  const replay=await h.api.readImportStage(h.owner,h.id,true)
  assert.equal(h.api.selectedCandidate(replay!,selection).id,'first')
  assert.throws(()=>h.api.selectedCandidate(replay!,{...selection,sourceId:'second'}),{code:'import_selection_conflict'})
  const response=h.api.inspectionResponse(replay!)
  assert.equal((response.lockedSelection as typeof stage.selection)!.name,'첫 이름')
  assert.equal(response.worldId,undefined)
})

test('다른 소유자 검사 결과는 노출하지 않고 변조된 소유자 journal도 거부한다',async()=>{
  const h=harness()
  await h.api.inspectStagedUpload(h.owner,h.id)
  assert.equal(await h.api.readImportStage('other',h.id),null)
  const source=h.file(h.owner,h.id)+'.json',target=h.file('other',h.id)+'.json'
  fs.copyFileSync(source,target)
  await assert.rejects(h.api.readImportStage('other',h.id),{code:'invalid_import_stage'})
})

test('선택 대기는 만료하지만 미확정 등록은 만료 뒤에도 같은 결과를 확인할 수 있다',async()=>{
  const h=harness(),stage=await h.api.inspectStagedUpload(h.owner,h.id)
  stage.updatedAt=Date.now()-ttl-1000
  fs.writeFileSync(h.file(h.owner,h.id)+'.json',JSON.stringify(stage))
  await assert.rejects(h.api.readImportStage(h.owner,h.id),{code:'import_inspection_expired',status:410})
  stage.phase='committing';stage.selection={sourceId:'first',archiveSha256:h.inspection.archiveSha256,name:'맵'}
  fs.writeFileSync(h.file(h.owner,h.id)+'.json',JSON.stringify(stage))
  assert.equal((await h.api.readImportStage(h.owner,h.id,true))!.phase,'committing')
})

test('확정된 손상 ZIP은 정리하지만 검사 서버 응답 유실은 입력을 보존한다',async()=>{
  const fatal=harness([{success:false,status:400,code:'invalid_zip'}])
  await assert.rejects(fatal.api.inspectStagedUpload(fatal.owner,fatal.id),{status:400})
  assert.deepEqual(fs.readdirSync(fatal.dir),[])
  const retry=harness([{success:false,status:503,code:'import_inspection_failed'}])
  await assert.rejects(retry.api.inspectStagedUpload(retry.owner,retry.id),{status:503})
  assert.equal(fs.readFileSync(retry.file(retry.owner,retry.id),'utf8'),'PKoriginal')
  assert.equal((await retry.api.readImportStage(retry.owner,retry.id))!.phase,'uploaded')
  assert.equal((await retry.api.inspectStagedUpload(retry.owner,retry.id))!.phase,'ready')
  assert.equal(retry.calls.length,2)
})
