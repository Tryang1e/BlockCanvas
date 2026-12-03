import {randomUUID} from "node:crypto";
import type {WorldDownloadVersion} from "./worldDownloadVersions";
import type {WorldHeight} from "./worldHeight";

type ConversionResult = {
  success: boolean; error?: string; warnings?: string[];
  backup?: {ts:number; bytes:number; kind?:string; format?:string; targetVersion?:string; warnings?:string[]} | null;
};
export type ConversionJob = {
  id:string; worldId:string; actorId:string; targetVersion:WorldDownloadVersion; createdAt:number;
  sourceTs?:number;expectedHeight?:WorldHeight;
  requests?: Record<string, number>;
  status:"queued"|"running"|"done"|"error"; result?:ConversionResult; error?:string;
};
const state = globalThis as typeof globalThis & {__bcWorldConversionJobsV1?:Map<string,ConversionJob>};
const jobs = state.__bcWorldConversionJobsV1 ??= new Map<string,ConversionJob>();

export function createConversionJob(worldId:string, actorId:string, targetVersion:WorldDownloadVersion,options:{sourceTs?:number;expectedHeight?:WorldHeight;requestId?:string;requestedAt?:number}={}) {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (["done","error"].includes(job.status) && now-job.createdAt > 90*60_000) jobs.delete(job.id);
  }
  const matches = (job: ConversionJob) => job.worldId === worldId && job.actorId === actorId && job.targetVersion === targetVersion && job.sourceTs === options.sourceTs
    && (!job.expectedHeight && !options.expectedHeight || !!job.expectedHeight && !!options.expectedHeight
      && job.expectedHeight.min_y === options.expectedHeight.min_y && job.expectedHeight.max_y_exclusive === options.expectedHeight.max_y_exclusive);
  if (options.requestId) {
    const previous = [...jobs.values()].find(job => job.actorId === actorId && Object.prototype.hasOwnProperty.call(job.requests ?? {}, options.requestId!));
    if (previous) {
      if (!matches(previous) || previous.requests![options.requestId] !== options.requestedAt) throw new Error("기존 다운로드 요청과 대상 또는 설정이 다릅니다.");
      return { job: previous, created: false };
    }
  }
  const active = [...jobs.values()].find(job => job.status === "queued" || job.status === "running");
  if (active) {
    if (matches(active)) {
      if (options.requestId && Object.keys(active.requests ?? {}).length >= 64) throw new Error("이 월드의 기존 다운로드 작업을 확인해 주세요.");
      if (options.requestId && options.requestedAt) (active.requests ??= {})[options.requestId] = options.requestedAt;
      return {job:active,created:false};
    }
    throw new Error("다른 월드 변환이 진행 중입니다. 완료 후 다시 시도해 주세요.");
  }
  if (jobs.size >= 100) {
    const oldest = [...jobs.values()].sort((a,b)=>a.createdAt-b.createdAt)[0];
    if (oldest) jobs.delete(oldest.id);
  }
  const job:ConversionJob = {id:randomUUID(),worldId,actorId,targetVersion,createdAt:now,status:"queued",sourceTs:options.sourceTs,expectedHeight:options.expectedHeight,
    ...(options.requestId && options.requestedAt ? { requests: { [options.requestId]: options.requestedAt } } : {})};
  jobs.set(job.id,job);
  return {job,created:true};
}

export function findConversionJob(id:string, worldId:string, actorId:string) {
  const job = jobs.get(id);
  return job?.worldId === worldId && job.actorId === actorId ? job : null;
}

export function findConversionJobByRequest(requestId:string, worldId:string, actorId:string) {
  return [...jobs.values()].find(job => job.worldId === worldId && job.actorId === actorId && Object.prototype.hasOwnProperty.call(job.requests ?? {}, requestId)) ?? null;
}

export function publicConversionJob(job:ConversionJob, requestId?:string) {
  return {id:job.id,worldId:job.worldId,status:job.status,targetVersion:job.targetVersion,createdAt:job.createdAt,sourceTs:job.sourceTs,expectedHeight:job.expectedHeight,
    ...(requestId && Object.prototype.hasOwnProperty.call(job.requests ?? {}, requestId) ? { requestId, requestedAt:job.requests![requestId] } : {}),
    ...(job.result ? {result:job.result}:{}),...(job.error ? {error:job.error}:{})};
}

export async function runConversionJob(job:ConversionJob, execute:()=>Promise<ConversionResult>) {
  job.status = "running";
  try {
    const result = await execute();
    if (!result.success || !result.backup) throw new Error(result.error || "변환본 등록에 실패했습니다.");
    job.result = result;
    job.status = "done";
  } catch (error) {
    console.error("[world-conversion]", {worldId:job.worldId,targetVersion:job.targetVersion,error});
    job.error = (error instanceof Error ? error.message : "월드 변환 중 오류가 발생했습니다.")
      .replace(/[A-Za-z]:[\\/][^\s,;]+/g,"[서버 경로]").slice(0,1500);
    job.status = "error";
  }
}
