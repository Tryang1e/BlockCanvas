import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

const require=createRequire(import.meta.url)
const sources=Object.fromEntries(['lib/worldLifecycle.ts','lib/worldManage.ts','app/actions/adminWorlds.ts'].map(file=>[file,ts.transpileModule(readFileSync(new URL('../../src/'+file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText]))
function harness(status:number){
 const calls:string[]=[]
 const world={id:'world',owner_id:'owner',owner:{creator_name:'owner'},name:'map',mv_world:'w_pending',status:'provisioning',backup_path:'input.zip',backups:'[{"path":"backup.zip","kind":"current"}]'}
 const model={findUnique:async()=>world,delete:async()=>{calls.push('db-delete')},update:async({data}:{data:Record<string,unknown>})=>{calls.push('db-status:'+data.status)},updateMany:async()=>({count:1})}
 const deps:Record<string,unknown>={
  fs:{promises:{unlink:async(p:string)=>{calls.push('unlink:'+p)}}},
  '@/lib/prisma':{prisma:{minecraftWorld:model}},
  '@/lib/minecraft':{deleteMinecraftWorld:async()=>{calls.push('server-delete');return {success:status===200,status,error:status===409?'world_busy':'timeout'}},backupMinecraftWorld:async()=>({success:true,backupPath:'new-backup.zip',zipBytes:1})},
  '@/lib/worldBackupRetention':{normalizeBackupKind:()=> 'current',applyBackupRetention:(keep:unknown[])=>({keep})},
  '@/lib/mcServerDir':{MC_SERVER_DIR:'isolated'},
  '@/lib/admin-auth':{requireSuperAdmin:async()=> 'admin'},
 }
 function load(file:string){const exports:Record<string,Function>={};runInNewContext(sources[file],{exports,require:(id:string)=>deps[id]??(id.startsWith('node:')?require(id):{}),console,Date});return exports}
 const lifecycle=load('lib/worldLifecycle.ts');deps['@/lib/worldLifecycle']=lifecycle
 const manage=load('lib/worldManage.ts');deps['@/lib/worldManage']=manage
 const admin=load('app/actions/adminWorlds.ts')
 return {calls,world,lifecycle,manage,admin}
}

for(const status of [409,503]){
 test(`사용자 삭제 ${status}은 진행 중 원본 ZIP과 DB를 보존한다`,async()=>{
  const h=harness(status),result=await h.manage.deleteCore({id:'owner'},'world')
  assert.equal(result.success,false);assert.equal(result.retryable,true);assert.deepEqual(h.calls,['server-delete'])
 })
 test(`관리자 삭제 ${status}도 백업과 DB를 보존한다`,async()=>{
  const h=harness(status),result=await h.admin.adminDeleteWorld('world','test')
  assert.equal(result.success,false);assert.deepEqual(h.calls,['server-delete'])
 })
 test(`자동 영구 삭제 ${status}은 입력 삭제 전에 중단한다`,async()=>{
  const h=harness(status)
  await assert.rejects(h.lifecycle.purgeWorld(h.world),/보존/)
  assert.deepEqual(h.calls,['server-delete'])
 })
 test(`보관 ${status}은 서버 제거 확인 전 상태를 변경하지 않는다`,async()=>{
  const h=harness(status)
  assert.equal(await h.lifecycle.archiveWorld(h.world),false)
  assert.deepEqual(h.calls,['server-delete'])
 })
}

test('영구 삭제는 서버 제거가 확정된 뒤에만 백업과 DB를 지운다',async()=>{
 const h=harness(200)
 await h.lifecycle.purgeWorld(h.world)
 assert.deepEqual(h.calls,['server-delete','unlink:backup.zip','unlink:input.zip','db-delete'])
})
