import {randomUUID} from "node:crypto";
import type {WorldHeight} from "./worldHeight";
type Result={success:boolean;error?:string;height?:WorldHeight};
type Job={id:string;worldId:string;actorId:string;expanded:boolean;createdAt:number;status:"running"|"done"|"error";result?:Result;error?:string};
const state=globalThis as typeof globalThis & {__bcHeightJobs?:Map<string,Job>};
const jobs=state.__bcHeightJobs??=new Map<string,Job>();
export function createHeightJob(worldId:string,actorId:string,expanded:boolean) {
  for(const job of jobs.values())if(job.status!=="running" && Date.now()-job.createdAt>90*60_000)jobs.delete(job.id);
  const active=[...jobs.values()].find(j=>j.status==="running");
  if(active) {
    if(active.worldId===worldId && active.actorId===actorId && active.expanded===expanded)return {job:active,created:false};
    throw new Error("다른 높이 설정을 처리하고 있습니다. 완료 후 다시 시도해 주세요.");
  }
  if(jobs.size>=100){const oldest=[...jobs.values()].find(j=>j.status!=="running");if(oldest)jobs.delete(oldest.id);}
  const job:Job={id:randomUUID(),worldId,actorId,expanded,createdAt:Date.now(),status:"running"};jobs.set(job.id,job);return {job,created:true};
}
export function findHeightJob(id:string,worldId:string,actorId:string){const j=jobs.get(id);return j?.worldId===worldId&&j.actorId===actorId?j:null;}
export function publicHeightJob(job:Job){return {id:job.id,expanded:job.expanded,status:job.status,result:job.result,error:job.error};}
export async function runHeightJob(job:Job,execute:()=>Promise<Result>){try {const result=await execute();if(!result.success)throw new Error(result.error);job.result=result;job.status="done";}
  catch(e){job.error=(e instanceof Error?e.message:"높이 변경 실패").replace(/[A-Za-z]:[\\/][^\s,;]+/g,"[서버 경로]").slice(0,800);job.status="error";}}
