import test from 'node:test'
import assert from 'node:assert/strict'
import {isWorldImportInspection,validImportSelection} from '../../src/lib/worldImportInspection.ts'

const sha='a'.repeat(64)
const candidate={id:'world-one',label:'성',path:'archive/castle/dimensions/minecraft/overworld',dimension:'minecraft:overworld',selectable:true,version:'26.3',sizeBytes:1024,height:{min_y:-2000,max_y_exclusive:2016}}

test('검사 결과는 복수 후보·확장 높이·비선택 차원과 누락 팩 이유를 표현한다',()=>{
  assert.equal(isWorldImportInspection({archiveSha256:sha,candidates:[candidate,
    {...candidate,id:'nether',dimension:'minecraft:the_nether',selectable:false,error:'import_dimension_unsupported'},
    {...candidate,id:'missing',selectable:false,error:'datapack_enabled_missing'}],warnings:['선택한 월드만 등록됩니다.']}),true)
})

test('검사 응답에 서버 절대 경로와 경로 이탈을 허용하지 않는다',()=>{
  for(const path of ['/server/private','C:\\server\\private','C:private','\\\\server\\share','\\server','map/../private','map\\..\\private']){
    assert.equal(isWorldImportInspection({archiveSha256:sha,candidates:[{...candidate,path}]}),false,path)
  }
})

test('잘못된 크기·높이·중복 후보·지문은 검사 응답으로 받지 않는다',()=>{
  for(const candidatePatch of [{sizeBytes:-1},{sizeBytes:Infinity},{sizeBytes:1.5},{height:{min_y:2016,max_y_exclusive:2016}},{height:{min_y:-64.5,max_y_exclusive:320}}]){
    assert.equal(isWorldImportInspection({archiveSha256:sha,candidates:[{...candidate,...candidatePatch}]}),false)
  }
  assert.equal(isWorldImportInspection({archiveSha256:sha,candidates:[candidate,candidate]}),false)
  assert.equal(isWorldImportInspection({archiveSha256:'not-a-sha',candidates:[candidate]}),false)
  assert.equal(isWorldImportInspection({archiveSha256:sha,candidates:Array.from({length:257},(_,i)=>({...candidate,id:String(i)}))}),false)
})

test('확정 요청은 후보 ID와 ZIP SHA256을 함께 요구한다',()=>{
  assert.equal(validImportSelection({sourceId:candidate.id,archiveSha256:sha}),true)
  for(const value of [null,{}, {sourceId:candidate.id}, {archiveSha256:sha},{sourceId:'../world',archiveSha256:sha},{sourceId:'x',archiveSha256:'b'.repeat(63)}]){
    assert.equal(validImportSelection(value),false)
  }
})
