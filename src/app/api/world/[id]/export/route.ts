import {after, NextResponse} from "next/server";
import {sessionProfile} from "@/lib/server-auth";
import {prisma} from "@/lib/prisma";
import {hasCapability} from "@/lib/worldPerms";
import {exportWorldVersionCore} from "@/lib/worldManage";
import {isWorldDownloadVersion} from "@/lib/worldDownloadVersions";
import {createConversionJob,findConversionJob,findConversionJobByRequest,publicConversionJob,runConversionJob} from "@/lib/worldConversionJobs";
import {parseWorldHeight} from "@/lib/worldHeight";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 4000;

async function authorize(id:string) {
  const profile = await sessionProfile();
  if (!profile) return {error:NextResponse.json({error:"로그인이 필요합니다."},{status:401})};
  const world = await prisma.minecraftWorld.findUnique({where:{id}});
  if (!world || !hasCapability(world,profile,"download")) {
    return {error:NextResponse.json({error:"월드 다운로드 권한이 없습니다."},{status:403})};
  }
  return {profile,world};
}

// 긴 변환 자체는 응답 이후 실행한다. 프록시 제한 시간 동안 Flight 응답을 붙잡지 않는다.
export async function POST(request:Request, {params}:{params:Promise<{id:string}>}) {
  const {id} = await params;
  const auth = await authorize(id);
  if (auth.error) return auth.error;
  const origin = request.headers.get("origin");
  const hosts = [new URL(request.url).host,request.headers.get("host"),request.headers.get("x-forwarded-host")?.split(",")[0]?.trim()];
  try {
    if (!origin || !hosts.includes(new URL(origin).host)) return NextResponse.json({error:"잘못된 요청 출처입니다."},{status:403});
  } catch {return NextResponse.json({error:"잘못된 요청 출처입니다."},{status:403});}
  const body = await request.json().catch(()=>null);
  if (!isWorldDownloadVersion(body?.targetVersion)) return NextResponse.json({error:"지원하지 않는 다운로드 버전입니다."},{status:400});
  const expectedHeight=parseWorldHeight(body?.expectedHeight);
  if(!expectedHeight)return NextResponse.json({error:"다운로드 전 월드 높이를 확인해 주세요."},{status:400});
  const sourceTs=body?.sourceTs;
  if(sourceTs!==undefined&&(!Number.isSafeInteger(sourceTs)||sourceTs<=0))return NextResponse.json({error:"잘못된 원본 백업입니다."},{status:400});
  const requestId=body?.requestId,requestedAt=body?.requestedAt;
  if(requestId!==undefined && (typeof requestId!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
    || !Number.isSafeInteger(requestedAt) || requestedAt<=0)) return NextResponse.json({error:"다운로드 요청 식별자가 올바르지 않습니다."},{status:400});
  if (!["active","archived"].includes(auth.world.status)) return NextResponse.json({error:"활성 또는 보관된 월드만 다운로드할 수 있습니다."},{status:409});
  try {
    const {job,created} = createConversionJob(id,auth.profile.id,body.targetVersion,{sourceTs,expectedHeight,requestId,requestedAt});
    if (created) after(()=>runConversionJob(job,()=>exportWorldVersionCore(auth.profile,id,job.targetVersion,{sourceTs:job.sourceTs,expectedHeight:job.expectedHeight})));
    return NextResponse.json({success:true,job:publicConversionJob(job,requestId)},{status:202,headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    return NextResponse.json({error:error instanceof Error ? error.message : "작업을 시작하지 못했습니다."},{status:409});
  }
}

export async function GET(request:Request, {params}:{params:Promise<{id:string}>}) {
  const {id} = await params;
  const auth = await authorize(id);
  if (auth.error) return auth.error;
  const query = new URL(request.url).searchParams;
  if (query.get("resume") === "1") {
    const requestId=query.get("request")??"",jobId=query.get("job"),startedAt=Number(query.get("since"));
    const version=query.get("version"),sourceTs=query.has("sourceTs")?Number(query.get("sourceTs")):undefined;
    const height=parseWorldHeight({min_y:Number(query.get("minY")),max_y_exclusive:Number(query.get("maxY"))});
    const createdAt=query.has("createdAt")?Number(query.get("createdAt")):undefined;
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
      || !Number.isSafeInteger(startedAt)||startedAt<=0||!isWorldDownloadVersion(version)||!height||!query.has("minY")||!query.has("maxY")
      || sourceTs!==undefined&&(!Number.isSafeInteger(sourceTs)||sourceTs<=0)
      || createdAt!==undefined&&(!Number.isSafeInteger(createdAt)||createdAt<=0)) return NextResponse.json({error:"저장된 다운로드 요청이 올바르지 않습니다.",code:"resume_invalid"},{status:400});
    const job=jobId?findConversionJob(jobId,id,auth.profile.id):findConversionJobByRequest(requestId,id,auth.profile.id);
    if(!job) return NextResponse.json({error:jobId?"웹 서버가 재시작되었거나 작업 기록이 만료됐습니다. 백업 목록에서 완료본을 확인해 주세요.":"요청 접수 여부를 아직 확인하지 못했습니다. 서버 작업이 계속될 수 있으므로 기존 요청을 다시 확인해 주세요.",code:jobId?"job_expired":"request_unconfirmed"},{status:jobId?410:404});
    if(job.requests?.[requestId]!==startedAt||job.targetVersion!==version||job.sourceTs!==sourceTs
      ||job.expectedHeight?.min_y!==height.min_y||job.expectedHeight?.max_y_exclusive!==height.max_y_exclusive
      ||createdAt!==undefined&&job.createdAt!==createdAt) return NextResponse.json({error:"저장된 요청과 서버 작업의 대상 또는 설정이 다릅니다. 새 변환을 시작하지 않았습니다.",code:"resume_mismatch"},{status:409});
    return NextResponse.json({success:true,job:publicConversionJob(job,requestId)},{headers:{"Cache-Control":"no-store"}});
  }
  const job = findConversionJob(query.get("job") ?? "",id,auth.profile.id);
  if (job) return NextResponse.json({success:true,job:publicConversionJob(job)},{headers:{"Cache-Control":"no-store"}});
  // A later backup with the same version may come from another source. Never substitute it for a lost job.
  return NextResponse.json({error:"웹 서버가 재시작되었거나 작업이 만료됐습니다. 백업 목록을 확인한 뒤 다시 시도해 주세요."},{status:410});
}
