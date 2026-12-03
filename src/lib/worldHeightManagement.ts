import {prisma} from "@/lib/prisma";
import {hasCapability} from "@/lib/worldPerms";
import {canModerate} from "@/lib/roles";
import {parseBackupList,recordBackup} from "@/lib/worldLifecycle";
import {getMinecraftWorldHeight,setMinecraftWorldHeight,acknowledgeMinecraftHeightBackup} from "@/lib/minecraft";
import {expandedWorldHeight,sameWorldHeight,NORMAL_WORLD_HEIGHT,EXPANDED_WORLD_HEIGHT,type WorldHeight} from "@/lib/worldHeight";
import type {WorldActor} from "@/lib/worldManage";

export async function registerHeightBackup(worldId:string,folder:string,path?:string,bytes=0) {
  if(!path)return;
  await recordBackup(worldId,path,bytes,{kind:"current",format:"minecraft-26.3-portable",warnings:["월드 높이 변경 직전 자동 백업"]});
  const acknowledged=await acknowledgeMinecraftHeightBackup(folder,path);
  if(!acknowledged.success)throw new Error("백업은 등록됐지만 서버 확인이 끝나지 않았습니다. 높이를 새로 확인해 주세요.");
}

export async function getWorldHeightCore(profile:WorldActor,worldId:string,backupTs?:number) {
  const world=await prisma.minecraftWorld.findUnique({where:{id:worldId}});
  if(!world || !(hasCapability(world,profile,"download")||hasCapability(world,profile,"gamerule")||canModerate(profile.role)))
    return {success:false as const,error:"월드 높이 조회 권한이 없습니다."};
  if(!world.mv_world || !world.mv_world.startsWith("w_") || !["active","archived"].includes(world.status))
    return {success:false as const,error:"등록된 개인월드만 높이를 확인할 수 있습니다."};
  const backups=parseBackupList(world.backups);
  const chosen=backupTs===undefined?undefined:backups.find(b=>b.ts===backupTs);
  if(backupTs!==undefined && !chosen)return {success:false as const,error:"해당 백업을 찾을 수 없습니다."};
  const archived=world.status==="archived"?(backups.find(b=>b.kind==="current")??backups.find(b=>b.kind==="conversion-recovery")??backups.find(b=>b.kind==="legacy-original")):undefined;
  const backupPath=chosen?.path??archived?.path??(world.status==="archived"?world.backup_path??undefined:undefined);
  if(world.status==="archived" && !backupPath)return {success:false as const,error:"높이를 확인할 복구 백업이 없습니다."};
  const result=await getMinecraftWorldHeight(world.mv_world,backupPath);
  if(!result.success)return result;
  await registerHeightBackup(worldId,world.mv_world,result.pendingBackupPath,result.pendingBackupBytes);
  return {success:true as const,height:result.height,expanded:expandedWorldHeight(result.height),datapackRequired:expandedWorldHeight(result.height),
    standaloneReady:result.standaloneReady,source:backupPath?"backup" as const:"live" as const};
}
export async function setWorldHeightCore(profile:WorldActor,worldId:string,expanded:boolean) {
  if(typeof expanded!=="boolean")return {success:false as const,error:"높이 설정은 On/Off만 가능합니다."};
  const world=await prisma.minecraftWorld.findUnique({where:{id:worldId}});
  if(!world || (world.owner_id!==profile.id&&!canModerate(profile.role)))return {success:false as const,error:"월드 소유자만 높이를 변경할 수 있습니다."};
  if(profile.world_quota_state==="locked")return {success:false as const,error:"용량 잠금을 해제한 뒤 높이를 변경해 주세요."};
  if(world.status!=="active"||!world.mv_world?.startsWith("w_"))return {success:false as const,error:"활성 개인월드만 높이를 변경할 수 있습니다."};
  const result=await setMinecraftWorldHeight(world.mv_world,expanded);
  await registerHeightBackup(worldId,world.mv_world,result.backupPath,result.zipBytes);
  if(!result.success||!result.height)return {success:false as const,error:result.error||"높이 변경을 확인하지 못했습니다."};
  if(!sameWorldHeight(result.height,expanded?EXPANDED_WORLD_HEIGHT:NORMAL_WORLD_HEIGHT))return {success:false as const,error:"요청한 높이와 실제 높이가 달라 표시를 갱신하지 않았습니다. 높이를 새로 확인해 주세요."};
  let flags:Record<string,unknown>={};try {const parsed=JSON.parse(world.flags??"{}");if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))flags=parsed;}catch{}
  flags.worldHeight=result.height;flags.heightExpanded=expanded;
  await prisma.minecraftWorld.update({where:{id:worldId},data:{flags:JSON.stringify(flags),last_saved:new Date()}});
  return {success:true as const,height:result.height as WorldHeight};
}
