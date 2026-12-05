import * as fs from 'node:fs'
import * as path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import type {WorldImportInspection,WorldImportSelection} from '../../src/lib/worldImportInspection.ts'

const require=createRequire(import.meta.url)
const repository=fileURLToPath(new URL('../../',import.meta.url))
const scratch=path.join(repository,'scratch','world-import-selection-tests','web')
fs.mkdirSync(scratch,{recursive:true})
export type ImportReply={success:boolean;retryable?:boolean;pending?:boolean;error?:string;worldId?:string;name?:string}
type World={id:string;name:string;status:string;owner_id:string;backup_path?:string;size_bytes?:bigint;flags?:string}
type InspectReply={success:boolean;status?:number;code?:string;inspection?:WorldImportInspection}
export function webImportHarness(options:{inspect?:(call:number,file:string)=>Promise<InspectReply>|InspectReply;import?:(call:number,file:string)=>Promise<ImportReply>|ImportReply}={}){
  const cwd=fs.mkdtempSync(path.join(scratch,'case-'))
  const dir=path.join(cwd,'world-imports','parts')
  fs.mkdirSync(dir,{recursive:true})
  const done=new Map<string,World>(),imports:Array<{ownerId:string;file:string;name:string;icon?:string;selection?:WorldImportSelection;importKey:string}>=[],inspections:string[]=[]
  let owner='owner',authenticated=true,quotaLocked=false,unverified=false,tokenValid=true
  const currentProfile=()=>({id:owner,creator_name:owner,role:'official',token_version:tokenValid?0:1,world_quota_state:quotaLocked?'locked':'ok'})
  const makeInspection=(file:string):WorldImportInspection=>({archiveSha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),candidates:[
    {id:'castle',label:'성',path:'castle/dimensions/minecraft/overworld',dimension:'minecraft:overworld',selectable:true,version:'26.3',height:{min_y:-2000,max_y_exclusive:2016},sizeBytes:120},
    {id:'island',label:'섬',path:'world/dimensions/minecraft/w_island',dimension:'minecraft:w_island',selectable:true,version:'26.2',height:{min_y:-64,max_y_exclusive:320},sizeBytes:80},
    {id:'nether',label:'네더',path:'world/dimensions/minecraft/the_nether',dimension:'minecraft:the_nether',selectable:false,error:'import_dimension_unsupported',sizeBytes:30},
    {id:'missing-pack',label:'높이팩 누락',path:'missing',dimension:'minecraft:overworld',selectable:false,error:'datapack_enabled_missing',sizeBytes:60},
  ]})
  const deps:Record<string,unknown>={
    'next/server':{NextResponse:{json:Response.json}},
    'next/headers':{cookies:async()=>({get:()=>authenticated?{value:'session'}:undefined})},
    '@/lib/session':{verifySessionFull:()=>authenticated?{name:owner,version:0}:null},
    '@/lib/server-auth':{sessionProfile:async()=>authenticated&&tokenValid?currentProfile():null},
    '@/lib/prisma':{prisma:{profile:{findUnique:async()=>currentProfile()},minecraftWorld:{
      findFirst:async({where}:{where:{import_key:string;owner_id:string}})=>done.get(`${where.owner_id}:${where.import_key}`),
      findMany:async({where}:{where:{owner_id?:string;backup_path?:string}})=>Array.from(done.values()).filter(world=>world.status==='provisioning'&&(!where.owner_id||world.owner_id===where.owner_id)&&(!where.backup_path||world.backup_path===where.backup_path)),
    }}},
    '@/lib/worldQuota':{formatBytes:(n:number)=>String(n),getWorldQuotaBytes:()=>Infinity},
    '@/lib/worldQuotaEnforcement':{getQuotaUsage:async()=>({usedBytes:0,totalBytes:100000}),evaluateQuota:async()=>{}},
    '@/lib/worldManage':{unverifiedResponse:()=>unverified?{success:false,error:'인증 필요'}:null,lockedResponse:()=>quotaLocked?{success:false,error:'용량 잠김'}:null,validateWorldName:(name:string)=>name.length>=2?{ok:true,name}:{ok:false,error:'이름이 짧습니다.'}},
    '@/lib/uploadChunk':{UPLOAD_CHUNK_SIZE:16},
    '@/lib/uploadThrottle':{openUploadSession:()=>null},
    '@/lib/qosPolicy':{qosWeight:()=>1},
    '@/lib/qosUpload':{uploadAllocator:()=>null},
    '@/lib/minecraft':{inspectMinecraftWorld:async(file:string)=>{
      inspections.push(file)
      return options.inspect?.(inspections.length,file)??{success:true,inspection:makeInspection(file)}
    }},
    '@/app/actions/worlds':{importWorld:async(name:string,icon:string|undefined,file:string,_size:number,opts:{importKey:string;selection?:WorldImportSelection})=>{
      imports.push({ownerId:owner,file,name,icon,selection:opts.selection,importKey:opts.importKey})
      const value=await(options.import?.(imports.length,file)??{success:true,worldId:'registered-world',name})
      const flags=JSON.stringify({importSelection:opts.selection})
      if(value.success)done.set(`${owner}:${opts.importKey}`,{id:value.worldId??'registered-world',name:value.name??name,status:'active',owner_id:owner,flags})
      else if(value.pending)done.set(`${owner}:${opts.importKey}`,{id:'registered-world',name,status:'provisioning',owner_id:owner,backup_path:file,size_bytes:BigInt(fs.statSync(file).size),flags})
      return value
    }},
  }
  const modules=new Map<string,Record<string,unknown>>()
  function load(relative:string):Record<string,unknown>{
    const file=path.join(repository,relative)
    if(modules.has(file))return modules.get(file)!
    const exports:Record<string,unknown>={};modules.set(file,exports)
    const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText
    runInNewContext(code,{exports,require:(id:string)=>{
      if(Object.hasOwn(deps,id))return deps[id]
      if(id.startsWith('@/'))return load('src/'+id.slice(2)+'.ts')
      return require(id)
    },console,Request,Response,URL,Buffer,Date,process:{...process,cwd:()=>cwd},setTimeout,clearTimeout})
    return exports
  }
  function handler(relative:string,method:string):(request:Request)=>Promise<Response>{
    const value=load(relative)[method]
    if(typeof value!=='function')throw new Error(`Missing route handler: ${relative} ${method}`)
    return value as (request:Request)=>Promise<Response>
  }
  const file=(id:string,targetOwner=owner)=>path.join(dir,`${targetOwner}__${id}.zip`)
  const post=(id:string,body:Buffer,total=body.length,index=0)=>handler('src/app/api/world/import/route.ts','POST')(new Request('http://localhost/api/world/import?'+new URLSearchParams({name:'map',uploadId:id,chunkIndex:String(index),chunkCount:String(Math.ceil(total/16)),chunkStart:String(index*16),totalSize:String(total)}),{method:'POST',body}))
  const raw=(id:string|undefined,body:Buffer)=>handler('src/app/api/world/import/route.ts','POST')(new Request('http://localhost/api/world/import?name=map',{method:'POST',body,headers:id?{'X-Upload-Id':id}:{}}))
  const confirm=(payload:Record<string,unknown>)=>handler('src/app/api/world/import/confirm/route.ts','POST')(new Request('http://localhost/api/world/import/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
  const inspect=(id:string)=>handler('src/app/api/world/import/inspect/route.ts','GET')(new Request('http://localhost/api/world/import/inspect?'+new URLSearchParams({uploadId:id})))
  return {cwd,dir,file,done,imports,inspections,post,raw,confirm,inspect,load,makeInspection,
    setOwner:(value:string)=>{owner=value},setAuthenticated:(value:boolean)=>{authenticated=value},setUnverified:(value:boolean)=>{unverified=value},setQuotaLocked:(value:boolean)=>{quotaLocked=value},setTokenValid:(value:boolean)=>{tokenValid=value}}
}
