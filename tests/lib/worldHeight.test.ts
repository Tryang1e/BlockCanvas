import test from "node:test";
import assert from "node:assert/strict";
import {parseWorldHeight,expandedWorldHeight,sameWorldHeight,formatWorldHeight,worldHeightError,NORMAL_WORLD_HEIGHT,EXPANDED_WORLD_HEIGHT} from "../../src/lib/worldHeight.ts";
import {createHeightJob,findHeightJob,publicHeightJob,runHeightJob} from "../../src/lib/worldHeightJobs.ts";

test("월드 높이는 정수·16단위·엔진 범위를 검증하며 Y=2000 포함 범위를 표시한다",()=>{
  assert.deepEqual(parseWorldHeight(EXPANDED_WORLD_HEIGHT),{min_y:-2000,max_y_exclusive:2016});
  assert.equal(formatWorldHeight(EXPANDED_WORLD_HEIGHT),"Y -2000 ~ 2015");
  assert.equal(expandedWorldHeight(NORMAL_WORLD_HEIGHT),false);
  assert.equal(sameWorldHeight(NORMAL_WORLD_HEIGHT,EXPANDED_WORLD_HEIGHT),false);
  for(const value of [null,{},"-2000",{min_y:"-2000",max_y_exclusive:2016},{min_y:-2000,max_y_exclusive:2001},
    {min_y:-2048,max_y_exclusive:2048},{min_y:0,max_y_exclusive:0},{min_y:NaN,max_y_exclusive:2016}])assert.equal(parseWorldHeight(value),null);
});
test("축소·접속자·설정 변경 경합은 구체적 경고로 알리고 경로를 숨긴다",()=>{
  assert.match(worldHeightError("height_shrink_has_entities"),/축소하지 않았/);
  assert.match(worldHeightError("height_world_has_players"),/모든 플레이어/);
  assert.match(worldHeightError("height_changed_refresh_confirmation"),/새로 확인/);
  assert.doesNotMatch(worldHeightError("failed C:\\secret\\file.dat"),/secret/);
});
test("높이 작업은 중복·동시 변경·다른 사용자의 결과 조회를 막는다",async()=>{
  const first=createHeightJob("height-world","height-owner",true);
  assert.equal(createHeightJob("height-world","height-owner",true).created,false);
  assert.throws(()=>createHeightJob("other-world","height-owner",false));
  assert.equal(findHeightJob(first.job.id,"height-world","visitor"),null);
  assert.equal(findHeightJob(first.job.id,"other-world","height-owner"),null);
  assert.equal("actorId" in publicHeightJob(first.job),false);
  await runHeightJob(first.job,async()=>({success:true,height:EXPANDED_WORLD_HEIGHT}));
  assert.equal(first.job.status,"done");
  const next=createHeightJob("height-world","height-owner",false);
  await runHeightJob(next.job,async()=>({success:false,error:"height_shrink_has_entities"}));
  assert.equal(next.job.status,"error");
});
