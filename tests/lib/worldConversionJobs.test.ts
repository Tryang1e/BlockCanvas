import assert from "node:assert/strict";
import {it} from "node:test";
import {createConversionJob,findConversionJob,publicConversionJob,runConversionJob} from "../../src/lib/worldConversionJobs.ts";

it("변환 작업 중복 실행/다른 사용자 조회를 막고 실패를 명시적으로 기록한다",async()=>{
  const first=createConversionJob("world-test","actor-test","1.21.11");
  assert.equal(first.created,true);
  assert.equal(createConversionJob("world-test","actor-test","1.21.11").created,false);
  assert.throws(()=>createConversionJob("other-world","actor-test","26.2"));
  assert.equal(findConversionJob(first.job.id,"world-test","another-actor"),null);
  assert.equal(findConversionJob(first.job.id,"another-world","actor-test"),null);
  assert.equal("actorId" in publicConversionJob(first.job),false);
  await runConversionJob(first.job,async()=>({success:false,error:"audit_output: converted_world_lost_chunks"}));
  assert.equal(first.job.status,"error");
  assert.match(first.job.error ?? "",/audit_output/);
  const next=createConversionJob("world-test","actor-test","26.3");
  await runConversionJob(next.job,async()=>({success:true,backup:{ts:123,bytes:456,targetVersion:"26.3"}}));
  assert.equal(next.job.status,"done");
  assert.equal(next.job.result?.backup?.targetVersion,"26.3");
});

it("다른 백업 시점이나 확인 높이는 같은 버전이어도 진행 중 작업에 섞이지 않는다",async()=>{
  const expectedHeight={min_y:-2000,max_y_exclusive:2016};
  const {job}=createConversionJob("backup-source","owner","1.21.11",{sourceTs:100,expectedHeight});
  assert.equal(createConversionJob("backup-source","owner","1.21.11",{sourceTs:100,expectedHeight}).created,false);
  assert.throws(()=>createConversionJob("backup-source","owner","1.21.11",{sourceTs:101,expectedHeight}));
  assert.throws(()=>createConversionJob("backup-source","owner","1.21.11",{sourceTs:100,expectedHeight:{min_y:-64,max_y_exclusive:320}}));
  await runConversionJob(job,async()=>({success:true,backup:{ts:123,bytes:1,targetVersion:"1.21.11"}}));
});
