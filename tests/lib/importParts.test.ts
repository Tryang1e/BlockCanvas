import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'

const require=createRequire(import.meta.url)
const scratch=fileURLToPath(new URL('../../scratch/height-import-fix-20261026/web/sweep-tests/',import.meta.url))
fs.mkdirSync(scratch,{recursive:true})
const code=ts.transpileModule(fs.readFileSync(new URL('../../src/lib/importParts.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText

function harness(dbFails=false){
  const cwd=fs.mkdtempSync(path.join(scratch,'case-'))
  const dir=path.join(cwd,'world-imports','parts');fs.mkdirSync(dir,{recursive:true})
  const protectedPath=path.join(dir,'owner__pending.zip')
  for(const name of ['owner__pending.zip','owner__abandoned.zip']){
    const file=path.join(dir,name);fs.writeFileSync(file,'PKinput')
    const old=new Date(Date.now()-2*60*60*1000);fs.utimesSync(file,old,old)
  }
  let pendingPaths=[protectedPath]
  const exports:{sweepImportParts?:(owner?:string)=>Promise<{partsPurged:number}>;serializeUpload?:<T>(key:string,fn:()=>Promise<T>)=>Promise<T>}={}
  runInNewContext(code,{exports,require:(id:string)=>id==='@/lib/prisma'?{prisma:{minecraftWorld:{findMany:async()=>{if(dbFails)throw Error('DB unavailable');return pendingPaths.map(backup_path=>({backup_path}))}}}}:require(id),process:{cwd:()=>cwd},console,Date})
  return {dir,sweep:(owner?:string)=>exports.sweepImportParts!(owner),serialize:<T>(key:string,fn:()=>Promise<T>)=>exports.serializeUpload!(key,fn),protect:(...paths:string[])=>{pendingPaths=paths}}
}

test('오래된 조각 정리는 서버 삽입 중인 원본을 보존하고 버려진 파일만 지운다',async()=>{
  const h=harness()
  assert.equal((await h.sweep()).partsPurged,1)
  assert.deepEqual(fs.readdirSync(h.dir),['owner__pending.zip'])
})

test('DB 상태를 확인할 수 없으면 원본 보존을 우선한다',async()=>{
  const h=harness(true)
  assert.equal((await h.sweep()).partsPurged,0)
  assert.equal(fs.readdirSync(h.dir).length,2)
})

test('만료된 검사 journal은 ZIP과 함께 지우고 등록 중 journal은 함께 보존한다',async()=>{
  const h=harness(),old=new Date(Date.now()-2*60*60*1000)
  for(const name of ['owner__pending.zip.json','owner__abandoned.zip.json','owner__orphan.zip.json']){
    const file=path.join(h.dir,name)
    fs.writeFileSync(file,'{}');fs.utimesSync(file,old,old)
  }
  assert.equal((await h.sweep()).partsPurged,1)
  assert.deepEqual(fs.readdirSync(h.dir).sort(),['owner__pending.zip','owner__pending.zip.json'])
})

test('ZIP이 오래되어도 최근 검사 journal이 있으면 선택 대기를 유지한다',async()=>{
  const h=harness()
  fs.writeFileSync(path.join(h.dir,'owner__abandoned.zip.json'),'{}')
  assert.equal((await h.sweep()).partsPurged,0)
  assert.equal(fs.existsSync(path.join(h.dir,'owner__abandoned.zip')),true)
})

test('만료 정리가 확정 작업을 기다린 동안 생긴 DB 예약도 다시 확인한다',async()=>{
  const h=harness(),file=path.join(h.dir,'owner__abandoned.zip')
  let entered!:()=>void,release!:()=>void
  const started=new Promise<void>(resolve=>{entered=resolve}),held=new Promise<void>(resolve=>{release=resolve})
  const confirm=h.serialize(file,async()=>{entered();await held;h.protect(file,path.join(h.dir,'owner__pending.zip'))})
  await started
  const sweep=h.sweep()
  release()
  await confirm
  assert.equal((await sweep).partsPurged,0)
  assert.equal(fs.existsSync(file),true)
})
