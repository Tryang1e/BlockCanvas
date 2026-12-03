import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import {friendlyImportError} from '../../src/lib/worldImportErrors.ts'
import * as inspectionTypes from '../../src/lib/worldImportInspection.ts'

const code=ts.transpileModule(readFileSync(new URL('../../src/app/actions/worlds.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
type ImportReply={success:boolean;status:number;pending?:boolean;retryable?:boolean;error?:string;sizeBytes?:number}
type ImportSelection={sourceId:string;archiveSha256:string}
const defaultSelection={sourceId:'candidate',archiveSha256:'c'.repeat(64)}
const uploadKey='8c3d74a6-8bf3-4253-8e87-1e5b95cb2b39'
function harness(replies:ImportReply[],options:{failUpdateOnce?:boolean;collision?:boolean;reservedName?:string}={}){
  let world:Record<string,unknown>|null=null,created=0,failedUpdate=false
  const calls:string[]=[],requests:Array<{folder:string;zip:string;requestId:string;selection?:ImportSelection}>=[]
  const authorizations:Array<{owner:string;uploadId:string;file:string;selection:ImportSelection;requested:{name:string;icon?:string}}>=[]
  const model={
    async findUnique(){return world},
    async findFirst({where}:{where:Record<string,unknown>}){return where.import_key?world:null},
    async create({data}:{data:Record<string,unknown>}){world={...data,id:'stable-world',...(options.reservedName?{name:options.reservedName}:{})};created++;if(options.collision)throw Object.assign(Error('collision'),{code:'P2002'});return world},
    async update({data}:{data:Record<string,unknown>}){if(options.failUpdateOnce&&!failedUpdate){failedUpdate=true;throw Error('DB busy')}Object.assign(world!,data);return world},
    async delete(){calls.push('db-delete');world=null},
  }
  const deps:Record<string,unknown>={
    fs:{promises:{unlink:async(p:string)=>{calls.push('unlink:'+p)}}},
    '@/lib/prisma':{prisma:{minecraftWorld:model}},
    '@/lib/server-auth':{sessionProfile:async()=>({id:'owner',creator_name:'owner',role:'official',minecraft_uuid:'uuid'})},
    '@/lib/worldQuota':{getWorldQuotaBytes:()=>Infinity},
    '@/lib/worldIcons':{WORLD_ICON_KEYS:[]},
    '@/lib/worldPerms':{parseTrusted:()=>[]},
    '@/lib/worldNaming':{computeWorldKey:()=> 'key',worldFolderFromKey:()=> 'w_folder'},
    '@/lib/worldImportErrors':{friendlyImportError},
    '@/lib/worldImportInspection':inspectionTypes,
    '@/lib/worldImportStaging':{assertStagedSelection:async(owner:string,uploadId:string,file:string,selection:ImportSelection,requested:{name:string;icon?:string})=>{authorizations.push({owner,uploadId,file,selection,requested});return {sizeBytes:10}}},
    '@/lib/worldManage':{unverifiedResponse:()=>null,lockedResponse:()=>null,validateWorldName:(name:string)=>name.includes('(')?{ok:false,error:'invalid name'}:{ok:true,name},worldCountLimitError:async()=>null,pushWorldAccess:async()=>{},logWorld:async()=>{}},
    '@/lib/worldQuotaEnforcement':{evaluateQuota:async()=>{}},
    '@/lib/minecraft':{
      getMinecraftWorldInfo:async()=>{calls.push('live-info');return {success:true,exists:true}},
      importMinecraftWorld:async(folder:string,zip:string,_border:unknown,_limit:unknown,_settings:unknown,requestId:string,selection?:ImportSelection)=>{requests.push({folder,zip,requestId,...(selection?{selection}:{})});return replies.shift()??{success:true,status:200,sizeBytes:12}},
      deleteMinecraftWorld:async()=>{calls.push('server-delete');return {success:true}},
    },
  }
  type ActionResult={success:boolean;pending?:boolean;name?:string}
  const exports:{importWorld?:(name:string,icon:undefined,file:string,size:number,opts?:{importKey:string;selection:ImportSelection})=>Promise<ActionResult>;getWorldLive?:(id:string)=>Promise<ActionResult>}={}
  runInNewContext(code,{exports,require:(id:string)=>deps[id]??{},console,Date})
  return {run:(selection:ImportSelection=defaultSelection,size=10)=>exports.importWorld!('name',undefined,'input.zip',size,{importKey:uploadKey,selection}),runUnconfirmed:()=>exports.importWorld!('name',undefined,'unauthorized.zip',10),live:()=>exports.getWorldLive!('stable-world'),calls,requests,authorizations,get world(){return world},get created(){return created}}
}

test('응답 유실 후 같은 DB 예약·request_id로 재개하며 서버 폴더를 삭제하지 않는다',async()=>{
  const h=harness([{success:false,status:503,pending:true,retryable:true,error:'진행 중'},{success:true,status:200,sizeBytes:12}])
  assert.equal((await h.run()).pending,true)
  assert.equal(h.world?.status,'provisioning')
  assert.deepEqual(h.calls,[])
  assert.equal((await h.run()).success,true)
  assert.equal(h.created,1)
  assert.deepEqual(h.requests,[{folder:'w_folder',zip:'input.zip',requestId:'stable-world',selection:defaultSelection},{folder:'w_folder',zip:'input.zip',requestId:'stable-world',selection:defaultSelection}])
  assert.equal(h.world?.status,'active')
  assert.equal(h.world?.backup_path,null)
  assert.deepEqual(h.calls,[])
})

test('확정 422 높이 오류와 409 world_exists는 DB만 롤백하고 서버 폴더를 건드리지 않는다',async()=>{
  for(const status of [422,409]){
    const h=harness([{success:false,status,error:'확정 실패'}])
    assert.equal((await h.run()).success,false)
    assert.equal(h.world,null)
    assert.deepEqual(h.calls,['db-delete'])
  }
})

test('서버 성공 후 DB 기록 실패도 입력을 보존해 성공 결과를 재조회한다',async()=>{
  const h=harness([{success:true,status:200,sizeBytes:12},{success:true,status:200,sizeBytes:12}],{failUpdateOnce:true})
  assert.equal((await h.run()).pending,true)
  assert.deepEqual(h.calls,[])
  assert.equal((await h.run()).success,true)
  assert.equal(h.created,1)
})

test('import_key unique 경합에서 아직 만들지 않은 서버 폴더를 삭제하지 않는다',async()=>{
  const h=harness([],{collision:true})
  assert.equal((await h.run()).pending,true)
  assert.deepEqual(h.calls,[])
  assert.equal(h.requests.length,0)
})

test('실시간 월드 조회가 미확정 삽입을 폴더 존재만으로 활성화하지 않는다',async()=>{
  const h=harness([{success:false,status:409,pending:true,retryable:true}])
  await h.run()
  assert.equal((await h.live()).pending,true)
  assert.equal(h.world?.status,'provisioning')
  assert.equal(h.world?.backup_path,'input.zip')
  assert.deepEqual(h.calls,[])
})

test('자동 중복 접미사가 붙은 예약 이름도 같은 DB id로 안전하게 재개한다',async()=>{
  const h=harness([{success:false,status:409,pending:true,retryable:true},{success:true,status:200,sizeBytes:12}],{reservedName:'name (2)'})
  assert.equal((await h.run()).pending,true)
  const retried=await h.run()
  assert.equal(retried.success,true)
  assert.equal(retried.name,'name (2)')
  assert.equal(h.created,1)
  assert.equal(h.requests[0].requestId,h.requests[1].requestId)
})

test('선택한 후보와 검사한 ZIP 지문을 서버 등록 및 미확정 재시도에 그대로 전달한다',async()=>{
  const selection={sourceId:'a'.repeat(64),archiveSha256:'b'.repeat(64)}
  const h=harness([{success:false,status:503,pending:true,retryable:true},{success:true,status:200,sizeBytes:12}])
  assert.equal((await h.run(selection)).pending,true)
  assert.equal((await h.run(selection)).success,true)
  assert.equal(h.created,1)
  assert.equal(h.requests.length,2)
  assert.deepEqual(h.requests.map(request=>request.selection),[selection,selection])
  assert.equal(h.requests[0].requestId,h.requests[1].requestId)
  assert.equal(h.authorizations.length,2)
  assert.equal(h.authorizations[0].requested.name,'name')
  assert.equal(h.authorizations[0].requested.icon,undefined)
})

test('확정하지 않은 서버 액션 호출은 등록·예약·임의 파일 정리를 하지 않는다',async()=>{
  const h=harness([])
  assert.equal((await h.runUnconfirmed()).success,false)
  assert.equal(h.created,0)
  assert.equal(h.requests.length,0)
  assert.deepEqual(h.calls,[])
})

test('클라이언트가 전달한 용량 대신 검사에서 얻은 후보 용량을 예약한다',async()=>{
  const h=harness([{success:false,status:503,pending:true,retryable:true}])
  assert.equal((await h.run(defaultSelection,999999999)).pending,true)
  assert.equal(h.world!.size_bytes,10n)
})
