import {after,NextResponse} from "next/server";
import {sessionProfile} from "@/lib/server-auth";
import {getWorldHeightCore,setWorldHeightCore} from "@/lib/worldHeightManagement";
import {createHeightJob,findHeightJob,publicHeightJob,runHeightJob} from "@/lib/worldHeightJobs";
import {prisma} from "@/lib/prisma";
import {canModerate} from "@/lib/roles";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=900;
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}) {
  const profile=await sessionProfile();if(!profile)return NextResponse.json({error:"로그인이 필요합니다."},{status:401});
  const {id}=await params;const query=new URL(request.url).searchParams;
  if(query.has("job")) {
    const job=findHeightJob(query.get("job")??"",id,profile.id);
    if(!job)return NextResponse.json({error:"작업 상태가 만료됐습니다. 실제 월드 높이를 새로 확인해 주세요."},{status:410});
    return NextResponse.json({job:publicHeightJob(job)},{headers:{"Cache-Control":"no-store"}});
  }
  const raw=query.get("backupTs");const ts=raw===null?undefined:Number(raw);
  if(ts!==undefined&&(!Number.isSafeInteger(ts)||ts<=0))return NextResponse.json({error:"잘못된 백업입니다."},{status:400});
  const result=await getWorldHeightCore(profile,id,ts);
  return NextResponse.json(result,{status:result.success?200:409,headers:{"Cache-Control":"no-store"}});
}
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  const profile=await sessionProfile();if(!profile)return NextResponse.json({error:"로그인이 필요합니다."},{status:401});
  const origin=request.headers.get("origin");const hosts=[new URL(request.url).host,request.headers.get("host"),request.headers.get("x-forwarded-host")?.split(",")[0]?.trim()];
  try {if(!origin||!hosts.includes(new URL(origin).host))return NextResponse.json({error:"잘못된 요청 출처입니다."},{status:403});}
  catch{return NextResponse.json({error:"잘못된 요청 출처입니다."},{status:403});}
  const {id}=await params;const world=await prisma.minecraftWorld.findUnique({where:{id}});
  if(!world||(world.owner_id!==profile.id&&!canModerate(profile.role)))return NextResponse.json({error:"높이 변경 권한이 없습니다."},{status:403});
  const body=await request.json().catch(()=>null);if(typeof body?.expanded!=="boolean")return NextResponse.json({error:"높이 설정은 On/Off만 가능합니다."},{status:400});
  try {const {job,created}=createHeightJob(id,profile.id,body.expanded);if(created)after(()=>runHeightJob(job,()=>setWorldHeightCore(profile,id,job.expanded)));
    return NextResponse.json({job:publicHeightJob(job)},{status:202,headers:{"Cache-Control":"no-store"}});
  }catch(e){return NextResponse.json({error:e instanceof Error?e.message:"높이 변경 시작 실패"},{status:409});}
}
