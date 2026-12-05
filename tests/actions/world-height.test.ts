import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import ts from "typescript";
const source=await readFile(new URL("../../src/lib/worldHeightManagement.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
function harness(options:{owner?:string;status?:string;locked?:boolean;failure?:boolean}={}) {
  const calls:string[]=[];const height={min_y:-2000,max_y_exclusive:2016};
  const profile={id:"owner",role:"builder",world_quota_state:options.locked?"locked":"ok"};
  const world={id:"world",owner_id:options.owner??"owner",status:options.status??"active",mv_world:"w_test",flags:"{}",backups:"[]"};
  const dependencies:Record<string,unknown>={
    "@/lib/prisma":{prisma:{minecraftWorld:{async findUnique(){return world;},async update(){calls.push("cache");}}}},
    "@/lib/worldPerms":{hasCapability:()=>true},"@/lib/roles":{canModerate:()=>false},
    "@/lib/worldLifecycle":{parseBackupList:()=>[],async recordBackup(...args:unknown[]){calls.push("record-backup");assert.equal((args[3] as {kind:string}).kind,"current");}},
    "@/lib/minecraft":{async setMinecraftWorldHeight(){calls.push("server-change");return {success:!options.failure,height,backupPath:"backup.zip",zipBytes:1,error:"height_shrink_has_entities"};},
      async acknowledgeMinecraftHeightBackup(){calls.push("ack-backup");return {success:true};},
      async getMinecraftWorldHeight(){calls.push("read-height");return {success:true,height};}},
    "@/lib/worldHeight":{expandedWorldHeight:()=>true,sameWorldHeight:()=>true,EXPANDED_WORLD_HEIGHT:height,NORMAL_WORLD_HEIGHT:{min_y:-64,max_y_exclusive:320}},
  };
  const exports:{setWorldHeightCore?:(p:unknown,id:string,expanded:boolean)=>Promise<{success:boolean}>}={};
  runInNewContext(outputText,{exports,require:(id:string)=>dependencies[id]??{},console});
  return {calls,change:()=>exports.setWorldHeightCore!(profile,"world",true)};
}
test("다른 소유자·아카이브·용량 잠금은 서버 높이를 건드리지 않는다",async()=>{
  for(const options of [{owner:"other"},{status:"archived"},{locked:true}]){const h=harness(options);assert.equal((await h.change()).success,false);assert.deepEqual(h.calls,[]);}
});
test("서버 확인 후 백업을 기존 제한에 등록하고 표시 캐시를 갱신한다",async()=>{
  const h=harness();assert.equal((await h.change()).success,true);assert.deepEqual(h.calls,["server-change","record-backup","ack-backup","cache"]);
});
test("서버 변경 실패 시에도 만들어진 복구 백업은 추적하며 성공 캐시를 쓰지 않는다",async()=>{
  const h=harness({failure:true});assert.equal((await h.change()).success,false);assert.deepEqual(h.calls,["server-change","record-backup","ack-backup"]);
});
